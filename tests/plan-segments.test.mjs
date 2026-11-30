// UX audit 2026-11-29, spec A + C locks:
// - every dated item carries an opensAt window (dueDate minus lead time);
// - segmentation puts due-within-90-days items in "attention", window-open
//   items in "coming", not-yet-open items in "later", dateless ones in
//   "ongoing" — a passport expiring in 2033 can never lead the plan;
// - plan order follows the segments, completed items land in "done";
// - source relevance: no item may carry an unrelated official link.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/rules.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { buildPlan, segmentPlan, itemSources } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const TODAY = "2026-11-29";
const byPrefix = (items, prefix) => items.find((item) => item.id.startsWith(prefix));

test("far-future passport and green card never reach the attention segment", () => {
  const plan = buildPlan({
    displayName: "Chao-like", lifecycleStage: "LPR",
    greenCardSince: "2024-07-06", greenCardExpirationDate: "2034-07-08",
    passportExpirationDate: "2033-09-21",
  });
  const groups = segmentPlan(plan.items, TODAY);
  assert.deepEqual(groups.attention, [], "nothing is due within 90 days, so no hero may be shown");
  const passport = byPrefix(plan.items, "universal-passport-expiry:");
  assert.equal(passport.opensAt, "2032-09-21");
  assert.ok(groups.later.includes(passport), "passport collapses to a Later one-liner");
  const card = byPrefix(plan.items, "lpr-card-expiry:");
  assert.equal(card.opensAt, "2034-01-08");
  assert.ok(groups.later.includes(card));
  const n400 = byPrefix(plan.items, "lpr-n400-review:");
  assert.ok(groups.ongoing.includes(n400), "dateless reviews are ongoing, not open actions");
});

test("visitor I-94 inside 90 days is attention; its passport stays later", () => {
  const plan = buildPlan({
    displayName: "Parent", lifecycleStage: "VISITOR",
    i94ExpirationDate: "2027-01-06", passportExpirationDate: "2031-02-28",
  });
  const groups = segmentPlan(plan.items, TODAY);
  assert.ok(groups.attention.includes(byPrefix(plan.items, "visitor-i94-end:")));
  assert.ok(groups.later.includes(byPrefix(plan.items, "universal-passport-expiry:")));
  assert.equal(plan.items[0].id.startsWith("visitor-i94-end:"), true, "attention sorts first in the plan");
});

test("window-open item with a distant due date is coming, not later", () => {
  const plan = buildPlan({
    displayName: "Student", lifecycleStage: "F1", admissionBasis: "DS_TRANSITION",
    programEndDate: "2027-06-01",
  });
  const program = byPrefix(plan.items, "f1-program-end:");
  assert.equal(program.opensAt, "2026-06-01", "I-20 window opens 12 months ahead");
  const groups = segmentPlan(plan.items, TODAY);
  assert.ok(groups.coming.includes(program));
});

test("H-1B planning reminder outranks the I-94 end date itself", () => {
  const plan = buildPlan({ displayName: "Worker", lifecycleStage: "H1B", statusSubtype: "H1B", i94ExpirationDate: "2027-08-31" });
  const groups = segmentPlan(plan.items, "2026-12-01");
  assert.equal(groups.attention[0]?.id.startsWith("h1b-extension-planning:"), true, "the six-month planning date is what needs attention");
  assert.ok(groups.later.includes(byPrefix(plan.items, "h1b-i94-end:")));
});

test("completed items land in the done group and leave attention", () => {
  const profile = { displayName: "Resident", lifecycleStage: "LPR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01", eadEndDate: "2027-02-01" };
  const open = segmentPlan(buildPlan(profile).items, TODAY);
  assert.ok(open.attention.includes(byPrefix(open.attention, "ead-expiry:")), "EAD due in ~2 months needs attention");
  const done = segmentPlan(buildPlan(profile, ["ead-expiry:2027-02-01"]).items, TODAY);
  assert.ok(done.done.some((item) => item.id.startsWith("ead-expiry:")));
  assert.ok(!done.attention.some((item) => item.id.startsWith("ead-expiry:")));
});

test("source relevance lock: no unrelated official links anywhere", () => {
  const profiles = [
    { displayName: "F1", lifecycleStage: "F1", admissionBasis: "FIXED_DATE", programEndDate: "2027-06-01", i94ExpirationDate: "2027-07-01", passportExpirationDate: "2032-06-30" },
    { displayName: "H1B", lifecycleStage: "H1B", statusSubtype: "H1B", i94ExpirationDate: "2027-08-31", passportExpirationDate: "2032-06-30" },
    { displayName: "Visitor", lifecycleStage: "VISITOR", i94ExpirationDate: "2027-01-06", passportExpirationDate: "2031-02-28" },
    { displayName: "LPR", lifecycleStage: "LPR", greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01", passportExpirationDate: "2033-09-21" },
  ];
  for (const profile of profiles) {
    const plan = buildPlan(profile);
    for (const item of plan.items) {
      for (const src of itemSources(item)) {
        assert.ok(!src.url.includes("tourism-visit/visitor"), `${profile.displayName}/${item.id} still carries the visitor-visa page`);
        assert.ok(!src.url.includes("visa-expiration-date"), `${profile.displayName}/${item.id} still carries the DOS visa-expiration page`);
      }
    }
    const passport = byPrefix(plan.items, "universal-passport-expiry:");
    assert.deepEqual(itemSources(passport), [], `${profile.displayName}: passport must have no link`);
  }
  const f1 = buildPlan(profiles[0]);
  assert.equal(byPrefix(f1.items, "f1-i94-end:").source.url, "https://i94.cbp.dhs.gov");
  const h1b = buildPlan(profiles[1]);
  assert.equal(byPrefix(h1b.items, "h1b-i94-end:").source.url, "https://i94.cbp.dhs.gov");
  assert.equal(byPrefix(h1b.items, "h1b-extension-planning:").source.url, "https://i94.cbp.dhs.gov");
});
