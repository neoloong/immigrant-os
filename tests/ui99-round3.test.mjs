import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { importTs } from "./helpers/ts-module.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import worker from "../dist/server/index.js";

const { parseRoute, formatRoute, ROUTE_VIEWS } = await importTs("lib/ui-routes.ts");
const { resolveCollection, unavailableView } = await importTs("lib/ui-workspace.ts");
const { starterDateHint } = await importTs("lib/ui-onboarding.ts");
const { brandedLoginPage, UNIFORM_CODE_SENT_MESSAGE } = await importTs("lib/public-pages.ts");
const root = resolve(import.meta.dirname, "..");
const source = await readFile(join(root, "app/page.tsx"), "utf8");
const router = await readFile(join(root, "app/use-view-router.ts"), "utf8");
const css = await readFile(join(root, "app/globals.css"), "utf8");

// Exercise actual hooks and handlers with dependency-aware effects and a synthetic
// history stack. Geometry/keyboard and browser lifecycle acceptance remain separate.
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const temp = await mkdtemp(join(cache, "ui99-round3-"));
let components;
try {
  await build({
    stdin: { contents: `${source}\nexport { loadWorkspace, Onboarding, ProfileFields };\nexport { useViewRouter } from './use-view-router';`, loader: "tsx", resolveDir: join(root, "app") },
    bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "components.mjs"),
    plugins: [{ name: "hooks", setup(builder) {
      builder.onResolve({ filter: /^react$/ }, () => ({ path: "hooks", namespace: "hooks" }));
      builder.onLoad({ filter: /.*/, namespace: "hooks" }, () => ({ contents: `
        export const useState = (...args) => globalThis.__round3.useState(...args);
        export const useEffect = (...args) => globalThis.__round3.useEffect(...args);
        export const useRef = (...args) => globalThis.__round3.useRef(...args);
        export const useId = () => globalThis.__round3.useId();
        export const useMemo = (fn) => fn();
      ` }));
    } }],
  });
  components = await import(pathToFileURL(join(temp, "components.mjs")).href);
} finally { await rm(temp, { recursive: true, force: true }); }

function mount(render) {
  const slots = []; let cursor = 0; let dirty = true; let value; let effects = [];
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial; return [slots[i], (next) => { const v = typeof next === "function" ? next(slots[i]) : next; if (!Object.is(v, slots[i])) { slots[i] = v; dirty = true; } }]; },
    useRef(initial) { return hooks.useState(() => ({ current: initial }))[0]; },
    useId() { return hooks.useState(() => `round3-${cursor}`)[0]; },
    useEffect(effect, deps) { const i = cursor++; const old = slots[i]; if (!old || !deps || deps.some((d, n) => !Object.is(d, old.deps[n]))) effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; }); },
  };
  return {
    render() { dirty = true; for (let i = 0; dirty && i < 20; i++) { dirty = false; cursor = 0; effects = []; globalThis.__round3 = hooks; value = render(); for (const effect of effects) effect(); } assert.equal(dirty, false, "effects settle"); return value; },
    dispose() { for (const slot of slots) slot?.cleanup?.(); },
  };
}
function browser(t, hash = "") {
  const saved = Object.fromEntries(["window", "document", "requestAnimationFrame", "cancelAnimationFrame", "fetch"].map((key) => [key, globalThis[key]]));
  const cleanups = [];
  t.after(() => { cleanups.forEach((fn) => fn()); Object.assign(globalThis, saved); });
  const entries = [new URL(`https://example.test/?preview=1${hash}`)]; let index = 0; let frame = 0;
  const events = new Map(); const frames = new Map(); const timers = new Map(); let timer = 0;
  const scrolls = []; const anchors = []; let replaces = 0;
  const history = {
    state: { framework: true }, scrollRestoration: "auto",
    replaceState(state, _, hash) { assert.deepEqual(state, { framework: true }); entries[index] = new URL(hash, entries[index]); replaces++; },
    pushState(state, _, hash) { assert.deepEqual(state, { framework: true }); entries.splice(index + 1); entries.push(new URL(hash, entries[index])); index++; },
  };
  const window = {
    get location() { return entries[index]; }, history, scrollY: 0,
    matchMedia: () => ({ matches: true }),
    scrollTo(options) { scrolls.push(options); window.scrollY = options.top; },
    addEventListener(type, fn) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(fn); },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
    setTimeout(fn) { const id = ++timer; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
  };
  globalThis.window = window;
  globalThis.document = { addEventListener() {}, removeEventListener() {}, documentElement: { classList: { remove() {} } }, getElementById(id) { return { scrollIntoView(options) { anchors.push({ id, ...options }); } }; } };
  globalThis.requestAnimationFrame = (fn) => { frames.set(++frame, fn); return frame; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  return {
    window, entries, scrolls, anchors, replaces: () => replaces, dispose: (fn) => cleanups.push(fn),
    frame() { for (let n = 0; frames.size && n < 5; n++) { const work = [...frames.values()]; frames.clear(); work.forEach((fn) => fn()); } },
    timers() { const work = [...timers.values()]; timers.clear(); work.forEach((fn) => fn()); },
    travel(offset) { index += offset; for (const type of ["popstate", "hashchange"]) for (const fn of events.get(type) ?? []) fn(); },
  };
}
const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
const text = (tree) => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : tree == null || typeof tree === "boolean" ? "" : String(tree);
const find = (tree, predicate) => nodes(tree).find(predicate);
const button = (tree, label) => find(tree, (node) => node.type === "button" && text(node) === label);
const component = (tree, name) => find(tree, (node) => node.type?.name === name);
const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };

for (const email of [undefined, "synthetic+<x>@example.test"]) for (const googleLogin of [false, true]) {
  test(`code actions precede hint and Google with email=${!!email}, Google=${googleLogin}`, () => {
    const html = brandedLoginPage({ step: "verify", email, googleLogin });
    const body = html.slice(html.indexOf('<main'));
    const order = ['id="code"', '>Sign in</button>', '>Resend code</', '>Use a different email</a>', '<p class="code-hint">'];
    order.forEach((part, i) => { assert.ok(body.includes(part)); if (i) assert.ok(body.indexOf(order[i - 1]) < body.indexOf(part)); });
    assert.ok(body.includes(UNIFORM_CODE_SENT_MESSAGE));
    assert.equal((body.match(/10 minutes/g) ?? []).length, 1);
    assert.match(body, /<span lang="zh">没收到邮件/);
    assert.doesNotMatch(body, /<script|First time here/);
    if (googleLogin) assert.ok(body.indexOf('class="auth-divider"') > body.indexOf('class="code-hint"'));
    if (email) assert.match(body, /name="email" type="hidden" value="synthetic\+&lt;x&gt;@example.test"/);
    else assert.match(body, /id="email" name="email" type="email"/);
    assert.match(html, /button,a.signin,.brand,.actions>a,.login-links a[^}]+min-height:44px/);
    assert.match(html, /\.login-verify \.login-links\{margin-top:4px;gap:4px 8px\}/);
    assert.doesNotMatch(html, /position:fixed/);
    assert.doesNotMatch(html, /(?:body|html|\.login-[^{]+)\{[^}]*overflow:hidden/);
  });
}
test("email recovery links precede Google and retain first-time guidance", () => {
  const html = brandedLoginPage({ googleLogin: true }).split('<main')[1];
  assert.ok(html.indexOf('Already have a code?') < html.indexOf('class="auth-divider"'));
  assert.match(html, /First time here\?/);
});

test("route allowlist normalizes unknowns and never encodes member identity", () => {
  for (const view of ROUTE_VIEWS) assert.deepEqual(parseRoute(formatRoute(view)), { view, connect: false });
  for (const hash of ["", "#access", "#/member/person-secret", "#/cases?profileId=secret", "#/%63ases", "#//cases"]) assert.deepEqual(parseRoute(hash), { view: "home", connect: false });
  for (const hash of ["#connect", "#/settings/connect"]) assert.deepEqual(parseRoute(hash), { view: "settings", connect: true });
  assert.equal(formatRoute("member"), "#/family");
  assert.doesNotMatch(router, /localStorage|sessionStorage|JSON.stringify|focusCaseId.*pushState/);
});

test("route waits for workspace, replaces on boot and pushes Back/Forward without replaying options", (t) => {
  const b = browser(t, "#/cases"); let ready = false;
  const hook = mount(() => components.useViewRouter(ready, "self-private-id")); b.dispose(() => hook.dispose());
  let state = hook.render(); assert.equal(state.view, "cases"); assert.equal(b.replaces(), 0);
  ready = true; state = hook.render(); b.frame(); assert.equal(state.view, "cases"); assert.equal(b.entries.length, 1);
  b.window.scrollY = 310; state.go("documents"); state = hook.render(); b.frame();
  b.window.scrollY = 120; state.go("cases", { focusCaseId: "private-case" }); state = hook.render(); b.frame();
  const count = b.entries.length;
  state.go("cases", { addCase: true }); state = hook.render(); b.frame(); assert.equal(b.entries.length, count);
  b.travel(-1); state = hook.render(); b.frame(); assert.equal(state.view, "documents"); assert.equal(b.window.scrollY, 120); assert.deepEqual(state.navigation, {});
  b.travel(1); state = hook.render(); b.frame(); assert.equal(state.view, "cases"); assert.deepEqual(state.navigation, {});
  state.go("cases"); state = hook.render(); b.frame(); assert.equal(b.entries.length, count); assert.equal(b.window.scrollY, 0);
  assert.ok(b.entries.every((url) => !/private|profile|caseId/.test(url.hash)));
  assert.ok(b.entries.every((url) => url.search === "?preview=1"));
  assert.equal(b.window.history.scrollRestoration, "manual");
});

test("legacy Connect, history anchor clearing, family return, member URL and unknown normalization", (t) => {
  const b = browser(t, "#connect"); const hook = mount(() => components.useViewRouter(true, "self")); b.dispose(() => hook.dispose());
  let state = hook.render(); b.frame(); assert.equal(state.view, "settings"); assert.equal(b.anchors.at(-1).behavior, "instant");
  state.go("family"); state = hook.render(); b.frame(); assert.equal(state.familyReturn, "settings");
  const length = b.entries.length; state.go("member"); state = hook.render(); b.frame(); assert.equal(b.window.location.hash, "#/family"); assert.equal(b.entries.length, length);
  b.travel(-1); state = hook.render(); b.frame(); assert.equal(state.view, "settings"); assert.equal(state.navigation.connect, true);
  b.travel(1); state = hook.render(); b.frame(); assert.equal(state.view, "family"); assert.deepEqual(state.navigation, {});
  state.go("settings", { connect: true }); state = hook.render(); b.frame();
  state.go("settings"); state = hook.render(); b.frame(); assert.equal(b.window.location.hash, "#/settings"); assert.deepEqual(state.navigation, {});
  b.window.history.pushState(b.window.history.state, "", "#access"); b.travel(0); state = hook.render(); b.frame(); assert.equal(state.view, "home"); assert.equal(b.window.location.hash, "#/home");
});

test("optional starter dates match visible stage fields, including OPT subtypes", () => {
  const cases = [["F1", "STUDENT", "I-20 program end date"], ["F1", "OPT", "work permit (EAD) expiration date"], ["F1", "STEM_OPT", "work permit (EAD) expiration date"], ["H1B", "H4", "I-94 admit-until date"], ["VISITOR", "B1_B2", "I-94 admit-until date"], ["GREEN_CARD", "I485", "priority date"], ["LPR", "", "Green Card expiration date"], ["CITIZENSHIP", "", "Green Card since date"]];
  for (const [lifecycleStage, statusSubtype, expected] of cases) {
    const hint = starterDateHint({ lifecycleStage, statusSubtype }); assert.ok(hint.includes(expected)); assert.match(hint, /All dates are optional; you can skip/);
  }
  assert.match(source, /stageChosen \? starterDateHint\(draft\)/);
  const fields = source.slice(source.indexOf('function ProfileFields'), source.indexOf('function TextField'));
  assert.doesNotMatch(fields, /required/);
});

test("collection failures distinguish missing, stale and truly empty data", () => {
  const rejected = { status: "rejected", reason: new Error("offline") };
  const missing = resolveCollection("cases", rejected); assert.deepEqual(missing, { data: [], issue: { section: "cases", stale: false } });
  assert.equal(unavailableView("cases", [missing.issue]), true); assert.equal(unavailableView("settings", [missing.issue]), false);
  assert.equal(unavailableView("plan", [{ section: "familyCases", stale: false }]), false);
  assert.equal(unavailableView("home", [{ section: "familyCases", stale: false }]), false);
  assert.equal(resolveCollection("cases", rejected, [{ id: "old" }]).issue.stale, true);
  assert.equal(unavailableView("cases", [{ section: "cases", stale: true }]), false);
  assert.deepEqual(resolveCollection("documents", { status: "fulfilled", value: [] }), { data: [] });
});

function workspaceFetch(t, state = {}) {
  const oldFetch = globalThis.fetch; t.after(() => { globalThis.fetch = oldFetch; });
  const self = { id: "self", displayName: "Alex", isPrimary: true, lifecycleStage: "F1" };
  const member = { id: "new-member", displayName: "Mia", isPrimary: false, lifecycleStage: "F1" };
  globalThis.fetch = async (path) => {
    const url = new URL(path, "https://example.test");
    const section = url.pathname === "/api/cases" && url.searchParams.get("scope") === "all" ? "familyCases" : url.pathname.split('/').at(-1);
    const id = url.searchParams.get("profileId");
    if (state.fail === section || state.deleted && id === state.deleted) return Response.json({ error: "Synthetic failure" }, { status: state.deleted && id === state.deleted ? 404 : state.status ?? 503 });
    const data = section === "profile" ? { profile: id === member.id ? member : self, profiles: [self, ...(state.added ? [member] : [])] } : section === "plan" ? { plan: { items: [], missingFields: [] } } : section === "documents" ? { documents: [{ id: "doc" }] } : { cases: [{ id: "receipt" }] };
    return Response.json(data);
  };
  return state;
}

test("workspace core failures stay fatal; optional failures retry and never reuse another person's data", async (t) => {
  const fault = workspaceFetch(t);
  const loaded = await components.loadWorkspace(null);
  for (const fail of ["profile", "plan"]) { fault.fail = fail; await assert.rejects(components.loadWorkspace(null)); }
  for (const fail of ["documents", "cases", "familyCases"]) {
    fault.fail = fail;
    const partial = await components.loadWorkspace(null); assert.deepEqual(partial.issues, [{ section: fail, stale: false }]);
    const stale = await components.loadWorkspace("self", loaded); assert.deepEqual(stale[fail], loaded[fail]); assert.equal(stale.issues[0].stale, true);
    const other = await components.loadWorkspace("new-member", loaded); assert.equal(other.issues[0].stale, fail === "familyCases"); assert.deepEqual(other[fail], fail === "familyCases" ? loaded[fail] : []);
    const again = await components.loadWorkspace(null, partial); assert.equal(again.issues[0].stale, false);
    fault.status = 401; await assert.rejects(components.loadWorkspace(null)); delete fault.status;
  }
  delete fault.fail; assert.deepEqual((await components.loadWorkspace(null)).issues, []);
});

test("new-member entry survives refresh failure, switches only on click, and can dismiss after deletion", async (t) => {
  const b = browser(t); const fault = workspaceFetch(t);
  const home = mount(() => components.default()); b.dispose(() => home.dispose());
  home.render(); b.timers(); await flush(); let tree = home.render(); b.frame();
  component(tree, "FamilySwitcher").props.onManage(); tree = home.render(); b.frame();
  component(tree, "FamilyMembersView").props.onAdd(); tree = home.render();
  fault.added = true; fault.fail = "profile";
  component(tree, "Onboarding").props.onSaved("new-member"); home.render(); await flush(); tree = home.render(); b.frame();
  assert.ok(button(tree, "View their plan")); assert.equal(component(tree, "FamilySwitcher").props.active.id, "self");
  delete fault.fail;
  await button(tree, "View their plan").props.onClick(); tree = home.render(); b.frame();
  assert.equal(component(tree, "PlanView").props.profile.id, "new-member"); assert.equal(button(tree, "View their plan"), undefined);
  component(tree, "FamilySwitcher").props.onManage(); tree = home.render(); component(tree, "FamilyMembersView").props.onAdd(); tree = home.render();
  fault.deleted = "deleted-member";
  component(tree, "Onboarding").props.onSaved("deleted-member"); await flush(); tree = home.render();
  await button(tree, "View their plan").props.onClick(); tree = home.render();
  assert.ok(button(tree, "View their plan"), "failed switch keeps a dismissible entry");
  button(tree, "Dismiss").props.onClick(); tree = home.render(); assert.equal(button(tree, "View their plan"), undefined);
  assert.match(css, /\.workspace-notice\{margin:16px max\(16px,var\(--sar\)\)/);
});

test("new I-765 rows infer EAD; explicit categories and stored rows are preserved", async (t) => {
  const DB = sqliteD1(); t.after(() => DB.close());
  for (const file of (await readdir(join(root, "drizzle"))).filter((f) => f.endsWith('.sql')).sort()) DB.exec(await readFile(join(root, "drizzle", file), "utf8"));
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("missing", { status: 404 }) } };
  const call = async (path, method = "GET", body) => {
    const r = await worker.fetch(new Request(`https://round3.test${path}`, { method, headers: { "oai-authenticated-user-email": "synthetic@example.test", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil() {}, passThroughOnException() {} });
    assert.ok(r.ok, await r.clone().text()); return r.json();
  };
  await call('/api/profile', 'PUT', { displayName: "Alex", lifecycleStage: "GREEN_CARD" });
  const save = (body) => call('/api/cases', 'POST', { receiptNumber: "IOE1234567890", formType: "I-765", ...body });
  assert.equal((await save({})).case.category, "EAD");
  assert.equal((await save({ receiptNumber: "IOE1234567891", category: "OPT" })).case.category, "OPT");
  assert.equal((await save({ receiptNumber: "IOE1234567891", nickname: "Updated" })).case.category, "OPT");
  assert.equal((await save({ receiptNumber: "IOE1234567892", category: "GREEN_CARD" })).case.category, "GREEN_CARD");
});

test("cold #/cases selects self and missing collections show notice without an empty Cases view", async (t) => {
  const b = browser(t, "#/cases"); const fault = workspaceFetch(t, { fail: "cases" });
  const home = mount(() => components.default()); b.dispose(() => home.dispose());
  home.render(); b.timers(); await flush(); let tree = home.render(); b.frame();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "self");
  assert.match(text(tree), /Cases: unavailable, not an empty list/);
  assert.equal(component(tree, "CasesView"), undefined);
  delete fault.fail; button(tree, "Try again").props.onClick(); await flush(); tree = home.render();
  assert.equal(component(tree, "CasesView").props.profileId, "self");
  assert.doesNotMatch(text(tree), /Some information could not be loaded/);
});

test("routing defers history changes through unavailable screens and uses per-person scroll memory", (t) => {
  const b = browser(t, "#/home"); let ready = true; let profile = "self";
  const hook = mount(() => components.useViewRouter(ready, profile)); b.dispose(() => hook.dispose());
  let state = hook.render(); b.frame();
  b.window.scrollY = 250; state.go("cases"); state = hook.render(); b.frame();
  profile = "member-private"; state = hook.render(); b.frame(); state.go("home"); state = hook.render(); b.frame(); assert.equal(b.window.scrollY, 0);
  profile = "self"; state = hook.render(); b.frame(); assert.equal(b.window.scrollY, 250);
  ready = false; state = hook.render(); const before = b.replaces();
  b.window.history.pushState(b.window.history.state, "", "#/documents"); b.travel(0); state = hook.render();
  assert.equal(state.view, "home"); assert.equal(b.replaces(), before);
  ready = true; state = hook.render(); b.frame(); assert.equal(state.view, "documents"); assert.deepEqual(state.navigation, {});
});


test("cold deep links render their destination before effects and remain SSR-safe", (t) => {
  const b = browser(t, "#/settings/connect");
  const commits = [];
  const hook = mount(() => { const state = components.useViewRouter(true, "self"); commits.push(state.view); return state; });
  b.dispose(() => hook.dispose());
  hook.render();
  assert.ok(commits.length > 0); assert.ok(commits.every((view) => view === "settings"));
  globalThis.window = undefined;
  const server = mount(() => components.useViewRouter(false, undefined));
  assert.equal(server.render().view, "home"); server.dispose();
  globalThis.window = b.window;
});

for (const reduced of [false, true]) test(`active-tab retap owns its scroll without a later restore; reduced=${reduced}`, (t) => {
  const b = browser(t, "#/settings/connect");
  b.window.matchMedia = () => ({ matches: reduced });
  const hook = mount(() => components.useViewRouter(true, "self")); b.dispose(() => hook.dispose());
  let state = hook.render(); // Retap before the pending boot restore has fired.
  b.window.scrollY = 600; b.scrolls.length = 0;
  state.go("settings"); state = hook.render(); b.frame();
  assert.deepEqual(b.scrolls, [{ top: 0, behavior: reduced ? "instant" : "smooth" }]);
  assert.equal(b.anchors.length, 0); assert.deepEqual(state.navigation, {});
  b.scrolls.length = 0; state.go("settings"); hook.render(); b.frame();
  assert.deepEqual(b.scrolls, [{ top: 0, behavior: reduced ? "instant" : "smooth" }]);
  state.go("cases"); state = hook.render(); b.frame();
  assert.equal(b.scrolls.at(-1).behavior, "instant", "ordinary navigation still restores");
});

test("no-profile onboarding allows minimal home<->settings and connect scroll without mutating history", (t) => {
  const b = browser(t, ""); let ready = false; let profile;
  const hook = mount(() => components.useViewRouter(ready, profile)); b.dispose(() => hook.dispose());
  let state = hook.render(); b.frame();
  assert.equal(state.view, "home"); assert.equal(b.replaces(), 0); assert.equal(b.entries.length, 1); assert.equal(b.scrolls.length, 0);
  // Disallowed workspace views stay blocked without a profile.
  state.go("cases"); state = hook.render(); assert.equal(state.view, "home");
  state.go("family"); state = hook.render(); assert.equal(state.view, "home");
  // Settings, connect scroll (including repeated clicks), and Back to setup work without touching history.
  state.go("settings"); state = hook.render(); b.frame();
  assert.equal(state.view, "settings"); assert.equal(b.replaces(), 0); assert.equal(b.entries.length, 1); assert.equal(b.window.location.hash, "");
  assert.equal(b.window.history.scrollRestoration, "auto");
  state.go("settings", { connect: true }); state = hook.render(); b.frame();
  assert.equal(state.view, "settings"); assert.equal(b.anchors.length, 1); assert.equal(b.anchors[0].id, "connect");
  state.go("settings", { connect: true }); state = hook.render(); b.frame();
  assert.equal(b.anchors.length, 2); assert.equal(b.anchors[1].id, "connect");
  state.go("home"); state = hook.render(); b.frame();
  assert.equal(state.view, "home"); assert.equal(b.replaces(), 0); assert.equal(b.entries.length, 1); assert.equal(b.window.location.hash, "");
  // When a profile exists but ready=false (e.g. adding a member), go() remains blocked.
  profile = "self"; state = hook.render();
  state.go("settings"); state = hook.render(); assert.equal(state.view, "home");
  // Once workspace becomes ready, normal history routing takes over cleanly.
  ready = true; state = hook.render(); b.frame();
  assert.equal(state.view, "home"); assert.equal(b.window.location.hash, "#/home"); assert.equal(b.entries.length, 1);
  assert.equal(b.window.history.scrollRestoration, "manual");
});

test("no-profile Home renders working Settings, Connect, Manage family, and Back to setup buttons", async (t) => {
  const b = browser(t, "");
  const oldFetch = globalThis.fetch; t.after(() => { globalThis.fetch = oldFetch; });
  globalThis.fetch = async (path) => {
    const url = new URL(path, "https://example.test");
    const section = url.pathname.split("/").at(-1);
    if (section === "profile") return Response.json({ profile: null, profiles: [] });
    if (section === "plan") return Response.json({ plan: null });
    if (section === "documents") return Response.json({ documents: [] });
    return Response.json({ cases: [] });
  };
  const home = mount(() => components.default()); b.dispose(() => home.dispose());
  home.render(); b.timers(); await flush(); let tree = home.render(); b.frame();
  const onboarding = component(tree, "Onboarding");
  assert.ok(onboarding, "no-profile workspace starts on Onboarding");
  onboarding.props.onSettings(); tree = home.render(); b.frame();
  const settings = component(tree, "SettingsPage");
  assert.ok(settings, "Settings button navigates to SettingsPage without a profile");
  assert.equal(settings.props.memberCount, 0);
  settings.props.onConnect(); tree = home.render(); b.frame();
  assert.equal(b.anchors.at(-1)?.id, "connect", "Connect button scrolls to #connect");
  button(tree, "Back to setup").props.onClick(); tree = home.render(); b.frame();
  assert.ok(component(tree, "Onboarding"), "Back to setup returns to Onboarding");
  component(tree, "Onboarding").props.onSettings(); tree = home.render(); b.frame();
  component(tree, "SettingsPage").props.onManageFamily(); tree = home.render(); b.frame();
  assert.ok(component(tree, "Onboarding"), "Manage family members returns to Onboarding when no profile exists");
  assert.equal(b.entries.length, 1, "no history entries pushed during onboarding navigation");
  assert.equal(b.replaces(), 0, "history never rewritten during onboarding navigation");
  assert.equal(b.window.location.hash, "");
});

test("Cross-person case confirmation switches the workspace and routes focus to the saved case", async (t) => {
  const b = browser(t, "#/cases");
  workspaceFetch(t, { added: true });
  const home = mount(() => components.default());
  b.dispose(() => home.dispose());
  home.render(); b.timers(); await flush();
  const before = component(home.render(), "CasesView").props;
  b.frame();
  assert.equal(before.profileId, "self");
  assert.equal(await before.onShowCase("new-member", "receipt"), true);
  const tree = home.render();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "new-member");
  const after = component(tree, "CasesView").props;
  assert.equal(after.profileId, "new-member");
  assert.equal(after.navigation.focusCaseId, after.cases[0].id);
});

test("Inline member creation announces the saved name when switching from the original case form", async (t) => {
  const b = browser(t, "#/cases");
  const state = { added: false };
  workspaceFetch(t, state);
  const home = mount(() => components.default());
  b.dispose(() => home.dispose());
  home.render(); b.timers(); await flush();
  const before = component(home.render(), "CasesView").props;
  b.frame();
  assert.equal(before.profiles.some((member) => member.id === "new-member"), false);
  state.added = true;
  before.onMemberAdded({ id: "new-member", displayName: "Mia", isPrimary: false });
  home.render();
  assert.equal(await before.onShowCase("new-member", "receipt"), true);
  const announcement = find(home.render(), (node) => node.props["aria-live"] === "polite" && node.type === "span");
  assert.equal(text(announcement), "Now viewing Mia.");
});
