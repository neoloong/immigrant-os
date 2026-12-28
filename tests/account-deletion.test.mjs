import assert from "node:assert/strict";
import test from "node:test";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

let deliver;
globalThis.fetch = async (url, options) => {
  assert.equal(String(url), "https://api.resend.com/emails", "no real network permitted");
  return deliver(JSON.parse(options.body));
};
const { default: worker } = await import("../dist/server/index.js");
const secret = "synthetic-deletion-session-secret-only".repeat(2);
const origin = "https://immigrantos.com";
const background = [];
const ctx = { waitUntil(promise) { background.push(promise); }, passThroughOnException() {} };
const settle = () => Promise.all(background.splice(0));
const confirmations = (sent) => sent.filter((mail) => mail.subject === "Immigrant OS account deleted");
const prefix = (owner) => createHash("sha256").update(owner).digest("hex") + "/";
const accountTables = ["profiles", "documents", "tracked_cases", "case_status_events", "sessions", "completed_actions", "agent_tokens", "assistant_usage", "account_deletion_codes", "document_uploads"];

async function fixture(t) {
  t.after(settle);
  const DB = sqliteD1(); t.after(() => DB.close());
  for (const file of (await readdir(new URL("../drizzle", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  const objects = new Map(); const sent = []; let failure = "";
  deliver = async (body) => { sent.push(body); return Response.json({ id: "synthetic-mail" }); };
  const BUCKET = {
    async list({ prefix: keyPrefix, cursor }) {
      if (failure === "list") throw Error("synthetic list failure");
      const keys = [...objects.keys()].filter((k) => k.startsWith(keyPrefix)).sort();
      const offset = Number(cursor || 0); const page = keys.slice(offset, offset + 2);
      return { objects: page.map((key) => ({ key })), truncated: keys.length > offset + 2, cursor: String(offset + 2) };
    },
    async delete(input) {
      for (const key of Array.isArray(input) ? input : [input]) {
        if (failure === "delete" && key.includes("recorded")) throw Error("synthetic delete failure");
        objects.delete(key);
      }
    },
    async put(key, value) { objects.set(key, value); },
    async get(key) { return objects.has(key) ? { body: new Blob([objects.get(key)]).stream() } : null; },
  };
  const env = { AUTH_MODE: "session", SESSION_SECRET: secret, BRANDED_LOGIN_ENABLED: "true", AGENT_MCP_ENABLED: "true", RESEND_API_KEY: "synthetic-only", DB, BUCKET, ASSETS: { fetch: () => new Response(null, { status: 404 }) } };
  async function seed(owner) {
    const id = randomUUID();
    await DB.prepare("INSERT INTO sessions(id,owner,expires_at) VALUES(?,?,?)").bind(id, owner, "2099-01-01").run();
    await DB.prepare("INSERT INTO profiles(id,owner,lifecycle_stage,is_primary) VALUES(?,?,'F1',1)").bind(owner, owner).run();
    await DB.prepare("INSERT INTO documents(id,owner,filename,mime_type,size_bytes,object_key) VALUES(?,?,'synthetic.pdf','application/pdf',4,?)").bind(owner, owner, prefix(owner) + "recorded/file.pdf").run();
    await DB.prepare("INSERT INTO tracked_cases(id,owner,receipt_number) VALUES(?,?,'IOE0000000000')").bind(owner, owner).run();
    await DB.prepare("INSERT INTO case_status_events(id,owner,case_id,status_text) VALUES(?,?,?,'Synthetic status')").bind(owner, owner, owner).run();
    await DB.prepare("INSERT INTO completed_actions(id,owner,action_key) VALUES(?,?,'synthetic')").bind(owner, owner).run();
    const token = "ios_" + createHash("sha256").update(owner).digest("hex");
    await DB.prepare("INSERT INTO agent_tokens(id,owner,token_hash,label,scopes,created_at,expires_at) VALUES(?,?,?,'Synthetic','write','2026-01-01','2099-01-01')").bind(owner, owner, createHash("sha256").update(token).digest("hex")).run();
    await DB.prepare("INSERT INTO assistant_usage(owner,day,count) VALUES(?,'2026-12-12',2)").bind(owner).run();
    await DB.prepare("INSERT INTO login_codes(id,email,code_hash,expires_at) VALUES(?,?,'synthetic','2099-01-01')").bind(owner, owner).run();
    await DB.prepare("INSERT INTO waitlist(id,email,status) VALUES(?,?,'approved')").bind(owner, owner).run();
    for (const key of ["recorded/file.pdf", "orphan-a/file.pdf", "orphan-b/file.pdf"]) objects.set(prefix(owner) + key, "synthetic only");
    return { owner, token, cookie: `immigrant_session=${id}.${createHmac("sha256", secret).update(id).digest("base64url")}` };
  }
  const a = await seed("delete-a@example.test"), b = await seed("keep-b@example.test");
  await DB.prepare("INSERT INTO assistant_usage(owner,day,count) VALUES('*global*','2026-12-12',4)").run();
  const call = (path, { who = a, method = "POST", body = {}, headers = {} } = {}) => worker.fetch(new Request(origin + path, {
    method, headers: { ...(who ? { cookie: who.cookie } : {}), "content-type": "application/json", origin, ...headers }, body: ["GET", "HEAD"].includes(method) ? undefined : JSON.stringify(body),
  }), env, ctx);
  async function code(who = a) {
    const response = await call("/api/account-deletion/code", { who }); assert.equal(response.status, 200, await response.clone().text());
    const mail = sent.at(-1); assert.equal(mail.to[0], who.owner); assert.match(mail.subject, /deletion/);
    return /\b(\d{6})\b/.exec(mail.text)[1];
  }
  async function counts(owner) {
    const result = {};
    for (const table of [...accountTables, "login_codes", "waitlist"]) result[table] = (await DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${["login_codes", "waitlist"].includes(table) ? "email" : "owner"} = ?`).bind(owner).first()).n;
    return result;
  }
  return { DB, BUCKET, env, objects, sent, a, b, call, code, counts, fail: (value) => { failure = value; } };
}
const deletion = (f, code, options = {}) => f.call("/api/account-deletion", { body: { code, confirmation: "DELETE" }, ...options });

test("deletion: full schema and paginated R2 scope, second owner untouched, cookie and token invalidated", async (t) => {
  const f = await fixture(t); const code = await f.code();
  // Seed a stale upload marker (older than the 15 minute window, so it does
  // not block deletion) for both owners: every owner-scoped table must hold a
  // row for the deleted owner before the call and none after it.
  for (const who of [f.a, f.b]) await f.DB.prepare("INSERT INTO document_uploads(id,owner,object_key,created_at) VALUES(?,?,?,?)")
    .bind(`upload-${who.owner}`, who.owner, prefix(who.owner) + "recorded/file.pdf", ago(20)).run();
  assert.equal((await f.counts(f.a.owner)).document_uploads, 1, "the deleted owner has an upload marker row");
  assert.equal((await f.counts(f.b.owner)).document_uploads, 1, "the other owner has an upload marker row");
  const before = await f.counts(f.b.owner); const otherObjects = [...f.objects].filter(([key]) => key.startsWith(prefix(f.b.owner)));
  const response = await deletion(f, code); assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await response.json()).ok, true); assert.match(response.headers.get("set-cookie"), /immigrant_session=;.*Max-Age=0/);
  for (const [table, count] of Object.entries(await f.counts(f.a.owner))) assert.equal(count, 0, table);
  assert.deepEqual(await f.counts(f.b.owner), before); assert.deepEqual([...f.objects], otherObjects);
  assert.equal((await f.DB.prepare("SELECT count FROM assistant_usage WHERE owner='*global*'").first()).count, 4);
  assert.equal((await f.call("/api/profile", { method: "GET" })).status, 401);
  assert.equal((await f.call("/mcp", { headers: { authorization: `Bearer ${f.a.token}` }, body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status, 401);
  assert.equal((await deletion(f, code)).status, 401, "a completed deletion cannot replay using a dead session");
  const schema = await readFile(new URL("../db/schema.ts", import.meta.url), "utf8");
  const names = [...schema.matchAll(/sqliteTable\(\s*"([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(names, [...accountTables, "login_codes", "waitlist"].sort(), "new tables require a deletion-scope decision");
});

test("deletion: anonymous, bearer-only, spoofed owner and cross-site requests rejected", async (t) => {
  const f = await fixture(t);
  for (const headers of [{}, { "oai-authenticated-user-email": f.a.owner }, { authorization: `Bearer ${f.a.token}` }]) assert.equal((await f.call("/api/account-deletion/code", { who: null, headers })).status, 401);
  for (const path of ["/api/account-deletion", "/api/account-deletion/code"]) {
    assert.equal((await f.call(path, { headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await f.call(path, { headers: { origin: "null", "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal((await f.call(path, { body: { owner: f.b.owner } })).status, 400);
    assert.equal((await f.call(path, { method: "GET" })).status, 405);
  }
  assert.equal((await f.counts(f.a.owner)).profiles, 1);
});

test("deletion: typed confirmation, wrong code, expiry, purpose and session binding", async (t) => {
  const f = await fixture(t); const code = await f.code();
  assert.equal((await deletion(f, code, { body: { code, confirmation: "delete" } })).status, 400);
  assert.equal((await deletion(f, code === "000000" ? "000001" : "000000")).status, 400);
  assert.equal((await deletion(f, code, { who: f.b })).status, 400);
  const id = randomUUID(); await f.DB.prepare("INSERT INTO sessions(id,owner,expires_at) VALUES(?,?,'2099-01-01')").bind(id, f.a.owner).run();
  const anotherSession = { cookie: `immigrant_session=${id}.${createHmac("sha256", secret).update(id).digest("base64url")}` };
  assert.equal((await deletion(f, code, { who: anotherSession })).status, 400);
  assert.equal((await f.call("/auth/login/verify", { body: { email: f.a.owner, code } })).status, 401, "deletion code never signs in");
  await f.DB.prepare("UPDATE account_deletion_codes SET expires_at='2000-01-01' WHERE owner=?").bind(f.a.owner).run();
  assert.equal((await deletion(f, code)).status, 400);
  assert.equal((await f.counts(f.a.owner)).profiles, 1);
});

test("deletion: durable send throttle and five concurrent attempts", async (t) => {
  const f = await fixture(t); const code = await f.code();
  assert.equal((await f.call("/api/account-deletion/code")).status, 429);
  for (let i = 0; i < 4; i++) {
    await f.DB.prepare("UPDATE account_deletion_codes SET sent_at='2000-01-01' WHERE owner=?").bind(f.a.owner).run();
    await f.code();
  }
  await f.DB.prepare("UPDATE account_deletion_codes SET sent_at='2000-01-01' WHERE owner=?").bind(f.a.owner).run();
  assert.equal((await f.call("/api/account-deletion/code")).status, 429);
  const latest = /\b(\d{6})\b/.exec(f.sent.at(-1).text)[1];
  await Promise.all(Array.from({ length: 8 }, () => deletion(f, latest === "000000" ? "000001" : "000000")));
  assert.equal((await f.DB.prepare("SELECT attempts FROM account_deletion_codes WHERE owner=?").bind(f.a.owner).first()).attempts, 5);
  assert.equal((await deletion(f, code)).status, 400);
  assert.equal((await deletion(f, latest)).status, 400);
});

for (const failure of ["list", "delete", "database"]) test(`deletion: ${failure} failure is honest, preserves account/session, and retry is idempotent`, async (t) => {
  const f = await fixture(t); const code = await f.code();
  if (failure === "database") f.DB.exec("CREATE TRIGGER fail_deletion BEFORE DELETE ON profiles BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;");
  else f.fail(failure);
  const before = await f.counts(f.a.owner);
  const response = await deletion(f, code); assert.equal(response.status, 503);
  assert.equal(response.headers.get("set-cookie"), null); const body = await response.json(); assert.equal(body.ok, undefined); assert.match(body.error, /did not finish.*retry/);
  assert.deepEqual(await f.counts(f.a.owner), before, "all D1 deletions roll back together");
  assert.equal((await f.call("/api/profile", { method: "GET" })).status, 200);
  assert.equal((await f.call("/api/profile", { method: "PUT", body: { lifecycleStage: "F1", displayName: "Still usable" } })).status, 200);
  if (failure === "database") f.DB.exec("DROP TRIGGER fail_deletion"); else f.fail("");
  assert.equal((await deletion(f, code)).status, 200);
  assert.equal([...f.objects.keys()].filter((key) => key.startsWith(prefix(f.a.owner))).length, 0);
});

test("deletion: mail failure invalidates code, keeps throttle, and never logs secrets", async (t) => {
  const f = await fixture(t); deliver = async () => new Response(null, { status: 503 });
  const logs = []; t.mock.method(console, "error", (...args) => logs.push(args)); t.mock.method(console, "info", (...args) => logs.push(args));
  const response = await f.call("/api/account-deletion/code"); assert.equal(response.status, 503);
  const row = await f.DB.prepare("SELECT * FROM account_deletion_codes WHERE owner=?").bind(f.a.owner).first();
  assert.ok(row.expires_at <= new Date().toISOString()); assert.equal(row.sends, 1); assert.deepEqual(logs, []);
});

test("deletion: blocks while upload is in flight; deletion lock rejects normal and agent writes", async (t) => {
  const f = await fixture(t); const code = await f.code();
  let release; let began; const started = new Promise((resolve) => { began = resolve; });
  const original = f.BUCKET.put; f.BUCKET.put = async (...args) => { began(); await new Promise((resolve) => { release = resolve; }); return original(...args); };
  const form = new FormData(); form.set("file", new File(["%PDF-1.4\nsynthetic"], "synthetic.pdf", { type: "application/pdf" }));
  const upload = worker.fetch(new Request(origin + "/api/documents", { method: "POST", headers: { cookie: f.a.cookie, origin }, body: form }), f.env, ctx);
  await started; assert.equal((await deletion(f, code)).status, 409);
  release(); assert.equal((await upload).status, 201);
  await f.DB.prepare("UPDATE account_deletion_codes SET busy=1, claimed_at=? WHERE owner=?").bind(new Date().toISOString(), f.a.owner).run();
  assert.equal((await f.call("/api/profile", { method: "POST", body: { lifecycleStage: "F1", displayName: "Blocked" } })).status, 500);
  assert.equal((await f.counts(f.a.owner)).profiles, 1);
  assert.equal((await f.call("/mcp", { headers: { authorization: `Bearer ${f.a.token}`, accept: "application/json, text/event-stream" }, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_case", arguments: { receiptNumber: "IOE1111111111" } } } })).status, 503);
  assert.equal((await f.counts(f.a.owner)).tracked_cases, 1);
  await f.DB.prepare("UPDATE account_deletion_codes SET busy=0 WHERE owner=?").bind(f.a.owner).run();
  assert.equal((await deletion(f, code)).status, 200);
});

test("public deletion/support routes are unauthenticated, read-only, script-free and use safe sign-in steps", async (t) => {
  const f = await fixture(t);
  for (const path of ["/support", "/delete-account"]) {
    const response = await f.call(path, { who: null, method: "GET" }); assert.equal(response.status, 200);
    const html = await response.text(); assert.match(html, /neoloong@gmail.com/); assert.doesNotMatch(html, /<script|delete-a@example|return_to|no tracking/i);
    assert.match(response.headers.get("content-security-policy"), /(?:^|;\s*)default-src 'none'(?:;|$)/);
    assert.match(response.headers.get("content-security-policy"), /(?:^|;\s*)img-src 'self'(?:;|$)/);
    assert.equal((await f.call(path, { who: null })).status, 405);
    assert.equal(await (await f.call(path, { method: "HEAD", who: null })).text(), "");
  }
  const html = await (await f.call("/delete-account", { who: null, method: "GET" })).text();
  assert.match(html, /href="\/auth\/login"/); assert.match(html, /href="\/auth\/login\?next=settings"/); assert.doesNotMatch(html, /href="\/#\/settings"/); assert.match(html, /backups/);
});

test("deletion: an authenticated write already reading its body cannot recreate data after deletion", async (t) => {
  const f = await fixture(t); const code = await f.code();
  let controller; let reached;
  const reading = new Promise((resolve) => { reached = resolve; });
  const body = new ReadableStream({ start(value) { controller = value; }, pull() { reached(); } });
  const pending = worker.fetch(new Request(origin + "/api/profile", {
    method: "POST", headers: { cookie: f.a.cookie, origin, "content-type": "application/json" }, body, duplex: "half",
  }), f.env, ctx);
  await reading;
  // Let routing/auth reach the blocked JSON body read.
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await deletion(f, code)).status, 200);
  controller.enqueue(new TextEncoder().encode(JSON.stringify({ lifecycleStage: "F1", displayName: "Must not survive" }))); controller.close();
  const response = await pending; assert.ok([401, 500].includes(response.status));
  assert.equal((await f.counts(f.a.owner)).profiles, 0);
});

test("deletion: corrupted file metadata fails closed and never removes a second owner's object", async (t) => {
  const f = await fixture(t); const code = await f.code();
  await f.DB.prepare("UPDATE documents SET object_key=? WHERE owner=?").bind(prefix(f.b.owner) + "recorded/file.pdf", f.a.owner).run();
  assert.equal((await deletion(f, code)).status, 503);
  assert.equal(f.objects.size, 6);
  assert.equal((await f.counts(f.b.owner)).documents, 1);
});

test("deletion: a session revoked during upload cannot strand the finished upload marker", async (t) => {
  const f = await fixture(t);
  let release; let began; const started = new Promise((resolve) => { began = resolve; });
  const put = f.BUCKET.put; f.BUCKET.put = async (...args) => { began(); await new Promise((resolve) => { release = resolve; }); return put(...args); };
  const form = new FormData(); form.set("file", new File(["%PDF-1.4\nsynthetic"], "late.pdf", { type: "application/pdf" }));
  const upload = worker.fetch(new Request(origin + "/api/documents", { method: "POST", headers: { cookie: f.a.cookie, origin }, body: form }), f.env, ctx);
  await started;
  await f.DB.prepare("DELETE FROM sessions WHERE owner=?").bind(f.a.owner).run();
  release(); assert.equal((await upload).status, 500);
  assert.equal((await f.counts(f.a.owner)).document_uploads, 0);
  assert.equal((await f.counts(f.a.owner)).documents, 1);
  assert.equal(f.objects.size, 6, "failed late upload was removed without touching existing objects");
});

const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const profileWrite = (f) => f.call("/api/profile", { method: "PUT", body: { lifecycleStage: "F1", displayName: "Recovered" } });

test("deletion: stale lock restores writes and resend without reviving an expired code", async (t) => {
  const f = await fixture(t); const oldCode = await f.code();
  await f.DB.prepare("UPDATE account_deletion_codes SET busy=1, claimed_at=?, sent_at=?, expires_at=? WHERE owner=?")
    .bind(ago(11), ago(12), ago(1), f.a.owner).run();
  assert.equal((await profileWrite(f)).status, 200);
  assert.equal((await deletion(f, oldCode)).status, 400, "expiry still applies to abandoned challenges");
  const code = await f.code();
  const row = await f.DB.prepare("SELECT * FROM account_deletion_codes WHERE owner=?").bind(f.a.owner).first();
  assert.equal(row.busy, 0); assert.equal(row.claimed_at, null); assert.equal(row.sends, 2);
  assert.equal((await deletion(f, code)).status, 200);
});

test("deletion: valid code can reclaim a stale lock; fresh locks still block writes and resends", async (t) => {
  const f = await fixture(t); const code = await f.code();
  await f.DB.prepare("UPDATE account_deletion_codes SET busy=1, claimed_at=?, sent_at=? WHERE owner=?").bind(ago(9), ago(12), f.a.owner).run();
  assert.equal((await profileWrite(f)).status, 500);
  assert.equal((await f.call("/api/account-deletion/code")).status, 429);
  assert.equal((await deletion(f, code)).status, 400);
  await f.DB.prepare("UPDATE account_deletion_codes SET claimed_at=? WHERE owner=?").bind(ago(11), f.a.owner).run();
  assert.equal((await deletion(f, code)).status, 200);
});

test("deletion: stale lock does not reset send or verification limits", async (t) => {
  const f = await fixture(t); const code = await f.code();
  await f.DB.prepare("UPDATE account_deletion_codes SET busy=1, claimed_at=?, sent_at=?, sends=5, attempts=5 WHERE owner=?").bind(ago(11), ago(12), f.a.owner).run();
  assert.equal((await f.call("/api/account-deletion/code")).status, 429);
  assert.equal((await deletion(f, code)).status, 400);
  assert.equal((await f.counts(f.a.owner)).profiles, 1);
});

test("deletion: fresh upload marker blocks, stale marker and orphan object are swept", async (t) => {
  const f = await fixture(t); const code = await f.code();
  const key = prefix(f.a.owner) + "stranded/file.pdf"; f.objects.set(key, "synthetic");
  await f.DB.prepare("INSERT INTO document_uploads(id,owner,object_key,created_at) VALUES('stranded',?,?,?)").bind(f.a.owner, key, ago(14)).run();
  assert.equal((await deletion(f, code)).status, 409);
  assert.ok(f.objects.has(key));
  await f.DB.prepare("UPDATE document_uploads SET created_at=? WHERE owner=?").bind(ago(16), f.a.owner).run();
  assert.equal((await deletion(f, code)).status, 200);
  assert.equal(f.objects.has(key), false);
  assert.equal((await f.counts(f.a.owner)).document_uploads, 0);
  assert.equal((await f.counts(f.b.owner)).profiles, 1);
});

test("deletion: R2 deletes at most 1000 keys per binding call", async (t) => {
  const f = await fixture(t); const code = await f.code(); const batches = [];
  for (let i = 0; i < 2000; i++) f.objects.set(prefix(f.a.owner) + `bulk/${i}`, "synthetic");
  const remove = f.BUCKET.delete;
  f.BUCKET.delete = async (keys) => { assert.ok(Array.isArray(keys)); batches.push(keys.length); return remove(keys); };
  assert.equal((await deletion(f, code)).status, 200);
  assert.deepEqual(batches, [1000, 1000, 3]);
  assert.equal(f.objects.size, 3, "second owner's files remain");
});

for (const replacement of [false, true]) test(`deletion: expired invocation cannot commit or release a ${replacement ? "replacement" : "stale"} claim`, async (t) => {
  const f = await fixture(t); const code = await f.code();
  const list = f.BUCKET.list; let changed = false; const claimedAt = replacement ? new Date(Date.now() + 1000).toISOString() : ago(11);
  f.BUCKET.list = async (options) => {
    const result = await list(options);
    if (!changed) { changed = true; await f.DB.prepare("UPDATE account_deletion_codes SET claimed_at=? WHERE owner=?").bind(claimedAt, f.a.owner).run(); }
    return result;
  };
  assert.equal((await deletion(f, code)).status, 503);
  const row = await f.DB.prepare("SELECT busy, claimed_at FROM account_deletion_codes WHERE owner=?").bind(f.a.owner).first();
  assert.equal(row.busy, 1); assert.equal(row.claimed_at, claimedAt);
  assert.equal((await f.counts(f.a.owner)).profiles, 1); assert.equal(f.objects.size, 6);
});

test("upload: expired marker rejects a late put and cleans its object without publishing metadata", async (t) => {
  const f = await fixture(t); const put = f.BUCKET.put;
  f.BUCKET.put = async (...args) => {
    await f.DB.prepare("UPDATE document_uploads SET created_at=? WHERE owner=?").bind(ago(16), f.a.owner).run();
    return put(...args);
  };
  const form = new FormData(); form.set("file", new File(["%PDF-1.4\nsynthetic"], "late.pdf", { type: "application/pdf" }));
  const response = await worker.fetch(new Request(origin + "/api/documents", { method: "POST", headers: { cookie: f.a.cookie, origin }, body: form }), f.env, ctx);
  assert.equal(response.status, 500);
  assert.equal((await f.counts(f.a.owner)).documents, 1);
  assert.equal((await f.counts(f.a.owner)).document_uploads, 0); assert.equal(f.objects.size, 6);
});

test("upload: marker-release failure reports the saved file and deletion recovers after expiry", async (t) => {
  const f = await fixture(t);
  f.DB.exec("CREATE TRIGGER fail_marker_release BEFORE DELETE ON document_uploads BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;");
  const form = new FormData(); form.set("file", new File(["%PDF-1.4\nsynthetic"], "saved.pdf", { type: "application/pdf" }));
  const response = await worker.fetch(new Request(origin + "/api/documents", { method: "POST", headers: { cookie: f.a.cookie, origin }, body: form }), f.env, ctx);
  assert.equal(response.status, 201); assert.equal((await response.json()).document.filename, "saved.pdf");
  assert.equal((await f.counts(f.a.owner)).documents, 2); assert.equal(f.objects.size, 7);
  assert.equal((await f.counts(f.a.owner)).document_uploads, 1);
  f.DB.exec("DROP TRIGGER fail_marker_release");
  const code = await f.code(); assert.equal((await deletion(f, code)).status, 409);
  await f.DB.prepare("UPDATE document_uploads SET created_at=? WHERE owner=?").bind(ago(16), f.a.owner).run();
  assert.equal((await deletion(f, code)).status, 200);
  assert.equal(f.objects.size, 3);
});

test("write guard: session lookup outage returns a private 503 without running the route", async (t) => {
  const f = await fixture(t);
  // Dispatch has no earlier session read; this isolates the guard's lookup.
  f.env.AUTH_MODE = "dispatch";
  const prepare = f.DB.prepare;
  f.DB.prepare = (sql) => { if (/select .* from "sessions"/i.test(sql)) throw Error("synthetic D1 outage"); return prepare(sql); };
  for (const method of ["GET", "HEAD", "PUT"]) {
    const response = await f.call("/api/profile", { method, headers: { "oai-authenticated-user-email": f.a.owner } });
    assert.equal(response.status, 503); assert.match(response.headers.get("cache-control"), /private, no-store/);
  }
  f.DB.prepare = prepare;
  assert.equal((await f.DB.prepare("SELECT display_name FROM profiles WHERE owner=?").bind(f.a.owner).first()).display_name, "");
});

test("deletion: losing the lease during R2 deletion fences the final D1 transaction", async (t) => {
  const f = await fixture(t); const code = await f.code(); const before = await f.counts(f.a.owner);
  const remove = f.BUCKET.delete; const replacementClaim = new Date(Date.now() + 1000).toISOString();
  f.BUCKET.delete = async (keys) => {
    await remove(keys);
    await f.DB.prepare("UPDATE account_deletion_codes SET claimed_at=? WHERE owner=?").bind(replacementClaim, f.a.owner).run();
  };
  const response = await deletion(f, code);
  assert.equal(response.status, 503); assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(await f.counts(f.a.owner), before, "the final batch removes no account rows after losing the claim");
  const row = await f.DB.prepare("SELECT busy, claimed_at FROM account_deletion_codes WHERE owner=?").bind(f.a.owner).first();
  assert.equal(row.busy, 1); assert.equal(row.claimed_at, replacementClaim);
});

test("upload: a put finishing after stale-marker deletion cannot recreate account data", async (t) => {
  const f = await fixture(t); const code = await f.code();
  let release; let began; const started = new Promise((resolve) => { began = resolve; });
  const put = f.BUCKET.put;
  f.BUCKET.put = async (...args) => { began(); await new Promise((resolve) => { release = resolve; }); return put(...args); };
  const form = new FormData(); form.set("file", new File(["%PDF-1.4\nsynthetic"], "late.pdf", { type: "application/pdf" }));
  const upload = worker.fetch(new Request(origin + "/api/documents", { method: "POST", headers: { cookie: f.a.cookie, origin }, body: form }), f.env, ctx);
  await started;
  await f.DB.prepare("UPDATE document_uploads SET created_at=? WHERE owner=?").bind(ago(16), f.a.owner).run();
  assert.equal((await deletion(f, code)).status, 200);
  release(); assert.equal((await upload).status, 500);
  for (const count of Object.values(await f.counts(f.a.owner))) assert.equal(count, 0);
  assert.equal(f.objects.size, 3, "late upload cleanup preserves only the other owner's objects");
});

test("deletion email: one confirmation to the account address, after commit, with completion time and scope", async (t) => {
  const f = await fixture(t);
  await f.DB.prepare("UPDATE profiles SET display_name=? WHERE owner=?").bind("Synthetic <b>&\r\nName", f.a.owner).run();
  const code = await f.code(); let rowsAtSend;
  const record = deliver;
  deliver = async (body) => { rowsAtSend = await f.counts(f.a.owner); return record(body); };
  const started = Math.floor(Date.now() / 60_000) * 60_000;
  assert.equal((await deletion(f, code)).status, 200); await settle();
  const mails = confirmations(f.sent); assert.equal(mails.length, 1); assert.equal(f.sent.length, 2, "code email plus one confirmation");
  const [mail] = mails; assert.deepEqual(mail.to, [f.a.owner]); assert.equal(mail.cc ?? mail.bcc, undefined);
  for (const [table, count] of Object.entries(rowsAtSend)) assert.equal(count, 0, `${table} was already erased when the email was sent`);
  const time = /completed on (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/.exec(mail.text); assert.ok(time);
  const completed = Date.parse(`${time[1]}T${time[2]}:00Z`); assert.ok(completed >= started && completed <= Date.now());
  for (const body of [mail.text, mail.html]) {
    assert.ok(body.includes(time[0]));
    for (const phrase of [/account has been deleted/, /profiles, cases, documents and AI connection tokens/, /All family profiles/, /Cases, receipt numbers/, /Uploaded files/, /AI connection tokens and account-specific assistant usage records/, /Sign-in sessions, verification codes and the signup record for your sign-in email/, /cannot be undone/, /did not delete this account/, /https:\/\/immigrantos\.com\/support/, /No legal advice/]) assert.match(body, phrase);
    assert.doesNotMatch(body, /eligib|you (?:should|must) file|uscis/i);
  }
  assert.match(mail.text, /^Hello Synthetic <b>& Name,\n/);
  assert.ok(mail.html.includes("Hello Synthetic &#60;b&#62;&#38; Name,")); assert.ok(!mail.html.includes("<b>"));
  assert.equal((await deletion(f, code)).status, 401); await settle();
  assert.equal(confirmations(f.sent).length, 1, "a replay sends nothing");
});

test("deletion email: an unnamed account gets a plain greeting", async (t) => {
  const f = await fixture(t);
  assert.equal((await deletion(f, await f.code())).status, 200); await settle();
  assert.match(confirmations(f.sent)[0].text, /^Hello,\n/);
});

for (const failure of ["rejected", "network"]) test(`deletion email: ${failure} send leaves deletion complete and a log entry without personal data`, async (t) => {
  const f = await fixture(t); const code = await f.code();
  const displayName = "Synthetic Private Name";
  await f.DB.prepare("UPDATE profiles SET display_name=? WHERE owner=?").bind(displayName, f.a.owner).run();
  const logs = []; t.mock.method(console, "error", (...args) => logs.push(args.join(" ")));
  let attempts = 0;
  deliver = async () => { attempts++; if (failure === "network") throw new TypeError(`synthetic failure for ${f.a.owner}`); return new Response(null, { status: 500 }); };
  const response = await deletion(f, code); await settle();
  assert.equal(response.status, 200); assert.equal((await response.json()).ok, true);
  assert.match(response.headers.get("set-cookie"), /immigrant_session=;.*Max-Age=0/);
  for (const [table, count] of Object.entries(await f.counts(f.a.owner))) assert.equal(count, 0, table);
  assert.equal([...f.objects.keys()].filter((key) => key.startsWith(prefix(f.a.owner))).length, 0);
  assert.equal(attempts, 1); assert.equal(logs.length, 1);
  assert.match(logs[0], /^account_deletion_confirmation_mail_failed completed_at=\d{4}-\d\d-\d\dT[\d:.]+Z reason=/);
  assert.ok(logs[0].endsWith(failure === "network" ? "reason=TypeError" : "reason=status_500"));
  assert.ok(!logs[0].includes(f.a.owner));
  assert.ok(!logs[0].includes(displayName));
});

test("deletion email: a slow send does not delay the deletion response", async (t) => {
  const f = await fixture(t); const code = await f.code();
  let release; deliver = () => new Promise((resolve) => { release = () => resolve(Response.json({})); });
  try {
    assert.equal((await deletion(f, code)).status, 200);
    assert.equal(typeof release, "function", "the send is still pending after the response");
    assert.equal(background.length, 1);
  } finally {
    release?.();
  }
  await settle();
});

test("deletion email: nothing is sent without a completed deletion, and no request can choose the recipient", async (t) => {
  const f = await fixture(t); const code = await f.code();
  const attacker = "attacker@example.test"; const statuses = [];
  const attempt = async (path, options) => { statuses.push((await f.call(path, options)).status); };
  const valid = { code, confirmation: "DELETE" };
  await attempt("/api/account-deletion", { who: null, body: valid });
  await attempt("/api/account-deletion", { who: null, body: valid, headers: { "oai-authenticated-user-email": f.a.owner } });
  await attempt("/api/account-deletion", { who: null, body: valid, headers: { authorization: `Bearer ${f.a.token}` } });
  await attempt("/api/account-deletion", { who: { cookie: "immigrant_session=forged.signature" }, body: valid });
  await attempt("/api/account-deletion", { body: valid, headers: { origin: "https://evil.example" } });
  for (const key of ["email", "to", "recipient", "owner"]) await attempt("/api/account-deletion", { body: { ...valid, [key]: attacker } });
  await attempt("/api/account-deletion", { body: { code: code === "000000" ? "000001" : "000000", confirmation: "DELETE" } });
  await attempt("/api/account-deletion", { who: f.b, body: valid });
  assert.deepEqual(statuses, [401, 401, 401, 401, 403, 400, 400, 400, 400, 400, 400]);
  for (const path of ["/api/account-deletion/confirmation", "/api/account-deletion/email"]) {
    const response = await f.call(path, { body: { email: attacker } }); assert.notEqual(response.status, 200);
  }
  f.fail("list"); assert.equal((await deletion(f, code)).status, 503, "an unfinished deletion"); f.fail("");
  f.DB.exec("CREATE TRIGGER fail_deletion BEFORE DELETE ON profiles BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;");
  assert.equal((await deletion(f, code)).status, 503, "a rolled-back deletion"); f.DB.exec("DROP TRIGGER fail_deletion");
  await settle();
  assert.equal(confirmations(f.sent).length, 0); assert.equal((await f.counts(f.a.owner)).profiles, 1);
  // Query and header values cannot redirect the email of a real deletion.
  const response = await f.call(`/api/account-deletion?email=${attacker}`, { body: valid, headers: { "oai-authenticated-user-email": attacker } });
  assert.equal(response.status, 200); await settle();
  assert.deepEqual(confirmations(f.sent).map((mail) => mail.to), [[f.a.owner]]);
  assert.ok(!JSON.stringify(f.sent).includes(attacker));
});

test("deletion email: /privacy and /delete-account promise exactly what is sent", async (t) => {
  const f = await fixture(t);
  for (const path of ["/privacy", "/delete-account"]) {
    const html = await (await f.call(path, { who: null, method: "GET" })).text();
    if (path === "/privacy") assert.ok(html.includes("The email greets you by your profile nickname if you saved one."));
    assert.match(html, /we try to send one confirmation email to your sign-in address, with the time it finished and what was removed\. If that email cannot be delivered, your account is still deleted\./, path);
  }
});
