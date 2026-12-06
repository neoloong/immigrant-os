// Family-member identity helpers (family IA redesign, 2026-12-06):
// deterministic identification colors without a database field, relationship
// labels, and the switcher's one-line summary.
import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";

const fm = await importTs("lib/family-members.ts");
const { MEMBER_COLORS, memberColor, familyColors, relationshipLabel, memberSummary } = fm;

test("account holder is always deep blue; known relationships map to fixed colors", () => {
  assert.equal(memberColor({ isPrimary: true }, 3).id, "navy");
  assert.equal(memberColor({ relationship: "spouse" }, 4).id, "amber");
  assert.equal(memberColor({ relationship: "Child" }, 0).id, "teal");
  assert.equal(memberColor({ relationship: "parent" }, 0).id, "plum");
});

test("other members rotate through the palette in creation order", () => {
  const ids = [0, 1, 2, 3, 4, 5].map((index) => memberColor({}, index).id);
  assert.deepEqual(ids, ["amber", "teal", "plum", "rose", "olive", "amber"]);
  const family = familyColors([{ isPrimary: true }, {}, {}, {}]).map((color) => color.id);
  assert.deepEqual(family, ["navy", "amber", "teal", "plum"]);
  assert.deepEqual(familyColors([{ isPrimary: true }, {}]), familyColors([{ isPrimary: true }, {}]), "deterministic");
});

test("a stored preference can override the derived color later", () => {
  assert.equal(memberColor({ isPrimary: true }, 0, "rose").id, "rose");
  assert.equal(memberColor({}, 1, "not-a-color").id, "teal", "unknown overrides fall back");
  for (const color of Object.values(MEMBER_COLORS)) assert.match(color.strong, /^#[0-9a-f]{6}$/);
});

test("relationship labels use family wording", () => {
  assert.equal(relationshipLabel({ isPrimary: true }), "You");
  assert.equal(relationshipLabel({}), "Family member");
  assert.equal(relationshipLabel({ relationship: "SPOUSE" }), "Spouse");
});

test("switcher summary: cases · to-dos, plain wording when nothing is tracked", () => {
  assert.equal(memberSummary(2, 2), "2 cases · 2 to-dos");
  assert.equal(memberSummary(1, 1), "1 case · 1 to-do");
  assert.equal(memberSummary(1, 0), "1 case · no to-dos");
  assert.equal(memberSummary(3, null), "3 cases");
  assert.equal(memberSummary(0, null), "No cases tracked");
  assert.equal(memberSummary(0, 0), "No cases tracked");
  assert.equal(memberSummary(0, 2), "No cases tracked · 2 to-dos");
});
