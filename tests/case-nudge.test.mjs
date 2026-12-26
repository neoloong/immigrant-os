import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importTs } from "./helpers/ts-module.mjs";
const { waitState, missingFields, caseFactsText, NUDGE_COPY: C, NUDGE_LINKS: L } = await importTs("lib/case-nudge.ts");

for (const [hour, minute] of [[0, 1], [23, 59]]) {
  test(`local calendar states at ${hour}:${minute}`, () => {
    const now = new Date(2026, 11, 12, hour, minute);
    for (const value of [null, undefined, "", "2026-02-30", "12/01/2026", "2026-13-01", "2026-1-01"]) assert.deepEqual(waitState(value, now), { kind: "missing-date" });
    assert.deepEqual(waitState("2026-12-13", now), { kind: "future-date" });
    assert.deepEqual(waitState("2026-12-12", now), { kind: "today" });
    assert.deepEqual(waitState("2026-12-11", now), { kind: "days", days: 1 });
    assert.deepEqual(waitState("2024-02-28", new Date(2024, 2, 1, hour, minute)), { kind: "days", days: 2 });
    assert.deepEqual(waitState("2026-03-07", new Date(2026, 2, 9, hour, minute)), { kind: "days", days: 2 });
    assert.deepEqual(waitState("2026-10-31", new Date(2026, 10, 2, hour, minute)), { kind: "days", days: 2 });
  });
}
test("missing fields include blank forms and invalid dates", () => {
  assert.deepEqual(missingFields({ formType: " \t ", filedDate: "2026-02-30" }), { form: true, date: true });
  assert.deepEqual(missingFields({ formType: "I-485", filedDate: "2026-03-04" }), { form: false, date: false });
});
test("clipboard is exactly saved facts, omitting empty lines", () => {
  assert.equal(caseFactsText({ receiptNumber: "IOE0123456789", formType: "I-485", filedDate: "2026-03-04" }), "Receipt number: IOE0123456789\nForm: I-485\nReceived Date: Mar 4, 2026 (2026-03-04)");
  assert.equal(caseFactsText({ receiptNumber: "IOE0123456789", formType: "  ", filedDate: null }), "Receipt number: IOE0123456789");
  assert.equal(caseFactsText({ receiptNumber: "", formType: "I-485" }), "Form: I-485");
  assert.equal(caseFactsText({ receiptNumber: "" }), "");
});
test("clipboard omits invalid dates while preserving other saved facts", () => {
  for (const filedDate of ["2026-02-30", "2026-13-01", "12/01/2026", "2026-1-01", " 2026-03-04 "]) {
    assert.equal(caseFactsText({ receiptNumber: "IOE0123456789", formType: "I-485", filedDate }), "Receipt number: IOE0123456789\nForm: I-485");
  }
});
test("official destinations are the exact approved HTTPS links", () => {
  assert.deepEqual(L, {
    processingTimes: "https://egov.uscis.gov/processing-times/",
    inquiryTipSheet: "https://www.dhs.gov/sites/default/files/2024-11/24_0823_cisomb_case-inquiry-date-tip-sheet.pdf",
    contactCenter: "https://www.uscis.gov/contactcenter",
    expedite: "https://www.uscis.gov/forms/filing-guidance/how-to-make-an-expedite-request",
    premium: "https://www.uscis.gov/forms/all-forms/how-do-i-request-premium-processing",
    findRepresentative: "https://www.house.gov/representatives/find-your-representative",
    findSenators: "https://www.senate.gov/senators/senators-contact.htm",
    ombudsmanCaseAssistance: "https://www.dhs.gov/case-assistance",
    ombudsmanForm7001: "https://www.dhs.gov/topic/cis-ombudsman/7001",
    whiteHouseHelp: "https://www.whitehouse.gov/contact/help/",
    whiteHouseTerms: "https://www.whitehouse.gov/contact/terms/",
    foia: "https://first.uscis.gov/",
  });
  for (const url of Object.values(L)) assert.ok(url.startsWith("https://"));
});
test("approved copy contains no timing or eligibility promises", () => {
  assert.doesNotMatch(JSON.stringify(C), /overdue|past due|outside (the )?normal processing|you (qualify|are eligible)|will be approved|guaranteed|speed up|faster|\$\d|fee of|days late/i);
});
const root = resolve(import.meta.dirname, "..");
const source = await readFile(join(root, "app/page.tsx"), "utf8");
const panelStart = source.indexOf("function CaseNudgePanel");
const panelEnd = source.indexOf("function AssistantView");
assert.notEqual(panelStart, -1);
assert.notEqual(panelEnd, -1);
assert.ok(panelEnd > panelStart);
const panelSource = source.slice(panelStart, panelEnd);
assert.ok(panelSource.length > 0);
test("nudge has no drafting, persistence, official fetch, or category gating", async () => {
  const lib = await readFile(join(root, "lib/case-nudge.ts"), "utf8");
  assert.doesNotMatch(source + lib, /StatementDrafter|mailto:|fetch\s*\(\s*["'`]https:\/\/[^"'`]*(?:uscis|egov|dhs|whitehouse)\./i);
  assert.doesNotMatch(panelSource, /textarea|fetch\s*\(|localStorage|formType/);
  assert.doesNotMatch(lib, /fetch\s*\(|localStorage/);
});

// UI99's actual-source render pattern, with a tiny state driver to invoke the
// real card's callbacks without a DOM or any request for account data.
await mkdir(join(root, "node_modules/.cache"), { recursive: true });
const temp = await mkdtemp(join(root, "node_modules/.cache/case-nudge-"));
let components;
try {
  const contents = source.replace("useRef, useState }", "useRef }") + `
let states = [], cursor = 0;
function useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }]; }
export function reset() { states = []; cursor = 0; }
export function card(props) { cursor = 0; return CaseCard(props); }
export { CaseNudgePanel };
`;
  await build({ stdin: { contents, loader: "tsx", resolveDir: join(root, "app") }, bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "components.mjs") });
  components = await import(pathToFileURL(join(temp, "components.mjs")).href);
} finally { await rm(temp, { recursive: true, force: true }); }
const noop = () => {};
const item = { id: "synthetic", receiptNumber: "IOE0123456789", nickname: "Synthetic", formType: "I-485", filedDate: "2026-03-04", statusText: "Not checked", lastCheckedAt: null, createdAt: "2026-03-04" };
const statusUrl = "https://egov.uscis.gov/";
const props = { item, statusUrl, notify: noop, onEdit: noop, onChanged: async () => {}, onOpenDocuments: noop, docCount: 0 };
function nodes(node) { return !node || typeof node !== "object" ? [] : [node, ...React.Children.toArray(node.props?.children).flatMap(nodes)]; }
const render = tree => renderToStaticMarkup(tree);
test("actual toggle opens and closes accessible panel with every official link", () => {
  components.reset();
  let tree = components.card(props);
  const toggle = tree => nodes(tree).find(n => n.type === "button" && n.props.children === C["T.button"]);
  assert.equal(toggle(tree).props["aria-expanded"], false);
  assert.equal(toggle(tree).props["aria-controls"], "case-nudge-synthetic");
  assert.ok(!render(tree).includes(C["N.title"]));
  toggle(tree).props.onClick();
  tree = components.card(props);
  assert.equal(toggle(tree).props["aria-expanded"], true);
  const html = render(tree);
  assert.ok(html.includes(C["N.title"]));
  for (let i = 0; i <= 5; i++) assert.ok(html.includes(C[`S${i}.title`]));
  for (const href of [...Object.values(L), statusUrl, "https://www.uscis.gov/scams-fraud-and-misconduct/avoid-scams/legal-services"]) assert.ok(html.includes(`href="${href}" target="_blank" rel="noreferrer"`));
  assert.match(html, /<strong>&quot;When can I ask about my case\?&quot;<\/strong>/);
  assert.match(html, /<details><summary>/);
  toggle(tree).props.onClick();
  assert.ok(!render(components.card(props)).includes(C["N.title"]));
});
test("case card actions sheet keeps Edit and Remove without duplicate Copy receipt number", () => {
  components.reset();
  let tree = components.card(props);
  const more = nodes(tree).find(n => n.type === "button" && n.props["aria-label"] === `More actions for ${item.receiptNumber}`);
  assert.ok(more);
  more.props.onClick();
  tree = components.card(props);
  const html = render(tree);
  assert.match(html, /Edit case details/);
  assert.match(html, /Remove case/);
  assert.doesNotMatch(html, /Copy receipt number/);
});
const frozenNow = new Date(2026, 11, 12, 12);
for (const [name, filedDate, waitKey, formatted, days] of [
  ["missing", null, "W.missing", "", ""],
  ["invalid", "2026-02-30", "W.missing", "", ""],
  ["future", "2026-12-13", "W.future", "Dec 13, 2026", ""],
  ["past", "2026-12-10", "W.days", "Dec 10, 2026", "2"],
  ["today", "2026-12-12", "W.today", "Dec 12, 2026", ""],
  ["day1", "2026-12-11", "W.day1", "Dec 11, 2026", "1"],
]) {
  test(`${name} date renders correct wait copy, disclosure and edit action`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: frozenNow });
    for (const formType of [" ", "I-485"]) {
      let edits = 0;
      const tree = components.CaseNudgePanel({ ...props, item: { ...item, filedDate, formType }, onEdit: () => edits++ });
      const html = render(tree);
      const escaped = text => render(React.createElement(React.Fragment, null, text));
      const expectedWait = C[waitKey].replace("{days}", days).replace("{filedDateFormatted}", formatted);
      assert.ok(html.includes(`<p>${escaped(expectedWait)}</p>`));
      assert.doesNotMatch(html, /\{(?:days|filedDateFormatted)\}/);
      const edit = nodes(tree).find(n => n.type === "button" && n.props.children === C["A.editDetails"]);
      assert.equal(Boolean(edit), ["missing", "invalid", "future"].includes(name));
      if (edit) { edit.props.onClick(); assert.equal(edits, 1); }
      for (let i = 0; i <= 5; i++) assert.ok(html.includes(C[`S${i}.title`]));
      assert.equal(html.includes(escaped(C["W.missingForm"])), !formType.trim());
      const disclaimerIndex = html.indexOf(escaped(C["N.cannotTell"]));
      assert.ok(disclaimerIndex >= 0 && disclaimerIndex < html.indexOf("<ol"));
      const details = html.match(/<details><summary>[\s\S]*?<\/details>/);
      assert.ok(details);
      assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
      for (const key of ["O.wh.title", "O.foia.title", "O.court.title"]) assert.ok(details[0].includes(escaped(C[key])));
      assert.ok(html.includes(escaped(C["N.footer"])));
    }
  });
}
test("copy handler writes only facts and reports success or failure", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const messages = [], copied = [];
  try {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async text => copied.push(text) } } });
    const tree = components.CaseNudgePanel({ ...props, notify: text => messages.push(text) });
    const button = nodes(tree).find(n => n.type === "button" && n.props.children === C["F.button"]);
    await button.props.onClick();
    assert.deepEqual(copied, [caseFactsText(item)]);
    assert.deepEqual(messages, [C["F.toastOk"]]);
    navigator.clipboard.writeText = async () => { throw new Error("denied"); };
    await button.props.onClick();
    assert.equal(messages[1], C["F.toastFail"]);
  } finally { if (original) Object.defineProperty(globalThis, "navigator", original); else delete globalThis.navigator; }
});
