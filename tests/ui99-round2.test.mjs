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
    stdin: { contents: `${source}\nexport { CasesView, EMPTY_PROFILE, DocumentsView, PlanView, AssistantView, SettingsPage };`, loader: "tsx", resolveDir: join(root, "app") },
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

test("Plan excludes family receipts on every screen and in print and keeps missing dates after the first action", () => {
  const familyCases = Array.from({ length: 4 }, (_, i) => ({ id: `case-${i}`, profileId: "other", receiptNumber: `IOE012345678${i}`, nickname: `Case ${i}`, formType: "I-765", category: "OPT", lastCheckedAt: null }));
  const profile = { id: "self", displayName: "Alex Example", isPrimary: true };
  const props = { profile, person, plan: { items: [{ id: "ead-expiry:1", title: "Work permit expires", dueDate: "2020-01-01", completed: false, basis: [], source: null }], missingFields: ["Passport expiration date"] }, documents: [], cases: [], familyCases, onEdit: noop, onNavigate: noop, onRefresh: noop, notify: noop };
  const component = mount("PlanView", props);
  const tree = component.render();
  assert.equal(nodes(tree).filter(cls("family-case-row")).length, 0);
  assert.equal(find(tree, cls("family-case-toggle")), undefined);
  assert.doesNotMatch(text(tree), /Your family’s cases|Show all 4 cases|Show fewer cases|Case [0-3]/);
  assert.match(text(tree), /Add a receipt number/);
  assert.ok(nodes(tree).findIndex(cls("next-action")) < nodes(tree).findIndex(cls("missing-card")));
  assert.doesNotMatch(css, /\.family-case/);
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

test("retired statement drafter cannot render or alter existing browser drafts", async () => {
  const view = await readFile(join(root, "app/extension-view.tsx"), "utf8");
  assert.doesNotMatch(view, /StatementDrafter|extension-letter|localStorage|buildStatementLetter/);
  assert.doesNotMatch(source, /statement drafter|File by .*if you can/);
  assert.ok((await readFile(join(root, "lib/extension-letter.ts"), "utf8")).includes("buildStatementLetter"));
});

test("Settings Connect uses the shared router callback", () => {
  let calls = 0;
  const settings = mount("SettingsPage", { memberCount: 1, onManageFamily: noop, onConnect: () => calls++ });
  const tree = settings.render();
  button(tree, "Connect your own AI ›").props.onClick();
  assert.equal(calls, 1);
  assert.match(source, /onConnect=\{\(\) => go\("settings", \{ connect: true \}\)\}/);
});

test("privacy Back link uses the shared 44px standalone treatment", () => {
  const html = privacyPage();
  assert.match(html, /<a class="back" href="\/">Back to Immigrant OS<\/a>/);
  assert.match(html, /\.back,\.agent-links a,\.standalone-link,\.notice-signin\{display:inline-flex;min-height:44px;min-width:44px;align-items:center\}/);
});

function caseForm(t, failure, switched = true) {
  const tones = [];
  const calls = [], shown = [], messages = [];
  const profiles = [
    { id: "self", displayName: "Alex", isPrimary: true },
    { id: "b", displayName: "Bo", relationship: "spouse" },
  ];
  const previousFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = noop;
  t.after(() => {
    if (previousFrame) globalThis.requestAnimationFrame = previousFrame;
    else delete globalThis.requestAnimationFrame;
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push([url, options.method, body]);
    if (url === failure) {
      failure = null;
      return Response.json({ error: "Save failed" }, { status: 400 });
    }
    return Response.json(url === "/api/profile" ? { profile: { ...body, id: "c" } } : { case: { ...body, id: "saved" } });
  });
  const view = mount("CasesView", {
    profiles, profileId: "self", person, documents: [], navigation: {}, cases: [],
    familyCases: [{ profileId: "b", receiptNumber: "IOE0123456789" }],
    onMemberAdded: (member) => profiles.push(member),
    onShowCase: async (...args) => { shown.push(args); return switched; },
    onChanged: noop, notify: (message, tone) => { messages.push(message); tones.push(tone); },
  });
  button(view.render(), "+ Add").props.onClick();
  const field = (id) => find(view.render(), (node) => node.props.id === "case-" + id);
  const change = (id, value) => field(id).props.onChange({ target: { value } });
  const submit = () => find(view.render(), cls("case-form")).props.onSubmit({ preventDefault: noop });
  const newMember = () => {
    change("owner", "new");
    change("member", " Cora ");
    change("relationship", "child");
    change("receipt", "IOE1234567890");
  };
  return { field, change, submit, newMember, calls, shown, messages, tones, render: view.render };
}

test("Add Case defaults to the selected person and saves for an explicitly chosen member", async (t) => {
  const form = caseForm(t);
  assert.equal(form.field("owner").props.value, "self");
  const details = find(form.render(), (node) => node.type === "details");
  assert.ok(details);
  assert.equal(find(details, (node) => node.props.id === "case-owner"), undefined);
  assert.match(text(form.field("owner")), /Alex \(You\).*Bo \(Spouse\).*Someone new/);
  form.change("owner", "b");
  form.change("receipt", "IOE1234567890");
  await form.submit();
  assert.deepEqual(form.calls, [["/api/cases", "POST", { receiptNumber: "IOE1234567890", formType: "", nickname: "", profileId: "b" }]]);
  assert.deepEqual(form.shown, [["b", "saved"]]);
  assert.deepEqual(form.messages, ["Case saved for Bo"]);
});

test("A failed case owner switch shows recovery instructions with the error tone", async (t) => {
  const form = caseForm(t, undefined, false);
  form.change("owner", "b");
  form.change("receipt", "IOE1234567890");
  await form.submit();
  assert.deepEqual(form.shown, [["b", "saved"]]);
  assert.deepEqual(form.messages, ["Case saved for Bo. Couldn’t switch views. Refresh and select Bo to see it."]);
  assert.deepEqual(form.tones, ["error"]);
});

test("Re-entering a normalized receipt selects its existing family owner", async (t) => {
  const form = caseForm(t);
  form.change("receipt", "ioe-0123456789");
  assert.equal(form.field("owner").props.value, "b");
  await form.submit();
  assert.equal(form.calls[0][2].profileId, "b");
});

test("A blank new member name reveals the name error and leaves the valid receipt alone", async (t) => {
  const form = caseForm(t);
  form.newMember();
  form.change("member", "   ");
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  t.after(() => { delete globalThis.window; });
  const events = [];
  form.field("member").props.ref.current = {
    scrollIntoView: ({ block }) => events.push(block),
    focus: ({ preventScroll }) => events.push(["focus", preventScroll]),
    dispatchEvent: (event) => events.push([event.type, event.bubbles]),
  };
  globalThis.requestAnimationFrame = (callback) => callback();
  await form.submit();
  assert.deepEqual(form.calls, []);
  assert.deepEqual(events, ["center", ["focus", true], ["formfocusreveal", true]]);
  const member = form.field("member").props;
  assert.equal(member["aria-invalid"], true);
  const error = form.field("member-error");
  assert.equal(member["aria-describedby"], error.props.id);
  assert.equal(text(error), "Enter the family member’s name.");
  const receipt = form.field("receipt").props;
  assert.equal(receipt["aria-invalid"], false);
  assert.equal(receipt["aria-describedby"], "case-receipt-hint");
});

test("Add Case creates the member before posting the receipt with the returned ID", async (t) => {
  const form = caseForm(t);
  form.newMember();
  await form.submit();
  assert.deepEqual(form.calls, [
    ["/api/profile", "POST", { ...components.EMPTY_PROFILE, displayName: "Cora", relationship: "child", isPrimary: false }],
    ["/api/cases", "POST", { receiptNumber: "IOE1234567890", formType: "", nickname: "", profileId: "c" }],
  ]);
  assert.deepEqual(form.shown, [["c", "saved"]]);
  assert.deepEqual(form.messages, ["Case saved for Cora"]);
});

test("Profile failure stays inline and sends no case request", async (t) => {
  const form = caseForm(t, "/api/profile");
  form.newMember();
  await form.submit();
  assert.deepEqual(form.calls.map(([url]) => url), ["/api/profile"]);
  assert.equal(text(form.field("receipt-error")), "Save failed");
});

test("Case failure keeps the new member selected and retry only posts the case", async (t) => {
  const form = caseForm(t, "/api/cases");
  form.newMember();
  await form.submit();
  assert.match(text(form.field("receipt-error")), /Cora was added.*case was not saved.*retry/);
  assert.equal(form.field("owner").props.value, "c");
  await form.submit();
  assert.deepEqual(form.calls.map(([url]) => url), ["/api/profile", "/api/cases", "/api/cases"]);
  assert.equal(form.calls[2][2].profileId, "c");
});
