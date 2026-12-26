import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Compile the real components with test-only exports. No public app exports,
// HTTP listener, browser, real account or external request is needed.
const root = resolve(import.meta.dirname, "..");
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const temp = await mkdtemp(join(cache, "ui99-render-"));
let components;
const pageSource = await readFile(join(root, "app/page.tsx"), "utf8");
try {
  await build({ stdin: { contents: `${pageSource}\nexport { CaseCard, CasesView, DocumentsView, AssistantView, HomeView, PlanView, SettingsPage };\nexport { SearchField } from './ui-interactions';`, loader: "tsx", resolveDir: join(root, "app") }, bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "components.mjs") });
  components = await import(pathToFileURL(join(temp, "components.mjs")).href);
} finally { await rm(temp, { recursive: true, force: true }); }
const render = (name, props) => renderToStaticMarkup(React.createElement(components[name], props));
const noop = () => {};
const person = { name: "Alex", possessive: "Alex’s", possessiveCap: "Alex’s", isSelf: true, named: true };
const item = { id: "case-test", receiptNumber: "IOE0123456789", nickname: "Test case", formType: "I-485", category: "GREEN_CARD", statusText: "Case Was Received", statusSource: "uscis_api", lastCheckedAt: new Date().toISOString(), createdAt: "2026-12-01" };
const base = { person, profileId: "self", onChanged: async () => {}, notify: noop, onOpenDocuments: noop, onEdit: noop };

test("case card makes the official check primary and preserves API provenance", () => {
  const html = render("CaseCard", { ...base, item, docCount: 2 });
  assert.match(html, /<a class="primary" href="https:\/\/egov\.uscis\.gov\/" target="_blank" rel="noreferrer"/);
  assert.match(html, /class="secondary">Record status/);
  assert.match(html, /Legacy source label \(not live USCIS data\)/);
  assert.doesNotMatch(html, /Entered by you|Remove case|Copy receipt|Saved Dec/);
  assert.match(html, /id="case-case-test" tabindex="-1"/);
  assert.match(html, /More actions for IOE0123456789/);
  assert.match(html, /class="text-button">Documents \(2\)/);
});

test("fresh, stale, and never-checked case states remain distinct", () => {
  const human = render("CaseCard", { ...base, item: { ...item, statusSource: "user" }, docCount: 0 });
  assert.match(human, /Entered by you.*Checked today/);
  const stale = render("CaseCard", { ...base, item: { ...item, lastCheckedAt: new Date(Date.now() - 35 * 86400000).toISOString() }, docCount: 0 });
  assert.match(stale, /class="tag soon">Checked 35 days ago/);
  const empty = render("CaseCard", { ...base, item: { ...item, lastCheckedAt: null, statusText: "Not checked" }, docCount: 0 });
  assert.match(empty, /class="tag soon">Not checked yet/);
  assert.match(empty, /No status recorded yet/);
  assert.doesNotMatch(empty, /From USCIS|Entered by you/);
});

test("empty Cases and Documents have one primary action and no duplicated form", () => {
  const cases = render("CasesView", { ...base, cases: [], documents: [], navigation: {} });
  assert.match(cases, /No cases yet/);
  assert.match(cases, /class="primary">Add a receipt number/);
  assert.doesNotMatch(cases, /id="case-receipt"|type="search"/);
  const docs = render("DocumentsView", { ...base, profile: {}, cases: [], documents: [], caseFilter: null, onFilterConsumed: noop });
  assert.match(docs, /No documents yet/);
  assert.equal((docs.match(/class="primary"/g) ?? []).length, 1);
  assert.match(docs, /Choose a file/);
  assert.doesNotMatch(docs, /class="upload-panel"/);
});

test("pinned documents appear once and search appears only at the threshold", () => {
  const document = { id: "passport", kind: "Passport", filename: "synthetic.pdf", uploadedAt: "2026-12-01T12:00:00Z", mimeType: "application/pdf", sizeBytes: 10 };
  const props = { ...base, profile: {}, cases: [], documents: [document], caseFilter: null, onFilterConsumed: noop };
  const html = render("DocumentsView", props);
  assert.equal((html.match(/>synthetic.pdf</g) ?? []).length, 1);
  assert.match(html, /Dec 1, 2026/);
  assert.match(html, /class="icon-action" aria-label="Delete synthetic.pdf"/);
  assert.doesNotMatch(html, /class="icon-action danger"/);
  assert.doesNotMatch(html, /Other documents|type="search"/);
  const many = render("DocumentsView", { ...props, documents: Array.from({ length: 5 }, (_, i) => ({ ...document, id: String(i) })) });
  assert.match(many, /type="search"/);
  assert.match(many, /Other documents \(4\)/);
  assert.doesNotMatch(many, /class="icon-action danger"/);
});

test("Plan case rows distinguish cases and retain the person on a secondary line", () => {
  const profile = { id: "self", displayName: "Alex Example", isPrimary: true, stage: "GREEN_CARD" };
  const html = render("PlanView", { ...base, profile, plan: null, documents: [], cases: [], familyCases: [item, { ...item, id: "form-only", nickname: null }], profiles: [profile], onOpenCase: noop, onNavigate: noop, onRefresh: noop });
  assert.match(html, /class="fc-title">Test case<\/span>/);
  assert.match(html, /class="fc-title">I-485<\/span>/);
  assert.equal((html.match(/class="fc-person">Alex Example<\/span>/g) ?? []).length, 2);
  assert.equal((html.match(/class="fc-receipt">Receipt ···6789<\/span>/g) ?? []).length, 2);
  assert.equal((html.match(/<button type="button" class="case-copy" aria-label="Copy case number" title="Copy case number"><svg[^>]*>[\s\S]*?<\/svg>Copy<\/button>/g) ?? []).length, 2);
});

test("case header labels receipt number, shows Copy text chip, formats meta line, and removes duplicate sheet copy", () => {
  const withFiled = render("CaseCard", { ...base, item: { ...item, filedDate: "2026-11-10" }, docCount: 0 });
  assert.match(withFiled, /<div class="case-receipt-group"><span class="case-receipt-label">Receipt Number<\/span><div class="case-receipt-row"><span class="case-receipt-number">IOE0123456789<\/span><button type="button" class="case-copy" aria-label="Copy case number" title="Copy case number"><svg[^>]*>[\s\S]*?<\/svg>Copy<\/button><\/div><\/div>/);
  assert.match(withFiled, /<p class="case-meta">Green Card case · Filed Nov 10, 2026<\/p>/);

  const categoryOnly = render("CaseCard", { ...base, item: { ...item, filedDate: null }, docCount: 0 });
  assert.match(categoryOnly, /<p class="case-meta">Green Card case<\/p>/);

  const filedOnly = render("CaseCard", { ...base, item: { ...item, category: null, filedDate: "2026-11-10" }, docCount: 0 });
  assert.match(filedOnly, /<p class="case-meta">Filed Nov 10, 2026<\/p>/);

  const noMeta = render("CaseCard", { ...base, item: { ...item, category: null, filedDate: null }, docCount: 0 });
  assert.doesNotMatch(noMeta, /class="case-meta"/);

  const profile = { id: "self", displayName: "Alex Example", isPrimary: true, stage: "GREEN_CARD" };
  const home = render("HomeView", { profile, person, plan: null, documents: [], cases: [item], onNavigate: noop, onEdit: noop });
  assert.match(home, /<span class="fc-receipt">Receipt ···6789<\/span> · Case Was Received/);
  assert.match(home, /<button type="button" class="case-copy" aria-label="Copy case number" title="Copy case number"><svg[^>]*>[\s\S]*?<\/svg>Copy<\/button>/);

  assert.doesNotMatch(pageSource, /Copy receipt number/);
});

test("case copy chip stays hidden when printing", async () => {
  const css = await readFile(join(root, "app/globals.css"), "utf8");
  assert.match(css, /@media print\s*\{\s*button\.case-copy\s*\{\s*display:\s*none\s*!important\s*;?\s*\}\s*\}/);
});

test("Settings has one title and search retains its labeled input and clear action", () => {
  const html = render("SettingsPage", { memberCount: 2, onManageFamily: noop });
  assert.match(html, /<h1>Settings<\/h1>/);
  assert.equal((html.match(/action="\/auth\/logout"/g) ?? []).length, 1, "one native-aware sign-out form");
  assert.doesNotMatch(html, /class="eyebrow">Settings/);
  const search = render("SearchField", { value: "IOE", label: "Search cases", onChange: noop });
  assert.match(search, /class="search-field"><svg/);
  assert.match(search, /type="search"[^>]*aria-label="Search cases"/);
  assert.match(search, /aria-label="Clear search"/);
});

test("Assistant shows an accessible composer, three suggestions, and a retryable error", () => {
  const props = { profileId: "self", person, plan: null, messages: [], setMessages: noop, onConnect: noop };
  const empty = render("AssistantView", props);
  assert.match(empty, /<textarea[^>]*rows="1"[^>]*enterKeyHint="send"[^>]*autoComplete="off"/);
  assert.match(empty, /not an AI chat or a legal eligibility assessment/);
  assert.equal((empty.match(/<button type="button"/g) ?? []).length, 4, "one connect link and three suggestions");
  assert.doesNotMatch(empty, /class="agent-settings"|ImmigrantOS/);
  const error = render("AssistantView", { ...props, messages: [{ role: "user", text: "What dates have I saved?" }, { role: "assistant", text: "Couldn't get an answer. Check your connection and try again.", errorQuestion: "What dates have I saved?" }] });
  assert.match(error, /class="message assistant error"/);
  assert.match(error, /Try again/);
  const llm = render("AssistantView", { ...props, messages: [{ role: "assistant", text: "Synthetic answer", mode: "llm" }] });
  assert.match(llm, /AI answers from saved records — not legal advice or an eligibility assessment/);
  assert.doesNotMatch(llm, /not an AI chat/);
});
