import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Same compile-and-render approach as ui99-render.test.mjs. Synthetic data only.
const root = resolve(import.meta.dirname, "..");
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const temp = await mkdtemp(join(cache, "case-paste-render-"));
let components;
try {
  await build({ stdin: { contents: `${await readFile(join(root, "app/page.tsx"), "utf8")}\nexport { CaseCard, CasesView };\nexport { default as CaseStatusPaste, CaseEventText } from './case-status-paste';`, loader: "tsx", resolveDir: join(root, "app") }, bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "components.mjs") });
  components = await import(pathToFileURL(join(temp, "components.mjs")).href);
} finally { await rm(temp, { recursive: true, force: true }); }
const render = (name, props) => renderToStaticMarkup(React.createElement(components[name], props));
const noop = () => {};
const item = { id: "case-paste", receiptNumber: "IOE0900000001", nickname: "Work permit", formType: "I-765", category: "EAD", statusText: "Case Was Received", statusSource: "user-pasted", lastCheckedAt: new Date().toISOString(), createdAt: "2026-12-01" };

test("case card shows the pasted source in plain words without implying a USCIS connection", () => {
  const html = render("CaseCard", { item, profileId: "self", onEdit: noop, docCount: 0, onChanged: async () => {}, onOpenDocuments: noop, notify: noop });
  assert.match(html, /class="case-status-label">Pasted by you · Checked today/);
  assert.doesNotMatch(html, /Entered by you|Legacy source label|From USCIS|synced|verified/i);
  assert.match(html, /class="secondary">Record status/);
});

test("paste form: labelled field, do-not-paste warning, device-only note, manual fallback, keyboard-action pattern", () => {
  const html = render("CaseStatusPaste", { receiptNumber: item.receiptNumber, saving: false, error: "", onSave: noop, onCancel: noop, onTypeInstead: noop });
  assert.match(html, /<form class="status-form status-paste" data-keyboard-actions="true" noValidate="">/);
  assert.match(html, /<label for="[^"]+-paste"><span>Paste the status from USCIS<\/span><\/label>/);
  assert.match(html, /Paste only the status section\. Do not paste passwords, verification or access codes, A-Numbers or Social Security numbers\./);
  assert.match(html, /Your paste is read on this device and is not uploaded\./);
  assert.match(html, /<div data-form-action="true" class="pending-actions"><button class="primary" disabled="">Save status<\/button>/, "nothing to save before a paste");
  assert.match(html, /class="text-button">Type it instead/);
  assert.doesNotMatch(html, /maxlength|name="/i);
  assert.doesNotMatch(html, /sync|live USCIS|verified/i);
});

test("server error renders as an alert", () => {
  const html = render("CaseStatusPaste", { receiptNumber: item.receiptNumber, saving: false, error: "This status mentions a different receipt number from this case. Record it on the matching case.", onSave: noop, onCancel: noop, onTypeInstead: noop });
  assert.match(html, /<p class="form-error" role="alert">This status mentions a different receipt number/);
});

test("history renders pasted entries as headline, readable date and message, escaped", () => {
  const fmt = (iso) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
  const html = render("CaseEventText", { text: "Case Was Received\nStatus date: 2026-03-05\nOn March 5, 2026, we received <script>alert(1)</script> it.", source: "user-pasted", formatDate: fmt });
  assert.match(html, /<span class="event-text pasted"><strong>Case Was Received<\/strong><span class="event-line">Status date: Mar 5, 2026<\/span>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal(render("CaseEventText", { text: "Typed", source: "user", formatDate: fmt }), '<span class="event-text">Typed</span>');
});

test("Cases strip explains paste without weakening boundaries", () => {
  const person = { name: "Alex", possessive: "Alex’s", possessiveCap: "Alex’s", isSelf: true, named: true };
  const html = render("CasesView", { person, profileId: "self", cases: [item], documents: [], navigation: {}, onChanged: async () => {}, notify: noop, onOpenDocuments: noop });
  assert.match(html, /How status checking works\.<\/strong> Use “Check on USCIS” to open the official case-status page/);
  assert.match(html, /only the headline, date and message you confirm are saved, marked “Pasted by you”/);
  assert.match(html, /Immigrant OS does not connect to USCIS or check cases for you\./);
  assert.match(html, /never asks for your USCIS account password/);
});

// Fix round (2026-12-13 review SHOULD-FIX 1-3): the reviewed state after a
// paste, seeded through the test-only initialPaste prop. Synthetic data only.
const form = (initialPaste, extra = {}) => render("CaseStatusPaste", { receiptNumber: item.receiptNumber, saving: false, error: "", onSave: noop, onCancel: noop, onTypeInstead: noop, initialPaste, ...extra });

test("after a paste: found fields, sensitive notice, and the secret under a split label is not rendered", () => {
  const html = form("Case Was Received\nPassword:\nhunter2-Secret!\nOn March 5, 2026, we received your case.");
  assert.match(html, /Found: headline, status date, message\./);
  assert.match(html, /Removed something that looked like a password\. It will not be saved\./);
  assert.match(html, /value="Case Was Received"/);
  assert.match(html, /value="2026-03-05"/);
  // Only the textarea holding the raw paste (kept on this device) may contain it.
  const outsidePaste = html.replace(/<textarea id="[^"]+-paste"[^>]*>[\s\S]*?<\/textarea>/, "");
  assert.doesNotMatch(outsidePaste, /hunter2/);
  assert.match(html, /<button class="primary">Save status<\/button>/, "savable after review");
  assert.doesNotMatch(html, /aria-live/, "role=status already implies polite");
});

test("after a paste: another case's hyphenated receipt blocks saving with an alert", () => {
  const html = form("Case Was Received\nOn March 5, 2026, we received EAC-21-123-50001.");
  assert.match(html, /<div role="alert"><p class="form-error">This text mentions a different receipt number from this case \(IOE0900000001\)/);
  assert.match(html, /<button class="primary" disabled="">Save status<\/button>/);
  assert.doesNotMatch(html.replace(/<textarea id="[^"]+-paste"[^>]*>[\s\S]*?<\/textarea>/, "").replace(/<textarea id="[^"]+-body"[^>]*>[\s\S]*?<\/textarea>/, ""), /EAC-21-123-50001<\/p>/, "the alert never repeats the pasted receipt");
});

test("after a paste: an over-limit message is flagged before Save and marked invalid", () => {
  const html = form(`Case Was Received\nOn March 5, 2026, ${"word ".repeat(410)}.`);
  assert.match(html, /<p id="[^"]+-body-error" class="form-error" role="alert">The status message is longer than 2,000 characters\./);
  assert.match(html, /<textarea id="[^"]+-body" rows="5" aria-describedby="[^"]+-body-hint [^"]+-body-error" aria-invalid="true"/);
  const headline = form(`Your Current Status: ${"Received ".repeat(40)}\nOn March 5, 2026, we received your case.`);
  assert.match(headline, /<input id="[^"]+-headline"[^>]*aria-invalid="true"/);
  assert.match(headline, /The headline is longer than 300 characters\./);
});

test("history: a look-alike or impossible Status date line renders as saved text and never throws", () => {
  const fmt = (iso) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`));
  for (const line of ["Status date: 2026-99-99", "Status date: 2026-02-30"]) {
    const html = render("CaseEventText", { text: `Case Was Received\n${line}`, source: "user-pasted", formatDate: fmt });
    assert.match(html, new RegExp(`<span class="event-line">${line}</span>`));
  }
  const inside = render("CaseEventText", { text: "Case Was Received\nStatus date: 2026-03-05\nmessage\nStatus date: 2026-04-01", source: "user-pasted", formatDate: fmt });
  assert.match(inside, /Status date: Mar 5, 2026<\/span><span class="event-line">message<\/span><span class="event-line">Status date: 2026-04-01<\/span>/, "only the line under the headline is read as the date");
});
