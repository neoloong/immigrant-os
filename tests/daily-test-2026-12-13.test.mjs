import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";

const { landingPage, landingPageForRequest, privacyPage, brandedLoginPage } = await importTs("lib/public-pages.ts");
const { agentGuide } = await importTs("lib/agent-onboarding.ts");
const { buildPlan, segmentPlan } = await importTs("lib/rules.ts");
const { buildExtensionHelper, extensionCalendarEvents, TIMING_NOTE } = await importTs("lib/extension.ts");
const { calendarFile } = await importTs("lib/calendar.ts");
const { normalizeProfile } = await importTs("lib/profile.ts");
const { buildAssistantSnapshot } = await importTs("lib/assistant-context.ts");
const { deterministicAnswer } = await importTs("lib/assistant-deterministic.ts");

const ctx = { waitUntil() {}, passThroughOnException() {} };
const secret = "daily-test-1213-secret-".repeat(3);

async function workerFixture(origin = "https://immigrantos.com") {
  const DB = sqliteD1();
  const migrations = (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();
  for (const file of migrations) DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  const env = {
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
    AGENT_MCP_ENABLED: "true",
    ASSISTANT_LLM_ENABLED: "false",
  };
  const sessionEnv = { ...env, AUTH_MODE: "session", BRANDED_LOGIN_ENABLED: "true", SESSION_SECRET: secret };
  const call = (path, init = {}, e = env) => worker.fetch(new Request(`${origin}${path}`, init), e, ctx);
  return { DB, env, sessionEnv, call };
}

test("1. requested-until stays explicitly unentered/null when absent or stale (no +6mo default)", async (t) => {
  for (const saved of [null, undefined, "", "2027-01-06", "2026-12-01"]) {
    const helper = buildExtensionHelper(
      { lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-01-06", extensionRequestedUntil: saved },
      [],
      "2026-12-13",
    );
    assert.equal(helper.available, true);
    assert.equal(helper.timeline.requestedUntilDate, "");
    assert.ok(helper.timeline.dates.every((d) => d.id !== "requested-until"));
    assert.equal(helper.checklist.find((i) => i.itemId === "form-requested-until").title, "Requested-until date: not entered");
    assert.doesNotMatch(JSON.stringify(helper), /2027-07-06/, "never invents a +6-month requested-until date");
  }

  const { DB, call } = await workerFixture("https://test.local");
  t.after(() => DB.close());
  const owner = "synth-req@example.test";
  const web = async (path, method = "GET", body) => {
    const r = await call(path, {
      method,
      headers: { "oai-authenticated-user-email": owner, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  const visitor = (await web("/api/profile", "PUT", {
    displayName: "Synth Visitor",
    lifecycleStage: "VISITOR",
    statusSubtype: "B2",
    i94ExpirationDate: "2027-05-10",
  })).profile;
  const { token } = await web("/api/agent-tokens", "POST", { label: "Synth read", scopes: "read" });
  const mcpExt = async () => {
    const r = await call("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_extension_helper", arguments: {} } }),
    });
    const body = await r.json();
    assert.equal(body.result.isError, false);
    return body.result.structuredContent;
  };

  // Unset requested-until over MCP
  const unset = await mcpExt();
  assert.equal(unset.available, true);
  assert.equal(unset.requestedUntilDate, null);
  assert.ok(unset.dates.every((d) => d.id !== "requested-until"));
  assert.equal(unset.checklist.find((i) => i.id.endsWith(":form-requested-until")).title, "Requested-until date: not entered");

  // Stale requested-until after I-94 moves forward
  await web(`/api/extension?profileId=${visitor.id}`, "PUT", { requestedUntil: "2027-08-01" });
  await web("/api/profile", "PUT", {
    displayName: "Synth Visitor",
    lifecycleStage: "VISITOR",
    statusSubtype: "B2",
    i94ExpirationDate: "2027-09-01",
  });
  const stale = await mcpExt();
  assert.equal(stale.requestedUntilDate, null);
  assert.ok(stale.dates.every((d) => d.id !== "requested-until"));
  assert.equal(stale.checklist.find((i) => i.id.endsWith(":form-requested-until")).title, "Requested-until date: not entered");
});

test("2a. privacy page keeps all disclosures in plain language and separates help/correction mailto from deletion subject", () => {
  const html = privacyPage();
  const required = [
    /not end-to-end encrypted/,
    /operator and hosting provider may access/,
    /other users cannot see/,
    /not yet checked whether it runs on pages you use after signing in/,
    /cannot promise that those visits are not measured/,
    /statement drafter is now unavailable/,
    /local storage/,
    /immigrant-os:i539-statement:/,
    /Clear data or Delete site data/,
    /privacy\/site-data settings/,
    /does not erase backups/,
    /no push server is used/,
    /saved reminder list/,
    /one-way fingerprint/,
    /read\/write permissions/,
    /account and sign-in session records/,
    /temporary verification records/,
    /admission class/,
    /status source/,
    /status history with timestamps/,
    /sign-in cookie keeps you signed in/,
    /Do Not Track/,
  ];
  for (const pattern of required) assert.match(html, pattern);
  assert.doesNotMatch(html, /beacon|Content Security Policy|HttpOnly/);

  // Help/correction mailto must NOT reuse data-deletion subject
  const helpLine = html.match(/For help or correction requests, email <a href="([^"]+)"/);
  assert.ok(helpLine, "help/correction mailto link exists");
  assert.doesNotMatch(helpLine[1], /data(%20|\s)deletion/i);
  assert.match(helpLine[1], /correction/i);

  // Registration-only deletion request keeps the deletion subject
  const regDelLine = html.match(/request deletion at <a href="([^"]+)"/);
  assert.ok(regDelLine, "registration deletion mailto link exists");
  assert.match(regDelLine[1], /data%20deletion%20request/i);
});

test("2b-2d. landing privacy clarity, Open beta outside What it is not, and /agents tracks-does-not-judge boundary", () => {
  const landing = landingPage();
  assert.doesNotMatch(landing, /in one private place|available only to your account/i);
  assert.match(landing, /Other users cannot see your account/);
  assert.match(landing, /not end-to-end encrypted/);
  assert.match(landing, /operator or hosting provider/);

  const landingLimits = landing.match(/<h2 id="limits">What it is not<\/h2>([\s\S]*?)<\/ul>/)?.[1] ?? "";
  assert.ok(landingLimits.length > 0);
  assert.doesNotMatch(landingLimits, /Open beta/i, "Open beta must not be listed under What it is not on landing");
  assert.match(landing, /<p class="eyebrow">Open beta<\/p>/, "Open beta stays clear in hero");

  const agents = agentGuide("https://immigrantos.com", true);
  const agentsLimits = agents.match(/<h2>What it is not<\/h2>([\s\S]*?)<\/ul>/)?.[1] ?? "";
  assert.ok(agentsLimits.length > 0);
  assert.doesNotMatch(agentsLimits, /Open beta/i, "Open beta must not be listed under What it is not on /agents");
  assert.match(agentsLimits, /It tracks, it does not judge/);
  assert.match(agentsLimits, /does not determine your legal filing deadline or eligibility/);
  assert.match(agents, /<strong>Open beta:<\/strong>/, "Open beta remains clearly visible on /agents");

  const login = brandedLoginPage({ googleLogin: true });
  const loginBoundaries = login.match(/<div class="boundaries">([\s\S]*?)<\/div>/)?.[1] ?? "";
  assert.ok(loginBoundaries.length > 0);
  assert.doesNotMatch(loginBoundaries, /Open beta/i, "Open beta is separated from legal disclaimer list on /auth/login");
  assert.match(login, /<strong>Open beta\.<\/strong>/, "Open beta stays clearly visible in /auth/login card");
});

test("2g. W3 success (/?wl=1#access) replaces blank repeat form with bilingual confirmation and Sign in next step", () => {
  const normal = landingPageForRequest(new Request("https://immigrantos.com/"));
  assert.match(normal, /<form class="waitlist-card" method="post" action="\/waitlist#access">/);

  const thanks = landingPageForRequest(new Request("https://immigrantos.com/?wl=1"));
  assert.doesNotMatch(thanks, /<form[^>]*action="\/waitlist#access"/);
  assert.doesNotMatch(thanks, /name="email"/);
  assert.match(thanks, /role="status"/);
  assert.match(thanks, /Thanks\. Continue to sign in with the email address you submitted\./);
  assert.match(thanks, /New open-beta sign-ups open right away/);
  assert.match(thanks, /<span lang="zh">已提交。公开测试新注册提交即开通/);
  assert.match(thanks, /<a class="notice-signin" href="\/auth\/login">Sign in<\/a>/);
  assert.match(thanks, /<a href="\/#access">Register a different email<\/a>/);
  assert.doesNotMatch(thanks, /pending|approved|duplicate|declined/i);
});

test("2e & 2h. unknown human paths return HTML 404 with link home while API/MCP preserve JSON errors; HSTS unchanged", async (t) => {
  const { DB, sessionEnv, call } = await workerFixture("https://immigrantos.com");
  t.after(() => DB.close());

  for (const path of ["/does-not-exist", "/pricing", "/privacy/extra"]) {
    for (const headers of [{ accept: "text/html,application/xhtml+xml" }, { accept: "*/*" }, {}]) {
      const r = await call(path, { headers }, sessionEnv);
      assert.equal(r.status, 404, `${path} ${JSON.stringify(headers)}`);
      assert.match(r.headers.get("content-type"), /^text\/html; charset=utf-8/i);
      const html = await r.text();
      assert.match(html, /<h1>Page not found<\/h1>/);
      assert.match(html, /<a[^>]*href="\/"[^>]*>Return home<\/a>/);
      // Canonical host: staged strong policy, no includeSubDomains and no preload.
      assert.equal(r.headers.get("strict-transport-security"), "max-age=15768000");
    }
    const head = await call(path, { method: "HEAD" }, sessionEnv);
    assert.equal(head.status, 404);
    assert.match(head.headers.get("content-type"), /^text\/html; charset=utf-8/i);
    assert.equal(await head.text(), "");
  }

  // Explicit JSON clients and non-GET/HEAD unknown paths still get JSON 404
  const jsonUnknown = await call("/does-not-exist", { headers: { accept: "application/json" } }, sessionEnv);
  assert.equal(jsonUnknown.status, 404);
  assert.match(jsonUnknown.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await jsonUnknown.json(), { error: "Not found." });

  const postUnknown = await call("/does-not-exist", { method: "POST" }, sessionEnv);
  assert.equal(postUnknown.status, 404);
  assert.match(postUnknown.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await postUnknown.json(), { error: "Not found." });

  // Machine routes preserve JSON errors even when Accept: text/html is sent
  for (const path of ["/api/profile", "/api/unknown", "/api/cases"]) {
    const r = await call(path, { headers: { accept: "text/html" } }, sessionEnv);
    assert.equal(r.status, 401, path);
    assert.match(r.headers.get("content-type"), /^application\/json/);
    assert.deepEqual(await r.json(), { error: "Sign in to access your immigration workspace." });
  }
  for (const path of ["/mcp/", "/sse", "/sse/stream"]) {
    const r = await call(path, { headers: { accept: "text/html" } }, sessionEnv);
    assert.equal(r.status, 404, path);
    assert.match(r.headers.get("content-type"), /^application\/json/);
    assert.match((await r.json()).error, /https:\/\/immigrantos\.com\/mcp/);
  }
  // /mcp protocol discovery & security boundary (aligned with main 7eee977):
  // wrong Accept returns 406 JSON; unauthenticated tools/list with proper Accept
  // exposes only static tool schemas (no user data); tools/call without a token
  // and any present invalid Authorization header still fail closed with 401 JSON.
  const mcpWrongAccept = await call("/mcp", {
    method: "POST",
    headers: { accept: "text/html", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }, sessionEnv);
  assert.equal(mcpWrongAccept.status, 406);
  assert.match(mcpWrongAccept.headers.get("content-type"), /^application\/json/);

  const mcpDiscovery = await call("/mcp", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }, sessionEnv);
  assert.equal(mcpDiscovery.status, 200);
  assert.match(mcpDiscovery.headers.get("content-type"), /^application\/json/);
  const discoveryJson = await mcpDiscovery.json();
  assert.equal(discoveryJson.result.tools.length, 12);

  const mcpUnauthCall = await call("/mcp", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_profiles", arguments: {} } }),
  }, sessionEnv);
  assert.equal(mcpUnauthCall.status, 401);
  assert.match(mcpUnauthCall.headers.get("content-type"), /^application\/json/);
  assert.match(mcpUnauthCall.headers.get("www-authenticate") ?? "", /^Bearer/);

  const mcpBadAuth = await call("/mcp", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: "Bearer bad" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
  }, sessionEnv);
  assert.equal(mcpBadAuth.status, 401);
  assert.match(mcpBadAuth.headers.get("content-type"), /^application\/json/);
});

test("3a & 3b. deadline timing note keeps caution without claiming a determined deadline; visitor-i94-end opensAt < dueDate", () => {
  assert.match(TIMING_NOTE, /Do not assume weekends or holidays extend any filing cutoff or authorized stay/);
  assert.match(TIMING_NOTE, /does not determine your legal deadline/);
  assert.doesNotMatch(TIMING_NOTE, /extend your applicable deadline/);

  // Legacy internal id "deadline" and calendar UID preserved for compatibility
  const profile = normalizeProfile({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-09-01" });
  const helper = buildExtensionHelper(profile, [], "2027-05-01");
  assert.ok(helper.timeline.dates.some((d) => d.id === "deadline" && d.date === "2027-09-01"));
  assert.ok(extensionCalendarEvents(profile).some((e) => e.id === "i539-deadline:2027-09-01"));

  // visitor-i94-end opensAt is strictly earlier than dueDate (6-month app planning cue)
  const plan = buildPlan(profile);
  const i94 = plan.items.find((i) => i.id === "visitor-i94-end:2027-09-01");
  assert.ok(i94);
  assert.equal(i94.dueDate, "2027-09-01");
  assert.equal(i94.opensAt, "2027-03-01");
  assert.ok(i94.opensAt < i94.dueDate);
  assert.ok(i94.basis.some((b) => /App planning preference.*not a legal filing window/i.test(b)));

  // Segment behavior: 4 months out -> coming; 60 days out -> attention; 8 months out -> later
  assert.ok(segmentPlan(plan.items, "2027-05-01").coming.includes(i94));
  assert.ok(segmentPlan(plan.items, "2027-07-03").attention.includes(i94));
  assert.ok(segmentPlan(plan.items, "2027-01-01").later.includes(i94));
});

test("3c. existing green-card profiles suppress gc-visa-bulletin while green-card applicants keep it", () => {
  // Changed in the 2026-12-13 fix round: an explicit applicant step (PERM /
  // I-140 / I-485 / consular) now always keeps the applicant prompt, even
  // with residual green-card dates, and a lone card expiration date no longer
  // suppresses it on its own. Both cases are covered by the full matrix in
  // tests/daily-test-2026-12-13-fixround.test.mjs.
  const existingHolders = [
    { lifecycleStage: "GREEN_CARD", greenCardSince: "2024-06-01" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "CARD_10_YEAR" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "CARD_2_YEAR" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "LPR" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "permanent resident" },
    { lifecycleStage: "LPR", greenCardSince: "2024-06-01", greenCardExpirationDate: "2034-06-01" },
  ];
  for (const data of existingHolders) {
    const plan = buildPlan(normalizeProfile(data));
    assert.equal(plan.items.find((i) => i.id.startsWith("gc-visa-bulletin:")), undefined, JSON.stringify(data));
    assert.ok(!plan.missingFields.includes("Priority date"), JSON.stringify(data));
  }

  const applicants = [
    { lifecycleStage: "GREEN_CARD" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "PERM" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "I140" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "I485" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "CONSULAR" },
    { lifecycleStage: "GREEN_CARD", statusSubtype: "I140", priorityDate: "2021-04-15" },
  ];
  for (const data of applicants) {
    const plan = buildPlan(normalizeProfile(data));
    const item = plan.items.find((i) => i.id === "gc-visa-bulletin:review");
    assert.ok(item, `applicant must keep gc-visa-bulletin: ${JSON.stringify(data)}`);
    if (!data.priorityDate) {
      assert.ok(plan.missingFields.includes("Priority date"));
      assert.deepEqual(item.basis, ["Priority date missing"]);
    } else {
      assert.ok(!plan.missingFields.includes("Priority date"));
      assert.deepEqual(item.basis, ["Priority date: Apr 15, 2021"]);
    }
  }
});

test("3d & 3e. visa expiration adds dateless State Dept info item (excluded from calendar); passport stays source:null", () => {
  const profile = normalizeProfile({
    displayName: "Synth H1B",
    lifecycleStage: "H1B",
    statusSubtype: "H1B",
    i94ExpirationDate: "2027-10-01",
    visaExpirationDate: "2029-05-15",
    passportExpirationDate: "2030-08-20",
  });
  const plan = buildPlan(profile);
  const visa = plan.items.find((i) => i.id === "visa-expiration-info:review");
  assert.ok(visa);
  assert.equal(visa.dueDate, null);
  assert.equal(visa.opensAt, null);
  assert.equal(visa.severity, "info");
  assert.match(visa.description, /port of entry/);
  assert.match(visa.description, /does not reflect how long you may stay/);
  assert.match(visa.description, /CBP/);
  assert.match(visa.description, /I-94/);
  assert.equal(visa.source.url, "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/visa-expiration-date.html");
  assert.ok(visa.basis.some((b) => b.includes("May 15, 2029")));
  assert.ok(segmentPlan(plan.items, "2026-12-13").ongoing.includes(visa));

  // Calendar export must NEVER create an event for visa-expiration-info
  const ics = (calendarFile("synth-profile", plan) ?? "").replace(/\r\n /g, "");
  assert.ok(!ics.includes("visa-expiration-info"));
  assert.ok(!ics.includes("20290515"));

  // Without visaExpirationDate, no visa-expiration-info item is emitted
  const withoutVisa = buildPlan(normalizeProfile({ lifecycleStage: "H1B", i94ExpirationDate: "2027-10-01" }));
  assert.equal(withoutVisa.items.find((i) => i.id.startsWith("visa-expiration-info:")), undefined);

  // Deterministic assistant surfaces the official State Dept source and distinction
  const snapshot = buildAssistantSnapshot({ profile, plan, cases: [], documents: [], today: "2026-12-13" });
  const reply = deterministicAnswer("When does my visa expire?", 0, plan, snapshot);
  assert.match(reply.answer, /May 15, 2029/);
  assert.match(reply.answer, /port of entry/);
  assert.ok(reply.sources.some((s) => s.url === "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/visa-expiration-date.html"));

  // Foreign passport keeps source: null and clear issuing-authority sourceNote
  const passport = plan.items.find((i) => i.id === "universal-passport-expiry:2030-08-20");
  assert.equal(passport.source, null);
  assert.match(passport.sourceNote, /issuing authority/);
  assert.match(passport.sourceNote, /no U\.S\. government page covers foreign passport renewal/i);
  assert.doesNotMatch(passport.sourceNote, /state\.gov/i);
});
