import assert from "node:assert/strict";
import test from "node:test";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

const LIMITATION = "Saved records, user-entered dates, app-generated planning references and official sources only. Not legal advice or a legal deadline or eligibility determination. Relative date comparisons use the server UTC date, not a filing cutoff.";
const ALL_TOOL_NAMES = [
  "list_profiles",
  "get_profile",
  "get_action_plan",
  "get_calendar_export",
  "get_extension_helper",
  "list_documents",
  "list_cases",
  "update_profile_dates",
  "set_action_completed",
  "add_case",
  "update_case_status",
  "delete_case",
];
const READ_TOOL_NAMES = ALL_TOOL_NAMES.slice(0, 7);
const INIT_PARAMS = { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "glama-health", version: "1.0.0" } };
const ctx = { waitUntil() {}, passThroughOnException() {} };
const SESSION_SECRET = "s".repeat(64);

function throwingDb() {
  return new Proxy({}, {
    get(_target, prop) {
      throw new Error(`DB must not be touched on unauthenticated MCP path (accessed ${String(prop)})`);
    },
  });
}

function throwingBucket() {
  return new Proxy({}, {
    get(_target, prop) {
      throw new Error(`R2 BUCKET must not be touched on MCP path (accessed ${String(prop)})`);
    },
  });
}

function signedSessionCookie(secret = SESSION_SECRET, id = randomUUID()) {
  const sig = createHmac("sha256", secret).update(id).digest("base64url");
  return `immigrant_session=${id}.${sig}`;
}

function mcpRequest(body, headers = {}, method = "POST") {
  const reqHeaders = new Headers({
    ...(method === "POST" ? { "content-type": "application/json", accept: "application/json, text/event-stream" } : {}),
  });
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) reqHeaders.delete(key);
    else reqHeaders.set(key, value);
  }
  return new Request("https://test.local/mcp", {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

function assertUnauthorized(response, label = "") {
  assert.equal(response.status, 401, label);
  assert.equal(response.headers.get("www-authenticate"), 'Bearer realm="immigrant-os"', label);
  assert.equal(response.headers.get("cache-control"), "private, no-store", label);
  assert.equal(response.headers.get("vary"), "Authorization", label);
}

async function createSeededFixture() {
  const DB = sqliteD1();
  for (const name of [
    "0000_new_maria_hill",
    "0001_round_ted_forrester",
    "0002_agent_tokens",
    "0003_family_profiles",
    "0004_extension_requested_until",
    "0008_giant_magneto",
    "0010_profile_relationship",
  ]) {
    DB.exec(await readFile(new URL(`../drizzle/${name}.sql`, import.meta.url), "utf8"));
  }
  const env = {
    DB,
    BUCKET: throwingBucket(),
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
    AGENT_MCP_ENABLED: "true",
    SESSION_SECRET,
  };
  const owner = "canary-owner@example.test";
  const web = (path, method = "GET", body, headers = {}) => worker.fetch(new Request(`https://test.local${path}`, {
    method,
    headers: { "oai-authenticated-user-email": owner, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);

  const profileRes = await web("/api/profile", "PUT", {
    displayName: "CanarySecretName",
    lifecycleStage: "H1B",
    statusSubtype: "H1B",
    i94ExpirationDate: "2028-11-19",
  });
  assert.equal(profileRes.status, 200);
  const caseRes = await web("/api/cases", "POST", {
    receiptNumber: "IOE9876543210",
    formType: "I-129",
    nickname: "CanaryCaseNickname",
  });
  assert.equal(caseRes.status, 201);
  const caseData = await caseRes.json();
  await DB.prepare("UPDATE tracked_cases SET status_text = ? WHERE id = ?").bind("CanaryStatusText", caseData.case.id).run();
  await DB.prepare("INSERT INTO documents (id,owner,kind,filename,mime_type,size_bytes,object_key) VALUES (?,?,?,?,?,?,?)")
    .bind("doc-canary", owner, "USCIS notice", "canary-secret.pdf", "application/pdf", 20, "CANARY_OBJECT_KEY").run();

  const createToken = async (scopes) => {
    const res = await web("/api/agent-tokens", "POST", { label: `canary-${scopes}`, scopes });
    assert.equal(res.status, 201);
    return res.json();
  };
  const readToken = await createToken("read");
  const writeToken = await createToken("write");
  return { DB, env, owner, web, createToken, readToken, writeToken };
}

test("unauthenticated MCP discovery happy path touches zero DB and follows protocol", async () => {
  const env = {
    DB: throwingDb(),
    BUCKET: throwingBucket(),
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
    AGENT_MCP_ENABLED: "true",
    AUTH_MODE: "session",
    SESSION_SECRET,
  };
  // Include a valid signed session cookie and spoofed dispatch header to prove
  // neither withAccountWriteGuard nor handleMcp touches D1 on unauthenticated /mcp.
  const strayHeaders = {
    cookie: signedSessionCookie(),
    "oai-authenticated-user-email": "spoofed@example.test",
  };

  for (const version of ["2025-03-26", "2025-06-18", "2025-11-25", "2026-01-01"]) {
    const initRes = await worker.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { ...INIT_PARAMS, protocolVersion: version } }, strayHeaders),
      env,
      ctx,
    );
    assert.equal(initRes.status, 200);
    assert.equal(initRes.headers.get("cache-control"), "private, no-store");
    assert.equal(initRes.headers.get("vary"), "Authorization");
    const initBody = await initRes.json();
    assert.equal(initBody.result.protocolVersion, version === "2026-01-01" ? "2025-11-25" : version);
    assert.deepEqual(initBody.result.capabilities, { tools: { listChanged: false } });
    assert.deepEqual(initBody.result.serverInfo, { name: "immigrant-os", version: "1.0.0" });
    assert.ok(initBody.result.instructions.startsWith(LIMITATION));
    assert.match(initBody.result.instructions, /tools\/call.*bearer token/i);
    assert.doesNotMatch(initBody.result.instructions, /oauth|authorization_servers|well-known/i);
  }

  // Invalid initialize params return JSON-RPC -32602 without touching DB.
  const badInit = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} }, strayHeaders), env, ctx);
  assert.equal(badInit.status, 200);
  assert.equal(badInit.headers.get("vary"), "Authorization");
  assert.equal((await badInit.json()).error.code, -32602);

  // notifications/initialized and notifications/cancelled return 202 empty body.
  for (const method of ["notifications/initialized", "notifications/cancelled"]) {
    const notifRes = await worker.fetch(
      mcpRequest({ jsonrpc: "2.0", method }, { ...strayHeaders, "mcp-protocol-version": "2025-11-25" }),
      env,
      ctx,
    );
    assert.equal(notifRes.status, 202, method);
    assert.equal(notifRes.headers.get("cache-control"), "private, no-store");
    assert.equal(notifRes.headers.get("vary"), "Authorization");
    assert.equal(await notifRes.text(), "");
  }

  // ping returns empty result object.
  const pingRes = await worker.fetch(
    mcpRequest({ jsonrpc: "2.0", id: "p1", method: "ping" }, { ...strayHeaders, "mcp-protocol-version": "2025-11-25" }),
    env,
    ctx,
  );
  assert.equal(pingRes.status, 200);
  assert.equal(pingRes.headers.get("vary"), "Authorization");
  assert.deepEqual(await pingRes.json(), { jsonrpc: "2.0", id: "p1", result: {} });

  // tools/list returns all 12 public tool definitions (with omitted or empty params).
  for (const reqBody of [
    { jsonrpc: "2.0", id: 3, method: "tools/list" },
    { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
  ]) {
    const listRes = await worker.fetch(
      mcpRequest(reqBody, { ...strayHeaders, "mcp-protocol-version": "2025-11-25" }),
      env,
      ctx,
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.headers.get("cache-control"), "private, no-store");
    assert.equal(listRes.headers.get("vary"), "Authorization");
    const listBody = await listRes.json();
    assert.deepEqual(listBody.result.tools.map((tool) => tool.name), ALL_TOOL_NAMES);
    for (const tool of listBody.result.tools) {
      assert.equal(tool.inputSchema.additionalProperties, false);
      assert.match(tool.description, /Not legal advice or a legal deadline or eligibility determination/);
      assert.doesNotMatch(JSON.stringify(tool), /ios_[a-f0-9]{64}|spoofed@example\.test/);
    }
  }

  // Undeclared capability list methods return JSON-RPC -32601 without touching DB.
  for (const method of ["resources/list", "resources/templates/list", "prompts/list"]) {
    const res = await worker.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 5, method }, { ...strayHeaders, "mcp-protocol-version": "2025-11-25" }),
      env,
      ctx,
    );
    assert.equal(res.status, 200, method);
    assert.equal(res.headers.get("vary"), "Authorization", method);
    const body = await res.json();
    assert.equal(body.error.code, -32601, method);
  }

  // Non-POST methods (including GET SSE probe) return 405 Allow: POST without touching DB.
  for (const method of ["GET", "DELETE", "HEAD", "PUT"]) {
    const res = await worker.fetch(mcpRequest(undefined, strayHeaders, method), env, ctx);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("allow"), "POST", method);
    assert.equal(res.headers.get("cache-control"), "private, no-store", method);
    assert.equal(res.headers.get("vary"), "Authorization", method);
  }

  // Dark by default remains 404 without touching DB.
  for (const flag of [undefined, "false", "TRUE", "1"]) {
    const res = await worker.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }),
      { ...env, AGENT_MCP_ENABLED: flag },
      ctx,
    );
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("vary"), "Authorization");
  }
});

test("no-token tools/call for each of the 12 tools and data/disguised methods returns 401 without leakage or DB access", async () => {
  const f = await createSeededFixture();
  try {
    const toolArgs = {
      list_profiles: {},
      get_profile: {},
      get_action_plan: {},
      get_calendar_export: {},
      get_extension_helper: {},
      list_documents: {},
      list_cases: {},
      update_profile_dates: { i94ExpirationDate: "2030-01-01" },
      set_action_completed: { actionId: "h1b-i94-end:2028-11-19", completed: true },
      add_case: { receiptNumber: "IOE1111222233", formType: "I-129", nickname: "Injected" },
      update_case_status: { receiptNumber: "IOE9876543210", statusText: "Injected status" },
      delete_case: { receiptNumber: "IOE9876543210" },
    };
    assert.deepEqual(Object.keys(toolArgs), ALL_TOOL_NAMES);

    const canaryPattern = /CanarySecretName|IOE9876543210|CanaryCaseNickname|CanaryStatusText|canary-secret\.pdf|2028-11-19|CANARY_OBJECT_KEY/i;
    const spoofHeaders = {
      "oai-authenticated-user-email": f.owner,
      cookie: signedSessionCookie(),
    };

    for (const name of ALL_TOOL_NAMES) {
      const res = await worker.fetch(
        mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: toolArgs[name] } }, spoofHeaders),
        f.env,
        ctx,
      );
      assertUnauthorized(res, `no-token tools/call ${name}`);
      const text = await res.text();
      assert.doesNotMatch(text, canaryPattern, `no canary leakage on ${name}`);
    }

    // Seed a real DB-backed active session under AUTH_MODE: "session", confirm it
    // genuinely authorizes a web API route, and prove it still cannot authorize tools/call.
    const activeSessionId = randomUUID();
    await f.DB.prepare("INSERT INTO sessions (id, owner, expires_at) VALUES (?, ?, ?)")
      .bind(activeSessionId, f.owner, new Date(Date.now() + 86400_000).toISOString()).run();
    const activeSessionCookie = signedSessionCookie(SESSION_SECRET, activeSessionId);
    const sessionEnv = { ...f.env, AUTH_MODE: "session", BRANDED_LOGIN_ENABLED: "true" };
    const sessionWebCheck = await worker.fetch(
      new Request("https://test.local/api/profile", { headers: { cookie: activeSessionCookie } }),
      sessionEnv,
      ctx,
    );
    assert.equal(sessionWebCheck.status, 200);
    assert.equal((await sessionWebCheck.json()).profile.displayName, "CanarySecretName");

    for (const name of ALL_TOOL_NAMES) {
      const res = await worker.fetch(
        mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: toolArgs[name] } }, { cookie: activeSessionCookie }),
        sessionEnv,
        ctx,
      );
      assertUnauthorized(res, `active DB session cookie tools/call ${name}`);
      const text = await res.text();
      assert.doesNotMatch(text, canaryPattern, `no canary leakage under session mode on ${name}`);
    }

    // Confirm seeded DB state was not modified by any unauthenticated write tool attempt.
    const cases = (await (await f.web("/api/cases")).json()).cases;
    assert.equal(cases.length, 1);
    assert.equal(cases[0].receiptNumber, "IOE9876543210");
    assert.equal(cases[0].statusText, "CanaryStatusText");
    const profile = (await (await f.web("/api/profile")).json()).profile;
    assert.equal(profile.i94ExpirationDate, "2028-11-19");

    // Also prove with a throwing DB stub that unauthenticated tools/call and disguised methods
    // return 401 before touching DB or validating tool names/arguments.
    const noDbEnv = { ...f.env, DB: throwingDb(), BUCKET: throwingBucket() };
    const blockedRequests = [
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nonexistent_tool", arguments: {} } },
      { jsonrpc: "2.0", id: 1, method: "tools/call" },
      { jsonrpc: "2.0", id: 1, method: "Tools/Call", params: { name: "list_profiles", arguments: {} } },
      { jsonrpc: "2.0", id: 1, method: "TOOLS/CALL", params: { name: "list_profiles", arguments: {} } },
      { jsonrpc: "2.0", id: 1, method: "tools/call ", params: { name: "list_profiles", arguments: {} } },
      { jsonrpc: "2.0", id: 1, method: " tools/call", params: { name: "list_profiles", arguments: {} } },
      { jsonrpc: "2.0", id: 1, method: "Initialize", params: INIT_PARAMS },
      { jsonrpc: "2.0", id: 1, method: "TOOLS/LIST" },
      { jsonrpc: "2.0", id: 1, method: "PING" },
      { jsonrpc: "2.0", id: 1, method: "list_profiles" },
      { jsonrpc: "2.0", id: 1, method: "delete_case", params: { receiptNumber: "IOE9876543210" } },
      { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "file:///etc/passwd" } },
      { jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: "default" } },
      { jsonrpc: "2.0", id: 1, method: "completion/complete", params: {} },
      { jsonrpc: "2.0", id: 1, method: "sampling/createMessage", params: {} },
      { jsonrpc: "2.0", id: 1, method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "n1", method: "notifications/cancelled" },
      { jsonrpc: "2.0", id: 1, method: "toString" },
      { jsonrpc: "2.0", id: 1, method: "constructor" },
      { jsonrpc: "2.0", id: 1, method: "__proto__" },
    ];
    for (const payload of blockedRequests) {
      const res = await worker.fetch(mcpRequest(payload, spoofHeaders), noDbEnv, ctx);
      assertUnauthorized(res, `blocked unauthenticated method ${payload.method}`);
    }
  } finally {
    f.DB.close();
  }
});

test("fake, expired, and revoked tokens return 401 and never downgrade to unauthenticated discovery", async () => {
  const f = await createSeededFixture();
  try {
    const expired = await f.createToken("read");
    await f.DB.prepare("UPDATE agent_tokens SET expires_at = ? WHERE id = ?")
      .bind("2000-01-01T00:00:00.000Z", expired.agentToken.id).run();

    const revoked = await f.createToken("write");
    const delRes = await f.web(`/api/agent-tokens?id=${revoked.agentToken.id}`, "DELETE");
    assert.equal(delRes.status, 200);

    const invalidTokens = [
      ["fake", `ios_${"f".repeat(64)}`],
      ["expired", expired.token],
      ["revoked", revoked.token],
    ];
    const probes = [
      ["initialize", { jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }],
      ["notifications/initialized", { jsonrpc: "2.0", method: "notifications/initialized" }],
      ["ping", { jsonrpc: "2.0", id: 2, method: "ping" }],
      ["tools/list", { jsonrpc: "2.0", id: 3, method: "tools/list" }],
      ["resources/list", { jsonrpc: "2.0", id: 4, method: "resources/list" }],
      ["prompts/list", { jsonrpc: "2.0", id: 5, method: "prompts/list" }],
      ["tools/call", { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_profiles", arguments: {} } }],
    ];

    for (const [kind, token] of invalidTokens) {
      for (const [label, body] of probes) {
        const res = await worker.fetch(mcpRequest(body, { authorization: `Bearer ${token}` }), f.env, ctx);
        assertUnauthorized(res, `${kind} token ${label}`);
      }
      const getRes = await worker.fetch(mcpRequest(undefined, { authorization: `Bearer ${token}` }, "GET"), f.env, ctx);
      assertUnauthorized(getRes, `${kind} token GET`);
    }

    // Uppercase variants of a real active token fail format check with 401 and touch zero DB/R2.
    const noDbEnv = { ...f.env, DB: throwingDb(), BUCKET: throwingBucket() };
    const upperPrefixReal = `IOS_${f.writeToken.token.slice(4)}`;
    const upperHexReal = `ios_${f.writeToken.token.slice(4).toUpperCase()}`;
    const upperAllReal = f.writeToken.token.toUpperCase();
    for (const [label, upperToken] of [["upper-prefix-real", upperPrefixReal], ["upper-hex-real", upperHexReal], ["upper-all-real", upperAllReal]]) {
      for (const [probeLabel, body] of probes) {
        const res = await worker.fetch(mcpRequest(body, { Authorization: `Bearer ${upperToken}` }), noDbEnv, ctx);
        assertUnauthorized(res, `${label} ${probeLabel}`);
      }
      const getRes = await worker.fetch(mcpRequest(undefined, { AUTHORIZATION: `Bearer ${upperToken}` }, "GET"), noDbEnv, ctx);
      assertUnauthorized(getRes, `${label} GET`);
    }

    // Duplicate Authorization headers containing a real valid token fail closed with 401
    // (never authenticating and never downgrading to unauthenticated discovery).
    const duplicateCases = [
      ["dup-valid-valid", [["Authorization", `Bearer ${f.writeToken.token}`], ["AUTHORIZATION", `Bearer ${f.writeToken.token}`]]],
      ["dup-valid-empty", [["Authorization", `Bearer ${f.writeToken.token}`], ["authorization", ""]]],
      ["dup-empty-valid", [["authorization", ""], ["Authorization", `Bearer ${f.writeToken.token}`]]],
    ];
    for (const [label, headerPairs] of duplicateCases) {
      for (const [probeLabel, body] of [
        ["tools/list", { jsonrpc: "2.0", id: 1, method: "tools/list" }],
        ["tools/call", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_profiles", arguments: {} } }],
      ]) {
        const headers = new Headers({
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        });
        for (const [name, value] of headerPairs) headers.append(name, value);
        const res = await worker.fetch(
          new Request("https://test.local/mcp", { method: "POST", headers, body: JSON.stringify(body) }),
          f.env,
          ctx,
        );
        assertUnauthorized(res, `${label} ${probeLabel}`);
      }
    }
  } finally {
    f.DB.close();
  }
});

test("malformed, empty, whitespace, wrong-scheme, and duplicate Authorization headers return 401 without downgrade or DB access", async () => {
  const env = {
    DB: throwingDb(),
    BUCKET: throwingBucket(),
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
    AGENT_MCP_ENABLED: "true",
    AUTH_MODE: "session",
    SESSION_SECRET,
  };
  const badAuthHeaders = [
    ["empty", ""],
    ["whitespace", "   "],
    ["basic-scheme", "Basic dXNlcjpwYXNz"],
    ["token-scheme", `Token ios_${"a".repeat(64)}`],
    ["bearer-bare", "Bearer"],
    ["bearer-space-only", "Bearer "],
    ["bearer-short", "Bearer bad"],
    ["bearer-double-space", `Bearer  ios_${"a".repeat(64)}`],
    ["bearer-tab", `Bearer\tios_${"a".repeat(64)}`],
    ["bearer-63hex", `Bearer ios_${"a".repeat(63)}`],
    ["bearer-65hex", `Bearer ios_${"a".repeat(65)}`],
    ["bearer-nonhex", `Bearer ios_${"g".repeat(64)}`],
    ["bearer-trailing", `Bearer ios_${"a".repeat(64)} extra`],
    ["bearer-upper-prefix", `Bearer IOS_${"a".repeat(64)}`],
    ["bearer-upper-hex", `Bearer ios_${"A".repeat(64)}`],
    ["bearer-mixed-hex", `Bearer ios_${"aB".repeat(32)}`],
  ];
  const bodies = [
    ["initialize", { jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }],
    ["notifications/initialized", { jsonrpc: "2.0", method: "notifications/initialized" }],
    ["ping", { jsonrpc: "2.0", id: 2, method: "ping" }],
    ["tools/list", { jsonrpc: "2.0", id: 3, method: "tools/list" }],
    ["tools/call", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_profiles", arguments: {} } }],
  ];

  for (const [label, authValue] of badAuthHeaders) {
    for (const [methodLabel, body] of bodies) {
      const res = await worker.fetch(mcpRequest(body, { authorization: authValue }), env, ctx);
      assertUnauthorized(res, `${label} ${methodLabel}`);
    }
    const getRes = await worker.fetch(mcpRequest(undefined, { authorization: authValue }, "GET"), env, ctx);
    assertUnauthorized(getRes, `${label} GET`);
  }

  // Mixed-case Authorization header names are equally recognized and fail closed without DB/R2 access.
  for (const headerName of ["Authorization", "AUTHORIZATION", "aUtHoRiZaTiOn"]) {
    for (const [label, authValue] of [
      ["empty", ""],
      ["whitespace", "   "],
      ["malformed", "Bearer bad"],
      ["upper-prefix", `Bearer IOS_${"a".repeat(64)}`],
      ["upper-hex", `Bearer ios_${"F".repeat(64)}`],
    ]) {
      const res = await worker.fetch(
        mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { [headerName]: authValue }),
        env,
        ctx,
      );
      assertUnauthorized(res, `${headerName} ${label}`);
    }
  }

  // Multiple Authorization headers appended -> Fetch combines with ", " -> rejected with 401.
  const multiHeaders = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  multiHeaders.append("authorization", `Bearer ios_${"a".repeat(64)}`);
  multiHeaders.append("authorization", `Bearer ios_${"b".repeat(64)}`);
  const multiRes = await worker.fetch(
    new Request("https://test.local/mcp", { method: "POST", headers: multiHeaders, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }),
    env,
    ctx,
  );
  assertUnauthorized(multiRes, "duplicate authorization headers");
});

test("notifications cannot execute tools; batch, malformed, oversized, cross-origin, and transport rules apply unauthenticated", async () => {
  const f = await createSeededFixture();
  try {
    // Notification with method tools/call cannot execute any read or write tool.
    for (const toolCall of [
      { name: "list_profiles", arguments: {} },
      { name: "add_case", arguments: { receiptNumber: "IOE5555666677" } },
      { name: "delete_case", arguments: { receiptNumber: "IOE9876543210" } },
    ]) {
      const res = await worker.fetch(mcpRequest({ jsonrpc: "2.0", method: "tools/call", params: toolCall }), f.env, ctx);
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error.code, -32600);
    }

    // Batch arrays are rejected with 400 and execute nothing.
    for (const batch of [
      [],
      [{ jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }, { jsonrpc: "2.0", id: 2, method: "tools/list" }],
      [{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delete_case", arguments: { receiptNumber: "IOE9876543210" } } }],
    ]) {
      const res = await worker.fetch(mcpRequest(batch), f.env, ctx);
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error.code, -32600);
    }

    // Verify seeded case is still intact.
    assert.equal((await (await f.web("/api/cases")).json()).cases.length, 1);

    // Everything below runs with a throwing DB stub to prove zero DB touch.
    const noDbEnv = { ...f.env, DB: throwingDb(), BUCKET: throwingBucket() };

    // Malformed JSON and invalid JSON-RPC envelopes -> 400.
    for (const rawBody of ["{", "", "null", "42", '"str"']) {
      const res = await worker.fetch(mcpRequest(rawBody), noDbEnv, ctx);
      assert.equal(res.status, 400, `malformed body ${rawBody}`);
      assert.equal(res.headers.get("vary"), "Authorization");
    }
    for (const invalidEnvelope of [
      { jsonrpc: "1.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: null, method: "tools/list" },
      { jsonrpc: "2.0", id: {}, method: "tools/list" },
      { jsonrpc: "2.0", id: [], method: "tools/list" },
      { jsonrpc: "2.0", id: true, method: "tools/list" },
      { jsonrpc: "2.0", id: 1, method: 123 },
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: [] },
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: null },
    ]) {
      const res = await worker.fetch(mcpRequest(invalidEnvelope), noDbEnv, ctx);
      assert.equal(res.status, 400, `invalid envelope ${JSON.stringify(invalidEnvelope)}`);
      assert.equal(res.headers.get("vary"), "Authorization");
    }

    // Exact 32,768-byte body succeeds; 32,769-byte ASCII body returns 413 without touching DB/R2.
    const pingBase = JSON.stringify({ jsonrpc: "2.0", id: "exact-cap", method: "ping" });
    const exactCapRes = await worker.fetch(mcpRequest(pingBase + " ".repeat(32_768 - pingBase.length)), noDbEnv, ctx);
    assert.equal(exactCapRes.status, 200);
    assert.equal(exactCapRes.headers.get("vary"), "Authorization");

    const oversized = await worker.fetch(mcpRequest(" ".repeat(32_769)), noDbEnv, ctx);
    assert.equal(oversized.status, 413);
    assert.equal(oversized.headers.get("vary"), "Authorization");

    // Multi-byte UTF-8 payloads (> 32,768 UTF-8 bytes, < 32,768 JS code units) return 413 without touching DB/R2.
    for (const [label, utf8Body] of [
      ["4-byte-emoji", "😀".repeat(8_200)],
      ["2-byte-accented", "é".repeat(16_385)],
    ]) {
      assert.ok(utf8Body.length < 32_768, `${label} JS length under 32,768`);
      assert.ok(Buffer.byteLength(utf8Body, "utf8") > 32_768, `${label} UTF-8 bytes over 32,768`);
      const res = await worker.fetch(mcpRequest(utf8Body), noDbEnv, ctx);
      assert.equal(res.status, 413, label);
      assert.equal(res.headers.get("cache-control"), "private, no-store", label);
      assert.equal(res.headers.get("vary"), "Authorization", label);
    }

    // Chunked ReadableStream without Content-Length stops reading and returns 413 once > 32,768 bytes.
    let chunksPulled = 0;
    let streamCancelled = false;
    const chunkedStream = new ReadableStream({
      pull(controller) {
        if (chunksPulled >= 10) {
          controller.close();
          return;
        }
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(9_000).fill(0x20));
      },
      cancel() {
        streamCancelled = true;
      },
    });
    const chunkedReq = new Request("https://test.local/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: chunkedStream,
      duplex: "half",
    });
    assert.equal(chunkedReq.headers.get("content-length"), null);
    const chunkedRes = await worker.fetch(chunkedReq, noDbEnv, ctx);
    assert.equal(chunkedRes.status, 413);
    assert.equal(chunkedRes.headers.get("cache-control"), "private, no-store");
    assert.equal(chunkedRes.headers.get("vary"), "Authorization");
    assert.equal(streamCancelled, true);
    assert.ok(chunksPulled <= 5, `expected early stream cancellation, got ${chunksPulled} chunks`);

    // Cross-origin and cross-site -> 403 on initialize, tools/list, and GET.
    for (const originHeaders of [
      { origin: "https://evil.test" },
      { "sec-fetch-site": "cross-site" },
      { origin: "null", "sec-fetch-site": "cross-site" },
    ]) {
      const r1 = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }, originHeaders), noDbEnv, ctx);
      assert.equal(r1.status, 403);
      assert.equal(r1.headers.get("vary"), "Authorization");
      const r2 = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, originHeaders), noDbEnv, ctx);
      assert.equal(r2.status, 403);
      assert.equal(r2.headers.get("vary"), "Authorization");
      const r3 = await worker.fetch(mcpRequest(undefined, originHeaders, "GET"), noDbEnv, ctx);
      assert.equal(r3.status, 403);
      assert.equal(r3.headers.get("vary"), "Authorization");
    }

    // Same-origin is accepted.
    assert.equal((await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }, { origin: "https://test.local" }), noDbEnv, ctx)).status, 200);

    // Content-Type, Accept, and MCP-Protocol-Version validation apply unauthenticated.
    const r415a = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "content-type": "text/plain" }), noDbEnv, ctx);
    assert.equal(r415a.status, 415);
    assert.equal(r415a.headers.get("vary"), "Authorization");
    assert.equal((await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "content-type": undefined }), noDbEnv, ctx)).status, 415);
    const r406a = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { accept: "application/json" }), noDbEnv, ctx);
    assert.equal(r406a.status, 406);
    assert.equal(r406a.headers.get("vary"), "Authorization");
    assert.equal((await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { accept: "text/event-stream" }), noDbEnv, ctx)).status, 406);
    assert.equal((await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { accept: undefined }), noDbEnv, ctx)).status, 406);
    const r400v = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "2024-11-05" }), noDbEnv, ctx);
    assert.equal(r400v.status, 400);
    assert.equal(r400v.headers.get("vary"), "Authorization");
    // Mixed-case media types with parameters remain valid.
    assert.equal((await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "ping" }, {
      "content-type": "Application/JSON; charset=utf-8",
      accept: "Application/JSON, Text/Event-Stream; q=0.9",
    }), noDbEnv, ctx)).status, 200);
  } finally {
    f.DB.close();
  }
});

test("authenticated read and write token behavior remains unchanged", async () => {
  const f = await createSeededFixture();
  try {
    const readAuth = { authorization: `Bearer ${f.readToken.token}` };
    const writeAuth = { authorization: `Bearer ${f.writeToken.token}` };

    // Authenticated initialize keeps exact original LIMITATION instructions and sets Vary: Authorization.
    const readInitRes = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }, readAuth), f.env, ctx);
    assert.equal(readInitRes.headers.get("vary"), "Authorization");
    const readInit = await readInitRes.json();
    assert.equal(readInit.result.instructions, LIMITATION);
    const writeInitRes = await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: INIT_PARAMS }, writeAuth), f.env, ctx);
    assert.equal(writeInitRes.headers.get("vary"), "Authorization");
    const writeInit = await writeInitRes.json();
    assert.equal(writeInit.result.instructions, LIMITATION);

    // Lowercase and mixed-case Bearer scheme with valid lowercase token and mixed-case header name continue working.
    const lowerSchemeRes = await worker.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "get_profile", arguments: {} } }, { Authorization: `bearer ${f.readToken.token}` }),
      f.env,
      ctx,
    );
    assert.equal(lowerSchemeRes.status, 200);
    assert.equal(lowerSchemeRes.headers.get("vary"), "Authorization");
    const lowerSchemeBody = await lowerSchemeRes.json();
    assert.equal(lowerSchemeBody.result.isError, false);
    assert.equal(lowerSchemeBody.result.structuredContent.profile.displayName, "CanarySecretName");

    const mixedSchemeRes = await worker.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 9, method: "tools/list" }, { AUTHORIZATION: `BeArEr ${f.writeToken.token}` }),
      f.env,
      ctx,
    );
    assert.equal(mixedSchemeRes.status, 200);
    assert.equal(mixedSchemeRes.headers.get("vary"), "Authorization");
    assert.deepEqual((await mixedSchemeRes.json()).result.tools.map((t) => t.name), ALL_TOOL_NAMES);

    // Guard 503 on DB error with a valid-format bearer token also sets Cache-Control and Vary: Authorization.
    const guard503 = await worker.fetch(
      mcpRequest({ jsonrpc: "2.0", id: 10, method: "tools/list" }, readAuth),
      { ...f.env, DB: throwingDb(), BUCKET: throwingBucket() },
      ctx,
    );
    assert.equal(guard503.status, 503);
    assert.equal(guard503.headers.get("cache-control"), "private, no-store");
    assert.equal(guard503.headers.get("vary"), "Authorization");

    // Read token still sees only 7 read-only tools; write token sees all 12.
    const readList = await (await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" }, readAuth), f.env, ctx)).json();
    assert.deepEqual(readList.result.tools.map((t) => t.name), READ_TOOL_NAMES);
    const writeList = await (await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/list" }, writeAuth), f.env, ctx)).json();
    assert.deepEqual(writeList.result.tools.map((t) => t.name), ALL_TOOL_NAMES);

    // Authenticated resources/list, prompts/list, and notification-with-id return -32601.
    for (const method of ["resources/list", "prompts/list", "notifications/initialized"]) {
      const body = await (await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 4, method }, readAuth), f.env, ctx)).json();
      assert.equal(body.error.code, -32601, method);
    }

    // Authenticated read tool succeeds; read token blocked on write tool with -32003; write token succeeds.
    const profileCall = await (await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_profile", arguments: {} } }, readAuth), f.env, ctx)).json();
    assert.equal(profileCall.result.isError, false);
    assert.equal(profileCall.result.structuredContent.profile.displayName, "CanarySecretName");

    const forbiddenWrite = await (await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "add_case", arguments: { receiptNumber: "IOE2222333344" } } }, readAuth), f.env, ctx)).json();
    assert.equal(forbiddenWrite.error.code, -32003);

    const allowedWrite = await (await worker.fetch(mcpRequest({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "add_case", arguments: { receiptNumber: "IOE2222333344" } } }, writeAuth), f.env, ctx)).json();
    assert.equal(allowedWrite.result.isError, false);
    assert.equal(allowedWrite.result.structuredContent.case.receiptNumber, "IOE2222333344");
  } finally {
    f.DB.close();
  }
});

const devOrigin = "https://immigrant-os.neoloong.workers.dev";
const routingEnv = { DB: throwingDb(), BUCKET: throwingBucket(), AGENT_MCP_ENABLED: "true" };

function toolCallAt(origin) {
  return new Request(`${origin}/mcp`, mcpRequest({
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_profiles", arguments: {} },
  }));
}

test("workers.dev blocks /mcp before MCP authentication or protocol handling", async () => {
  for (const origin of [devOrigin, "https://preview.example.workers.dev"]) {
    const request = toolCallAt(origin);
    const response = await worker.fetch(request, routingEnv, ctx);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
    assert.equal(response.headers.has("www-authenticate"), false);
    assert.equal(request.bodyUsed, false);
  }
});

test("production /mcp retains the bearer challenge and disabled JSON response", async () => {
  const origin = "https://immigrantos.com";
  assertUnauthorized(await worker.fetch(toolCallAt(origin), routingEnv, ctx));
  const disabled = await worker.fetch(toolCallAt(origin), { ...routingEnv, AGENT_MCP_ENABLED: "false" }, ctx);
  assert.equal(disabled.status, 404);
  assert.deepEqual(await disabled.json(), { error: "Not found." });
});

test("workers.dev still serves /agents", async () => {
  const response = await worker.fetch(new Request(`${devOrigin}/agents`), routingEnv, ctx);
  assert.equal(response.status, 200);
  assert.ok((await response.text()).includes(`${devOrigin}/mcp`));
});
