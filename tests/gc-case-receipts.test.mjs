import assert from "node:assert/strict";
import test from "node:test";

import { importTs } from "./helpers/ts-module.mjs";
const { buildPlan } = await importTs("lib/rules.ts");

test("gc-case-receipts is an organization suggestion citing official case-status guidance", () => {
  const plan = buildPlan({ displayName: "Test", lifecycleStage: "GREEN_CARD" });
  const action = plan.items.find((item) => item.id.startsWith("gc-case-receipts:"));
  assert.ok(action);
  assert.equal(action.id, "gc-case-receipts:review");
  assert.equal(action.title, "Track your USCIS receipts in Cases");
  assert.equal(action.description, "Add each USCIS receipt number under Cases, so every status check starts from one place.");
  assert.equal(action.dueDate, null);
  assert.deepEqual(action.basis, ["Green-card journey selected"]);
  assert.deepEqual(action.source, {
    label: "USAGov: Check immigration case status",
    url: "https://www.usa.gov/immigration-case-status",
    ruleVersion: "Official case-status guidance",
  });
});

test("saved cases hide only the receipt suggestion and preserve prior completion when it returns", () => {
  for (const priorityDate of [undefined, "2020-03-15"]) {
    const profile = { displayName: "Test", lifecycleStage: "GREEN_CARD", priorityDate };
    const keys = ["gc-case-receipts:review"];
    const zero = buildPlan(profile, keys, { hasSavedCases: false });
    const one = buildPlan(profile, keys, { hasSavedCases: true });
    assert.equal(zero.items.find((i) => i.id === keys[0]).completed, true);
    assert.deepEqual(one.items, zero.items.filter((i) => i.id !== keys[0]));
    assert.deepEqual(one.missingFields, zero.missingFields);
    assert.equal(buildPlan(profile, keys).items.find((i) => i.id === keys[0]).completed, true);
  }
});
