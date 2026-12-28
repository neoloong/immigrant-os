import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

// vinext captures globalThis.fetch once at module-load time and later overwrites
// globalThis.fetch on the first App Router request. Installing a delegating
// wrapper before importing the built worker keeps fetch mocks active across all
// subtests (same pattern as branded-login.test.mjs).
const realFetch = globalThis.fetch;
let fetchDelegate = realFetch;
globalThis.fetch = (input, options) => fetchDelegate(input, options);
const { default: worker } = await import("../dist/server/index.js");

const context = { waitUntil() {}, passThroughOnException() {} };
const secret = "waitlist-secret-".repeat(4);

async function migratedDb() {
  const DB = sqliteD1();
  const migrations = (await readdir(new URL("../drizzle/", import.meta.url)))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  assert.ok(migrations.includes("0006_waitlist.sql"), "0006_waitlist.sql migration must exist");
  for (const file of migrations) {
    DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  }
  return DB;
}

function mockResend(t) {
  const sent = [];
  const previousFetch = fetchDelegate;
  fetchDelegate = async (input, options) => {
    if (String(input) === "https://api.resend.com/emails") {
      const body = JSON.parse(options.body);
      const match = /\b(\d{6})\b/.exec(body.text);
      assert.ok(match, "Resend email text must include a 6-digit code");
      sent.push({ to: body.to[0], code: match[1] });
      return Response.json({ id: randomUUID() }, { status: 200 });
    }
    return previousFetch(input, options);
  };
  t.after(() => {
    fetchDelegate = previousFetch;
  });
  return sent;
}

test("public waitlist intake: storage, dedupe, abuse controls, and login eligibility", async (t) => {
  const sent = mockResend(t);
  const DB = await migratedDb();
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: secret,
    BRANDED_LOGIN_ENABLED: "true",
    BRANDED_LOGIN_ALLOWLIST: "",
    RESEND_API_KEY: "<MASKED_SECRET_001>",
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };

  const call = (path, { method = "GET", headers = {}, body } = {}) =>
    worker.fetch(new Request(`https://app.example.test${path}`, { method, headers, body }), env, context);

  const postJson = (path, payload, { ip, headers = {} } = {}) =>
    call(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://app.example.test",
        "cf-connecting-ip": ip,
        ...headers,
      },
      body: JSON.stringify(payload),
    });

  const postForm = (path, fields, { ip, headers = {} } = {}) =>
    call(path, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://app.example.test",
        "cf-connecting-ip": ip,
        ...headers,
      },
      body: new URLSearchParams(fields).toString(),
    });

  // DatabaseSync rows carry a null prototype; spread into a plain object so
  // deepEqual comparisons against object literals compare values only.
  const waitlistRow = async (email) => {
    const row = await DB.prepare("SELECT email, name, note, status, decided_at FROM waitlist WHERE email = ?").bind(email).first();
    return row ? { ...row } : row;
  };
  const waitlistCount = async (email) =>
    (await DB.prepare("SELECT COUNT(*) AS n FROM waitlist WHERE email = ?").bind(email).first()).n;

  let uniformBody;

  // Instant access (2026-11-29 spec): a new row is inserted approved, with
  // decided_at set at insert time (lock a).
  const assertInstantApproved = async (email, fields) => {
    const row = await waitlistRow(email);
    assert.ok(row, `${email} row exists`);
    const { decided_at, ...rest } = row;
    assert.deepEqual(rest, { email, ...fields, status: "approved" });
    assert.ok(decided_at, "decided_at is set on insert");
    assert.ok(!Number.isNaN(Date.parse(decided_at)), "decided_at is an ISO timestamp");
  };

  await t.test("JSON submission stores an approved row (instant access) and returns the uniform message", async () => {
    const response = await postJson("/waitlist", { email: "First@Example.Test", name: "First Person", note: "H-1B" }, { ip: "198.51.100.11" });
    assert.equal(response.status, 200);
    uniformBody = await response.text();
    const body = JSON.parse(uniformBody);
    assert.equal(body.ok, true);
    assert.match(body.message, /Continue to sign in/);
    assert.doesNotMatch(body.message, /pending|approved|already|duplicate/i);
    await assertInstantApproved("first@example.test", { name: "First Person", note: "H-1B" });
  });

  // Every accepted form post (new, duplicate, already-approved, honeypot)
  // must produce exactly this response; compared field-by-field below.
  const THANKS_LOCATION = "/?wl=1#access";
  const formOutcome = async (response) => ({
    status: response.status,
    location: response.headers.get("location"),
    cacheControl: response.headers.get("cache-control"),
    contentType: response.headers.get("content-type"),
    body: await response.text(),
  });
  let uniformFormOutcome;
  let thanksHtml;

  await t.test("form submission stores an approved row and redirects (303) to the marked landing URL", async () => {
    const response = await postForm("/waitlist", { email: "form@example.test", name: "", note: "" }, { ip: "198.51.100.12" });
    uniformFormOutcome = await formOutcome(response);
    assert.deepEqual(uniformFormOutcome, {
      status: 303, location: THANKS_LOCATION, cacheControl: "private, no-store", contentType: null, body: "",
    });
    await assertInstantApproved("form@example.test", { name: "", note: "" });
  });

  await t.test("following the redirect renders the access-open banner with a Sign in link inside #access", async () => {
    const response = await call("/?wl=1");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html/);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    thanksHtml = await response.text();
    const bannerMatch = thanksHtml.match(/<div class="notice" role="status">[\s\S]*?<\/div>/);
    assert.ok(bannerMatch, "renders a single thank-you banner");
    const banner = bannerMatch[0];
    assert.equal(thanksHtml.split(banner).length, 2, "exactly one thank-you banner");
    const accessAt = thanksHtml.indexOf('id="access"');
    const bannerAt = thanksHtml.indexOf(banner);
    assert.ok(accessAt > 0 && accessAt < bannerAt, "banner sits inside #access");
    assert.doesNotMatch(thanksHtml, /<form[^>]*action="\/waitlist#access"/, "success state does not present an active blank repeat-submission form");
    assert.match(thanksHtml, /href="\/#access">Register a different email<\/a>/);
    assert.doesNotMatch(thanksHtml, /role="alert"/);
    assert.doesNotMatch(banner, /pending|approved|already|duplicate|declined/i, "banner reveals no waitlist state");
    assert.match(banner, /Thanks\. Continue to sign in with the email address you submitted\./);
    // Lock f: the banner itself holds the Sign in entry to /auth/login.
    assert.match(banner, /<a class="notice-signin" href="\/auth\/login">Sign in<\/a>/);
    assert.doesNotMatch(thanksHtml, /spot opens|获批/, "no review-then-invite wording remains on the landing page");
    assert.match(thanksHtml, /提交即开通/);
    for (const path of ["/", "/?wl=0", "/?wl=approved"]) {
      const html = await (await call(path)).text();
      assert.doesNotMatch(html, /access is open for the email address/, `${path} shows no banner`);
      assert.doesNotMatch(html, /class="notice-signin"/, `${path} shows no banner Sign in link`);
    }
  });

  await t.test("invalid form email re-renders in place with the submitted values refilled (escaped)", async () => {
    const response = await postForm("/waitlist", {
      email: 'bad"<x>@',
      name: 'Ana & "Bo" <b>',
      note: "F-1 <script>alert(1)</script>",
    }, { ip: "198.51.100.29" });
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("location"), null, "the 400 path does not redirect");
    assert.match(response.headers.get("content-type"), /^text\/html/);
    const html = await response.text();
    assert.match(html, /<div id="waitlist-error" class="alert-error" role="alert">Please enter a valid email address\.<\/div>/);
    assert.match(html, /id="waitlist-email"[^>]*aria-invalid="true"[^>]*aria-describedby="waitlist-error"/);
    assert.match(html, /<form[^>]*action="\/waitlist#access"/, "the post target's fragment brings the error into view");
    assert.ok(html.indexOf('id="access"') < html.indexOf('role="alert"'), "error banner is inside #access");
    assert.match(html, /id="waitlist-email"[^>]*value="bad&quot;&lt;x&gt;@"/);
    assert.match(html, /id="waitlist-name"[^>]*value="Ana &amp; &quot;Bo&quot; &lt;b&gt;"/);
    assert.match(html, /id="waitlist-note"[^>]*value="F-1 &lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
    assert.doesNotMatch(html.replace(/<script type="application\/ld\+json">[^<]*<\/script>/, ""), /<script|<b>/);
    assert.doesNotMatch(html, /access is open for the email address/);
    assert.doesNotMatch(html, /name="website"[^>]*value=/, "the honeypot is never refilled");
    assert.equal(await waitlistCount('bad"<x>@'), 0);
  });

  await t.test("invalid emails are rejected and store nothing", async () => {
    const json = await postJson("/waitlist", { email: "not-an-email" }, { ip: "198.51.100.13" });
    assert.equal(json.status, 400);
    assert.match((await json.json()).error, /valid email address/);
    const form = await postForm("/waitlist", { email: "also bad" }, { ip: "198.51.100.13" });
    assert.equal(form.status, 400);
    assert.match(await form.text(), /valid email address/);
    assert.equal(await waitlistCount("not-an-email"), 0);
  });

  await t.test("cross-site submissions are rejected and store nothing", async () => {
    const badOrigin = await postJson("/waitlist", { email: "victim@example.test" }, {
      ip: "198.51.100.14",
      headers: { origin: "https://evil.example" },
    });
    assert.equal(badOrigin.status, 403);
    assert.equal((await badOrigin.json()).error, "Invalid request origin.");
    const crossSite = await call("/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "cross-site", "cf-connecting-ip": "198.51.100.14" },
      body: JSON.stringify({ email: "victim@example.test" }),
    });
    assert.equal(crossSite.status, 403);
    assert.equal(await waitlistCount("victim@example.test"), 0);
  });

  await t.test("matching Origin passes even when the browser reports Sec-Fetch-Site: cross-site", async () => {
    // Regression (2026-11-28, the same bug that locked the owner out of
    // the sign-in): real mobile browsers send this combo on legitimate
    // same-origin posts.
    const response = await postJson("/waitlist", { email: "relayed@example.test" }, {
      ip: "198.51.100.16",
      headers: { "sec-fetch-site": "cross-site" },
    });
    assert.equal(response.status, 200);
    assert.equal(await waitlistCount("relayed@example.test"), 1);
  });

  await t.test("Chrome's Origin: null passes only with Sec-Fetch-Site: same-origin", async () => {
    const ok = await postJson("/waitlist", { email: "nullorigin@example.test" }, {
      ip: "198.51.100.27",
      headers: { origin: "null", "sec-fetch-site": "same-origin" },
    });
    assert.equal(ok.status, 200);
    assert.equal(await waitlistCount("nullorigin@example.test"), 1);
    const cross = await postJson("/waitlist", { email: "nullcross@example.test" }, {
      ip: "198.51.100.28",
      headers: { origin: "null", "sec-fetch-site": "cross-site" },
    });
    assert.equal(cross.status, 403);
    assert.equal(await waitlistCount("nullcross@example.test"), 0);
    // Form posts keep the same origin rules: accepted ones redirect, rejected
    // ones render the landing page as HTML (never raw JSON).
    const nullForm = await postForm("/waitlist", { email: "nullform@example.test" }, {
      ip: "198.51.100.30",
      headers: { origin: "null", "sec-fetch-site": "same-origin" },
    });
    assert.deepEqual(await formOutcome(nullForm), uniformFormOutcome);
    assert.equal(await waitlistCount("nullform@example.test"), 1);
    for (const headers of [{ origin: "null", "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }]) {
      const rejected = await postForm("/waitlist", { email: "evilform@example.test" }, { ip: "198.51.100.30", headers });
      assert.equal(rejected.status, 403);
      assert.match(rejected.headers.get("content-type"), /^text\/html/);
      assert.match(await rejected.text(), /role="alert">We could not confirm this request came from our page/);
    }
    assert.equal(await waitlistCount("evilform@example.test"), 0);
  });

  await t.test("a filled honeypot stores nothing but returns the uniform success", async () => {
    const response = await postJson("/waitlist", { email: "bot@example.test", website: "http://spam.example" }, { ip: "198.51.100.15" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), uniformBody);
    assert.equal(await waitlistCount("bot@example.test"), 0);
    const form = await postForm("/waitlist", { email: "formbot@example.test", website: "http://spam.example" }, { ip: "198.51.100.15" });
    assert.deepEqual(await formOutcome(form), uniformFormOutcome, "honeypot form posts get the identical redirect");
    assert.equal(await waitlistCount("formbot@example.test"), 0);
  });

  await t.test("re-submitting updates name/note, keeps the decision, and stays uniform", async () => {
    await DB.prepare("UPDATE waitlist SET status = 'approved', decided_at = ? WHERE email = ?")
      .bind("2026-01-01T00:00:00.000Z", "first@example.test").run();
    const response = await postJson("/waitlist", { email: "first@example.test", name: "Renamed", note: "Updated note" }, { ip: "198.51.100.16" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), uniformBody, "an already-approved email gets the identical response");
    const approvedForm = await postForm("/waitlist", { email: "first@example.test", name: "Renamed", note: "Updated note" }, { ip: "198.51.100.16" });
    assert.deepEqual(await formOutcome(approvedForm), uniformFormOutcome, "an already-approved form post gets the identical redirect");
    const formBefore = await waitlistRow("form@example.test");
    const duplicateForm = await postForm("/waitlist", { email: "FORM@example.test" }, { ip: "198.51.100.16" });
    assert.deepEqual(await formOutcome(duplicateForm), uniformFormOutcome, "a duplicate form post gets the identical redirect");
    assert.equal(await (await call("/?wl=1")).text(), thanksHtml, "the banner page is byte-identical for every case");
    assert.equal(await waitlistCount("form@example.test"), 1);
    assert.deepEqual(await waitlistRow("form@example.test"), formBefore, "a duplicate post never rewrites decided_at");
    assert.equal(await waitlistCount("first@example.test"), 1);
    assert.deepEqual(await waitlistRow("first@example.test"), {
      email: "first@example.test", name: "Renamed", note: "Updated note", status: "approved", decided_at: "2026-01-01T00:00:00.000Z",
    });
  });

  await t.test("per-IP rate limit rejects excess submissions", async () => {
    const ip = "198.51.100.17";
    for (let i = 0; i < 10; i++) {
      const response = await postJson("/waitlist", { email: `flood-${i}@example.test` }, { ip });
      assert.equal(response.status, 200, `submission ${i + 1} within the limit`);
    }
    const blocked = await postJson("/waitlist", { email: "flood-10@example.test" }, { ip });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get("retry-after"), "rate-limited responses carry Retry-After");
    assert.equal(await waitlistCount("flood-10@example.test"), 0);
  });

  await t.test("non-POST methods are rejected", async () => {
    assert.equal((await call("/waitlist")).status, 405);
    assert.equal((await call("/waitlist", { method: "PUT" })).status, 405);
  });

  const loginCodeCount = async (email) =>
    (await DB.prepare("SELECT COUNT(*) AS n FROM login_codes WHERE email = ?").bind(email).first()).n;

  await t.test("a declined row stays declined on re-submission and still gets no sign-in code", async () => {
    // Lock d: the dedupe path never touches status/decided_at.
    const declinedAt = "2026-02-02T00:00:00.000Z";
    await DB.prepare("INSERT INTO waitlist (id, email, name, note, status, created_at, updated_at, decided_at) VALUES (?, ?, '', '', 'declined', ?, ?, ?)")
      .bind(randomUUID(), "declined@example.test", declinedAt, declinedAt, declinedAt).run();
    const json = await postJson("/waitlist", { email: "declined@example.test", name: "Again" }, { ip: "198.51.100.20" });
    assert.equal(json.status, 200);
    assert.equal(await json.text(), uniformBody, "a declined email gets the identical JSON response");
    const form = await postForm("/waitlist", { email: "Declined@Example.Test" }, { ip: "198.51.100.20" });
    assert.deepEqual(await formOutcome(form), uniformFormOutcome, "a declined form post gets the identical redirect");
    assert.equal(await waitlistCount("declined@example.test"), 1);
    assert.deepEqual(await waitlistRow("declined@example.test"), {
      email: "declined@example.test", name: "Again", note: "", status: "declined", decided_at: declinedAt,
    });
    const before = sent.length;
    const code = await postJson("/auth/login/code", { email: "declined@example.test" }, { ip: "198.51.100.21" });
    assert.equal(code.status, 200, "ineligible emails still get the uniform code response");
    assert.equal(sent.length, before, "no code email is sent for a declined waitlist email");
    assert.equal(await loginCodeCount("declined@example.test"), 0);
  });

  await t.test("a fresh submission is immediately eligible for a sign-in code", async () => {
    // Lock c (swapped from the old "pending gets no code" case).
    const email = "instant@example.test";
    const join = await postForm("/waitlist", { email }, { ip: "198.51.100.22" });
    assert.deepEqual(await formOutcome(join), uniformFormOutcome);
    const before = sent.length;
    const code = await postJson("/auth/login/code", { email }, { ip: "198.51.100.23" });
    assert.equal(code.status, 200);
    assert.equal(sent.length, before + 1, "the just-joined email receives a sign-in code");
    assert.equal(sent.at(-1).to, email);
    assert.equal(await loginCodeCount(email), 1);
  });

  await t.test("an email that never joined still gets no sign-in code", async () => {
    const before = sent.length;
    const code = await postJson("/auth/login/code", { email: "stranger@example.test" }, { ip: "198.51.100.24" });
    assert.equal(code.status, 200);
    assert.equal(sent.length, before);
    assert.equal(await loginCodeCount("stranger@example.test"), 0);
  });
});
