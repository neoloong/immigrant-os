import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

// Built Worker + real SQLite with every production migration applied.
test("extension helper API: timeline, editable requested-until, per-profile checklist", async (t) => {
  const DB = sqliteD1();
  const migrations = (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(migrations.includes("0004_extension_requested_until.sql"));
  for (const name of migrations) DB.exec(await readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8"));
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) } };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const web = (owner, path, method = "GET", body) => worker.fetch(new Request(`https://test.local${path}`, {
    method, headers: { "oai-authenticated-user-email": owner, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  const ok = async (response) => { response = await response; assert.ok(response.ok, await response.clone().text()); return response.json(); };
  const a = "ext-a@example.test", b = "ext-b@example.test";

  try {
    const primary = (await ok(web(a, "/api/profile", "PUT", { displayName: "Me", lifecycleStage: "H1B", i94ExpirationDate: "2028-01-01" }))).profile;
    const mom = (await ok(web(a, "/api/profile", "POST", { displayName: "Mom", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-01-06" }))).profile;
    const q = `?profileId=${encodeURIComponent(mom.id)}`;

    await t.test("GET computes dates from the saved I-94 date", async () => {
      const { profileId, extension } = await ok(web(a, `/api/extension${q}`));
      assert.equal(profileId, mom.id);
      assert.equal(extension.available, true);
      assert.equal(extension.timeline.recommendedFileByDate, "2026-11-22");
      assert.equal(extension.timeline.deadlineDate, "2027-01-06");
      assert.equal(extension.timeline.requestedUntilDate, "");
      assert.equal(extension.timeline.todayBasis, "server-UTC");
      assert.equal(extension.checklist.length, 16);
      assert.match(extension.disclaimer, /Not legal advice/);
    });

    await t.test("local comparison date survives GET and PUT; invalid values use explicit server UTC basis", async () => {
      for (const method of ["GET", "PUT"]) {
        const result = await ok(web(a, `/api/extension${q}&today=2027-01-06`, method, method === "PUT" ? { requestedUntil: null } : undefined));
        assert.equal(result.extension.timeline.today, "2027-01-06");
        assert.equal(result.extension.timeline.todayBasis, "client-local");
        assert.notEqual(result.extension.timeline.phase, "after-i94-date");
      }
      const result = await ok(web(a, `/api/extension${q}&today=2027-02-30`));
      assert.equal(result.extension.timeline.todayBasis, "server-UTC");
    });
    await t.test("unconfirmed and Visa Waiver classes block helper reads, request writes and checklist writes without losing dates", async () => {
      for (const statusSubtype of ["", "B1_B2", "B-1/B-2", "other", "wt", "W-B", "w_t", "WT/WB"]) {
        const { profile } = await ok(web(a, "/api/profile", "POST", { displayName: "Gate test", lifecycleStage: "VISITOR", statusSubtype, i94ExpirationDate: "2027-01-06" }));
        const query = `?profileId=${profile.id}`;
        const { extension } = await ok(web(a, `/api/extension${query}`));
        assert.equal(extension.available, false, statusSubtype);
        assert.equal(extension.timeline, undefined);
        assert.equal(extension.checklist, undefined);
        assert.match(extension.message, /cannot use Form I-539|First verify/);
        assert.equal((await web(a, `/api/extension${query}`, "PUT", { requestedUntil: "2027-05-01" })).status, 400);
        assert.equal((await web(a, `/api/actions${query}`, "POST", { actionKey: "i539:2027-01-06:statement-letter", completed: true })).status, 400);
        const plan = (await ok(web(a, `/api/plan${query}`))).plan;
        assert.equal(plan.items.find(i => i.id.startsWith("visitor-i94-end:")).dueDate, "2027-01-06");
        const stored = await DB.prepare("SELECT i94_expiration_date FROM profiles WHERE id=?").bind(profile.id).first();
        assert.equal(stored.i94_expiration_date, "2027-01-06");
      }
    });

    await t.test("non-visitor and missing profiles", async () => {
      assert.equal((await ok(web(a, `/api/extension?profileId=${primary.id}`))).extension.reason, "not-visitor");
      assert.equal((await web(a, "/api/extension?profileId=nope")).status, 404);
      assert.equal((await web(b, `/api/extension${q}`)).status, 404, "other owners cannot read it");
      assert.equal((await web(a, `/api/extension?profileId=${primary.id}`, "PUT", { requestedUntil: "2028-06-01" })).status, 400);
    });

    await t.test("requested-until is editable, validated, and survives ordinary profile saves", async () => {
      for (const bad of ["2027-01-06", "2026-12-01", "07/06/2027", 5, {}]) {
        assert.equal((await web(a, `/api/extension${q}`, "PUT", { requestedUntil: bad })).status, 400, JSON.stringify(bad));
      }
      assert.equal((await web(a, `/api/extension${q}`, "PUT", {})).status, 400);
      assert.equal((await web(b, `/api/extension${q}`, "PUT", { requestedUntil: "2027-05-01" })).status, 404);
      const saved = await ok(web(a, `/api/extension${q}`, "PUT", { requestedUntil: "2027-05-01" }));
      assert.equal(saved.extension.timeline.requestedUntilDate, "2027-05-01");
      assert.equal(saved.extension.timeline.todayBasis, "server-UTC");
      await ok(web(a, `/api/profile${q}`, "PUT", { displayName: "Mom", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-01-06", passportExpirationDate: "2030-01-01" }));
      assert.equal((await ok(web(a, `/api/extension${q}`))).extension.timeline.requestedUntilDate, "2027-05-01");
      const cleared = await ok(web(a, `/api/extension${q}`, "PUT", { requestedUntil: null }));
      assert.equal(cleared.extension.timeline.requestedUntilDate, "");
      assert.equal(cleared.extension.timeline.todayBasis, "server-UTC");
    });

    await t.test("checklist items toggle through /api/actions and are scoped to profile and I-94 round", async () => {
      const key = "i539:2027-01-06:statement-letter";
      await ok(web(a, `/api/actions${q}`, "POST", { actionKey: key, completed: true }));
      let ext = (await ok(web(a, `/api/extension${q}`))).extension;
      assert.equal(ext.checklist.find((i) => i.id === key).completed, true);
      assert.equal(ext.progress.done, 1);
      // Plan items still work and checklist keys do not leak into the plan.
      const plan = (await ok(web(a, `/api/plan${q}`))).plan;
      assert.ok(plan.items.every((item) => !item.id.startsWith("i539:")));
      // Unknown keys, other rounds and non-visitor profiles are rejected.
      assert.equal((await web(a, `/api/actions${q}`, "POST", { actionKey: "i539:2027-01-06:bogus", completed: true })).status, 400);
      assert.equal((await web(a, `/api/actions${q}`, "POST", { actionKey: "i539:2026-01-06:statement-letter", completed: true })).status, 400);
      assert.equal((await web(a, `/api/actions?profileId=${primary.id}`, "POST", { actionKey: key, completed: true })).status, 400);
      // Reopen.
      await ok(web(a, `/api/actions${q}`, "POST", { actionKey: key, completed: false }));
      assert.equal((await ok(web(a, `/api/extension${q}`))).extension.progress.done, 0);
      // A new I-94 date starts a fresh round; a stale requested-until is ignored.
      await ok(web(a, `/api/actions${q}`, "POST", { actionKey: key, completed: true }));
      await ok(web(a, `/api/extension${q}`, "PUT", { requestedUntil: "2027-05-01" }));
      await ok(web(a, `/api/profile${q}`, "PUT", { displayName: "Mom", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-07-06" }));
      ext = (await ok(web(a, `/api/extension${q}`))).extension;
      assert.equal(ext.progress.done, 0);
      assert.ok(ext.checklist.every((i) => i.id.startsWith("i539:2027-07-06:")));
      assert.equal(ext.timeline.requestedUntilDate, "");
      assert.equal(ext.timeline.savedRequestedUntilIgnored, true);
    });

    await t.test("visitor without an I-94 date: no dates computed, edits and checklist toggles rejected", async () => {
      const dad = (await ok(web(a, "/api/profile", "POST", { displayName: "Dad", lifecycleStage: "VISITOR", statusSubtype: "B2" }))).profile;
      const dq = `?profileId=${encodeURIComponent(dad.id)}`;
      const { extension } = await ok(web(a, `/api/extension${dq}`));
      assert.equal(extension.available, false);
      assert.equal(extension.reason, "missing-i94");
      assert.equal(extension.timeline, undefined);
      assert.equal(extension.checklist, undefined);
      const put = await web(a, `/api/extension${dq}`, "PUT", { requestedUntil: "2027-07-06" });
      assert.equal(put.status, 400);
      assert.match((await put.json()).error, /I-94 admit-until date/);
      assert.equal((await web(a, `/api/actions${dq}`, "POST", { actionKey: "i539:2027-01-06:statement-letter", completed: true })).status, 400);
      // Once the I-94 date is entered, the dates appear.
      await ok(web(a, `/api/profile${dq}`, "PUT", { displayName: "Dad", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-01-06" }));
      assert.equal((await ok(web(a, `/api/extension${dq}`))).extension.timeline.recommendedFileByDate, "2026-11-22");
    });
  } finally {
    DB.close();
  }
});
