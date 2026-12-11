import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { Miniflare } from "miniflare";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

// Exercise identical real-Worker requests with both adapters. SQLite provides
// socket-free coverage; it does not replace the required Miniflare integration.
async function exercise(t, DB) {
  for (const name of (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8");
    for (const statement of sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) {
      await DB.prepare(statement).run();
    }
  }
  const env = { DB, BUCKET: {}, AGENT_MCP_ENABLED: "true", ASSETS: { fetch: () => new Response("missing", { status: 404 }) } };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const owner = "round2-plan@example.test", other = "round2-other@example.test";
  const request = (who, path, method = "GET", body, headers = {}) => worker.fetch(new Request(`https://test.local${path}`, {
    method, headers: { "oai-authenticated-user-email": who, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  const good = async (response) => {
    const r = await response;
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  const web = (path, method, body, who = owner) => good(request(who, path, method, body));
  const a = (await web("/api/profile", "PUT", { displayName: "Primary", lifecycleStage: "GREEN_CARD" })).profile;
  const b = (await web("/api/profile", "POST", { displayName: "Member B", lifecycleStage: "GREEN_CARD" })).profile;
  const c = (await web("/api/profile", "PUT", { displayName: "Other", lifecycleStage: "GREEN_CARD" }, other)).profile;
  const token = (await web("/api/agent-tokens", "POST", { label: "Fixture", scopes: "write" })).token;
  const rpc = (name, args) => good(request(owner, "/mcp", "POST", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  }, { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" }));
  const mcp = async (name, args) => {
    const r = await rpc(name, args);
    assert.equal(r.result?.isError, false, JSON.stringify(r));
    return r.result.structuredContent;
  };
  const key = "gc-case-receipts:review";
  const plan = async (profile) => (await web(`/api/plan?profileId=${profile.id}`)).plan;
  const receipts = (p) => p.items.find((i) => i.id === key);
  const mcpReceipt = async (profile) => (await mcp("get_action_plan", { profile: profile.id })).actions.find((i) => i.id === key);

  await t.test("web/MCP zero → one → zero cases preserves completion and rejects hidden completion writes", async () => {
    const initial = await plan(a);
    assert.equal(receipts(initial).completed, false);
    assert.equal((await mcpReceipt(a)).status, "open");
    await web("/api/actions", "POST", { profileId: a.id, actionKey: key, completed: true });
    const before = (await DB.prepare("SELECT * FROM completed_actions WHERE owner = ? AND profile_id = ?").bind(owner, a.id).all()).results;
    const saved = (await web("/api/cases", "POST", { profileId: a.id, receiptNumber: "IOE1234567890" })).case;
    const hidden = await plan(a);
    assert.equal(receipts(hidden), undefined);
    assert.equal(await mcpReceipt(a), undefined);
    assert.deepEqual(hidden.items, initial.items.filter((i) => i.id !== key));
    assert.deepEqual(hidden.missingFields, initial.missingFields);
    for (const completed of [true, false]) {
      const rejected = await request(owner, "/api/actions", "POST", { profileId: a.id, actionKey: key, completed });
      assert.equal(rejected.status, 400);
      assert.match((await rejected.json()).error, /This action changed/);
      const rejectedMcp = await rpc("set_action_completed", { profile: a.id, actionId: key, completed });
      assert.equal(rejectedMcp.result.isError, true);
      assert.match(rejectedMcp.result.content[0].text, /This action changed/);
    }
    assert.deepEqual((await DB.prepare("SELECT * FROM completed_actions WHERE owner = ? AND profile_id = ?").bind(owner, a.id).all()).results, before);
    await web(`/api/cases?id=${saved.id}&profileId=${a.id}`, "DELETE");
    assert.equal(receipts(await plan(a)).completed, true);
    assert.equal((await mcpReceipt(a)).status, "completed");
  });

  await t.test("another profile's or owner's case does not hide the primary profile item", async () => {
    await web("/api/cases", "POST", { profileId: c.id, receiptNumber: "IOE1234567891" }, other);
    assert.ok(receipts(await plan(a)));
    assert.ok(await mcpReceipt(a));
    const savedB = (await web("/api/cases", "POST", { profileId: b.id, receiptNumber: "IOE1234567892" })).case;
    assert.equal(receipts(await plan(b)), undefined);
    assert.equal(await mcpReceipt(b), undefined);
    assert.ok(receipts(await plan(a)));
    assert.ok(await mcpReceipt(a));
    assert.equal((await web("/api/cases")).cases.length, 0);
    await web(`/api/cases?id=${savedB.id}&profileId=${b.id}`, "DELETE");
    assert.equal(receipts(await plan(b)).completed, false);
  });

  await t.test("legacy cases count only for their owner's primary profile, exactly as listCases", async () => {
    await DB.prepare("INSERT INTO tracked_cases (id, owner, receipt_number) VALUES (?, ?, ?)").bind("legacy-other", other, "IOE1234567893").run();
    assert.ok(receipts(await plan(a)));
    await DB.prepare("INSERT INTO tracked_cases (id, owner, receipt_number) VALUES (?, ?, ?)").bind("legacy-primary", owner, "IOE1234567894").run();
    assert.equal((await web("/api/cases")).cases.length, 1);
    assert.equal((await web(`/api/cases?profileId=${b.id}`)).cases.length, 0);
    assert.equal(receipts(await plan(a)), undefined);
    assert.equal(await mcpReceipt(a), undefined);
    assert.ok(receipts(await plan(b)));
    assert.ok(await mcpReceipt(b));
    assert.equal((await request(owner, "/api/actions", "POST", { profileId: a.id, actionKey: key, completed: true })).status, 400);
    await web("/api/cases?id=legacy-primary", "DELETE");
    assert.equal(receipts(await plan(a)).completed, true);
  });
}

test("saved-case-aware plans through Worker with SQLite", async (t) => {
  const DB = sqliteD1();
  try { await exercise(t, DB); } finally { DB.close(); }
});

test("saved-case-aware plans through Worker with Miniflare D1", async (t) => {
  const mf = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('test'); } }", d1Databases: ["DB"] });
  try { await exercise(t, await mf.getD1Database("DB")); } finally { await mf.dispose(); }
});
