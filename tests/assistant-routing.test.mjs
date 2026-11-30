// Regression tests for assistant routing + UX audit 2026-11-29 spec D interim
// fixes: language follows the question, greetings get greetings, unmatched
// questions offer profile-specific examples instead of dumping the plan, and
// the limitations line appears on the first answer of a session only.
// Exercises POST /api/assistant through the built Worker + real SQLite.
import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

test("assistant routing, language, and session behavior", async (t) => {
  const DB = sqliteD1();
  const migrations = (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();
  for (const name of migrations) DB.exec(await readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8"));
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) } };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const web = (owner, path, method = "GET", body) => worker.fetch(new Request(`https://test.local${path}`, {
    method, headers: { "oai-authenticated-user-email": owner, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, ctx);
  const ok = async (response) => { response = await response; assert.ok(response.ok, await response.clone().text()); return response.json(); };
  const owner = "routing@example.test";

  try {
    const f1 = (await ok(web(owner, "/api/profile", "PUT", {
      displayName: "Student", lifecycleStage: "F1", admissionBasis: "FIXED_DATE",
      programEndDate: "2027-06-01", i94ExpirationDate: "2027-07-01",
    }))).profile;
    const lpr = (await ok(web(owner, "/api/profile", "POST", {
      displayName: "Resident", lifecycleStage: "LPR",
      greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01",
    }))).profile;
    const visitor = (await ok(web(owner, "/api/profile", "POST", {
      displayName: "Parent", lifecycleStage: "VISITOR",
      i94ExpirationDate: "2027-01-06", passportExpirationDate: "2032-06-30",
    }))).profile;

    const planIds = async (profile) => (await ok(web(owner, `/api/plan?profileId=${profile.id}`))).plan.items.map((i) => i.id);
    const ask = (profile, question, extra = {}) => ok(web(owner, `/api/assistant?profileId=${profile.id}`, "POST", { question, ...extra }));

    await t.test("OPT question on F-1 profile returns program-end and I-94 actions", async () => {
      const ids = await planIds(f1);
      assert.ok(ids.some((id) => id.startsWith("f1-program-end:")), ids.join(","));
      assert.ok(ids.some((id) => id.startsWith("f1-i94-end:")), ids.join(","));
      assert.ok(!ids.some((id) => id.startsWith("ead-expiry")), "no EAD date saved");

      const reply = await ask(f1, "When should I apply for OPT?");
      assert.match(reply.answer, /^Based on your saved /);
      assert.match(reply.answer, /I-20 program ends — Jun 1, 2027/);
      assert.match(reply.answer, /I-94 admission period ends — Jul 1, 2027/);
      assert.ok(reply.sources.length > 0, "selected actions carry their existing sources");
      assert.deepEqual(reply.sources.map((s) => s.url).sort(), ["https://i94.cbp.dhs.gov", "https://www.uscis.gov/working-in-the-united-states/students-and-exchange-visitors/optional-practical-training-opt-for-f-1-students"].sort());
      assert.match(reply.limitations, /not an eligibility determination/);
    });

    await t.test("green card renewal question on LPR profile returns card-expiry action", async () => {
      const ids = await planIds(lpr);
      assert.ok(ids.some((id) => id.startsWith("lpr-card-expiry:")), ids.join(","));

      const reply = await ask(lpr, "green card renewal");
      assert.match(reply.answer, /^Based on your saved /);
      assert.match(reply.answer, /Green Card expires — Jan 1, 2030/);
      assert.doesNotMatch(reply.answer, /naturalization/i, "N-400 review is not selected by this branch");
      assert.deepEqual(reply.sources.map((s) => s.url), ["https://www.uscis.gov/i-90"], "10-year card: I-90 only");
    });

    await t.test("limitations appear only on the first answer of a session", async () => {
      const first = await ask(f1, "When should I apply for OPT?");
      assert.match(first.limitations ?? "", /not an eligibility determination/);
      const later = await ask(f1, "When should I apply for OPT?", { historyCount: 2 });
      assert.equal(later.limitations, undefined);
      assert.match(later.answer, /^Based on your saved /);
    });

    await t.test("Chinese greeting gets a Chinese greeting plus the nearest item, not a plan dump", async () => {
      const reply = await ask(lpr, "你好");
      assert.match(reply.answer, /^你好/);
      assert.match(reply.answer, /绿卡到期：2030年1月1日/);
      assert.doesNotMatch(reply.answer, /Open each action/);
      assert.ok(Array.isArray(reply.suggestions) && reply.suggestions.length > 0);
    });

    await t.test("Chinese passport question answers in Chinese and attaches no unrelated link", async () => {
      const reply = await ask(visitor, "我的护照什么时候到期？");
      assert.match(reply.answer, /护照到期：2032年6月30日/);
      assert.match(reply.answer, /签发机关/);
      assert.deepEqual(reply.sources, [], "passport renewal has no U.S. official link to attach");
    });

    await t.test("unmatched Chinese question offers profile-specific examples instead of the plan", async () => {
      const reply = await ask(lpr, "今天天气怎么样");
      assert.match(reply.answer, /只能查你已保存的日期和清单/);
      assert.ok(reply.suggestions.includes("我的绿卡什么时候到期？"), JSON.stringify(reply.suggestions));
      assert.doesNotMatch(reply.answer, /Open each action/);
      assert.deepEqual(reply.sources, []);
    });
  } finally {
    DB.close();
  }
});
