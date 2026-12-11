import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/rules.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { buildPlan } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const I94 = {
  label: "CBP: I-94 arrival/departure record",
  url: "https://i94.cbp.dhs.gov",
  ruleVersion: "Official reference · check current instructions",
};

// UX audit 2026-11-29 (spec C): H-1B I-94 items pointed at a Department of
// State page about visa-sticker expiration — a different subject. The direct
// source for an I-94 admit-until date is the CBP I-94 record site.
for (const statusSubtype of ["H1B", "H4"]) {
  test(`${statusSubtype}: saved-I-94 actions use the CBP I-94 source and task wording`, () => {
    const plan = buildPlan({ displayName: "Test", lifecycleStage: "H1B", statusSubtype, i94ExpirationDate: "2027-08-31" });

    const planning = plan.items.find((item) => item.id.startsWith("h1b-extension-planning:"));
    assert.ok(planning);
    assert.equal(planning.id, "h1b-extension-planning:2027-02-28");
    assert.equal(planning.dueDate, "2027-02-28", "six months before the saved I-94 date (clamped to month end)");
    assert.equal(planning.title, "Start planning for your I-94 date");
    assert.equal(planning.description, "Immigrant OS places this planning task six months before your saved I-94 date; it does not send a notification. Start the extension conversation with your employer and counsel now.");
    assert.deepEqual(planning.basis, ["Saved I-94 date: Aug 31, 2027", "App planning preference: six months before the saved date"]);
    assert.equal(planning.severity, "important");
    assert.equal(planning.confidence, "preliminary");
    assert.deepEqual(planning.source, I94);

    const end = plan.items.find((item) => item.id.startsWith("h1b-i94-end:"));
    assert.ok(end);
    assert.equal(end.id, "h1b-i94-end:2027-08-31");
    assert.equal(end.dueDate, "2027-08-31");
    assert.equal(end.title, "Check your I-94 admit-until date");
    assert.equal(end.description, "Check your latest I-94 record against this date, and review any USCIS notices with qualified counsel.");
    assert.deepEqual(end.basis, ["I-94 admit-until date: Aug 31, 2027"]);
    assert.equal(end.severity, "critical");
    assert.equal(end.confidence, "needs-review");
    assert.deepEqual(end.source, I94);

    assert.ok(!JSON.stringify(plan).includes("visa-expiration-date"), "DOS visa-expiration page must not be attached to I-94 items");
  });
}

test("H1B planning reminder is exactly six months before the saved I-94 date", () => {
  const plan = buildPlan({ displayName: "Test", lifecycleStage: "H1B", statusSubtype: "H1B", i94ExpirationDate: "2027-01-15" });
  assert.equal(plan.items.find((item) => item.id.startsWith("h1b-extension-planning:")).dueDate, "2026-07-15");
});
