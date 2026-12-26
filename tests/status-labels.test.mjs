import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { importTs } from "./helpers/ts-module.mjs";

const labels = await importTs("lib/status-labels.ts");
const { buildPlan, greenCardApplicantPrompt } = await importTs("lib/rules.ts");
const { normalizeProfile } = await importTs("lib/profile.ts");
const { visitorStatusLabel, buildExtensionChecklist } = await importTs("lib/extension.ts");
const { landingPage, privacyPage } = await importTs("lib/public-pages.ts");
const { AGENT_TOOLS } = await importTs("lib/mcp.ts");
const { AGENT_PROMPT, agentGuide } = await importTs("lib/agent-onboarding.ts");

test("LPR short label is uniformly Green Card across all fields, subtypes and surfaces", () => {
  assert.equal(labels.LPR_LEGAL_FULL_NAME, "Lawful Permanent Resident");
  assert.equal(labels.stageLabel("LPR"), "Green Card");
  assert.equal(labels.greenCardSinceLabel("Jan 1, 2020"), "Green Card since Jan 1, 2020");

  // Every LPR profile renders the same short label regardless of subtype.
  for (const statusSubtype of ["", "CARD_10_YEAR", "CARD_2_YEAR", "LPR", "PERMANENT_RESIDENT", "GREEN_CARD_HOLDER"]) {
    const profile = normalizeProfile({ lifecycleStage: "LPR", statusSubtype, greenCardSince: "2020-01-01", greenCardExpirationDate: "2030-01-01" });
    assert.equal(labels.profileStatusLabel(profile), "Green Card", statusSubtype);
    const plan = buildPlan(profile);
    assert.equal(plan.stageLabel, "Green Card", statusSubtype);
    const n400 = plan.items.find((item) => item.id.startsWith("lpr-n400-review:"));
    assert.deepEqual(n400.basis, ["Green Card since Jan 1, 2020"]);
  }

  // Card-holder subtypes on GREEN_CARD stage normalize to Green Card labels (never "Permanent resident" or "Green card holder").
  for (const [raw, expected] of [
    ["LPR", "Green Card"],
    ["PERMANENT_RESIDENT", "Green Card"],
    ["permanent resident", "Green Card"],
    ["GREEN_CARD_HOLDER", "Green Card"],
    ["CARD_10_YEAR", "Green Card (10-year)"],
    ["CARD_2_YEAR", "Green Card (2-year conditional)"],
    ["CONDITIONAL_LPR", "Green Card (2-year conditional)"],
    ["CONDITIONAL_RESIDENT", "Green Card (2-year conditional)"],
  ]) {
    assert.equal(labels.holderStatusLabel(raw), expected, raw);
    const decision = greenCardApplicantPrompt(normalizeProfile({ lifecycleStage: "GREEN_CARD", statusSubtype: raw }), "2026-12-25");
    assert.equal(decision.suppressed, true);
    assert.equal(decision.reason, `Saved status: ${expected}`);
  }

  const sinceDecision = greenCardApplicantPrompt(normalizeProfile({ lifecycleStage: "GREEN_CARD", greenCardSince: "2020-01-01" }), "2026-12-25");
  assert.equal(sinceDecision.suppressed, true);
  assert.equal(sinceDecision.reason, "Green Card since Jan 1, 2020");
});

test("all lifecycle stages and subtypes map to canonical shortest common labels", () => {
  const cases = [
    [{ lifecycleStage: "F1", statusSubtype: "" }, "Student (F-1)"],
    [{ lifecycleStage: "F1", statusSubtype: "STUDENT" }, "Student (F-1)"],
    [{ lifecycleStage: "F1", statusSubtype: "OPT" }, "OPT (F-1)"],
    [{ lifecycleStage: "F1", statusSubtype: "STEM_OPT" }, "STEM OPT (F-1)"],
    [{ lifecycleStage: "H1B", statusSubtype: "" }, "H-1B / H-4"],
    [{ lifecycleStage: "H1B", statusSubtype: "H1B" }, "H-1B"],
    [{ lifecycleStage: "H1B", statusSubtype: "H4" }, "H-4"],
    [{ lifecycleStage: "VISITOR", statusSubtype: "" }, "Visitor"],
    [{ lifecycleStage: "VISITOR", statusSubtype: "B1" }, "Visitor (B-1)"],
    [{ lifecycleStage: "VISITOR", statusSubtype: "B2" }, "Visitor (B-2)"],
    [{ lifecycleStage: "VISITOR", statusSubtype: "B1_B2" }, "Visitor (B-1/B-2)"],
    [{ lifecycleStage: "VISITOR", statusSubtype: "WT" }, "Visa Waiver (WT)"],
    [{ lifecycleStage: "VISITOR", statusSubtype: "WB" }, "Visa Waiver (WB)"],
    [{ lifecycleStage: "GREEN_CARD", statusSubtype: "" }, "Green Card process"],
    [{ lifecycleStage: "GREEN_CARD", statusSubtype: "PERM" }, "Green Card process · PERM"],
    [{ lifecycleStage: "GREEN_CARD", statusSubtype: "I140" }, "Green Card process · I-140"],
    [{ lifecycleStage: "GREEN_CARD", statusSubtype: "I485" }, "Green Card process · I-485"],
    [{ lifecycleStage: "GREEN_CARD", statusSubtype: "CONSULAR" }, "Green Card process · Consular"],
    [{ lifecycleStage: "LPR", statusSubtype: "" }, "Green Card"],
    [{ lifecycleStage: "CITIZENSHIP", statusSubtype: "" }, "Citizenship"],
  ];
  for (const [input, expected] of cases) {
    const profile = normalizeProfile(input);
    assert.equal(labels.profileStatusLabel(profile), expected, JSON.stringify(input));
    assert.equal(buildPlan(profile).stageLabel, expected, `buildPlan.stageLabel ${JSON.stringify(input)}`);
  }
});

test("visitor labels stay consistent across status-labels, extension helper, MCP tools and agent guide", () => {
  assert.equal(visitorStatusLabel("B1"), "Visitor (B-1)");
  assert.equal(visitorStatusLabel("B2"), "Visitor (B-2)");
  const checklist = buildExtensionChecklist({ statusSubtype: "B2", i94ExpirationDate: "2027-01-06", requestedUntilDate: "" });
  assert.equal(checklist.find((item) => item.itemId === "form-basis").title, "Basis: current status Visitor (B-2)");

  const extTool = AGENT_TOOLS.find((tool) => tool.name === "get_extension_helper");
  assert.match(extTool.description, /Visitor \(B-1\/B-2\)/);
  assert.match(AGENT_PROMPT, /Visitor \(B-1\/B-2\)/);
  assert.match(agentGuide("https://immigrantos.com", true), /Visitor \(B-1\/B-2\)/);
});

test("no stray non-canonical LPR or visitor display variants remain in user-visible pages and central labels", async () => {
  const landing = landingPage();
  const privacy = privacyPage();
  const pageSrc = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const rulesSrc = await readFile(new URL("../lib/rules.ts", import.meta.url), "utf8");

  assert.doesNotMatch(landing, /\bgreen card holders?\b/i);
  assert.doesNotMatch(landing, /\bpermanent residents?\b/i);
  assert.doesNotMatch(privacy, /\bpermanent residents?\b/i);
  assert.match(landing, /Green Cards/);
  assert.match(landing, /Student \(F-1\)/);

  // Centralized label table never contains bare "Permanent resident" or "Green card holder".
  const allLabelStrings = JSON.stringify({
    STAGE_LABELS: labels.STAGE_LABELS,
    STAGE_OPTIONS: labels.STAGE_OPTIONS,
    STATUS_SUBTYPE_LABELS: labels.STATUS_SUBTYPE_LABELS,
    HOLDER_STATUS_LABELS: labels.HOLDER_STATUS_LABELS,
    CASE_CATEGORY_LABELS: labels.CASE_CATEGORY_LABELS,
    DOCUMENT_KIND_LABELS: labels.DOCUMENT_KIND_LABELS,
  });
  assert.doesNotMatch(allLabelStrings, /(?<!Lawful )Permanent resident/i);
  assert.doesNotMatch(allLabelStrings, /Green card holder/i);
  assert.doesNotMatch(allLabelStrings, /Visitor \(B1\/B2\)/);

  // app/page.tsx and lib/rules.ts pull stage/status labels from lib/status-labels.ts rather than local duplicates.
  assert.match(pageSrc, /from "\.\.\/lib\/status-labels"/);
  assert.doesNotMatch(pageSrc, /const STAGES:/);
  assert.doesNotMatch(pageSrc, /const STATUS_LABELS:/);
  assert.match(rulesSrc, /from "\.\/status-labels"/);
  assert.doesNotMatch(rulesSrc, /const HOLDER_STATUS_LABELS:/);
});
