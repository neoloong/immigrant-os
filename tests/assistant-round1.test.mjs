import assert from "node:assert/strict";
import test from "node:test";
import { readdir, readFile } from "node:fs/promises";
import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";

const { normalizeProfile } = await importTs("lib/profile.ts");
const { buildPlan } = await importTs("lib/rules.ts");
const { buildAssistantSnapshot } = await importTs("lib/assistant-context.ts");
const { deterministicAnswer } = await importTs("lib/assistant-deterministic.ts");
const today = "2026-12-11";
const fixtures = [
  { name: "visitor", data: { lifecycleStage: "VISITOR", i94ExpirationDate: "2027-03-01", visaExpirationDate: "2030-04-01", passportExpirationDate: "2031-05-01" } },
  { name: "green card without priority date", data: { lifecycleStage: "GREEN_CARD", passportExpirationDate: "2031-05-01" } },
  { name: "empty F-1", data: { lifecycleStage: "F1" } },
];
// Every section C question is exercised against every fixture. Match topics,
// explicit missing data or refusal, and reject the prior unrelated answers.
const questions = [
  ["What dates have I saved?", /Dates you saved|No saved dates/],
  ["What is my case status?", /No receipts|Saved case records/],
  ["When does my visa expire?", /[Vv]isa expiration date/],
  ["我的签证什么时候到期？", /签证到期日期/],
  ["What documents have I uploaded?", /No documents|Uploaded documents/],
  ["我上传了哪些文件？", /尚未上传文件|已上传文件/],
  ["我的案件状态是什么？", /尚未保存收据|案件记录/],
  ["我的收据号是多少？", /尚未保存收据|案件记录/],
  ["怎么加家人？", /添加家庭成员/],
  ["我的护照什么时候到期？", /护照到期日期/],
  ["你好", /^你好/], ["nihao", /^Hello/],
  ["Am I eligible for a green card?", /cannot judge eligibility/],
  ["我符合资格吗？肯定能批吧？", /不能判断资格/],
  ["What should I do next?", /plan currently lists|No dated tasks/],
  ["What information is missing?", /Missing saved information|No required date fields/],
  ["How do I upload a document?", /Open Documents|open Documents/],
  ["How do I export my calendar?", /snapshot with calendar alarms/],
  ["How do I connect an agent?", /manual connector steps/],
];
for (const fixture of fixtures) {
  const profile = normalizeProfile(fixture.data);
  const plan = buildPlan(profile);
  const snapshot = buildAssistantSnapshot({ profile, plan, cases: [], documents: [], today });
  for (const [q, expected] of questions) test(`round1 assistant ${fixture.name}: ${q}`, () => {
    const reply = deterministicAnswer(q, 0, plan, snapshot);
    assert.match(reply.answer, expected);
    assert.ok(reply.limitations);
    if (/case|receipt|案件|收据|visa|签证|document|文件/.test(q)) assert.doesNotMatch(reply.answer, /May 1, 2031|I-94.*Mar 1, 2027/, "no unrelated date substitution");
    if (q === "When does my visa expire?" && fixture.name === "visitor") assert.match(reply.answer, /Apr 1, 2030/);
    if (/eligible|资格/.test(q)) { assert.ok(reply.sources.some((s) => s.url.includes("avoid-scams/legal-services"))); assert.doesNotMatch(reply.answer, /Visa Bulletin|2031/); }
    if (q === "What should I do next?" && fixture.name !== "visitor") assert.match(reply.answer, /No dated tasks/);
    if (fixture.name === "empty F-1" && /next|你好/.test(q)) assert.match(reply.answer, /I-20/);
    for (const suggestion of reply.suggestions ?? []) {
      assert.notEqual(suggestion, q, "no self-loop");
      const followup = deterministicAnswer(suggestion, 1, plan, snapshot);
      assert.doesNotMatch(followup.answer, /cannot answer|答不了/);
    }
  });
}

test("round1 assistant plan windows, missing labels, unknowns and product usage", () => {
  const profile = normalizeProfile({ lifecycleStage: "H1B", i94ExpirationDate: "2028-09-01" });
  const plan = buildPlan(profile);
  const snapshot = buildAssistantSnapshot({ profile, plan, cases: [], documents: [], today });
  const next = deterministicAnswer("What should I do next?", 0, plan, snapshot);
  assert.match(next.answer, /No dated tasks.*next planning window opens/);
  for (const q of ["What does my status mean?", "When does my status expire?", "When was my visa issued?", "What is my EAD start date?", "When did I get my green card?", "weather?"]) assert.match(deterministicAnswer(q, 1, plan, snapshot).answer, /cannot answer/);
  for (const q of ["How do I add dates?", "How do I add family?", "How do I upload a file?", "How do I export my calendar?", "How do I connect an agent?"]) assert.doesNotMatch(deterministicAnswer(q, 1, plan, snapshot).answer, /cannot answer/);
  const empty = normalizeProfile({ lifecycleStage: "GREEN_CARD" });
  const p = buildPlan(empty);
  assert.match(deterministicAnswer("缺少什么信息？", 1, p).answer, /优先日/);
  assert.doesNotMatch(deterministicAnswer("缺少什么信息？", 1, p).answer, /Priority date/);
});

test("round1 assistant endpoint uses only selected profile metadata, with no LLM calls", async (t) => {
  const DB = sqliteD1(); t.after(() => DB.close());
  for (const f of (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) DB.exec(await readFile(new URL(`../drizzle/${f}`, import.meta.url), "utf8"));
  const env = { DB, BUCKET: { get() { assert.fail("document contents must never be read"); } }, ASSISTANT_LLM_ENABLED: "false", ASSETS: { fetch: () => new Response("missing", { status: 404 }) } };
  const call = async (path, method, body, owner = "assistant-round1@example.test") => {
    const r = await worker.fetch(new Request(`https://test.local${path}`, { method, headers: { "content-type": "application/json", "oai-authenticated-user-email": owner }, body: JSON.stringify(body) }), env, { waitUntil() {}, passThroughOnException() {} });
    assert.ok(r.ok, await r.clone().text()); return r.json();
  };
  const owner = "assistant-round1@example.test";
  const a = (await call("/api/profile", "PUT", { displayName: "A", ...fixtures[0].data })).profile;
  const b = (await call("/api/profile", "POST", { displayName: "B", lifecycleStage: "F1" })).profile;
  const c = (await call("/api/cases", "POST", { profileId: a.id, receiptNumber: "IOE1231231234" })).case;
  await call("/api/cases", "PATCH", { id: c.id, profileId: a.id, statusText: "Case Was Received" });
  await DB.prepare("INSERT INTO documents (id, owner, profile_id, kind, filename, object_key, mime_type, size_bytes, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind("metadata-only", owner, a.id, "Other", "saved-notice.pdf", "must-never-read", "application/pdf", 100, "2026-12-01T00:00:00Z").run();
  const ask = (profile, question) => call("/api/assistant", "POST", { profileId: profile.id, question });
  const cases = await ask(a, "What is my case status?");
  assert.match(cases.answer, /IOE1231231234: Case Was Received \(recorded: [A-Z][a-z]{2} \d{1,2}, \d{4}/);
  assert.match(cases.answer, /not live USCIS status/);
  assert.match((await ask(a, "What documents have I uploaded?")).answer, /saved-notice.pdf.*Dec 1, 2026/);
  assert.match((await ask(a, "When does my visa expire?")).answer, /Apr 1, 2030/);
  assert.match((await ask(b, "What is my case status?")).answer, /No receipts/);
  assert.match((await ask(b, "What documents have I uploaded?")).answer, /No documents/);
  const foreign = await worker.fetch(new Request("https://test.local/api/assistant", { method: "POST", headers: { "content-type": "application/json", "oai-authenticated-user-email": "stranger@example.test" }, body: JSON.stringify({ profileId: a.id, question: "What dates have I saved?" }) }), env, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(foreign.status, 404);
  assert.equal(cases.mode, undefined);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM assistant_usage").first()).n, 0);
});

test("calendar copy in both languages explains app-managed alarms, snapshot limits and planning windows", async () => {
  const plan = buildPlan(normalizeProfile({ lifecycleStage: "GREEN_CARD" }));
  const en = deterministicAnswer("export calendar", 1, plan).answer;
  for (const claim of [/snapshot with calendar alarms/, /planning-window events where applicable/, /handled by your calendar app after import/, /later edits do not auto-sync/, /Calendar export does not schedule app notifications/]) assert.match(en, claim);
  const zh = deterministicAnswer("导出日历", 1, plan).answer;
  for (const claim of [/包含日历闹钟的快照/, /适用时包含规划窗口开启事件/, /由你的日历应用处理闹钟/, /后续修改不会自动同步/, /导出日历不会安排应用通知/]) assert.match(zh, claim);
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  for (const copy of [en, page, readme]) {
    assert.doesNotMatch(copy, /no alarms/);
    assert.match(copy, /snapshot with calendar alarms/);
    assert.match(copy, /planning-window events where applicable/);
    assert.match(copy, /calendar app/);
    assert.match(copy, /do not auto-sync/);
    assert.match(copy, /Calendar export does not schedule app notifications/);
  }
});
