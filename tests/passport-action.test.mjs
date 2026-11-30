import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/rules.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { buildPlan, itemSources } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

// UX audit 2026-11-29 (spec C): the passport action must not carry the
// unrelated Department of State visitor-visa page as its "official source".
// No U.S. government page covers foreign passport renewal, so the source is
// null and the card gives text guidance to the issuing authority instead.
test("passport action has no link source, only issuing-authority guidance", () => {
  for (const lifecycleStage of ["F1", "H1B", "VISITOR", "GREEN_CARD", "LPR", "CITIZENSHIP"]) {
    const plan = buildPlan({ displayName: "Test", lifecycleStage, passportExpirationDate: "2029-10-01" });
    const action = plan.items.find((item) => item.id.startsWith("universal-passport-expiry:"));
    assert.ok(action, lifecycleStage);
    assert.equal(action.id, "universal-passport-expiry:2029-10-01");
    assert.equal(action.title, "Passport expires");
    assert.equal(action.description, "Renewal is handled by your passport's issuing authority, not USCIS. Start by checking that authority's current renewal instructions.");
    assert.equal(action.dueDate, "2029-10-01");
    assert.equal(action.opensAt, "2028-10-01", "window opens 12 months before expiry");
    assert.equal(action.severity, "important");
    assert.equal(action.confidence, "needs-review");
    assert.deepEqual(action.basis, ["Passport expiration: Oct 1, 2029"]);
    assert.equal(action.source, null, "no official link exists for foreign passport renewal");
    assert.deepEqual(itemSources(action), []);
    assert.match(action.sourceNote ?? "", /issuing authority/);
    assert.ok(!JSON.stringify(plan).includes("tourism-visit/visitor"), "visitor-visa URL must not appear anywhere in the plan");
  }
});
