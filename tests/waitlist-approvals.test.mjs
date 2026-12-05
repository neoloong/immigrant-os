// UX audit 2026-11-29 (P1-5): approving a waitlist row must produce the
// bilingual "your access is open" email the landing page promises.
// POST /api/waitlist-approvals is the operator's repeatable send step:
// secret-gated, sends only to approved rows not yet emailed, stamps
// approval_email_sent_at, and is idempotent across runs.
// Instant-access rows (decided_at == created_at, 2026-12-05) must never
// be emailed by this endpoint; only operator-approved-later rows are.
import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

// Same delegating-fetch pattern as waitlist.test.mjs so the Resend mock
// survives vinext's module-load fetch capture.
const realFetch = globalThis.fetch;
let fetchDelegate = realFetch;
globalThis.fetch = (input, options) => fetchDelegate(input, options);
const { default: worker } = await import("../dist/server/index.js");

const context = { waitUntil() {}, passThroughOnException() {} };
const APPROVAL_SECRET = "approval-secret-for-tests";

test("waitlist approval emails: secret gate, one send per approved row, idempotent", async (t) => {
  const sent = [];
  fetchDelegate = async (input, options) => {
    if (String(input) === "https://api.resend.com/emails") {
      sent.push(JSON.parse(options.body));
      return Response.json({ id: "test-email-id" }, { status: 200 });
    }
    return realFetch(input, options);
  };
  t.after(() => { fetchDelegate = realFetch; });

  const DB = sqliteD1();
  try {
    const migrations = (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(migrations.includes("0007_waitlist_approval_email.sql"), "0007 migration must exist");
    for (const name of migrations) DB.exec(await readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8"));

    const insert = (id, email, status, stamped) => DB.exec(
      `INSERT INTO waitlist (id, email, name, note, status, created_at, updated_at, decided_at, approval_email_sent_at) VALUES ('${id}', '${email}', '', '', '${status}', '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z', ${status === "pending" ? "NULL" : "'2026-11-29T01:00:00.000Z'"}, ${stamped ? "'2026-11-29T02:00:00.000Z'" : "NULL"})`,
    );
    insert("w1", "approved@example.test", "approved", false);
    insert("w2", "pending@example.test", "pending", false);
    insert("w3", "already@example.test", "approved", true);
    insert("w4", "declined@example.test", "declined", false);
    // Instant-access row: approved at insert, decided_at == created_at.
    DB.exec(
      `INSERT INTO waitlist (id, email, name, note, status, created_at, updated_at, decided_at, approval_email_sent_at) VALUES ('w5', 'instant@example.test', '', '', 'approved', '2026-12-05T21:40:15.531Z', '2026-12-05T21:40:15.531Z', '2026-12-05T21:40:15.531Z', NULL)`,
    );

    const env = {
      DB, BUCKET: {},
      ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
      RESEND_API_KEY: "test-resend-key",
      WAITLIST_APPROVAL_SECRET: APPROVAL_SECRET,
    };
    const call = (method, headers = {}) => worker.fetch(
      new Request("https://app.example.test/api/waitlist-approvals", { method, headers }),
      env, context,
    );

    await t.test("non-POST is rejected", async () => {
      assert.equal((await call("GET", { "x-approval-secret": APPROVAL_SECRET })).status, 405);
    });

    await t.test("missing or wrong secret is rejected and sends nothing", async () => {
      assert.equal((await call("POST")).status, 401);
      assert.equal((await call("POST", { "x-approval-secret": "nope" })).status, 401);
      assert.equal(sent.length, 0);
    });

    await t.test("sends once to the approved-unstamped row only, bilingual, then stamps it", async () => {
      const response = await call("POST", { "x-approval-secret": APPROVAL_SECRET });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.sent, ["approved@example.test"]);
      assert.deepEqual(body.failed, []);
      assert.equal(sent.length, 1);
      assert.deepEqual(sent[0].to, ["approved@example.test"]);
      assert.match(sent[0].subject, /access is open/);
      assert.match(sent[0].subject, /访问已开通/);
      assert.match(sent[0].text, /https:\/\/immigrantos\.com\/auth\/login/);
      assert.match(sent[0].text, /已获批准/);
      const row = await DB.prepare("SELECT approval_email_sent_at AS stamped FROM waitlist WHERE email = ?").bind("approved@example.test").first();
      assert.ok(row.stamped, "row is stamped after a successful send");
      assert.ok(!sent.some((mail) => mail.to.includes("instant@example.test")), "instant-access row is never emailed");
      const instantRow = await DB.prepare("SELECT approval_email_sent_at AS stamped FROM waitlist WHERE email = ?").bind("instant@example.test").first();
      assert.equal(instantRow.stamped, null, "instant-access row stays unstamped");
    });

    await t.test("re-running sends nothing again", async () => {
      const response = await call("POST", { "x-approval-secret": APPROVAL_SECRET });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.sent, []);
      assert.equal(sent.length, 1, "no duplicate email");
    });
  } finally {
    DB.close();
  }
});
