import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { accessFixture } from "./helpers/access.mjs";

// Public routing in production (session) mode: the landing page at `/` for
// visitors without a valid session, public `/agents` and `/privacy`, and
// unchanged behavior for signed-in users and every data route.
const context = { waitUntil() {}, passThroughOnException() {} };
const secret = "public-pages-secret-".repeat(4);

test("public landing, privacy and agent guide; app and data stay behind the session", async (t) => {
  const access = accessFixture(t);
  const errors = t.mock.method(console, "error", () => {});
  const DB = sqliteD1();
  for (const name of ["0000_new_maria_hill", "0001_round_ted_forrester", "0002_agent_tokens", "0003_family_profiles", "0004_extension_requested_until", "0010_profile_relationship"]) DB.exec(await readFile(new URL(`../drizzle/${name}.sql`, import.meta.url), "utf8"));
  const env = {
    ...access.env, AUTH_MODE: "session", SESSION_SECRET: secret, AGENT_MCP_ENABLED: "true", DB, BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path, headers = {}, method = "GET", body) => worker.fetch(new Request(`https://app.example.test${path}`, { method, headers, body }), env, context);
  const jwt = (email = "owner@example.test", claims = {}) => ({ "Cf-Access-Jwt-Assertion": access.jwt({ email, ...claims }) });
  const isLanding = (html) => /Join open beta/.test(html) && /action="\/waitlist#access"/.test(html);
  // Landing markers that are present on every landing page, including the
  // success page (which replaces the form, so the form action is not one).
  const landingMarkers = [
    /<p class="eyebrow">Open beta<\/p>/,
    /<h1>Your family's immigration dates, receipts and documents, in one place\.<\/h1>/,
    /<h2 id="limits">What it is not<\/h2>/,
    /<h2 id="access">Join open beta<\/h2>/,
  ];
  const checkPublicHeaders = (response) => {
    assert.match(response.headers.get("content-type"), /^text\/html/);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const csp = response.headers.get("content-security-policy");
    assert.match(csp, /(?:^|;\s*)default-src 'none'(?:;|$)/);
    assert.match(csp, /(?:^|;\s*)img-src 'self'(?:;|$)/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("set-cookie"), null);
  };

  // Seed a signed-in user with saved data, so leaks would be detectable.
  const bootstrap = await call("/auth/access", jwt());
  assert.equal(bootstrap.status, 303);
  const cookie = bootstrap.headers.get("set-cookie").split(";")[0];
  const signedIn = { ...jwt(), cookie };
  const saved = await call("/api/profile", { ...signedIn, "content-type": "application/json" }, "PUT", JSON.stringify({ displayName: "SecretNickname", lifecycleStage: "H1B", statusSubtype: "H1B", i94ExpirationDate: "2027-03-31" }));
  assert.equal(saved.status, 200);

  await t.test("unauthenticated / serves the static landing page", async () => {
    const logged = errors.mock.callCount();
    for (const headers of [{}, { cookie }, jwt("owner@example.test", { exp: 0 }), { "Cf-Access-Jwt-Assertion": "garbage", cookie }, { "oai-authenticated-user-email": "owner@example.test" }]) {
      const response = await call("/", headers);
      assert.equal(response.status, 200);
      checkPublicHeaders(response);
      const html = await response.text();
      assert.ok(isLanding(html));
      for (const marker of landingMarkers) assert.match(html, marker);
      // Access requests go through the waitlist form, never an email link.
      assert.doesNotMatch(html, /Immigrant%20OS%20access%20request/);
      assert.match(html, /<form[^>]*method="post"[^>]*action="\/waitlist#access"/);
      assert.match(html, /name="email"[^>]*required/);
      assert.match(html, /name="name"/);
      assert.match(html, /name="note"/);
      assert.match(html, /href="\/auth\/login"[^>]*>Sign in/);
      // Mobile tap targets: footer/secondary link rows get >=44px targets
      // in the <=600px media query (E2E 2026-11-28 measured 18-24px).
      assert.match(html, /footer nav a\{[^}]*min-height:44px/);
      assert.match(html, /class="access-links"/);
      for (const phrase of [/Open beta/, /Not a law firm/, /No legal advice/, /does not determine your legal filing deadline or eligibility/, /not affiliated with USCIS/]) assert.match(html, phrase);
      assert.doesNotMatch(html, /invite-only|invitation/i);
      const badge = '<span class="brand-mark" aria-hidden="true"><img src="/favicon.svg" alt=""></span>';
      assert.ok(html.includes(badge + "Immigrant OS"));
      // Also set aside the two head additions tests/landing-metadata.test.mjs
      // locks exactly: the inert JSON-LD block and the og-image meta URLs.
      const rest = html.replace(badge, "")
        .replace(/<script type="application\/ld\+json">[^<]*<\/script>/, "")
        .replace(/<meta (?:property="og:image"|name="twitter:image") content="https:\/\/immigrantos\.com\/og-image\.png">/g, "");
      assert.doesNotMatch(rest, /SecretNickname|owner@example\.test|2027-03-31|<script|_vinext|<img|https?:\/\//i);
    }
    assert.equal(errors.mock.callCount(), logged, "anonymous landing views are not logged as Access rejections");
    const head = await call("/", {}, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  });

  await t.test("POST /waitlist from the landing form stores an approved entry (instant access)", async () => {
    const response = await call("/waitlist", {
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://app.example.test",
      "cf-connecting-ip": "198.51.100.77",
    }, "POST", new URLSearchParams({ email: "Waitlist-Visitor@Example.Test", name: "Visitor", note: "B2 parents" }).toString());
    assert.equal(response.status, 303, "form posts redirect (POST/Redirect/GET), never raw JSON");
    assert.equal(response.headers.get("location"), "/?wl=1#access");
    const landed = await call("/?wl=1");
    assert.equal(landed.status, 200);
    checkPublicHeaders(landed);
    const html = await landed.text();
    assert.match(html, /Join open beta/, "the redirect target is the anonymous landing page");
    for (const marker of landingMarkers) assert.match(html, marker, "the success page still is the landing page");
    assert.match(html, /<div class="notice" role="status">Thanks\. Continue to sign in with the email address you submitted\./);
    assert.match(html, /<a class="notice-signin" href="\/auth\/login">Sign in<\/a><\/div>/);
    assert.doesNotMatch(html, /<form[^>]*action="\/waitlist#access"/, "success page does not render an active blank repeat-submission form");
    assert.match(html, /href="\/#access">Register a different email<\/a>/);
    assert.doesNotMatch(await (await call("/")).text(), /access is open for the email address/, "no banner without the marker");
    const row = await DB.prepare("SELECT email, name, note, status, decided_at FROM waitlist WHERE email = ?").bind("waitlist-visitor@example.test").first();
    const { decided_at, ...rest } = { ...row };
    assert.deepEqual(rest, { email: "waitlist-visitor@example.test", name: "Visitor", note: "B2 parents", status: "approved" });
    assert.ok(decided_at, "decided_at is set at insert");
    assert.equal((await call("/waitlist", {}, "GET")).status, 405);
  });

  await t.test("non-GET requests to / without a session are still rejected", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await call("/", {}, method)).status, 401);
  });

  await t.test("authenticated / keeps the existing app behavior", async () => {
    const fresh = await call("/", jwt("new@example.test"));
    assert.equal(fresh.status, 303);
    assert.equal(fresh.headers.get("location"), "/auth/access");
    const app = await call("/", signedIn);
    assert.equal(app.status, 200);
    const html = await app.text();
    assert.ok(!isLanding(html), "signed-in users get the app, not the landing page");
    for (const marker of landingMarkers) assert.doesNotMatch(html, marker, "the signed-in app is not the landing page");
    assert.match(html, /codex-preview/);
  });

  await t.test("/agents is public and identical for signed-in users", async () => {
    const anonymous = await call("/agents");
    assert.equal(anonymous.status, 200);
    const agentsCsp = anonymous.headers.get("content-security-policy");
    assert.match(agentsCsp, /(?:^|;\s*)default-src 'none'(?:;|$)/);
    assert.match(agentsCsp, /(?:^|;\s*)img-src 'self'(?:;|$)/);
    const anonymousHtml = await anonymous.text();
    assert.match(anonymousHtml, /Use with your AI agent/);
    assert.match(anonymousHtml, /https:\/\/app\.example\.test\/mcp/);
    assert.doesNotMatch(anonymousHtml, /SecretNickname|owner@example\.test|ios_[a-f0-9]{64}/);
    // The public tool lists must match the live MCP tools/list (12 tools:
    // 7 read + 5 write; update_case_status and delete_case arrived with
    // slice 1 of the first-principles redesign, 2026-11-29).
    const toolNames = ["list_profiles", "get_profile", "get_action_plan", "get_calendar_export", "get_extension_helper", "list_documents", "list_cases", "update_profile_dates", "set_action_completed", "add_case", "update_case_status", "delete_case"];
    for (const name of toolNames) assert.ok(anonymousHtml.includes(name), `/agents missing ${name}`);
    for (const phrase of [/Open beta/, /Not a law firm/, /not affiliated with USCIS/, /href="\/auth\/login\?next=connect"/, /href="\/auth\/login\?next=connect">Sign in and open Connect in Settings<\/a>/, /href="\/privacy"/, /href="\/#access"/]) assert.match(anonymousHtml, phrase);
    assert.doesNotMatch(anonymousHtml, /invite-only|invitation/i);
    // The access-request mailto was retired 2026-11-28: Request access
    // goes to the waitlist form on the landing page, like every other page.
    assert.doesNotMatch(anonymousHtml, /Immigrant%20OS%20access%20request/);
    assert.match(anonymousHtml, /min-height:44px/);
    assert.match(anonymousHtml, /class="agent-links"/);
    const llms = await (await call("/llms.txt")).text();
    for (const name of toolNames) assert.ok(llms.includes(name), `/llms.txt missing ${name}`);
    // Token copy must not contradict the one-paste connect flow (daily
    // journey W4, 2026-11-30): the blanket bans retired with slice 2 must
    // stay retired, and Manage access must name the case write powers.
    assert.doesNotMatch(llms, /Never put tokens in URLs or prompts/);
    assert.doesNotMatch(anonymousHtml, /Do not expose my token or paste it into a conversation/);
    assert.doesNotMatch(anonymousHtml, /Never commit it or paste it into chat/);
    assert.match(anonymousHtml, /update a case\u2019s recorded status, and delete a case/);
    assert.equal(await (await call("/agents", signedIn)).text(), anonymousHtml);
  });

  await t.test("/privacy is public and factual", async () => {
    for (const headers of [{}, signedIn]) {
      const response = await call("/privacy", headers);
      assert.equal(response.status, 200);
      checkPublicHeaders(response);
      const html = await response.text();
      for (const phrase of [/Privacy note/, /never sold/, /do not add advertising trackers/, /Cloudflare/, /not legal advice|does not give legal advice/, /mailto:neoloong@gmail\.com/]) assert.match(html, phrase);
      assert.doesNotMatch(html, /SecretNickname|owner@example\.test|<script/);
      // The privacy meta description must not promise unconditional "deadlines".
      assert.doesNotMatch(html, /dates, deadlines and documents/);
      // Waitlist paragraph uses the instant-access wording (2026-11-29 spec).
      assert.match(html, /you get access right away, and we store the email address, name and note you submit so we can open and manage your access\./);
      assert.match(html, /A signup record is not an account and holds none of your immigration data\./);
      assert.doesNotMatch(html, /manage invitations/);
      assert.doesNotMatch(html, /invite-only|invitation/i);
    }
    assert.equal((await call("/privacy", {}, "POST")).status, 405);
  });

  await t.test("data routes still refuse requests without a valid session", async () => {
    for (const path of ["/api/profile", "/api/plan", "/api/documents", "/api/cases", "/api/agent-tokens", "/api/profile?profile=x"]) {
      for (const headers of [{}, { cookie }, { accept: "text/html" }, { "oai-authenticated-user-email": "owner@example.test" }]) {
        const response = await call(path, headers);
        assert.equal(response.status, 401, `${path} ${JSON.stringify(headers)}`);
        assert.doesNotMatch(await response.text(), /SecretNickname|2027-03-31/);
      }
    }
    const mcpCall = await call("/mcp", { "content-type": "application/json", accept: "application/json, text/event-stream" }, "POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_profile", arguments: {} } }));
    assert.equal(mcpCall.status, 401);
    assert.doesNotMatch(await mcpCall.text(), /SecretNickname|2027-03-31/);
    const mcpList = await call("/mcp", { "content-type": "application/json", accept: "application/json, text/event-stream" }, "POST", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    assert.equal(mcpList.status, 200);
    assert.doesNotMatch(await mcpList.text(), /SecretNickname|2027-03-31/);
    // The signed-in user still reaches their data.
    assert.equal((await (await call("/api/profile", signedIn)).json()).profile.displayName, "SecretNickname");
  });

  await t.test("Sign in uses the existing login flow", async () => {
    const response = await call("/auth/login");
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/auth/access");
  });
});

test("signed-out /agents and /delete-account app links go through strict sign-in next tokens", async () => {
  const DB = sqliteD1();
  const env = { AUTH_MODE: "session", SESSION_SECRET: secret, BRANDED_LOGIN_ENABLED: "true", AGENT_MCP_ENABLED: "true", DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) } };
  const page = async (path) => {
    const response = await worker.fetch(new Request(`https://app.example.test${path}`), env, context);
    assert.equal(response.status, 200);
    return response.text();
  };
  const agents = await page("/agents");
  assert.match(agents, /<p>Ready to connect\? <a class="standalone-link" href="\/auth\/login\?next=connect">Sign in and open Connect in Settings<\/a>\.<\/p>/);
  assert.doesNotMatch(agents, /href="\/#connect"/);
  const deletion = await page("/delete-account");
  assert.match(deletion, /<p>Ready now\? <a href="\/auth\/login\?next=settings">Sign in and open Settings<\/a>\.<\/p>/);
  assert.doesNotMatch(deletion, /href="\/#\/settings"/);
});

test("public page CSPs allow same-origin brand images while keeping default-src 'none'", async () => {
  const DB = sqliteD1();
  const env = { AUTH_MODE: "session", SESSION_SECRET: secret, BRANDED_LOGIN_ENABLED: "true", AGENT_MCP_ENABLED: "true", DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) } };
  const routes = [
    ["https://app.example.test/", 200],
    ["https://app.example.test/privacy", 200],
    ["https://app.example.test/support", 200],
    ["https://app.example.test/delete-account", 200],
    ["https://app.example.test/auth/login", 200],
    ["https://app.example.test/agents", 200],
    ["https://immigrantos.com/no-such-page", 404],
  ];
  for (const [url, expectedStatus] of routes) {
    const response = await worker.fetch(new Request(url, { headers: { accept: "text/html" } }), env, context);
    assert.equal(response.status, expectedStatus, url);
    const csp = response.headers.get("content-security-policy");
    const path = new URL(url).pathname;
    assert.equal(csp, path === "/" || path === "/auth/login"
      ? "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; script-src https://static.cloudflareinsights.com; connect-src 'self'"
      : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src https://static.cloudflareinsights.com; connect-src 'self'", url);
  }
});
