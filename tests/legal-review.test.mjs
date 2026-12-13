import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { importTs } from "./helpers/ts-module.mjs";
const ext = await importTs("lib/extension.ts");
const { buildPlan } = await importTs("lib/rules.ts");
const { normalizeProfile } = await importTs("lib/profile.ts");
const { deterministicAnswer } = await importTs("lib/assistant-deterministic.ts");
const { privacyPage, landingPage } = await importTs("lib/public-pages.ts");
const profile = (statusSubtype) => normalizeProfile({ lifecycleStage: "VISITOR", statusSubtype, i94ExpirationDate: "2027-01-06" });

for (const statusSubtype of ["WT", "wb", " w-t ", "W_B", "w/t", "W–B", "WT/WB", "WB-WT", "", undefined, "B1_B2", "B-1/B-2", "unknown", "B3"]) {
  test(`admission gate fails closed for ${String(statusSubtype)}`, () => {
    const p = profile(statusSubtype);
    const helper = ext.buildExtensionHelper(p, [], "2027-01-06");
    assert.equal(helper.available, false);
    assert.equal(helper.checklist, undefined);
    assert.equal(helper.timeline, undefined);
    assert.deepEqual(ext.extensionCalendarEvents(p), []);
    const plan = buildPlan(p);
    const item = plan.items.find(i => i.id.startsWith("visitor-i94-end:"));
    assert.equal(item.dueDate, p.i94ExpirationDate);
    assert.doesNotMatch(item.description, /points visitors|filed before|For confirmed B/);
    for (const [q, zh] of [["What is next?", false], ["接下来做什么？", true]]) {
      const answer = deterministicAnswer(q, 3, plan, { today: "2027-01-06", profile: { dates: {} } });
      assert.match(answer.limitations, zh ? /不判定法律期限或资格/ : /legal deadline/);
      assert.match(answer.answer, helper.reason === "visa-waiver" ? (zh ? /不能用 I-539/ : /cannot use Form I-539/) : (zh ? /请先核对/ : /First verify/));
    }
  });
}
for (const statusSubtype of ["B1", "b2", "B-1", " b 2 ", "B_1", "B–2"]) {
  test(`explicit admission ${statusSubtype} unlocks only a neutral worksheet`, () => {
    const helper = ext.buildExtensionHelper(profile(statusSubtype), [], "2027-01-06");
    assert.equal(helper.available, true);
    assert.equal(helper.timeline.requestedUntilDate, "");
    assert.equal(helper.timeline.todayBasis, "client-local");
    assert.equal(helper.timeline.dates.length, 3);
    assert.equal(ext.extensionCalendarEvents(profile(statusSubtype)).length, 2);
    assert.match(helper.disclaimer, /legal deadline determination/);
  });
}
test("timing references disclose suggestion, receipt, rejection and non-extension boundaries", () => {
  const helper = ext.buildExtensionHelper(profile("B2"));
  assert.equal(helper.timeline.todayBasis, "server-UTC");
  const text = JSON.stringify(helper);
  for (const phrase of [/45-day suggestion/, /Six-month suggestion/, /not a filing window/, /designated filing location/, /mailing it is not enough/, /rejected request does not retain/, /Do not assume weekends or holidays/, /consult an immigration attorney/]) assert.match(text, phrase);
  assert.doesNotMatch(text, /authorized stay ends|file before this date|Defaults to 6 months|requiredDone|requiredTotal/);
  const stale = ext.buildExtensionTimeline("2027-01-06", "2026-01-01", "2027-01-06");
  assert.equal(stale.requestedUntilDate, "");
  assert.equal(stale.savedRequestedUntilIgnored, true);
});
test("worksheet distinguishes conditional obligations, methods and evidence without sufficiency claims", () => {
  const helper = ext.buildExtensionHelper(profile("B2"));
  const item = id => helper.checklist.find(i => i.itemId === id);
  for (const id of ["account-ready", "doc-visa", "doc-passport"]) assert.equal(item(id).optional, true);
  for (const id of ["preparer", "interpreter"]) { assert.equal(item(id).optional, false); assert.match(item(id).detail, /Required if applicable/); }
  assert.match(item("account-ready").detail, /without co-applicants/);
  assert.match(item("account-ready").detail, /independent filings with separate fees/);
  assert.equal(item("account-ready").source.url, "https://www.uscis.gov/i539online");
  assert.match(item("form-applicants").detail, /paper Form I-539/);
  assert.match(item("doc-i94").detail, /differ on original\/copy/);
  assert.match(item("doc-financial-support").detail, /financial records/);
  assert.match(item("doc-temporary-stay").detail, /not a universal purchase requirement/);
  assert.match(item("doc-translation").detail, /competent to translate/);
  for (const topic of [/reasons/, /departure arrangements/, /foreign employment or residency/, /financially support/]) assert.match(item("statement-letter").detail, topic);
  assert.match(helper.progress.note, /not a complete list/);
});
test("privacy explains browser copies and downstream retention without claiming verified private analytics", () => {
  const html = privacyPage();
  for (const phrase of [/Effective December 12, 2026/, /material changes/, /Do Not Track/, /status history/, /requested extension end date/, /local storage/, /Signing out or deleting your server account does not remove/, /privacy\/site-data settings/, /read\/write permissions/, /own terms and privacy policy/, /does not erase copies/, /must be deleted separately/, /not end-to-end encrypted/, /not yet checked whether it runs on pages/]) assert.match(html, phrase);
  assert.doesNotMatch(html, /delete your account and all of its data/);
});
test("live sources cannot reach drafter and new visitor profiles require confirmation", async () => {
  const view = await readFile(new URL("../app/extension-view.tsx", import.meta.url), "utf8");
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(view, /extension-letter|StatementDrafter|localStorage|buildStatementLetter/);
  assert.match(view, /today=\$\{localToday\(\)\}/);
  assert.match(page, /Admission class on your current I-94/);
  assert.doesNotMatch(page, /stage === "VISITOR" \? "B1_B2"|File by .*if you can/);
  assert.match(landingPage(), /app-generated planning references/);
});
