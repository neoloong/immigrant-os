import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac } from "node:crypto";
import { Miniflare } from "miniflare";
import worker from "../dist/server/index.js";

test("account deletion commits atomically with actual local Miniflare D1 and R2 bindings", async (t) => {
  const background = [];
  const mf = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('synthetic only'); } }", d1Databases: ["DB"], r2Buckets: ["BUCKET"] });
  try {
    const DB = await mf.getD1Database("DB"), BUCKET = await mf.getR2Bucket("BUCKET");
    const secret = "local-only-deletion-binding-test-secret".repeat(2);
    const owner = "native-delete@example.test", other = "native-keep@example.test", session = "synthetic-session";
    const signed = `${session}.${createHmac("sha256", secret).update(session).digest("base64url")}`;
    const env = { DB, BUCKET, AUTH_MODE: "session", SESSION_SECRET: secret, BRANDED_LOGIN_ENABLED: "true", AGENT_MCP_ENABLED: "true" };
    const call = (path, method = "GET", input) => worker.fetch(new Request(`https://local.example.test${path}`, {
      method, headers: { cookie: `immigrant_session=${signed}`, origin: "https://local.example.test", ...(input instanceof FormData ? {} : { "content-type": "application/json" }) },
      body: input === undefined ? undefined : input instanceof FormData ? input : JSON.stringify(input),
    }), env, { waitUntil(promise) { background.push(promise); }, passThroughOnException() {} });
    // A signed but absent session initializes only the local schema, then fails.
    assert.equal((await call("/api/profile")).status, 401);
    await DB.prepare("INSERT INTO sessions(id,owner,expires_at) VALUES(?,?,'2099-01-01')").bind(session, owner).run();
    const saved = await call("/api/profile", "PUT", { lifecycleStage: "F1", displayName: "Synthetic only", passportExpirationDate: "2027-04-15" });
    assert.equal(saved.status, 200); const profile = (await saved.json()).profile;
    const form = new FormData(); form.set("file", new File(["%PDF-1.4\nsynthetic only"], "synthetic.pdf", { type: "application/pdf" }));
    assert.equal((await call("/api/documents", "POST", form)).status, 201);
    assert.equal((await call("/api/cases", "POST", { receiptNumber: "IOE0000000000" })).status, 201);
    assert.equal((await call("/api/agent-tokens", "POST", { label: "Synthetic", scopes: "read" })).status, 201);
    await DB.prepare("INSERT INTO completed_actions(id,owner,profile_id,action_key) VALUES('action',?,?,'synthetic')").bind(owner, profile.id).run();
    await DB.prepare("INSERT INTO case_status_events(id,owner,case_id,status_text) VALUES('event',?,'orphan','Synthetic')").bind(owner).run();
    await DB.prepare("INSERT INTO assistant_usage(owner,day,count) VALUES(?,'2026-12-12',1)").bind(owner).run();
    await DB.prepare("INSERT INTO login_codes(id,email,code_hash,expires_at) VALUES('login',?,'synthetic','2099-01-01')").bind(owner).run();
    await DB.prepare("INSERT INTO waitlist(id,email) VALUES('waitlist',?)").bind(owner).run();
    await DB.prepare("INSERT INTO profiles(id,owner,lifecycle_stage) VALUES('other',?,'F1')").bind(other).run();
    const prefix = createHash("sha256").update(owner).digest("hex") + "/";
    const otherKey = createHash("sha256").update(other).digest("hex") + "/keep";
    await BUCKET.put(prefix + "orphan", "synthetic orphan"); await BUCKET.put(otherKey, "synthetic other");
    const id = "synthetic-challenge", code = "654321";
    await DB.prepare("INSERT INTO account_deletion_codes(owner,id,session_hash,code_hash,expires_at,window_start,sent_at) VALUES(?,?,?,?,?,'2026-12-12','2026-12-12')").bind(owner, id,
      createHmac("sha256", secret).update(`deletion-session:v1:${signed}`).digest("hex"),
      createHmac("sha256", secret).update(`account-deletion:v1:${id}:${owner}:${code}`).digest("hex"),
      new Date(Date.now() + 600000).toISOString()).run();
    await t.test("busy write guard fails closed in real D1 and stale lock recovers", async () => {
      const before = await DB.prepare("SELECT * FROM profiles WHERE owner=?").bind(owner).all();
      await DB.prepare("UPDATE account_deletion_codes SET busy=1, claimed_at=? WHERE owner=?").bind(new Date().toISOString(), owner).run();
      const blocked = await call("/api/profile", "PUT", { lifecycleStage: "F1", displayName: "Must not persist" });
      assert.equal(blocked.status, 500);
      assert.deepEqual((await DB.prepare("SELECT * FROM profiles WHERE owner=?").bind(owner).all()).results, before.results);
      await DB.prepare("UPDATE account_deletion_codes SET claimed_at=? WHERE owner=?").bind(new Date(Date.now() - 11 * 60_000).toISOString(), owner).run();
      assert.equal((await call("/api/profile", "PUT", { lifecycleStage: "F1", displayName: "Recovered synthetic" })).status, 200);
      assert.equal((await DB.prepare("SELECT display_name FROM profiles WHERE owner=?").bind(owner).first()).display_name, "Recovered synthetic");
      // Leave the stale busy claim for the deletion below to reclaim.
    });
    const logs = [];
    t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));
    const response = await call("/api/account-deletion", "POST", { code, confirmation: "DELETE" });
    assert.equal(response.status, 200, await response.clone().text()); assert.equal((await response.json()).ok, true);
    for (const table of ["profiles", "documents", "tracked_cases", "case_status_events", "sessions", "completed_actions", "agent_tokens", "assistant_usage", "account_deletion_codes", "document_uploads", "login_codes", "waitlist"]) {
      const column = ["login_codes", "waitlist"].includes(table) ? "email" : "owner";
      assert.equal((await DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column}=?`).bind(owner).first()).n, 0, table);
    }
    assert.deepEqual((await BUCKET.list({ prefix })).objects, []);
    assert.equal(await (await BUCKET.get(otherKey)).text(), "synthetic other");
    assert.equal((await DB.prepare("SELECT count(*) AS n FROM profiles WHERE owner=?").bind(other).first()).n, 1);
    assert.equal((await call("/api/profile")).status, 401);
    await Promise.all(background);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /^account_deletion_confirmation_mail_failed completed_at=\d{4}-\d\d-\d\dT[\d:.]+Z reason=Error$/);
    assert.ok(!logs[0].includes(owner) && !logs[0].includes("Recovered synthetic"));
  } finally {
    await Promise.allSettled(background);
    await mf.dispose();
  }
});
