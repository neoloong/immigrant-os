// Fix round 2026-12-13 — independent-review SHOULD-FIX items.
//
// S1: residual green-card dates must not silently suppress the applicant-only
//     Visa Bulletin / priority-date prompt, and a suppression must always be
//     visible (a dateless informational note).
// S2: the Green card stage must tell people who already hold a card where to
//     go (Permanent resident stage, "Resident since" / "Green Card expires").
// S3: the visa-expiration note only belongs on the stages that collect a visa
//     date, and informational items are never counted as open actions.
//
// Synthetic data only: every date, subtype and name below is invented.
import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import worker from "../dist/server/index.js";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { importTs } from "./helpers/ts-module.mjs";

const { buildPlan, segmentPlan, countOpenActions, normalizeStatusCode, greenCardApplicantPrompt, SOURCES } = await importTs("lib/rules.ts");
const { normalizeProfile } = await importTs("lib/profile.ts");
const { calendarFile } = await importTs("lib/calendar.ts");
const { buildAssistantSnapshot } = await importTs("lib/assistant-context.ts");
const { deterministicAnswer } = await importTs("lib/assistant-deterministic.ts");
const { AGENT_TOOLS } = await importTs("lib/mcp.ts");

// Fixed "today" for every date comparison in this file.
const TODAY = "2026-12-13";

const planFor = (data, completed = []) => buildPlan(normalizeProfile(data), completed, { today: TODAY });
const hasItem = (plan, prefix) => plan.items.some((item) => item.id.startsWith(prefix));
const item = (plan, prefix) => plan.items.find((entry) => entry.id.startsWith(prefix));

// ---------------------------------------------------------------------------
// S1 — the suppression predicate and its visible note
// ---------------------------------------------------------------------------

test("S1a. every applicant step keeps the Visa Bulletin prompt with residual card dates", () => {
  const steps = ["PERM", "I140", "I485", "CONSULAR", "perm", "i140", "i-140", "i 140", "I_485", "consular ", " Consular"];
  for (const statusSubtype of steps) {
    const saved = { lifecycleStage: "GREEN_CARD", statusSubtype, greenCardSince: "2024-06-01", greenCardExpirationDate: "2034-06-01" };
    const plan = planFor(saved);
    assert.ok(hasItem(plan, "gc-visa-bulletin:"), `applicant step must keep the prompt: ${statusSubtype}`);
    assert.ok(!hasItem(plan, "green-card-holder-note:"), `no suppression note for an applicant step: ${statusSubtype}`);
    assert.ok(plan.missingFields.includes("Priority date"), statusSubtype);
    assert.ok(plan.items.find((entry) => entry.id.startsWith("gc-visa-bulletin:")).basis.some((b) => b === "Priority date missing"));

    const withDate = planFor({ ...saved, priorityDate: "2021-04-15" });
    assert.ok(hasItem(withDate, "gc-visa-bulletin:"), statusSubtype);
    assert.ok(!withDate.missingFields.includes("Priority date"), statusSubtype);
    assert.ok(withDate.items.find((entry) => entry.id.startsWith("gc-visa-bulletin:")).basis.some((b) => b.includes("Apr 15, 2021")));
  }
});

test("S1b. a future green-card date never suppresses, with or without an applicant step", () => {
  for (const greenCardSince of ["2026-12-14", "2027-06-01"]) {
    const future = { lifecycleStage: "GREEN_CARD", greenCardSince, greenCardExpirationDate: "2037-06-01" };
    for (const statusSubtype of ["", "I485", "PERM"]) {
      const plan = planFor({ ...future, statusSubtype });
      assert.ok(hasItem(plan, "gc-visa-bulletin:"), `future resident-since date (${greenCardSince}) must not suppress: ${statusSubtype}`);
      assert.ok(!hasItem(plan, "green-card-holder-note:"), `${greenCardSince} / ${statusSubtype}`);
      assert.ok(plan.missingFields.includes("Priority date"), `${greenCardSince} / ${statusSubtype}`);
    }
  }
});

test("S1c. no step plus a past or today resident-since date suppresses, and says so visibly", () => {
  for (const greenCardSince of ["2024-06-01", TODAY]) {
    const plan = planFor({ lifecycleStage: "GREEN_CARD", greenCardSince, greenCardExpirationDate: "2034-06-01" });
    assert.ok(!hasItem(plan, "gc-visa-bulletin:"), `resident-since date (${greenCardSince}) without a step suppresses the applicant prompt`);
    assert.ok(!plan.missingFields.includes("Priority date"), greenCardSince);
    const note = item(plan, "green-card-holder-note:");
    assert.ok(note, `the suppression must be visible (${greenCardSince})`);
    assert.equal(note.severity, "info");
    assert.equal(note.dueDate, null);
    assert.equal(note.opensAt, null);
    assert.equal(note.source, null, "an app note about the saved record cites no official page");
    assert.match(note.sourceNote, /No official page is cited/);
    assert.match(note.description, /not shown/);
    assert.match(note.description, /Green Card process stage/);
    assert.match(note.description, /Green Card stage/);
    assert.match(note.description, /Green Card since/);
    assert.match(note.description, /Green Card expires/);
    assert.doesNotMatch(note.description, /eligible|qualify|approved|denied/i, "no legal conclusion");
    assert.ok(note.basis.some((b) => b.includes(greenCardSince.slice(0, 4))), note.basis.join(" | "));
    // The note is not an action and never reaches the calendar.
    assert.ok(segmentPlan(plan.items, TODAY).ongoing.includes(note));
    const ics = (calendarFile("synth-profile", plan) ?? "").replace(/\r\n /g, "");
    assert.ok(!ics.includes("green-card-holder-note"));
  }
});

test("S1d. a lone card expiration date does not suppress (leftover field, not proof)", () => {
  const plan = planFor({ lifecycleStage: "GREEN_CARD", greenCardExpirationDate: "2034-06-01" });
  assert.ok(hasItem(plan, "gc-visa-bulletin:"), "a lone expiration date must not hide the applicant prompt");
  assert.ok(!hasItem(plan, "green-card-holder-note:"));
  assert.ok(plan.missingFields.includes("Priority date"));
});

test("S1e. an explicit card-holder status suppresses even without dates", () => {
  const holders = ["CARD_2_YEAR", "CARD_10_YEAR", "LPR", "PERMANENT_RESIDENT", "GREEN_CARD_HOLDER", "CONDITIONAL_LPR", "CONDITIONAL_RESIDENT", "permanent resident", "permanent-resident", "GREEN CARD HOLDER", "card 2 year"];
  for (const statusSubtype of holders) {
    const plan = planFor({ lifecycleStage: "GREEN_CARD", statusSubtype });
    assert.ok(!hasItem(plan, "gc-visa-bulletin:"), `card-holder status must suppress: ${statusSubtype}`);
    assert.ok(!plan.missingFields.includes("Priority date"), statusSubtype);
    const note = item(plan, "green-card-holder-note:");
    assert.ok(note, `suppression must stay visible: ${statusSubtype}`);
    assert.equal(note.severity, "info");
  }
});

test("S1f. a card-holder status with a future resident-since date still keeps the prompt", () => {
  // Decided conservatively: a resident-since date in the future is not proof
  // of a card that already exists, so the applicant prompt stays and no note
  // is shown.
  for (const greenCardSince of ["2026-12-14", "2027-06-01"]) {
    const plan = planFor({ lifecycleStage: "GREEN_CARD", statusSubtype: "CARD_10_YEAR", greenCardSince });
    assert.ok(hasItem(plan, "gc-visa-bulletin:"), `a future resident-since date (${greenCardSince}) must not suppress`);
    assert.ok(!hasItem(plan, "green-card-holder-note:"), `no note (${greenCardSince}): the profile does not record an existing card`);
    assert.ok(plan.missingFields.includes("Priority date"), greenCardSince);
  }
});

test("S1g. the Permanent resident and Citizenship stages have no green-card prompt and no note", () => {
  for (const lifecycleStage of ["LPR", "CITIZENSHIP"]) {
    const plan = planFor({ lifecycleStage, greenCardSince: "2024-06-01", greenCardExpirationDate: "2034-06-01" });
    assert.ok(!hasItem(plan, "gc-visa-bulletin:"), lifecycleStage);
    assert.ok(!hasItem(plan, "green-card-holder-note:"), lifecycleStage);
  }
});

test("S1h. one normalization is used for every saved status value", () => {
  assert.equal(normalizeStatusCode("I-140"), "I140");
  assert.equal(normalizeStatusCode("I\u2013140"), "I140");
  assert.equal(normalizeStatusCode("card\u20142\u2014year"), "CARD2YEAR");
  assert.equal(normalizeStatusCode("permanent\u2010resident"), "PERMANENTRESIDENT");
  assert.equal(normalizeStatusCode("i 140"), "I140");
  assert.equal(normalizeStatusCode("I_140"), "I140");
  assert.equal(normalizeStatusCode(" perm "), "PERM");
  assert.equal(normalizeStatusCode("permanent-resident"), "PERMANENTRESIDENT");
  assert.equal(normalizeStatusCode(null), "");
  // The same value means the same thing everywhere.
  assert.equal(
    greenCardApplicantPrompt(normalizeProfile({ lifecycleStage: "GREEN_CARD", statusSubtype: "i-485" }), TODAY).suppressed,
    greenCardApplicantPrompt(normalizeProfile({ lifecycleStage: "GREEN_CARD", statusSubtype: "I485" }), TODAY).suppressed,
  );
  assert.equal(
    greenCardApplicantPrompt(normalizeProfile({ lifecycleStage: "GREEN_CARD", statusSubtype: "permanent resident" }), TODAY).suppressed,
    greenCardApplicantPrompt(normalizeProfile({ lifecycleStage: "GREEN_CARD", statusSubtype: "PERMANENT_RESIDENT" }), TODAY).suppressed,
  );
  // The card-validity subtype is read with the same helper (one normalization).
  const conditional = planFor({ lifecycleStage: "LPR", statusSubtype: "card 2 year", greenCardSince: "2024-06-01", greenCardExpirationDate: "2027-06-01" });
  const card = item(conditional, "lpr-card-expiry:");
  assert.ok(card);
  assert.equal(card.source.url, "https://www.uscis.gov/i-751", "a 2-year conditional card is read the same way in every spelling");
});

test("S1i. the plan never infers a stage from free-text case content", async (t) => {
  const DB = sqliteD1();
  const migrations = (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();
  for (const file of migrations) DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  t.after(() => DB.close());
  const env = {
    DB, BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
    AGENT_MCP_ENABLED: "true", ASSISTANT_LLM_ENABLED: "false",
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  for (const [email, statusSubtype] of [
    ["synth-case-step@example.test", "I485"],
    ["synth-case-blank@example.test", ""],
  ]) {
    const call = (path, method = "GET", body) => worker.fetch(new Request(`https://synth.test${path}`, {
      method,
      headers: { "oai-authenticated-user-email": email, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }), env, ctx);

    const profile = (await (await call("/api/profile", "PUT", { displayName: "Synth Applicant", lifecycleStage: "GREEN_CARD", statusSubtype })).json()).profile;
    const saved = (await (await call(`/api/cases?profileId=${profile.id}`, "POST", { receiptNumber: "IOE0000000001", category: "GREEN_CARD", nickname: "Green card approved" })).json()).case;
    await call(`/api/cases?profileId=${profile.id}`, "PATCH", { id: saved.id, statusText: "Green card issued; card received" });

    const plan = (await (await call(`/api/plan?profileId=${profile.id}`)).json()).plan;
    assert.ok(hasItem(plan, "gc-visa-bulletin:"), `case text never suppresses the applicant prompt (subtype=${JSON.stringify(statusSubtype)})`);
    assert.ok(!hasItem(plan, "green-card-holder-note:"), `case text never produces a holder note (subtype=${JSON.stringify(statusSubtype)})`);
    assert.ok(plan.missingFields.includes("Priority date"), statusSubtype);
  }
});

// ---------------------------------------------------------------------------
// S2 — the Green card stage tells card holders where to go
// ---------------------------------------------------------------------------

const root = resolve(import.meta.dirname, "..");
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const temp = await mkdtemp(join(cache, "fixround-render-"));
let components;
try {
  await build({
    stdin: {
      contents: `${await readFile(join(root, "app/page.tsx"), "utf8")}\nexport { ProfileFields, PlanView, SettingsPage, DocumentsView };`,
      loader: "tsx",
      resolveDir: join(root, "app"),
    },
    bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "components.mjs"),
  });
  components = await import(pathToFileURL(join(temp, "components.mjs")).href);
} finally { await rm(temp, { recursive: true, force: true }); }

const renderProfileFields = (overrides) => renderToStaticMarkup(React.createElement(components.ProfileFields, {
  draft: {
    id: "synth", displayName: "Synth Person", lifecycleStage: "GREEN_CARD", statusSubtype: "PERM", admissionBasis: "",
    programEndDate: null, eadEndDate: null, i94ExpirationDate: null, passportExpirationDate: null, visaExpirationDate: null,
    priorityDate: null, greenCardSince: null, greenCardExpirationDate: null, naturalizationBasis: "five_year",
    ...overrides,
  },
  setDraft: () => {},
  nameLabel: "Your name",
}));

test("S2. the Green Card process stage points existing card holders to the Green Card stage", () => {
  const html = renderProfileFields({});
  assert.match(html, /class="review-note span-2"/, "S2 guidance spans full 2-column grid width");
  assert.match(html, /Already have a Green Card\?/);
  assert.match(html, /<strong>Green Card<\/strong>/);
  assert.match(html, /Green Card since/);
  assert.match(html, /Green Card expires/);
  assert.match(html, /Current step/);
  assert.doesNotMatch(html, /you are eligible|you qualify|approved|denied/i, "no legal conclusion");
  // Other stages do not carry the guidance.
  for (const lifecycleStage of ["F1", "H1B", "VISITOR", "LPR", "CITIZENSHIP"]) {
    const other = renderProfileFields({ lifecycleStage });
    assert.doesNotMatch(other, /Already have a Green Card\?/, lifecycleStage);
  }
});

// ---------------------------------------------------------------------------
// S3 — the visa note belongs to its stages, and info items are not actions
// ---------------------------------------------------------------------------

test("S3a. the visa-expiration note appears only where a visa date is collected", () => {
  for (const lifecycleStage of ["H1B", "VISITOR"]) {
    const plan = planFor({ lifecycleStage, statusSubtype: lifecycleStage === "H1B" ? "H1B" : "B2", i94ExpirationDate: "2027-10-01", visaExpirationDate: "2029-05-15" });
    const info = item(plan, "visa-expiration-info:");
    assert.ok(info, `${lifecycleStage} collects a visa date and must show the note`);
    assert.equal(info.severity, "info");
    assert.equal(info.dueDate, null);
    assert.equal(info.source.url, "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/visa-expiration-date.html");
  }
  for (const lifecycleStage of ["F1", "GREEN_CARD", "LPR", "CITIZENSHIP"]) {
    const plan = planFor({ lifecycleStage, visaExpirationDate: "2029-05-15", greenCardSince: "2024-06-01" });
    assert.ok(!hasItem(plan, "visa-expiration-info:"), `${lifecycleStage} does not collect a visa date: no note`);
  }
});

test("S3b. informational items are never counted as open actions", () => {
  // A dated action plus an informational note: only the action is counted.
  const visitor = planFor({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-10-01", visaExpirationDate: "2029-05-15" });
  assert.equal(countOpenActions(visitor.items), 1);
  assert.match(visitor.summary, /^1 open action calculated from your saved profile\.$/);

  // The same rule holds with several dated actions.
  const h1b = planFor({ lifecycleStage: "H1B", statusSubtype: "H1B", i94ExpirationDate: "2027-10-01", visaExpirationDate: "2029-05-15" });
  assert.equal(countOpenActions(h1b.items), 2);
  assert.match(h1b.summary, /^2 open actions calculated from your saved profile\.$/);

  // The green-card holder note is informational: it is not counted, but the
  // real receipt-tracking action still is.
  const suppressed = planFor({ lifecycleStage: "GREEN_CARD", greenCardSince: "2024-06-01" });
  assert.ok(hasItem(suppressed, "green-card-holder-note:"));
  assert.equal(countOpenActions(suppressed.items), 1);
  assert.match(suppressed.summary, /^1 open action calculated from your saved profile\.$/);

  // Completed items stay excluded.
  const done = planFor({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-10-01", visaExpirationDate: "2029-05-15" }, ["visitor-i94-end:2027-10-01"]);
  assert.equal(countOpenActions(done.items), 0);
  assert.match(done.summary, /^0 open actions calculated from your saved profile\.$/);

  // Missing-field prompts are still counted, in their own branch.
  const incomplete = planFor({ lifecycleStage: "GREEN_CARD", statusSubtype: "I485" });
  assert.deepEqual(incomplete.missingFields, ["Priority date"]);
  assert.match(incomplete.summary, /^1 item is needed to complete your timeline\.$/);
});

test("S3c. the informational notes never create a calendar event", () => {
  const visitor = planFor({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-10-01", visaExpirationDate: "2029-05-15" });
  const ics = (calendarFile("synth-profile", visitor) ?? "").replace(/\r\n /g, "");
  assert.ok(!ics.includes("visa-expiration-info"));
  assert.ok(!ics.includes("20290515"));
});

// ---------------------------------------------------------------------------
// NITs fixed in this round
// ---------------------------------------------------------------------------

test("N4. the Chinese waitlist line limits instant access to new sign-ups and the support line leaks no account status", async () => {
  const { landingPage } = await importTs("lib/public-pages.ts");
  const html = landingPage();
  // The success page already limits instant access to new sign-ups; the form
  // line now says the same thing in Chinese.
  assert.match(html, /公测中：在下面留下邮箱，公开测试的新注册提交即开通/);
  assert.doesNotMatch(html, /在下面留下邮箱，提交即开通/, "the Chinese form line must not promise instant access without the new-sign-up limit");
  // A uniform support line, the same for every visitor.
  assert.match(html, /If you cannot sign in, <a href="\/support">contact support<\/a>/);
  assert.match(html, /无法登录请联系<a href="\/support\?lang=zh">支持页面<\/a>/);
  const supportLine = html.match(/If you cannot sign in[^<]*<a[^>]*>[^<]*<\/a>[^<]*/)?.[0] ?? "";
  assert.doesNotMatch(supportLine, /pending|approved|duplicate|declined|already|registered|not found/i, "the English support line must not reveal any account status");
  const zhParagraph = html.match(/<p class="waitlist-zh"[^>]*>[\s\S]*?<\/p>/)?.[0] ?? "";
  assert.ok(zhParagraph.length > 0, "Chinese waitlist paragraph must be present");
  assert.doesNotMatch(zhParagraph, /pending|approved|duplicate|declined|already|registered|not found|待审核|已通过|重复|已拒绝|已注册|未找到/i, "the Chinese waitlist paragraph must not reveal any account status");
});

test("N9. the login page's tracks-does-not-judge bullet keeps the verification tail sentence", async () => {
  const { brandedLoginPage } = await importTs("lib/public-pages.ts");
  const html = brandedLoginPage({ googleLogin: true });
  assert.match(html, /It tracks, it does not judge\./);
  assert.match(html, /Verify dates and requirements against official sources\./);
});

test("N6. a requested-until date that is already past says so, without a legal conclusion", async () => {
  const { buildExtensionHelper } = await importTs("lib/extension.ts");
  const root = resolve(import.meta.dirname, "..");
  const cache = join(root, "node_modules/.cache");
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, "fixround-ext-"));
  let view;
  try {
    await build({
      stdin: {
        contents: `${await readFile(join(root, "app/extension-view.tsx"), "utf8")}\nexport { TimelineCards };`,
        loader: "tsx",
        resolveDir: join(root, "app"),
      },
      bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "extension.mjs"),
    });
    view = await import(pathToFileURL(join(temp, "extension.mjs")).href);
  } finally { await rm(temp, { recursive: true, force: true }); }

  const render = (helper) => renderToStaticMarkup(React.createElement(view.TimelineCards, { data: helper, busy: false, onSave: async () => true }));
  // The requested-until date is after the I-94 date but already past.
  const past = buildExtensionHelper({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-01-06", extensionRequestedUntil: "2027-03-01" }, [], "2027-06-01");
  assert.equal(past.available, true);
  const pastHtml = render(past);
  assert.match(pastHtml, /This date is earlier than today\./);
  assert.match(pastHtml, /kept exactly as you entered it/);
  assert.doesNotMatch(pastHtml, /expired|too late|you cannot|must file|deadline has passed/i, "no legal conclusion");

  // A same-day (daysFromToday === 0) requested-until date must not warn as past.
  const sameDay = buildExtensionHelper({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-01-06", extensionRequestedUntil: "2027-03-01" }, [], "2027-03-01");
  assert.equal(sameDay.timeline.dates.find((d) => d.id === "requested-until").daysFromToday, 0);
  const sameDayHtml = render(sameDay);
  assert.doesNotMatch(sameDayHtml, /This date is earlier than today\./);

  // A future requested-until date keeps the plain wording.
  const future = buildExtensionHelper({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-01-06", extensionRequestedUntil: "2027-03-01" }, [], "2027-01-10");
  const futureHtml = render(future);
  assert.doesNotMatch(futureHtml, /This date is earlier than today\./);
});

// ---------------------------------------------------------------------------
// Second fix-round regressions (review findings 1, 3, 4, 5)
// ---------------------------------------------------------------------------

test("R1. deterministicAnswer keeps the State Dept source for residual visaExpirationDate on non-visa stages", () => {
  for (const lifecycleStage of ["LPR", "F1", "GREEN_CARD", "CITIZENSHIP"]) {
    const profile = normalizeProfile({
      displayName: "Synth Residual",
      lifecycleStage,
      visaExpirationDate: "2029-05-15",
      greenCardSince: lifecycleStage === "LPR" || lifecycleStage === "CITIZENSHIP" ? "2024-06-01" : null,
      programEndDate: lifecycleStage === "F1" ? "2028-05-15" : null,
      admissionBasis: lifecycleStage === "F1" ? "DS_TRANSITION" : "",
    });
    const plan = buildPlan(profile, [], { today: TODAY });
    assert.ok(!hasItem(plan, "visa-expiration-info:"), `${lifecycleStage} plan does not emit visa-expiration-info`);
    const snapshot = buildAssistantSnapshot({ profile, plan, cases: [], documents: [], today: TODAY });

    const en = deterministicAnswer("When does my visa expire?", 0, plan, snapshot);
    assert.match(en.answer, /port of entry/);
    assert.ok(en.sources.some((s) => s.url === SOURCES.visaExpiration.url), `${lifecycleStage} EN reply must keep State Dept visa source`);

    const zh = deterministicAnswer("我的签证什么时候到期？", 0, plan, snapshot);
    assert.match(zh.answer, /入境口岸/);
    assert.ok(zh.sources.some((s) => s.url === SOURCES.visaExpiration.url), `${lifecycleStage} ZH reply must keep State Dept visa source`);
  }

  // Stages that do emit visa-expiration-info must not duplicate the source URL.
  const h1bProfile = normalizeProfile({ displayName: "Synth H1B", lifecycleStage: "H1B", statusSubtype: "H1B", i94ExpirationDate: "2027-10-01", visaExpirationDate: "2029-05-15" });
  const h1bPlan = buildPlan(h1bProfile, [], { today: TODAY });
  const h1bSnap = buildAssistantSnapshot({ profile: h1bProfile, plan: h1bPlan, cases: [], documents: [], today: TODAY });
  const h1bReply = deterministicAnswer("When does my visa expire?", 0, h1bPlan, h1bSnap);
  assert.equal(h1bReply.sources.filter((s) => s.url === SOURCES.visaExpiration.url).length, 1);
});

test("R3a. PlanView renders informational notes visibly outside collapsed Ongoing reviews and without a checkbox", () => {
  const person = { isSelf: true, name: "Synth Person", possessive: "your", possessiveCap: "Your" };
  const renderPlan = (profile, plan) => renderToStaticMarkup(React.createElement(components.PlanView, {
    profile, person, plan, documents: [], cases: [], familyCases: [], profiles: [profile],
    onOpenCase: () => {}, onEdit: () => {}, onNavigate: () => {}, onRefresh: async () => {}, notify: () => {},
  }));

  // Suppressed GREEN_CARD profile with saved cases (only item is green-card-holder-note):
  const holderOnlyProfile = normalizeProfile({ id: "p-gc", displayName: "Synth Holder", lifecycleStage: "GREEN_CARD", greenCardSince: "2024-06-01" });
  const holderOnlyPlan = buildPlan(holderOnlyProfile, [], { hasSavedCases: true, today: TODAY });
  const holderOnlyHtml = renderPlan(holderOnlyProfile, holderOnlyPlan);
  assert.match(holderOnlyHtml, /The Visa Bulletin review is not shown for this profile/);
  assert.doesNotMatch(holderOnlyHtml, /class="ongoing-details"/, "info note must not be collapsed inside Ongoing reviews");
  assert.doesNotMatch(holderOnlyHtml, /class="check-button"/, "info note must not render a completion checkbox");
  assert.doesNotMatch(holderOnlyHtml, /All caught up/, "a plan with only an info note is not marked all caught up");
  assert.doesNotMatch(holderOnlyHtml, /Everything in this plan is marked complete\./);

  // Suppressed GREEN_CARD profile without saved cases (has both green-card-holder-note and gc-case-receipts):
  const holderWithReviewPlan = buildPlan(holderOnlyProfile, [], { hasSavedCases: false, today: TODAY });
  const holderWithReviewHtml = renderPlan(holderOnlyProfile, holderWithReviewPlan);
  const noteIdx = holderWithReviewHtml.indexOf("The Visa Bulletin review is not shown for this profile");
  const detailsIdx = holderWithReviewHtml.indexOf('class="ongoing-details"');
  assert.ok(noteIdx > -1 && detailsIdx > -1 && noteIdx < detailsIdx, "info note must be rendered visibly outside Ongoing reviews");
  const beforeDetails = holderWithReviewHtml.slice(0, detailsIdx);
  assert.doesNotMatch(beforeDetails, /class="check-button"/, "visible info note must have no completion checkbox");
  const insideDetails = holderWithReviewHtml.slice(detailsIdx);
  assert.match(insideDetails, /Track your USCIS receipts in Cases/);
  assert.match(insideDetails, /class="check-button"/, "actionable ongoing review keeps its completion checkbox");

  // buildPlan ignores any stale completion key for severity=info items.
  const staleDone = buildPlan(holderOnlyProfile, ["green-card-holder-note:review"], { hasSavedCases: true, today: TODAY });
  assert.equal(item(staleDone, "green-card-holder-note:").completed, false);
});

test("R3b. server-side completion rejects severity=info items on both /api/actions and MCP set_action_completed", async (t) => {
  const DB = sqliteD1();
  const migrations = (await readdir(new URL("../drizzle/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort();
  for (const file of migrations) DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  t.after(() => DB.close());
  const env = {
    DB, BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
    AGENT_MCP_ENABLED: "true", ASSISTANT_LLM_ENABLED: "false",
  };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const email = "synth-info-guard@example.test";
  const web = (path, method = "GET", body) => worker.fetch(new Request(`https://synth.test${path}`, {
    method,
    headers: { "oai-authenticated-user-email": email, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), env, ctx);

  // Create a suppressed GREEN_CARD profile and a VISITOR profile with visaExpirationDate.
  const gcProfile = (await (await web("/api/profile", "PUT", { displayName: "Synth GC", lifecycleStage: "GREEN_CARD", greenCardSince: "2024-06-01" })).json()).profile;
  const visitorProfile = (await (await web("/api/profile", "POST", { displayName: "Synth Visitor", lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-10-01", visaExpirationDate: "2029-05-15" })).json()).profile;

  // Web POST /api/actions rejects completing severity=info items with 400 and standard { error } shape.
  for (const [profileId, actionKey] of [
    [gcProfile.id, "green-card-holder-note:review"],
    [visitorProfile.id, "visa-expiration-info:review"],
  ]) {
    const res = await web("/api/actions", "POST", { profileId, actionKey, completed: true });
    assert.equal(res.status, 400, actionKey);
    const body = await res.json();
    assert.deepEqual(Object.keys(body), ["error"]);
    assert.match(body.error, /Informational notes cannot be marked complete/);
  }

  // Create a write-scope MCP token and check tools/list, get_action_plan summary, and set_action_completed rejection.
  const tokenRes = await web("/api/agent-tokens", "POST", { label: "Synth Test Token", scopes: "write" });
  assert.equal(tokenRes.status, 201);
  const { token } = await tokenRes.json();
  const rpc = (method, params) => worker.fetch(new Request("https://synth.test/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), env, ctx);

  const list = await (await rpc("tools/list", {})).json();
  const planTool = list.result.tools.find((entry) => entry.name === "get_action_plan");
  assert.ok(planTool);
  assert.match(planTool.description, /Informational notes are listed but are not counted as open actions\./);
  assert.equal(AGENT_TOOLS.find((entry) => entry.name === "get_action_plan").description, planTool.description);

  // MCP get_action_plan summary excludes informational notes (green-card-holder-note and visa-expiration-info).
  const gcMcp = JSON.parse((await (await rpc("tools/call", { name: "get_action_plan", arguments: { profile: gcProfile.id } })).json()).result.content[0].text);
  assert.ok(gcMcp.actions.some((a) => a.id === "green-card-holder-note:review" && a.severity === "info"));
  assert.match(gcMcp.summary, /^1 open action calculated from your saved profile\.$/);

  const visMcp = JSON.parse((await (await rpc("tools/call", { name: "get_action_plan", arguments: { profile: visitorProfile.id } })).json()).result.content[0].text);
  assert.ok(visMcp.actions.some((a) => a.id === "visa-expiration-info:review" && a.severity === "info"));
  assert.match(visMcp.summary, /^1 open action calculated from your saved profile\.$/);

  // MCP set_action_completed rejects severity=info items cleanly with isError: true.
  const mcpReject = await (await rpc("tools/call", {
    name: "set_action_completed",
    arguments: { profile: gcProfile.id, actionId: "green-card-holder-note:review", completed: true },
  })).json();
  assert.equal(mcpReject.result.isError, true);
  assert.match(mcpReject.result.content[0].text, /Informational notes cannot be marked complete/);
});

test("R4. deterministicAnswer localizes green-card-holder-note in Chinese", () => {
  const profile = normalizeProfile({ displayName: "Synth GC", lifecycleStage: "GREEN_CARD", greenCardSince: "2024-06-01" });
  const plan = buildPlan(profile, [], { today: TODAY });
  const snapshot = buildAssistantSnapshot({ profile, plan, cases: [], documents: [], today: TODAY });
  const reply = deterministicAnswer("接下来该做什么？", 0, plan, snapshot);
  assert.match(reply.answer, /此档案未显示 Visa Bulletin 检查/);
  assert.doesNotMatch(reply.answer, /The Visa Bulletin review is not shown/);
});

test("N5. visitor extension six-month note frames the six-month cue as an app planning preference with I-539 attribution", async () => {
  const { buildExtensionHelper } = await importTs("lib/extension.ts");
  const helper = buildExtensionHelper({ lifecycleStage: "VISITOR", statusSubtype: "B2", i94ExpirationDate: "2027-09-01" }, [], "2027-01-10");
  assert.equal(helper.available, true);
  const sixMonth = helper.timeline.dates.find((d) => d.id === "earliest-suggested");
  assert.ok(sixMonth);
  assert.match(sixMonth.note, /App planning preference: 6 months before your I-94 date \(not a filing window or a legal deadline\)/);
  assert.match(sixMonth.note, /Form I-539 instructions describe filing "generally not more than 6 months"/);
});

test("N3. Settings and Documents use account-visibility wording", () => {
  const settingsHtml = renderToStaticMarkup(React.createElement(components.SettingsPage, {
    memberCount: 1, onManageFamily: () => {}, onConnect: () => {},
  }));
  assert.match(settingsHtml, /Your files and records are visible only in your signed-in account\./);

  const profile = normalizeProfile({ id: "p-doc", displayName: "Synth Doc", lifecycleStage: "F1" });
  const docsHtml = renderToStaticMarkup(React.createElement(components.DocumentsView, {
    profileId: profile.id, profile,
    person: { isSelf: true, name: "Synth Doc", possessive: "your", possessiveCap: "Your" },
    documents: [], cases: [], caseFilter: null,
    onFilterConsumed: () => {}, onChanged: async () => {}, notify: () => {},
  }));
  assert.match(docsHtml, /Files are visible only in your account\./);
});
