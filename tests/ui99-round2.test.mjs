import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { importTs } from "./helpers/ts-module.mjs";

const { initialSuggestions, remainingSuggestions } = await importTs("lib/ui-suggestions.ts");
const { privacyPage } = await importTs("lib/public-pages.ts");
const root = resolve(import.meta.dirname, "..");
const source = await readFile(join(root, "app/page.tsx"), "utf8");
const css = await readFile(join(root, "app/globals.css"), "utf8");

// Exercise the real event handlers and state transitions without a DOM/listener.
// Effects are opt-in: these tests do not claim browser geometry or dialog behavior.
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const temp = await mkdtemp(join(cache, "ui99-round2-"));
let components;
try {
  await build({
    stdin: { contents: `${source}\nexport { DocumentsView, PlanView, AssistantView, SettingsPage };\nexport { StatementDrafter } from './extension-view';\nexport { setConnectAnchor } from './ui-interactions';`, loader: "tsx", resolveDir: join(root, "app") },
    bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "components.mjs"),
    plugins: [{ name: "component-state", setup(builder) {
      builder.onResolve({ filter: /^react$/ }, () => ({ path: "hooks", namespace: "test-hooks" }));
      builder.onLoad({ filter: /.*/, namespace: "test-hooks" }, () => ({ contents: `
        export const useState = (...args) => globalThis.__ui99Hooks.useState(...args);
        export const useEffect = (...args) => globalThis.__ui99Hooks.useEffect(...args);
        export const useRef = (...args) => globalThis.__ui99Hooks.useRef(...args);
        export const useId = () => globalThis.__ui99Hooks.useId();
        export const useMemo = (fn) => fn();
      ` }));
      builder.onLoad({ filter: /extension-view\.tsx$/ }, async (args) => ({ contents: `${await readFile(args.path, "utf8")}\nexport { StatementDrafter };`, loader: "tsx", resolveDir: join(root, "app") }));
    } }],
  });
  components = await import(pathToFileURL(join(temp, "components.mjs")).href);
} finally { await rm(temp, { recursive: true, force: true }); }

function mount(name, props) {
  const slots = [];
  let cursor = 0;
  const hooks = {
    effects: [],
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) { return hooks.useState(() => ({ current: initial }))[0]; },
    useId() { return hooks.useState(() => `round2-${cursor}`)[0]; },
    useEffect(effect) { hooks.effects.push(effect); },
  };
  return { effects: () => hooks.effects, render(next = props) { cursor = 0; hooks.effects = []; globalThis.__ui99Hooks = hooks; return components[name](next); } };
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...nodes(tree.props?.children), ...nodes(tree.props?.action)];
}
const find = (tree, predicate) => nodes(tree).find(predicate);
const cls = (name) => (node) => node.props?.className?.split(" ").includes(name);
const text = (tree) => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : tree == null || typeof tree === "boolean" ? "" : String(tree);
const button = (tree, label) => find(tree, (node) => node.type === "button" && text(node) === label);
const noop = () => {};
const person = { name: "Alex Example", possessive: "Alex Example’s", isSelf: true, named: true };
const docs = Array.from({ length: 6 }, (_, i) => ({ id: `doc-${i}`, kind: i < 2 ? "Passport" : "Other", caseId: i % 2 ? "case-b" : "case-a", filename: `${i < 2 ? "passport" : "notice"}-${i}.pdf`, mimeType: "application/pdf", uploadedAt: "2026-12-01T12:00:00Z", sizeBytes: 10 }));
const docProps = { person, profile: {}, documents: docs, cases: [], caseFilter: null, onFilterConsumed: noop, onChanged: noop, notify: noop };

for (const count of [0, 1, 2, 3, 5]) {
  test(`Assistant has three distinct supported suggestions with ${count} date rules`, () => {
    const ids = ["universal-passport-expiry:1", "visitor-i94-end:1", "lpr-card-expiry:1", "f1-program-end:1", "ead-expiry:1"].slice(0, count);
    const result = initialSuggestions(ids.map((id) => ({ id })));
    assert.equal(result.length, 3);
    assert.equal(new Set(result).size, 3);
    if (count) assert.equal(result[0], "When does my passport expire?");
    if (count === 2) assert.equal(result[2], "What should I do next?");
    assert.doesNotMatch(result.join(" "), /sync|remind|eligible/i);
  });
}

test("completed rules are excluded and chips use unanswered suggestions after a successful answer", () => {
  const initial = initialSuggestions([{ id: "universal-passport-expiry:1", completed: true }]);
  assert.doesNotMatch(initial.join(" "), /passport/);
  assert.deepEqual(remainingSuggestions(initial, []), []);
  assert.deepEqual(remainingSuggestions(initial, [{ role: "assistant", text: "error", errorQuestion: "Q" }]), []);
  assert.deepEqual(remainingSuggestions(initial, [{ role: "assistant", text: "waiting", pending: true }]), []);
  const result = remainingSuggestions(initial, [{ role: "user", text: " WHAT SHOULD I DO NEXT? " }, { role: "assistant", text: "Answer", suggestions: ["How do I add dates?", "How do I add dates?", ""] }]);
  assert.deepEqual(result, ["How do I add dates?", "What information is missing?", "What dates have I saved?"]);
});

test("Docs type chips obey thresholds and AND with search and linked case, with complete reset", () => {
  const component = mount("DocumentsView", { ...docProps, caseFilter: "case-a" });
  let tree = component.render();
  assert.equal(find(tree, cls("filter-chips")).props.role, "group");
  button(tree, "Passport").props.onClick();
  tree = component.render();
  assert.equal(button(tree, "Passport").props["aria-pressed"], true);
  assert.equal(text(find(tree, cls("search-count"))), "1 of 6 documents");
  assert.equal(nodes(tree).filter(cls("document-row")).length, 1);
  assert.equal(find(tree, cls("key-docs")), undefined);
  find(tree, (node) => node.type.name === "SearchField").props.onChange("notice");
  tree = component.render();
  assert.equal(text(find(tree, cls("search-count"))), "0 of 6 documents");
  assert.equal(find(tree, (node) => node.type.name === "EmptyState").props.title, "No matches for “notice”");
  button(tree, "Clear search").props.onClick();
  tree = component.render();
  assert.equal(text(find(tree, cls("search-count"))), "1 of 6 documents", "clear search keeps active chips");
  button(tree, "Show all documents").props.onClick();
  tree = component.render();
  assert.ok(find(tree, cls("key-docs")));
  assert.equal(button(tree, "All").props["aria-pressed"], true);
  assert.equal(find(tree, cls("doc-filter-chip")), undefined);
  assert.equal(find(tree, cls("search-count")), undefined);
  assert.equal(find(component.render({ ...docProps, documents: docs.slice(0, 4) }), cls("filter-chips")), undefined);
  assert.equal(find(component.render({ ...docProps, documents: docs.map((doc) => ({ ...doc, kind: "Other" })) }), cls("filter-chips")), undefined);
});

test("Docs no-results exposes Show all for a type alone and recovers when that type disappears", () => {
  const component = mount("DocumentsView", docProps);
  let tree = component.render();
  button(tree, "Passport").props.onClick();
  tree = component.render();
  find(tree, (node) => node.type.name === "SearchField").props.onChange("missing");
  tree = component.render();
  button(tree, "Show all documents").props.onClick();
  tree = component.render();
  assert.equal(button(tree, "All").props["aria-pressed"], true);
  button(tree, "Passport").props.onClick();
  tree = component.render({ ...docProps, documents: docs.map((doc) => ({ ...doc, kind: doc.kind === "Passport" ? "EAD" : doc.kind })) });
  assert.equal(button(tree, "All").props["aria-pressed"], true);
  assert.ok(find(tree, cls("key-docs")));
});

test("Plan discloses all extra receipts and keeps missing dates after the first action", () => {
  const familyCases = Array.from({ length: 4 }, (_, i) => ({ id: `case-${i}`, profileId: "self", receiptNumber: `IOE012345678${i}`, nickname: `Case ${i}`, formType: "I-765", category: "OPT", lastCheckedAt: null }));
  const profile = { id: "self", displayName: "Alex Example", isPrimary: true };
  const props = { profile, person, plan: { items: [{ id: "ead-expiry:1", title: "Work permit expires", dueDate: "2020-01-01", completed: false, basis: [], source: null }], missingFields: ["Passport expiration date"] }, documents: [], cases: [], familyCases, profiles: [profile], onOpenCase: noop, onEdit: noop, onNavigate: noop, onRefresh: noop, notify: noop };
  const component = mount("PlanView", props);
  let tree = component.render();
  const rows = () => nodes(tree).filter(cls("family-case-row"));
  assert.equal(rows().length, 4, "all receipts stay rendered for print and desktop");
  assert.equal(rows().filter(cls("family-case-collapsed")).length, 2);
  for (const row of rows()) {
    assert.equal(row.props.hidden, undefined, "HTML hidden can defeat Chrome print styles");
    assert.equal(row.props["aria-hidden"], undefined, "CSS controls accessibility with visibility");
    assert.equal(row.props.inert, undefined);
    assert.equal(row.props.tabIndex, undefined, "visible desktop/print rows keep normal button semantics");
  }
  const toggle = button(tree, "Show all 4 cases (2 more)");
  assert.equal(toggle.props["aria-expanded"], false);
  assert.equal(find(tree, cls("family-case-rows")).props.id, toggle.props["aria-controls"]);
  toggle.props.onClick();
  tree = component.render();
  assert.equal(rows().filter(cls("family-case-collapsed")).length, 0);
  assert.equal(button(tree, "Show fewer cases").props["aria-expanded"], true);
  button(tree, "Show fewer cases").props.onClick();
  tree = component.render();
  assert.equal(rows().filter(cls("family-case-collapsed")).length, 2);
  assert.equal(button(tree, "Show all 4 cases (2 more)").props["aria-expanded"], false);
  assert.ok(nodes(tree).findIndex(cls("next-action")) < nodes(tree).findIndex(cls("missing-card")));
  assert.match(css, /@media screen and \(max-width:860px\)\{\.family-case-collapsed\{display:none\}\}/);
  assert.doesNotMatch(css, /\.family-case-extra\[hidden\]/);
});

test("Assistant puts remaining chips above the field, hides them while typing/focused/pending, preserves limits", () => {
  const props = { person, profileId: "self", plan: null, messages: [{ role: "user", text: "What should I do next?" }, { role: "assistant", text: "Your saved plan", limitations: "Not legal advice", suggestions: ["How do I add dates?"] }], setMessages: noop, onConnect: noop };
  const component = mount("AssistantView", props);
  let tree = component.render();
  assert.ok(nodes(tree).findIndex(cls("composer-chips")) < nodes(tree).findIndex((node) => node.type === "textarea"));
  assert.match(text(find(tree, cls("message"))), /What should I do next/);
  assert.match(text(tree), /Not legal advice/);
  assert.equal(button(find(tree, cls("composer-chips")), "What should I do next?"), undefined);
  find(tree, (node) => node.type === "textarea").props.onChange({ target: { value: "hello" } });
  tree = component.render();
  assert.equal(find(tree, cls("composer-chips")), undefined);
  find(tree, (node) => node.type === "textarea").props.onChange({ target: { value: "" } });
  find(tree, (node) => node.type === "textarea").props.onFocus();
  tree = component.render();
  assert.equal(find(tree, cls("composer-chips")), undefined);
  find(tree, (node) => node.type === "textarea").props.onBlur();
  tree = component.render();
  assert.ok(find(tree, cls("composer-chips")));
  tree = component.render({ ...props, messages: [...props.messages, { role: "assistant", pending: true, text: "Waiting" }] });
  assert.equal(find(tree, cls("composer-chips")), undefined);
  assert.match(css, /\.chat-end\{scroll-margin-bottom:calc\(var\(--tabbar-h\) \+ var\(--sab\) \+ 128px\)\}/);
});

test("extension rebuild requires explicit sheet confirmation, cancel preserves edited text", () => {
  const component = mount("StatementDrafter", { profile: { id: "synthetic", displayName: "Alex Example" }, data: { timeline: { i94ExpirationDate: "2027-01-01", requestedUntilDate: "2027-02-01" } }, notify: noop });
  let tree = component.render();
  find(tree, cls("ext-letter-text")).props.onChange({ target: { value: "My edited letter" } });
  tree = component.render();
  button(tree, "Rebuild from answers").props.onClick();
  tree = component.render();
  let sheet = find(tree, (node) => node.type.name === "ActionSheet");
  assert.equal(sheet.props.title, "Replace your edited letter?");
  assert.equal(find(tree, cls("ext-letter-text")).props.value, "My edited letter");
  sheet.props.onClose();
  tree = component.render();
  assert.equal(find(tree, (node) => node.type.name === "ActionSheet"), undefined);
  assert.equal(find(tree, cls("ext-letter-text")).props.value, "My edited letter");
  button(tree, "Rebuild from answers").props.onClick();
  tree = component.render();
  button(tree, "Replace letter").props.onClick();
  tree = component.render();
  assert.notEqual(find(tree, cls("ext-letter-text")).props.value, "My edited letter");
  assert.equal(button(tree, "Rebuild from answers"), undefined);
});

test("Connect replaces only its anchor, preserves URL/state, and Settings reads the bookmark on mount", (t) => {
  const oldWindow = globalThis.window;
  const oldDocument = globalThis.document;
  const oldFrame = globalThis.requestAnimationFrame;
  const oldCancel = globalThis.cancelAnimationFrame;
  t.after(() => { globalThis.window = oldWindow; globalThis.document = oldDocument; globalThis.requestAnimationFrame = oldFrame; globalThis.cancelAnimationFrame = oldCancel; });
  let url = new URL("https://example.test/?preview=1");
  let replaced = 0;
  const state = { preserved: true };
  let scrolled = 0;
  globalThis.window = { get location() { return url; }, matchMedia: () => ({ matches: true }), history: { state, replaceState(next, _, value) { assert.equal(next, state); url = new URL(value); replaced++; } } };
  globalThis.document = { getElementById(id) { assert.equal(id, "connect"); return { scrollIntoView(options) { assert.equal(options.block, "start"); assert.equal(options.behavior, "instant"); scrolled++; } }; } };
  globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
  globalThis.cancelAnimationFrame = noop;
  components.setConnectAnchor(true);
  assert.equal(url.href, "https://example.test/?preview=1#connect");
  const settings = mount("SettingsPage", { memberCount: 1, onManageFamily: noop });
  settings.render();
  settings.effects()[0]();
  assert.equal(scrolled, 1);
  components.setConnectAnchor(false);
  assert.equal(url.href, "https://example.test/?preview=1");
  const count = replaced;
  url.hash = "unrelated";
  components.setConnectAnchor(false);
  assert.equal(replaced, count);
  assert.equal(url.hash, "#unrelated");
  assert.match(source, /window.location.hash === "#connect" \? "settings" : "home"/);
  assert.match(source, /else if \(next !== "settings"\) setConnectAnchor\(false\)/);
});

test("privacy Back link uses the shared 44px standalone treatment", () => {
  const html = privacyPage();
  assert.match(html, /<a class="back" href="\/">Back to Immigrant OS<\/a>/);
  assert.match(html, /\.back,\.agent-links a,\.standalone-link,\.notice-signin\{display:inline-flex;min-height:44px;min-width:44px;align-items:center\}/);
});
