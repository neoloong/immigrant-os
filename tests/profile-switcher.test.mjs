// Person-switching UX locks (Chao, 2026-12-04, after hands-on use):
// - switching people must be reachable from every page, in the header;
// - the control speaks "family / people", never "switch account";
// - no bare "Open" action may stand in for entering a person's plan —
//   the person's card itself is the control, like mainstream family apps.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

test("person switcher renders in the app header, ahead of every view", () => {
  const switcher = source.indexOf("<ProfileSwitcher");
  const workspace = source.indexOf('<section className="workspace"');
  assert.ok(switcher > 0, "ProfileSwitcher must be rendered");
  assert.ok(workspace > switcher, "switcher belongs to the header above the workspace, so it shows on all views");
});

test("switcher speaks family, not accounts, and marks the current person", () => {
  assert.ok(source.includes('aria-label="Family"'), "switch menu is labelled Family");
  assert.ok(source.includes('switcher-menu-label">Family</p>'), "switch menu heading is Family");
  assert.ok(source.includes("Switch family member"), "trigger describes switching a family member");
  assert.ok(source.includes('role="menuitemradio"'), "each family member is a selectable menu row");
  assert.ok(source.includes('aria-checked={isActive}'), "the person on screen is marked in the list");
  assert.ok(!source.includes("Switch profile"), "old Switch profile wording is gone");
  assert.ok(!source.includes("Switch account"), "switching people is never framed as switching accounts");
});

test("no bare Open action remains in profile or entry navigation", () => {
  assert.ok(!/>Open</.test(source), "no standalone Open button or link text");
  assert.ok(!source.includes("Opening…"), "no Opening… pending label");
  assert.ok(!source.includes("Couldn’t open"), "switch failures say switch, not open");
  assert.ok(source.includes('ext-entry-cta">Start'), "the extension entry card uses an explicit verb");
});

test("family profile cards are whole-card switch controls", () => {
  assert.ok(source.includes('" clickable"'), "person cards carry the clickable treatment");
  assert.ok(
    source.includes('closest("button, a, input, textarea, select, form")'),
    "clicks on real controls inside a card never trigger the card switch",
  );
  assert.ok(source.includes("onShowPlan"), "tapping the person already on screen goes to their action plan");
  assert.ok(!source.includes('"Open"'), "the old per-card Open button is removed");
});

test("main navigation uses the family label", () => {
  assert.ok(source.includes('label: "Family", short: "Family"'), "the profiles section is labelled Family in both navs");
});
