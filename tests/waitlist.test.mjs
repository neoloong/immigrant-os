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

  await t.test("JSON submission stores a pending row and returns the uniform message", async () => {
    const response = await postJson("/waitlist", { email: "First@Example.Test", name: "First Person", note: "H-1B" }, { ip: "198.51.100.11" });
    assert.equal(response.status, 200);
    uniformBody = await response.text();
    const body = JSON.parse(uniformBody);
    assert.equal(body.ok, true);
    assert.match(body.message, /invite-only/);
    assert.deepEqual(await waitlistRow("first@example.test"), {
      email: "first@example.test", name: "First Person", note: "H-1B", status: "pending", decided_at: null,
    });
  });

  await t.test("form submission answers with the landing page and a thank-you notice", async () => {
    const response = await postForm("/waitlist", { email: "form@example.test", name: "", note: "" }, { ip: "198.51.100.12" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html/);
    const html = await response.text();
    assert.match(html, /your request has been received/);
    assert.match(html, /<form[^>]*action="\/waitlist"/);
    assert.deepEqual(await waitlistRow("form@example.test"), {
      email: "form@example.test", name: "", note: "", status: "pending", decided_at: null,
    });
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
  });

  await t.test("a filled honeypot stores nothing but returns the uniform success", async () => {
    const response = await postJson("/waitlist", { email: "bot@example.test", website: "http://spam.example" }, { ip: "198.51.100.15" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), uniformBody);
    assert.equal(await waitlistCount("bot@example.test"), 0);
  });

  await t.test("re-submitting updates name/note, keeps the decision, and stays uniform", async () => {
    await DB.prepare("UPDATE waitlist SET status = 'approved', decided_at = ? WHERE email = ?")
      .bind("2026-01-01T00:00:00.000Z", "first@example.test").run();
    const response = await postJson("/waitlist", { email: "first@example.test", name: "Renamed", note: "Updated note" }, { ip: "198.51.100.16" });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), uniformBody, "an already-approved email gets the identical response");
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

  await t.test("only an approved waitlist email becomes eligible for a sign-in code", async () => {
    // first@example.test was approved in the dedupe subtest; form@example.test is still pending.
    const pending = await postJson("/auth/login/code", { email: "form@example.test" }, { ip: "198.51.100.18" });
    assert.equal(pending.status, 200, "ineligible emails still get the uniform code response");
    assert.equal(sent.length, 0, "no code email is sent for a pending waitlist email");
    assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM login_codes WHERE email = ?").bind("form@example.test").first()).n, 0);

    const approved = await postJson("/auth/login/code", { email: "first@example.test" }, { ip: "198.51.100.19" });
    assert.equal(approved.status, 200);
    assert.equal(sent.length, 1, "the approved waitlist email receives a sign-in code");
    assert.equal(sent[0].to, "first@example.test");
    assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM login_codes WHERE email = ?").bind("first@example.test").first()).n, 1);
  });
});
