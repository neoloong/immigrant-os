const LIMITATION = "Saved records, user-entered dates, app-generated planning references and official sources only. Not legal advice or a legal deadline or eligibility determination. Relative date comparisons use the server UTC date, not a filing cutoff.";
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { accessFixture } from "./helpers/access.mjs";

// Execute the built Worker with real SQLite, including the production SQL
// migrations. Existing Miniflare suites separately cover D1/R2 integration.
test("agent token lifecycle, MCP protocol, account isolation and compliance", async (t) => {
  const DB = sqliteD1();
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) }, AGENT_MCP_ENABLED: "true" };
  for (const name of ["0000_new_maria_hill", "0001_round_ted_forrester", "0002_agent_tokens", "0003_family_profiles", "0004_extension_requested_until", "0008_giant_magneto", "0010_profile_relationship"]) DB.exec(await readFile(new URL(`../drizzle/${name}.sql`, import.meta.url), "utf8"));
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const a = "agent-a@example.test", b = "agent-b@example.test";
  const web = (owner, path, method = "GET", body, headers = {}, overrides = {}) => worker.fetch(new Request(`https://test.local${path}`, {
    method, headers: { ...(owner ? { "oai-authenticated-user-email": owner } : {}), "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { ...env, ...overrides }, ctx);
  const rpc = (token, method, params = {}, headers = {}, overrides = {}) => worker.fetch(new Request("https://test.local/mcp", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), { ...env, ...overrides }, ctx);
  const good = async (response) => { response = await response; assert.ok(response.ok, await response.clone().text()); assert.equal(response.headers.get("cache-control"), "private, no-store"); return response.json(); };
  const create = (owner, scopes = "read") => good(web(owner, "/api/agent-tokens", "POST", { label: `${owner} agent`, scopes }));
  const call = async (token, name, args = {}, headers = {}) => {
    const body = await good(rpc(token, "tools/call", { name, arguments: args }, headers));
    assert.equal(body.result?.isError, false, JSON.stringify(body));
    assert.deepEqual(JSON.parse(body.result.content[0].text), body.result.structuredContent);
    assert.equal(body.result.structuredContent.limitation, LIMITATION);
    return body.result.structuredContent;
  };
  let read, write, other;
  try {
    await t.test("dark by default; public guide/discovery do not require Access", async () => {
      for (const flag of [undefined, "false", "TRUE", "1"]) assert.equal((await rpc(null, "tools/list", {}, {}, { AGENT_MCP_ENABLED: flag })).status, 404);
      assert.equal((await web(a, "/api/agent-tokens", "POST", { label: "off", scopes: "read" }, {}, { AGENT_MCP_ENABLED: "false" })).status, 404);
      for (const path of ["/agents", "/llms.txt"]) {
        const response = await web(null, path, "GET", undefined, {}, { AUTH_MODE: "session", AGENT_MCP_ENABLED: undefined });
        assert.equal(response.status, 200);
        const text = await response.text(); assert.match(text, /https:\/\/test.local\/mcp/); assert.match(text, /not enabled|disabled/);
        assert.doesNotMatch(text, /ios_[a-f0-9]{64}/);
      }
      const prompt = await readFile(new URL("../docs/agent-prompt.md", import.meta.url), "utf8");
      const html = await (await web(null, "/agents")).text();
      for (const line of prompt.split("```text\n")[1].split("\n```")[0].split("\n")) assert.ok(html.includes(line));
    });
    await t.test("web session is required; bearer tokens cannot manage tokens", async () => {
      assert.equal((await web(null, "/api/agent-tokens")).status, 401);
      assert.equal((await web(a, "/api/agent-tokens", "POST", { label: "x", scopes: "read" }, { origin: "https://evil.test" })).status, 403);
      for (const input of [null, {}, { label: " ", scopes: "read" }, { label: "x", scopes: "admin" }, { label: "x", scopes: "read", owner: b }]) assert.equal((await web(a, "/api/agent-tokens", "POST", input)).status, 400);
      read = await create(a); write = await create(a, "write"); other = await create(b, "write");
      assert.equal((await web(null, "/api/agent-tokens", "GET", undefined, { authorization: `Bearer ${read.token}` })).status, 401);
    });
    await t.test("tokens have 256 random bits, SHA-256 storage only and 90-day expiry", async () => {
      assert.match(read.token, /^ios_[a-f0-9]{64}$/); assert.notEqual(read.token, write.token);
      const rows = (await DB.prepare("SELECT * FROM agent_tokens").all()).results;
      const row = rows.find((row) => row.id === read.agentToken.id);
      assert.equal(row.token_hash, createHash("sha256").update(read.token).digest("hex"));
      assert.ok(!JSON.stringify(rows).includes(read.token)); assert.equal(row.last_used_at, null);
      assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 90 * 86400_000);
      const listed = await good(web(a, "/api/agent-tokens"));
      assert.equal(listed.tokens.length, 2); assert.ok(listed.tokens.every((token) => !token.owner && !token.tokenHash && !token.token));
      assert.ok(!JSON.stringify(listed).includes(row.token_hash));
      assert.equal((await good(web(b, "/api/agent-tokens"))).tokens.length, 1);
    });
    await t.test("calendar without a profile returns an explicit no-export result", async () => {
      assert.deepEqual(await call(read.token, "get_calendar_export"), { available: false, reason: "no-dated-events", limitation: LIMITATION });
    });
    await t.test("missing, malformed, spoofed, unknown, expired and revoked credentials fail", async () => {
      const missingCall = await rpc(null, "tools/call", { name: "list_profiles", arguments: {} }, { "oai-authenticated-user-email": a });
      assert.equal(missingCall.status, 401); assert.match(missingCall.headers.get("www-authenticate"), /^Bearer/);
      for (const token of ["bad", `ios_${"a".repeat(64)}`]) {
        const response = await rpc(token, "tools/list", {}, { "oai-authenticated-user-email": a });
        assert.equal(response.status, 401); assert.match(response.headers.get("www-authenticate"), /^Bearer/);
      }
      const expired = await create(a);
      await DB.prepare("UPDATE agent_tokens SET expires_at = ? WHERE id = ?").bind("2000-01-01T00:00:00.000Z", expired.agentToken.id).run();
      assert.equal((await rpc(expired.token, "tools/list")).status, 401);
      assert.equal((await web(b, `/api/agent-tokens?id=${read.agentToken.id}`, "DELETE")).status, 404);
      const disposable = await create(a);
      await good(web(a, `/api/agent-tokens?id=${disposable.agentToken.id}`, "DELETE"));
      assert.equal((await rpc(disposable.token, "tools/list")).status, 401);
      assert.ok((await DB.prepare("SELECT revoked_at FROM agent_tokens WHERE id = ?").bind(disposable.agentToken.id).first()).revoked_at);
    });
    await t.test("initialize negotiates a supported revision, scopes filter tools, usage updates", async () => {
      for (const version of ["2025-03-26", "2025-06-18", "2025-11-25", "future-version"]) {
        const initialized = await good(rpc(read.token, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "test", version: "1" } }));
        assert.equal(initialized.result.protocolVersion, version === "future-version" ? "2025-11-25" : version);
        assert.deepEqual(initialized.result.capabilities, { tools: { listChanged: false } });
      }
      assert.equal((await good(rpc(read.token, "initialize"))).error.code, -32602);
      const readerTools = (await good(rpc(read.token, "tools/list"))).result.tools;
      assert.equal(readerTools.length, 7);
      assert.ok(readerTools.some((tool) => tool.name === "get_calendar_export"));
      // The legacy calendar alias stays in the public tool description, marked
      // as a legacy alias that only goes away in a future major version.
      const calendarTool = readerTools.find((tool) => tool.name === "get_calendar_export");
      assert.match(calendarTool.description, /calendar \(legacy alias of ics/);
      assert.match(calendarTool.description, /major version/);
      const writerTools = (await good(rpc(write.token, "tools/list"))).result.tools; assert.equal(writerTools.length, 12);
      assert.ok(writerTools.some((tool) => tool.name === "set_action_completed"));
      assert.ok(writerTools.some((tool) => tool.name === "update_case_status"));
      assert.ok(writerTools.some((tool) => tool.name === "delete_case"));
      for (const tool of writerTools) { assert.match(tool.description, /Not legal advice or a legal deadline or eligibility determination/); assert.equal(tool.inputSchema.additionalProperties, false); }
      assert.ok((await DB.prepare("SELECT last_used_at FROM agent_tokens WHERE id = ?").bind(read.agentToken.id).first()).last_used_at);
      for (const name of ["update_profile_dates", "set_action_completed", "add_case"]) assert.equal((await good(rpc(read.token, "tools/call", { name, arguments: {} }))).error.code, -32003);
    });
    await t.test("Streamable HTTP rejects malformed calls and cross-origin requests without mutation", async () => {
      assert.equal((await rpc(read.token, "tools/list", {}, { origin: "https://evil.test" })).status, 403);
      assert.equal((await rpc(read.token, "tools/list", {}, { "mcp-protocol-version": "unknown" })).status, 400);
      assert.equal((await rpc(read.token, "tools/list", {}, { "content-type": "text/plain" })).status, 415);
      assert.equal((await rpc(read.token, "tools/list", {}, { accept: "text/event-stream" })).status, 406);
      assert.equal((await good(rpc(read.token, "unknown"))).error.code, -32601);
      assert.equal((await good(rpc(read.token, "tools/call", { name: "unknown" }))).error.code, -32602);
      for (const method of ["GET", "DELETE"]) assert.equal((await web(null, "/mcp", method, undefined, { authorization: `Bearer ${read.token}` })).status, 405);
      const raw = (body) => worker.fetch(new Request("https://test.local/mcp", { method: "POST", headers: { authorization: `Bearer ${write.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body }), env, ctx);
      assert.equal((await raw("{")).status, 400);
      for (const body of [[], null, { jsonrpc: "2.0", id: null, method: "tools/list" }, { jsonrpc: "1.0", id: 1, method: "tools/list" }]) assert.equal((await raw(JSON.stringify(body))).status, 400);
      assert.equal((await raw(" ".repeat(32769))).status, 413);
      const initialized = await raw(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      assert.equal(initialized.status, 202); assert.equal(await initialized.text(), "");
      assert.equal((await raw(JSON.stringify({ jsonrpc: "2.0", method: "tools/call", params: { name: "add_case", arguments: { receiptNumber: "IOE1234567890" } } }))).status, 400);
      assert.deepEqual(await call(write.token, "list_cases"), { cases: [], limitation: LIMITATION });
    });
    await t.test("MCP reads and writes use token owner even with spoofed identity headers", async () => {
      assert.deepEqual(await call(read.token, "get_profile"), { profile: null, limitation: LIMITATION });
      assert.deepEqual(await call(read.token, "get_action_plan"), { actions: [], missingFields: [], limitation: LIMITATION });
      const missing = await good(rpc(write.token, "tools/call", { name: "update_profile_dates", arguments: { i94ExpirationDate: "2028-03-31" } }));
      assert.equal(missing.result.isError, true);
      const savedA = (await good(web(a, "/api/profile", "PUT", { displayName: "Account A", lifecycleStage: "H1B", statusSubtype: "H1B", i94ExpirationDate: "2027-03-31" }))).profile;
      const savedB = (await good(web(b, "/api/profile", "PUT", { displayName: "Account B", lifecycleStage: "F1", programEndDate: "2029-05-31" }))).profile;
      const spoof = { "oai-authenticated-user-email": b, cookie: "immigrant_session=fake" };
      const profA = (await call(read.token, "get_profile", {}, spoof)).profile;
      assert.equal(profA.displayName, "Account A");
      assert.equal(profA.id, savedA.id);
      assert.equal(profA.isPrimary, true);
      for (const name of ["list_profiles", "get_profile", "get_action_plan", "get_calendar_export", "get_extension_helper", "list_documents", "list_cases", "update_profile_dates", "set_action_completed", "add_case"]) {
        const rejected = await good(rpc(write.token, "tools/call", { name, arguments: { owner: b, receiptNumber: "IOE1234567890" } }));
        assert.equal(rejected.error.code, -32602);
        assert.match(rejected.error.message, /owner/);
      }
      const missingReq = await good(rpc(write.token, "tools/call", { name: "add_case", arguments: {} }));
      assert.equal(missingReq.error.code, -32602);
      assert.match(missingReq.error.message, /receiptNumber/);
      const missingSet = await good(rpc(write.token, "tools/call", { name: "set_action_completed", arguments: { actionId: "x" } }));
      assert.equal(missingSet.error.code, -32602);
      assert.match(missingSet.error.message, /completed/);
      const result = await call(write.token, "update_profile_dates", { i94ExpirationDate: "2028-03-31" }, spoof);
      assert.equal(result.profile.i94ExpirationDate, "2028-03-31"); assert.equal(result.profile.displayName, "Account A");
      assert.equal(result.profile.id, savedA.id); assert.equal(result.profile.isPrimary, true);
      const profB = (await call(other.token, "get_profile")).profile;
      assert.equal(profB.programEndDate, "2029-05-31");
      assert.equal(profB.i94ExpirationDate, null);
      assert.equal(profB.id, savedB.id);
      assert.equal(profB.isPrimary, true);
    });
    await t.test("web and MCP use identical validation, plans, set_action_completed and completion reopening", async () => {
      const plan = (await good(web(a, "/api/plan"))).plan;
      const key = plan.items.find((item) => item.id.startsWith("h1b-i94-end:")).id;
      const done = await call(write.token, "set_action_completed", { actionId: key, completed: true });
      assert.equal(done.completed, true);
      assert.equal(done.action.id, key);
      assert.equal(done.action.status, "completed");
      const afterComplete = await call(read.token, "get_action_plan");
      assert.equal(afterComplete.actions.find((item) => item.id === key).status, "completed");
      assert.deepEqual(afterComplete.missingFields, []);
      assert.equal((await good(web(a, "/api/plan"))).plan.items.find((item) => item.id === key).completed, true);

      // Reopen via set_action_completed(false), then re-complete and verify date change reopens
      await call(write.token, "set_action_completed", { actionId: key, completed: false });
      assert.equal((await call(read.token, "get_action_plan")).actions.find((item) => item.id === key).status, "open");
      await call(write.token, "set_action_completed", { actionId: key, completed: true });
      assert.equal((await call(read.token, "get_action_plan")).actions.find((item) => item.id === key).status, "completed");

      for (const args of [{ i94ExpirationDate: "2028-02-30" }, { lifecycleStage: "UNKNOWN" }, { i94ExpirationDate: 123 }, {}, { displayName: "overwrite" }]) {
        const result = await good(rpc(write.token, "tools/call", { name: "update_profile_dates", arguments: args }));
        assert.ok(result.error || result.result.isError);
      }
      assert.equal((await call(read.token, "get_profile")).profile.i94ExpirationDate, "2028-03-31");
      await call(write.token, "update_profile_dates", { i94ExpirationDate: "2029-03-31" });
      const planPayload = await call(read.token, "get_action_plan");
      const actions = planPayload.actions;
      const reopened = actions.find((item) => item.id.startsWith("h1b-i94-end:"));
      assert.equal(reopened.dueDate, "2029-03-31");
      assert.equal(reopened.status, "open");
      const webPlan = (await good(web(a, "/api/plan"))).plan;
      assert.deepEqual(actions, webPlan.items.map((item) => ({
        id: item.id,
        title: item.title,
        description: item.description,
        dueDate: item.dueDate,
        opensAt: item.opensAt,
        severity: item.severity,
        basis: item.basis,
        confidence: item.confidence,
        dateProvenance: "Saved record or app-generated planning reference; consult basis and source. opensAt is an app planning cue, not a legal filing window.",
        limitation: planPayload.limitation,
        status: item.completed ? "completed" : "open",
        source: item.source,
      })));
      await call(write.token, "update_profile_dates", { i94ExpirationDate: null });
      const incompletePlan = await call(read.token, "get_action_plan");
      assert.equal(incompletePlan.actions.length, 0);
      assert.deepEqual(incompletePlan.missingFields, ["Most recent I-94 admit-until date"]);
      assert.match(incompletePlan.summary, /1 item is needed to complete your timeline/);
    });
    await t.test("documents disclose metadata only and cases round-trip formType, nickname, statusText and lastCheckedAt", async () => {
      await DB.prepare("INSERT INTO documents (id,owner,kind,filename,mime_type,size_bytes,object_key) VALUES (?,?,?,?,?,?,?)").bind("doc-a", a, "USCIS notice", "fixture.pdf", "application/pdf", 20, "SECRET_STORAGE_KEY").run();
      await DB.prepare("INSERT INTO documents (id,owner,kind,filename,mime_type,size_bytes,object_key) VALUES (?,?,?,?,?,?,?)").bind("doc-b", b, "Other", "private-b.pdf", "application/pdf", 20, "PRIVATE_B_KEY").run();
      const docs = await call(read.token, "list_documents"); assert.equal(docs.documents.length, 1); assert.equal(docs.documents[0].name, "fixture.pdf");
      assert.deepEqual(Object.keys(docs.documents[0]).sort(), ["date", "name", "type"]);
      const saved = await call(write.token, "add_case", { receiptNumber: "ioe-1234567890", formType: "I-129", nickname: "A" });
      assert.equal(saved.case.receiptNumber, "IOE1234567890");
      assert.equal(saved.case.formType, "I-129");
      assert.equal(saved.case.nickname, "A");
      assert.equal(saved.case.statusText, "Not checked");
      assert.equal(saved.case.lastCheckedAt, null);
      assert.match(saved.case.statusUrl, /^https:\/\/egov\.uscis\.gov\//);
      assert.deepEqual(await call(other.token, "list_cases"), { cases: [], limitation: LIMITATION });
      await call(other.token, "add_case", { receiptNumber: "IOE1234567890", formType: "I-765", nickname: "B" });
      const updatedCase = await call(write.token, "add_case", { receiptNumber: "IOE1234567890", formType: "I-539", nickname: "A updated" });
      assert.equal(updatedCase.case.formType, "I-539");
      assert.equal(updatedCase.case.nickname, "A updated");
      assert.equal((await good(web(b, "/api/cases"))).cases[0].nickname, "B");
      assert.equal((await good(web(a, "/api/cases"))).cases[0].nickname, "A updated");
      const listedCases = (await call(read.token, "list_cases")).cases;
      assert.equal(listedCases.length, 1);
      assert.equal(listedCases[0].formType, "I-539");
      assert.equal(listedCases[0].nickname, "A updated");
      assert.equal(listedCases[0].statusText, "Not checked");
      assert.equal(listedCases[0].lastCheckedAt, null);
      const badReceipt = await good(rpc(write.token, "tools/call", { name: "add_case", arguments: { receiptNumber: "BAD" } }));
      assert.equal(badReceipt.result.isError, true);
      assert.match(badReceipt.result.content[0].text, /IOE0912345678/);
    });
    await t.test("all stages expose explanations, universal passport source, calendar export and teaching errors", async () => {
      const lprCardActionsSeen = [];
      for (const lifecycleStage of ["F1", "H1B", "VISITOR", "GREEN_CARD", "LPR", "CITIZENSHIP"]) {
        await good(web(a, "/api/profile", "PUT", { displayName: "Account A", lifecycleStage, admissionBasis: "FIXED_DATE", programEndDate: "2027-05-30", i94ExpirationDate: "2027-06-30", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01", priorityDate: "2019-01-01", eadEndDate: "2027-02-28", passportExpirationDate: "2028-02-29", visaExpirationDate: "2030-05-15" }));
        const plan = (await good(web(a, "/api/plan"))).plan;
        const mcpPlan = await call(read.token, "get_action_plan");
        const actions = mcpPlan.actions;
        assert.equal(actions.length, plan.items.length);
        assert.deepEqual(mcpPlan.missingFields, []);
        for (const action of actions) {
          const webItem = plan.items.find((item) => item.id === action.id);
          const expectedKeys = ["basis", "confidence", "dateProvenance", "limitation", "description", "dueDate", "id", "opensAt", "severity", "source", "status", "title"];
          if (webItem.sources) expectedKeys.push("sources");
          if (webItem.sourceNote) expectedKeys.push("sourceNote");
          assert.deepEqual(Object.keys(action).sort(), expectedKeys.sort());
          if (webItem.sources) assert.deepEqual(action.sources, webItem.sources);
          if (action.id.startsWith("lpr-card-expiry")) {
            // 10-year card (resident since 2020, expires 2030): Form I-90 only (UX audit spec C).
            assert.equal(action.source.url, "https://www.uscis.gov/i-90");
            assert.equal(action.sources, undefined);
            lprCardActionsSeen.push(lifecycleStage);
          }
          assert.equal(action.title, webItem.title);
          assert.equal(action.description, webItem.description);
          assert.equal(action.dueDate, webItem.dueDate);
          assert.equal(action.severity, webItem.severity);
          assert.deepEqual(action.basis, webItem.basis);
          assert.equal(action.status, webItem.completed ? "completed" : "open");
          assert.deepEqual(action.source, webItem.source);
          if (action.id.startsWith("universal-passport-expiry:")) {
            assert.equal(action.source, null, "passport renewal has no U.S. official link (UX audit spec C)");
            assert.match(action.sourceNote ?? "", /issuing authority/);
          }
          if (action.source) {
            assert.match(new URL(action.source.url).hostname, /^(www\.uscis\.gov|travel\.state\.gov|www\.usa\.gov|i94\.cbp\.dhs\.gov)$/);
          }
          assert.doesNotMatch(JSON.stringify(action), /you (are eligible|qualify|should file)|your earliest filing date is|legal advice is/i);
        }
      }
      assert.deepEqual(lprCardActionsSeen, ["LPR", "CITIZENSHIP"]);
      // Also verify MCP profile tools flow with VISITOR secondary profile isolation, calendar export, and teaching errors
      const created = (await good(web(a, "/api/profile", "POST", { displayName: "Visitor MCP", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-09-01", passportExpirationDate: "2029-12-31", visaExpirationDate: "2031-01-01" }))).profile;
      const listed = await call(read.token, "list_profiles");
      assert.ok(listed.profiles.some((p) => p.id === created.id && p.lifecycleStage === "VISITOR"));
      const fetched = await call(read.token, "get_profile", { profile: "Visitor MCP" });
      assert.equal(fetched.profile.id, created.id);
      assert.equal(fetched.profile.isPrimary, false);
      assert.equal(fetched.profile.lifecycleStage, "VISITOR");
      assert.equal(fetched.profile.i94ExpirationDate, "2027-09-01");
      assert.equal(fetched.profile.visaExpirationDate, "2031-01-01");

      const notFound = await good(rpc(read.token, "tools/call", { name: "get_profile", arguments: { profile: "Unknown Relative" } }));
      assert.equal(notFound.result.isError, true);
      assert.match(notFound.result.content[0].text, /Account A/);
      assert.match(notFound.result.content[0].text, /Visitor MCP/);
      assert.match(notFound.result.content[0].text, /list_profiles/);

      const calBefore = await call(read.token, "get_calendar_export", { profile: "Visitor MCP" });
      assert.match(calBefore.ics, /^BEGIN:VCALENDAR\r\n/);
      // 2 dated plan actions + 2 planning windows (visitor I-94 6mo + passport 12mo) + 2 export-only I-539 events (45-day suggestion, entered I-94).
      // Dateless visa-expiration-info item is intentionally excluded from calendar export.
      assert.equal((calBefore.ics.match(/BEGIN:VEVENT/g) ?? []).length, 6);
      const calText = calBefore.ics.replace(/\r\n /g, "");
      assert.match(calText, /DTSTART;VALUE=DATE:20270901/);
      assert.ok(calText.includes(`UID:visitor-i94-end%3A2027-09-01:window:profile:${created.id}@immigrantos\r\n`));
      assert.ok(!calText.includes("visa-expiration-info"), "visa expiration informational note never creates a calendar due date");
      assert.ok(calText.includes(`UID:i539-recommended-file-by%3A2027-07-18:profile:${created.id}@immigrantos\r\n`));
      assert.ok(calText.includes(`UID:i539-deadline%3A2027-09-01:profile:${created.id}@immigrantos\r\n`));

      for (const [id, date] of [["i539-recommended-file-by%3A2027-07-18", "20270718"], ["i539-deadline%3A2027-09-01", "20270901"]]) {
        const event = calText.split("BEGIN:VEVENT\r\n").find((part) => part.startsWith(`UID:${id}:profile:${created.id}@immigrantos\r\n`));
        assert.match(event, /\r\nDTSTAMP:\d+T\d+Z\r\n/);
        assert.ok(event.includes(`DTSTART;VALUE=DATE:${date}\r\n`));
      }
      assert.deepEqual(Object.keys(calBefore).sort(), ["calendar", "filename", "ics", "limitation", "mimeType"]);
      assert.equal(calBefore.calendar, calBefore.ics);
      const twin = (await good(web(a, "/api/profile", "POST", { displayName: "Same dates", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-09-01", passportExpirationDate: "2029-12-31", visaExpirationDate: "2031-01-01" }))).profile;
      const uids = (ics) => [...ics.replace(/\r\n /g, "").matchAll(/^UID:(.+)$/gm)].map((m) => m[1].trim());
      const twinCalendar = await call(read.token, "get_calendar_export", { profile: twin.id });
      assert.equal(uids(twinCalendar.ics).length, uids(calBefore.ics).length);
      assert.ok(uids(twinCalendar.ics).every((uid) => !uids(calBefore.ics).includes(uid)));
      assert.deepEqual(uids((await call(read.token, "get_calendar_export", { profile: created.id })).ics), uids(calBefore.ics));
      const empty = (await good(web(a, "/api/profile", "POST", { displayName: "No dates", lifecycleStage: "VISITOR" }))).profile;
      assert.deepEqual(await call(read.token, "get_calendar_export", { profile: empty.id }), { available: false, reason: "no-dated-events", limitation: LIMITATION });

      const visitorActions = (await call(read.token, "get_action_plan", { profile: "Visitor MCP" })).actions;
      assert.equal(visitorActions.length, 3);
      const extKey = visitorActions.find((item) => item.id.startsWith("visitor-i94-end:")).id;
      await call(write.token, "set_action_completed", { profile: "Visitor MCP", actionId: extKey, completed: true });
      const afterVisitorComplete = (await call(read.token, "get_action_plan", { profile: created.id })).actions;
      assert.equal(afterVisitorComplete.length, 3);
      assert.equal(afterVisitorComplete.find((item) => item.id === extKey).status, "completed");
      assert.equal(afterVisitorComplete.find((item) => item.id.startsWith("universal-passport-expiry:")).status, "open");
      assert.equal(afterVisitorComplete.find((item) => item.id === "visa-expiration-info:review").dueDate, null);

      // Extension of stay (I-539) workspace: read-only summary; checklist ids toggle via set_action_completed.
      const ext = await call(read.token, "get_extension_helper", { profile: "Visitor MCP" });
      assert.equal(ext.available, true);
      assert.equal(ext.profileId, created.id);
      assert.deepEqual(ext.dates.map((d) => [d.id, d.date]), [["earliest-suggested", "2027-03-01"], ["recommended-file-by", "2027-07-18"], ["deadline", "2027-09-01"]]);
      assert.match(ext.disclaimer, /Not legal advice/);
      assert.doesNotMatch(JSON.stringify(ext), /\$\d/, "no fee amount");
      assert.equal(ext.checklist.length, 16);
      assert.ok(ext.checklist.every((item) => item.status === "open" && item.source.url.startsWith("https://www.uscis.gov/")));
      const letterItem = ext.checklist.find((item) => item.id.endsWith(":statement-letter"));
      await call(write.token, "set_action_completed", { profile: created.id, actionId: letterItem.id, completed: true });
      const extAfter = await call(read.token, "get_extension_helper", { profile: created.id });
      assert.equal(extAfter.checklist.find((item) => item.id === letterItem.id).status, "completed");
      assert.equal(extAfter.progress.done, 1);
      assert.equal((await call(read.token, "get_extension_helper", {})).reason, "not-visitor");
      assert.equal((await call(read.token, "get_action_plan", { profile: created.id })).actions.length, 3, "checklist does not alter the plan");

      const calAfter = await call(read.token, "get_calendar_export", { profile: created.id });
      assert.equal((calAfter.ics.match(/BEGIN:VEVENT/g) ?? []).length, 4, "completed plan action and its window drop; export-only I-539 events stay");
      const primaryCal = await call(read.token, "get_calendar_export", {});
      assert.doesNotMatch(primaryCal.ics, /UID:i539-/, "non-visitor export has no I-539 events");

      const updated = await call(write.token, "update_profile_dates", { profile: "Visitor MCP", i94ExpirationDate: "2028-03-01" });
      assert.equal(updated.profile.i94ExpirationDate, "2028-03-01");
      assert.equal(updated.actions.length, 3);
      const reopenedVisitor = updated.actions.find((item) => item.id.startsWith("visitor-i94-end:"));
      assert.equal(reopenedVisitor.dueDate, "2028-03-01");
      assert.equal(reopenedVisitor.status, "open");
    });
    await t.test("MCP gates admission class in helper, calendar and write paths", async () => {
      const created = (await good(web(a, "/api/profile", "POST", { displayName: "Gate MCP", lifecycleStage: "VISITOR", i94ExpirationDate: "2027-01-06" }))).profile;
      for (const statusSubtype of ["", "B1_B2", "B1/B2", "unknown", "w-t", "w_b", "WT/WB", "B-1", "b 2"]) {
        const confirmed = ["B-1", "b 2"].includes(statusSubtype);
        const updated = await call(write.token, "update_profile_dates", { profile: created.id, statusSubtype });
        assert.match(updated.limitation, /legal deadline/);
        const helper = await call(read.token, "get_extension_helper", { profile: created.id });
        assert.equal(helper.available, confirmed, statusSubtype);
        assert.equal(helper.letter, undefined);
        assert.equal(helper.draft, undefined);
        if (confirmed) {
          assert.equal(helper.requestedUntilDate, null);
          assert.equal(helper.todayBasis, "server-UTC");
          assert.ok(helper.dates.every(d => d.id !== "requested-until"));
        } else {
          assert.equal(helper.dates, undefined);
          assert.equal(helper.checklist, undefined);
          assert.match(helper.message, /cannot use Form I-539|First verify/);
          const rejected = await good(rpc(write.token, "tools/call", { name: "set_action_completed", arguments: { profile: created.id, actionId: "i539:2027-01-06:statement-letter", completed: true } }));
          assert.equal(rejected.result.isError, true);
        }
        const calendar = await call(read.token, "get_calendar_export", { profile: created.id });
        assert.equal(calendar.ics.includes("UID:i539-"), confirmed);
        assert.match(calendar.ics, /visitor-i94-end/, "ordinary saved-date reminder remains");
        assert.doesNotMatch(calendar.ics, /authorized stay ends|recommended file-by date/);
      }
    });
    await t.test("session/Access users manage their own tokens; MCP bypasses only the web bridge", async (t) => {
      const access = accessFixture(t);
      const sessionEnv = { ...access.env, AUTH_MODE: "session", SESSION_SECRET: "s".repeat(64) };
      const jwt = { "Cf-Access-Jwt-Assertion": access.jwt({ email: a }) };
      const login = await web(null, "/auth/access", "GET", undefined, jwt, sessionEnv);
      assert.equal(login.status, 303);
      const cookie = login.headers.get("set-cookie").split(";")[0];
      const created = await good(web(b, "/api/agent-tokens", "POST", { label: "session token", scopes: "read" }, { ...jwt, cookie }, sessionEnv));
      assert.equal((await DB.prepare("SELECT owner FROM agent_tokens WHERE id=?").bind(created.agentToken.id).first()).owner, a);
      assert.equal((await web(a, "/api/agent-tokens", "GET", undefined, {}, sessionEnv)).status, 401);
      // No Access assertion/cookie is needed for a valid agent token.
      assert.ok((await good(rpc(created.token, "tools/list", {}, {}, sessionEnv))).result.tools.length);
      assert.equal((await web(a, "/api/profile", "GET", undefined, { authorization: `Bearer ${created.token}` }, sessionEnv)).status, 401);
      await good(web(null, `/api/agent-tokens?id=${created.agentToken.id}`, "DELETE", undefined, { ...jwt, cookie }, sessionEnv));
      assert.equal((await rpc(created.token, "tools/list", {}, {}, sessionEnv)).status, 401);
    });
  } finally { DB.close(); }
});
