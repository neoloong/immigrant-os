import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { createHmac } from "node:crypto";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";

const ctx = { waitUntil() {}, passThroughOnException() {} };
const secret = "round1-test-only-".repeat(4);
async function fixture(origin = "https://round1.test") {
  const DB = sqliteD1();
  for (const f of (await readdir(new URL("../drizzle/", import.meta.url))).filter((s) => s.endsWith(".sql")).sort()) DB.exec(await readFile(new URL(`../drizzle/${f}`, import.meta.url), "utf8"));
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("asset passthrough", { status: 404 }) }, AGENT_MCP_ENABLED: "true", ASSISTANT_LLM_ENABLED: "false" };
  const call = (path, options = {}, e = env) => worker.fetch(new Request(`${origin}${path}`, options), e, ctx);
  const web = (path, method = "GET", body, owner = "round1@example.test") => call(path, { method, headers: { "oai-authenticated-user-email": owner, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const ok = async (promise) => { const r = await promise; assert.ok(r.ok, await r.clone().text()); return r.json(); };
  return { DB, env, call, web, ok };
}

test("round1 HTTP boundary preserves routing and authentication", async (t) => {
  const { DB, env, call } = await fixture("https://immigrantos.com"); t.after(() => DB.close());
  const session = { ...env, AUTH_MODE: "session", BRANDED_LOGIN_ENABLED: "true", SESSION_SECRET: secret };
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const body = ["GET", "HEAD"].includes(method) ? undefined : "email=redirect%40example.test";
    const request = new Request("http://immigrantos.com/auth/login?step=verify&next=%2F", { method, body });
    const r = await worker.fetch(request, session, ctx);
    assert.equal(r.status, ["GET", "HEAD"].includes(method) ? 301 : 308, method);
    assert.equal(r.headers.get("location"), "https://immigrantos.com/auth/login?step=verify&next=%2F");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("strict-transport-security"), null);
    assert.equal(await r.text(), "");
    assert.equal(request.bodyUsed, false, "redirect leaves request body unread");
    if (body) assert.equal(await request.text(), body);
  }
  for (const host of ["localhost", "immigrant-os.neoloong.workers.dev", "immigrant-os.neoloong.chatgpt.site"]) {
    const r = await worker.fetch(new Request(`http://${host}/privacy`), session, ctx);
    assert.equal(r.status, 200); assert.equal(r.headers.get("strict-transport-security"), null);
  }
  for (const path of ["/", "/privacy", "/agents", "/llms.txt", "/auth/login", "/robots.txt", "/favicon.ico", "/favicon.svg"]) {
    const r = await call(path, {}, session); assert.equal(r.status, 200, path);
    // The canonical host carries the staged strong policy (no includeSubDomains, no preload).
    assert.equal(r.headers.get("strict-transport-security"), "max-age=15768000");
  }
  const robots = await (await call("/robots.txt")).text();
  for (const path of ["/api/", "/auth/", "/mcp"]) assert.ok(robots.includes(`Disallow: ${path}`));
  assert.match(await (await call("/favicon.ico")).text(), /<svg/);
  for (const path of ["/robots.txt", "/favicon.ico", "/favicon.svg"]) {
    const head = await call(path, { method: "HEAD" }, session);
    assert.equal(head.status, 200, path); assert.equal(await head.text(), "");
    assert.match(head.headers.get("content-type"), path === "/robots.txt" ? /text\/plain/ : /image\/svg\+xml/);
    const post = await call(path, { method: "POST" }, session);
    assert.equal(post.status, 405, path); assert.equal(post.headers.get("allow"), "GET, HEAD");
  }
  for (const path of ["/api/profile", "/api/unknown", "/api/documents", "/api/cases", "/api/plan"]) {
    const r = await call(path, { headers: { accept: "text/html" } }, session);
    assert.equal(r.status, 401, path); assert.match(r.headers.get("content-type"), /json/);
  }
  for (const path of ["/mcp/", "/sse", "/sse/", "/mcp/sse"]) for (const method of ["GET", "POST", "PUT", "OPTIONS", "HEAD"]) {
    const r = await call(path, { method }, session); assert.equal(r.status, 404);
    const body = await r.text(); if (method !== "HEAD") { assert.match(body, /https:\/\/immigrantos.com\/mcp/); assert.doesNotMatch(body, /Sign in/); } else assert.equal(body, "");
  }
  const mcp = await call("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_profiles", arguments: {} } }) }, session);
  assert.equal(mcp.status, 401); assert.equal(mcp.headers.get("strict-transport-security"), "max-age=15768000");
  const missing = await call("/nope", { headers: { accept: "text/html" } }, session);
  assert.equal(missing.status, 404); assert.match(missing.headers.get("content-type"), /^text\/html/);
  assert.match(await missing.text(), /Page not found.*href="\/"[^>]*>Return home/s);
  const missingDefault = await call("/nope", {}, session);
  assert.equal(missingDefault.status, 404); assert.match(missingDefault.headers.get("content-type"), /^text\/html/);
  assert.match(await missingDefault.text(), /Page not found.*href="\/"[^>]*>Return home/s);
  const missingHead = await call("/nope", { method: "HEAD" }, session);
  assert.equal(missingHead.status, 404); assert.equal(await missingHead.text(), "");
  const missingJson = await call("/nope", { headers: { accept: "application/json" } }, session);
  assert.equal(missingJson.status, 404); assert.deepEqual(await missingJson.json(), { error: "Not found." });
  const { httpBoundary } = await importTs("lib/http-boundary.ts");
  for (const path of ["/", "/api/actions", "/api/extension", "/auth/google/callback", "/_vinext/image", "/_next/static/a.js", "/assets/a.css", "/manifest.webmanifest", "/file.svg", "/signin-with-chatgpt", "/cdn-cgi/access/logout"]) assert.equal(httpBoundary(new Request(`https://immigrantos.com${path}`)), null, path);
});

test("round1 HTTP boundary leaves noncanonical hosts to existing routing and auth", async (t) => {
  const { httpBoundary } = await importTs("lib/http-boundary.ts");
  const { DB, env } = await fixture(); t.after(() => DB.close());
  const session = { ...env, AUTH_MODE: "session", BRANDED_LOGIN_ENABLED: "true", SESSION_SECRET: secret };
  const hosts = ["localhost:8787", "127.0.0.1:8787", "immigrant-os.neoloong.workers.dev", "immigrant-os.neoloong.chatgpt.site", "round1.test", "app.example.test", "test.local", "immigrantos.com.example.test"];
  const paths = ["/nope", "/images/icon.png", "/hosting/callback", "/mcp/", "/mcp/sse", "/sse", "/sse/", "/robots.txt", "/favicon.ico", "/favicon.svg"];
  for (const host of hosts) for (const scheme of ["http", "https"]) for (const path of paths) {
    const url = `${scheme}://${host}${path}`;
    // Forwarded headers must not turn a different host into the canonical host.
    const headers = { "x-forwarded-host": "immigrantos.com", "x-forwarded-proto": "http" };
    for (const method of ["GET", "HEAD", "POST"]) {
      assert.equal(httpBoundary(new Request(url, { method, headers })), null, `${method} ${url}`);
    }
    const response = await worker.fetch(new Request(url, { headers }), session, ctx);
    assert.equal(response.status, 401, url);
    assert.deepEqual(await response.json(), { error: "Sign in to access your immigration workspace." }, url);
    assert.equal(response.headers.get("location"), null, url);
    assert.equal(response.headers.get("strict-transport-security"), scheme === "https" ? "max-age=86400" : null, url);
  }
});

test("round1 prefill is signed, short-lived, escaped, and never authorizes login", async (t) => {
  const { DB, env, call } = await fixture(); t.after(() => DB.close());
  const session = { ...env, AUTH_MODE: "session", BRANDED_LOGIN_ENABLED: "true", SESSION_SECRET: secret, RESEND_API_KEY: "test-not-used" };
  let ip = 1;
  const post = (path, fields, origin = "https://round1.test") => worker.fetch(new Request(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": `192.0.2.${ip++}` }, body: new URLSearchParams(fields) }), session, ctx);
  const joined = await post("/waitlist", { email: "Prefill@Example.Test" });
  assert.equal(joined.status, 303); assert.doesNotMatch(joined.headers.get("location"), /email|@|%40/i);
  const set = joined.headers.get("set-cookie");
  for (const part of ["Path=/auth/login", "HttpOnly", "SameSite=Lax", "Max-Age=600", "Secure"]) assert.ok(set.includes(part), part);
  const cookie = set.split(";")[0];
  const page = await (await call("/auth/login", { headers: { cookie } }, session)).text();
  assert.match(page, /value="prefill@example.test"/); assert.match(page, /First time here/);
  assert.equal((await call("/auth/login", {}, session)).headers.get("cache-control"), "private, no-store");
  const tampered = cookie.replace("prefill", "changed");
  assert.doesNotMatch(await (await call("/auth/login", { headers: { cookie: tampered } }, session)).text(), /value="(?:prefill|changed)@/);
  const signed = (email, at) => { const data = encodeURIComponent(JSON.stringify({ email, at })); return `immigrant_login_email=${data}.${createHmac("sha256", secret).update(`login-prefill:v1:${data}`).digest("hex")}`; };
  for (const bad of [signed("old@example.test", Date.now() - 601000), signed("future@example.test", Date.now() + 60000), signed('<script>@example.test', Date.now()), "immigrant_login_email=%garbage"]) assert.doesNotMatch(await (await call("/auth/login", { headers: { cookie: bad } }, session)).text(), /value="(?:old|future|<script>)/);
  assert.doesNotMatch(await (await call("/auth/login?email=leak%40example.test", {}, session)).text(), /leak@example/);
  const local = await post("/waitlist", { email: "local@example.test" }, "http://localhost");
  assert.doesNotMatch(local.headers.get("set-cookie"), /Secure/);
  const invalid = await post("/auth/login/code", { email: 'bad"<script>' });
  assert.equal(invalid.status, 400); assert.match(await invalid.text(), /value="bad&quot;&lt;script&gt;"/);
  const unknown = await post("/auth/login/code", { email: "unknown@example.test" });
  assert.equal(unknown.status, 200); assert.match(await unknown.text(), /If your email is authorized/);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM login_codes WHERE email = ?").bind("unknown@example.test").first()).n, 0);
  const retryCookie = unknown.headers.get("set-cookie").split(";")[0];
  assert.match(await (await call("/auth/login", { headers: { cookie: retryCookie } }, session)).text(), /value="unknown@example.test"/);
  assert.match(await (await call("/auth/login?step=verify", { headers: { cookie: retryCookie } }, session)).text(), /value="unknown@example.test"/);
  // Declined and unknown entries remain indistinguishable, including prefill.
  await DB.prepare("UPDATE waitlist SET status = 'declined' WHERE email = ?").bind("prefill@example.test").run();
  const declined = await post("/auth/login/code", { email: "prefill@example.test" });
  assert.equal(declined.status, 200); assert.match(await declined.text(), /If your email is authorized/);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM login_codes").first()).n, 0);
});

test("round1 shared web/MCP receipt saves preserve omitted and blank fields", async (t) => {
  const { DB, web, ok, call } = await fixture(); t.after(() => DB.close());
  const profile = (await ok(web("/api/profile", "PUT", { displayName: "Primary", lifecycleStage: "GREEN_CARD" }))).profile;
  const original = (await ok(web("/api/cases", "POST", { receiptNumber: "IOE1112223334", formType: "I-485", category: "GREEN_CARD", nickname: "Original", filedDate: "2026-01-15" }))).case;
  const token = await ok(web("/api/agent-tokens", "POST", { label: "Local regression", scopes: "write" }));
  const rpc = async (args) => {
    const r = await ok(call("/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token.token}`, accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_case", arguments: args } }) }));
    assert.equal(r.result.isError, false);
  };
  await rpc({ receiptNumber: original.receiptNumber, nickname: "Changed" });
  await ok(web("/api/cases", "POST", { receiptNumber: original.receiptNumber, formType: "", nickname: null, category: null, filedDate: "" }));
  let saved = (await ok(web("/api/cases"))).cases[0];
  for (const key of ["id", "formType", "category", "filedDate"]) assert.equal(saved[key], original[key], key);
  assert.equal(saved.nickname, "Changed");
  await ok(web("/api/cases", "POST", { receiptNumber: original.receiptNumber, formType: "I-765" }));
  saved = (await ok(web("/api/cases"))).cases[0]; assert.equal(saved.category, "GREEN_CARD", "form inference never overwrites a saved category");
  await rpc({ receiptNumber: original.receiptNumber, category: "OPT", filedDate: "2026-02-01" });
  saved = (await ok(web("/api/cases"))).cases[0]; assert.equal(saved.category, "OPT"); assert.equal(saved.filedDate, "2026-02-01");
  await Promise.all([ok(web("/api/cases", "POST", { receiptNumber: original.receiptNumber, nickname: "Concurrent" })), ok(web("/api/cases", "POST", { receiptNumber: original.receiptNumber, filedDate: "2026-03-01" }))]);
  saved = (await ok(web("/api/cases"))).cases[0]; assert.equal(saved.nickname, "Concurrent"); assert.equal(saved.filedDate, "2026-03-01");
  await Promise.all([ok(web("/api/cases", "POST", { receiptNumber: "IOE9992223334", nickname: "One" })), ok(web("/api/cases", "POST", { receiptNumber: "IOE9992223334", formType: "I-129" }))]);
  const concurrent = (await ok(web("/api/cases"))).cases.find((c) => c.receiptNumber === "IOE9992223334");
  assert.equal(concurrent.nickname, "One"); assert.equal(concurrent.formType, "I-129");
  assert.equal((await ok(web(`/api/cases?history=${concurrent.id}`))).events.length, 1);
  for (let i = 0; i < 2; i++) await ok(web("/api/cases", "PATCH", { id: original.id, statusText: "Case Was Received" }));
  let events = (await ok(web(`/api/cases?history=${original.id}`))).events;
  assert.equal(events.length, 2); assert.equal(events[0].statusText, "Case Was Received");
  await ok(web("/api/cases", "PATCH", { id: original.id, statusText: "Actively Reviewed" }));
  await ok(web("/api/cases", "PATCH", { id: original.id, statusText: "Case Was Received" }));
  events = (await ok(web(`/api/cases?history=${original.id}`))).events; assert.equal(events.length, 4, "nonconsecutive repeats are real history");
  const other = (await ok(web("/api/profile", "POST", { displayName: "Other", lifecycleStage: "F1" }))).profile;
  await ok(web("/api/cases", "POST", { profileId: other.id, receiptNumber: original.receiptNumber, nickname: "Other profile" }));
  assert.equal((await ok(web(`/api/cases?profileId=${profile.id}`))).cases.find((c) => c.id === original.id).nickname, "Concurrent");
  assert.equal((await ok(web("/api/cases", "GET", undefined, "stranger@example.test"))).cases.length, 0);
});

test("round1 honest copy and connector recovery instructions", async () => {
  const { agentGuide, agentDiscovery, buildConnectPrompt } = await importTs("lib/agent-onboarding.ts");
  const guide = agentGuide("https://immigrantos.com", true);
  for (const text of ["API key", "Authorization: Bearer", "no API key option", "Request headers", "remove it and add it again", "cannot be connected by pasting"]) assert.ok(guide.includes(text), text);
  const prompt = buildConnectPrompt("https://immigrantos.com", "synthetic-test-placeholder", "read", "2027-01-01");
  for (const text of ["restart", "new session", "401", "no trailing slash", "not /sse", "copied whole", "expired", "revoked"]) assert.ok(prompt.includes(text), text);
  assert.ok(prompt.includes("endpoint is exactly https://immigrantos.com/mcp (no trailing slash, not /sse)"));
  const previewPrompt = buildConnectPrompt("https://staging.example.test", "synthetic-test-placeholder", "read", "2027-01-01");
  assert.ok(previewPrompt.includes("endpoint is exactly https://staging.example.test/mcp (no trailing slash, not /sse)"));
  assert.doesNotMatch(previewPrompt, /https:\/\/immigrantos\.com\/mcp/);
  assert.match(agentDiscovery("https://immigrantos.com", true), /Settings page under Connect your own AI assistant/);
  const { landingPage, privacyPage, brandedLoginPage } = await importTs("lib/public-pages.ts");
  for (const page of [landingPage(), privacyPage(), brandedLoginPage(), guide]) assert.doesNotMatch(page, /Request access|Join the waitlist|Private beta|third-party analytics on the app|sources for each task|Each task links/);
  assert.doesNotMatch(landingPage().match(/<h1>.*?<\/h1>/)[0], /deadline/);
  const privacy = privacyPage();
  assert.match(privacy, /We do not add advertising trackers or analytics ourselves/);
  assert.match(privacy, /Cloudflare.*adds its Web Analytics code/);
  assert.match(privacy, /public pages.*block that code from running/);
  assert.match(privacy, /not yet checked whether it runs.*after signing in/);
  assert.match(privacy, /cannot promise that those visits are not measured/);
  assert.match(privacy, /sign-in cookie keeps you signed in/);
  assert.match(privacy, /separate cookie remembers your sign-in email for up to ten minutes/);
  assert.match(privacy, /code running on the page cannot read that cookie/);
  assert.doesNotMatch(privacy, /beacon|Content Security Policy|HttpOnly/);
  const ui = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(ui, /get reminders|Actions and reminders|tracked with USCIS|Date of birth: Not recorded|When does my status expire/);
});
