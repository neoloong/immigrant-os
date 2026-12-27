import assert from "node:assert/strict";
import test from "node:test";
import { createHmac, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { importTs } from "./helpers/ts-module.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import { accessFixture } from "./helpers/access.mjs";

const realFetch = globalThis.fetch;
let fetchDelegate = realFetch;
globalThis.fetch = (input, options) => fetchDelegate(input, options);
const { default: worker } = await import("../dist/server/index.js");

const root = resolve(import.meta.dirname, "..");
const native = await importTs("lib/native-notifications.ts");
const { REMINDER_ID_START } = await importTs("lib/date-notifications.ts");
const { parseLoginNext, parseLoginNextParam, loginDestination, loginHref } = await importTs("lib/login-next.ts");
const { resetGoogleJwksCache } = await importTs("lib/google-login.ts");

const ctx = { waitUntil() {}, passThroughOnException() {} };
const SECRET = "i8-closeout-test-secret-".repeat(4);

async function migratedDb() {
  const DB = sqliteD1();
  const files = (await readdir(join(root, "drizzle"))).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) DB.exec(await readFile(join(root, "drizzle", file), "utf8"));
  return DB;
}

// Compile real Home and AgentConnect components with lightweight hook harness.
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const tempDir = await mkdtemp(join(cache, "i8-closeout-"));
let ui;
try {
  const pageSource = await readFile(join(root, "app/page.tsx"), "utf8");
  await build({
    stdin: {
      contents: `
        ${pageSource}
        export { default as AgentConnect, makeConnectTokenLabel, formatTokenDate, formatTokenDateTime } from "./agent-settings";
        export { default as AccountDeletion } from "./account-settings";
        export { default as ExtensionView } from "./extension-view";
      `,
      loader: "tsx",
      resolveDir: join(root, "app"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    packages: "external",
    outfile: join(tempDir, "ui.mjs"),
    plugins: [{
      name: "i8-hooks",
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: "hooks", namespace: "hooks" }));
        builder.onLoad({ filter: /.*/, namespace: "hooks" }, () => ({
          contents: `
            export const useState = (...args) => globalThis.__i8Hooks.useState(...args);
            export const useEffect = (...args) => globalThis.__i8Hooks.useEffect(...args);
            export const useRef = (...args) => globalThis.__i8Hooks.useRef(...args);
            export const useId = () => globalThis.__i8Hooks.useId();
            export const useMemo = (fn) => fn();
          `,
        }));
      },
    }],
  });
  ui = await import(pathToFileURL(join(tempDir, "ui.mjs")).href);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

function mount(render) {
  const slots = [];
  let cursor = 0;
  let dirty = true;
  let value;
  let effects = [];
  const hooks = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (next) => {
        const v = typeof next === "function" ? next(slots[i]) : next;
        if (!Object.is(v, slots[i])) { slots[i] = v; dirty = true; }
      }];
    },
    useRef(initial) { return hooks.useState(() => ({ current: initial }))[0]; },
    useId() { return hooks.useState(() => `i8-${cursor}`)[0]; },
    useEffect(effect, deps) {
      const i = cursor++;
      const old = slots[i];
      if (!old || !deps || deps.some((d, n) => !Object.is(d, old.deps[n]))) {
        effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
      }
    },
  };
  return {
    render() {
      dirty = true;
      for (let i = 0; dirty && i < 20; i++) {
        dirty = false;
        cursor = 0;
        effects = [];
        globalThis.__i8Hooks = hooks;
        value = render();
        for (const effect of effects) effect();
      }
      assert.equal(dirty, false, "effects settle");
      return value;
    },
    dispose() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
const text = (tree) => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : tree == null || typeof tree === "boolean" ? "" : String(tree);
const find = (tree, predicate) => nodes(tree).find(predicate);
const button = (tree, label) => find(tree, (node) => node.type === "button" && text(node) === label);
// The one-click connect block now lives in its own component
// (app/connect-prompt-card.tsx). This renders function components so the
// assertions below inspect the extracted card itself instead of an empty
// element. Only the tests that need the card's internals use it.
const renderComponents = (tree) => {
  if (Array.isArray(tree)) return tree.map(renderComponents);
  if (!tree || typeof tree !== "object" || !tree.props) return tree;
  if (typeof tree.type === "function") return renderComponents(tree.type(tree.props));
  if (tree.props.children === undefined) return tree;
  return { ...tree, props: { ...tree.props, children: renderComponents(tree.props.children) } };
};
const component = (tree, name) => find(tree, (node) => node.type?.name === name);
const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function setupNativeBrowser(t, hash = "") {
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    navigatorDescriptor: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    fetch: fetchDelegate,
  };
  const cleanups = [];
  t.after(() => {
    cleanups.forEach((fn) => fn());
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    if (saved.navigatorDescriptor) Object.defineProperty(globalThis, "navigator", saved.navigatorDescriptor);
    globalThis.requestAnimationFrame = saved.requestAnimationFrame;
    globalThis.cancelAnimationFrame = saved.cancelAnimationFrame;
    fetchDelegate = saved.fetch;
  });

  let pending = [{ id: 123 }, { id: REMINDER_ID_START }];
  const nativeCalls = [];
  const plugin = {
    async checkPermissions() { return { display: "granted" }; },
    async requestPermissions() { return { display: "granted" }; },
    async getPending() { return { notifications: pending }; },
    async cancel({ notifications }) {
      nativeCalls.push("cancel");
      const ids = notifications.map((n) => n.id);
      pending = pending.filter((n) => !ids.includes(n.id));
    },
    async removeDeliveredNotificationsById() { nativeCalls.push("delivered"); },
    async schedule({ notifications }) { pending.push(...notifications); },
  };

  const clipboardCopies = [];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        async writeText(value) { clipboardCopies.push(value); },
      },
    },
  });

  const entries = [new URL(`https://app.example.test/${hash}`)];
  let index = 0;
  let timer = 0;
  let frameId = 0;
  let replaces = 0;
  const timers = new Map();
  const frames = new Map();
  const events = new Map();
  const anchors = [];
  const win = {
    get location() { return entries[index]; },
    history: {
      state: null,
      scrollRestoration: "auto",
      replaceState(_, __, next) { entries[index] = new URL(next, entries[index]); replaces++; },
      pushState(_, __, next) { entries.splice(index + 1); entries.push(new URL(next, entries[index])); index++; },
    },
    scrollY: 0,
    matchMedia: () => ({ matches: true }),
    scrollTo() {},
    addEventListener(type, fn) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(fn); },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
    setTimeout(fn) { const id = ++timer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { LocalNotifications: plugin } },
  };
  globalThis.window = win;
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    documentElement: { classList: { remove() {} } },
    getElementById(id) { return { scrollIntoView(options) { anchors.push({ id, ...options }); } }; },
  };
  globalThis.requestAnimationFrame = (fn) => { const id = ++frameId; frames.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (id) => { frames.delete(id); };

  return {
    nativeCalls,
    clipboardCopies,
    anchors,
    entries,
    replaces: () => replaces,
    pending: () => pending,
    resetReminders() { pending = [{ id: 123 }, { id: REMINDER_ID_START }]; nativeCalls.length = 0; },
    dispose(fn) { cleanups.push(fn); },
    timers() { const work = [...timers.values()]; timers.clear(); work.forEach((fn) => fn()); },
    frame() { for (let n = 0; frames.size && n < 5; n++) { const work = [...frames.values()]; frames.clear(); work.forEach((fn) => fn()); } },
  };
}

// ---------------------------------------------------------------------------
// D3: Native reminder cleanup on authenticated-workspace 401 only (never 403)
// ---------------------------------------------------------------------------

test("D3: clearDateRemindersOnAuthError clears on 401 (coalesced) and ignores 403 and non-auth errors", async (t) => {
  const b = setupNativeBrowser(t);
  for (const status of [400, 403, 404, 409, 429, 500, 502, 503]) {
    native.clearDateRemindersOnAuthError(status);
  }
  await flush();
  assert.deepEqual(b.nativeCalls, [], "403 and non-auth statuses must never clear native reminders");
  assert.equal(b.pending().length, 2);

  // Concurrent 401s coalesce into a single native cancel+delivered cycle.
  native.clearDateRemindersOnAuthError(401);
  native.clearDateRemindersOnAuthError(401);
  await flush();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"]);
  assert.deepEqual(b.pending(), [{ id: 123 }]);

  // Subsequent 403 still preserves reminders; subsequent 401 clears once the prior promise settled.
  b.resetReminders();
  native.clearDateRemindersOnAuthError(403);
  await flush();
  assert.deepEqual(b.nativeCalls, [], "403 must never clear native reminders");
  assert.equal(b.pending().length, 2);

  native.clearDateRemindersOnAuthError(401);
  await flush();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"]);
  assert.deepEqual(b.pending(), [{ id: 123 }]);
});

test("D3: Home clears native reminders and residual UI state on 401 only, preserving reminders on 403/5xx/404/network", async (t) => {
  const b = setupNativeBrowser(t);
  const self = { id: "self", displayName: "Alex", isPrimary: true, lifecycleStage: "F1" };
  const spouse = { id: "spouse", displayName: "Mia", isPrimary: false, lifecycleStage: "H1B" };
  let mode = "ok";

  fetchDelegate = async (path) => {
    const url = new URL(path, "https://app.example.test");
    if (mode === "network") throw new TypeError("Failed to fetch");
    if (mode === "spouse404" && url.searchParams.get("profileId") === "spouse") {
      return Response.json({ error: "Profile not found." }, { status: 404 });
    }
    if (typeof mode === "number") return Response.json({ error: `HTTP ${mode}` }, { status: mode });
    const section = url.pathname.split("/").at(-1);
    if (section === "profile") return Response.json({ profile: self, profiles: [self, spouse] });
    if (section === "plan") return Response.json({ plan: { items: [], missingFields: [] } });
    if (section === "documents") return Response.json({ documents: [] });
    return Response.json({ cases: [] });
  };

  const home = mount(() => ui.default());
  b.dispose(() => home.dispose());
  home.render();
  b.timers();
  await flush();
  let tree = home.render();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "self");
  assert.deepEqual(b.nativeCalls, [], "successful load preserves reminders");

  // Transient 503, 500, non-session 403, target 404, and network errors while profile is on screen must NOT clear reminders or expire session.
  for (const transient of [503, 500, 403, "spouse404", "network"]) {
    mode = transient;
    await component(tree, "FamilySwitcher").props.onSelect("spouse");
    await flush();
    tree = home.render();
    assert.deepEqual(b.nativeCalls, [], `${transient} must not clear native reminders`);
    assert.equal(component(tree, "FamilySwitcher").props.active.id, "self");
    assert.equal(component(tree, "ErrorScreen"), undefined, `${transient} must not kick user to ErrorScreen`);
  }

  // Open residual UI state (ProfileDialog) before session expiry.
  component(tree, "HomeView").props.onEdit();
  tree = home.render();
  assert.ok(component(tree, "ProfileDialog"), "ProfileDialog opened before 401");

  // Session expiry (401) while profile is already on screen clears reminders, clears residual UI state, and shows sign-in ErrorScreen.
  mode = 401;
  await component(tree, "FamilySwitcher").props.onSelect("spouse");
  await flush();
  tree = home.render();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "401 while signed in clears native reminders once");
  assert.deepEqual(b.pending(), [{ id: 123 }]);
  const errScreen = component(tree, "ErrorScreen");
  assert.ok(errScreen, "expired session transitions to ErrorScreen");
  assert.equal(errScreen.props.signIn, true);

  // Boot/retry 503 and non-session 403 do NOT clear reminders and show non-sign-in ErrorScreen.
  for (const status of [503, 403]) {
    b.resetReminders();
    mode = status;
    component(tree, "ErrorScreen").props.onRetry();
    await flush();
    tree = home.render();
    assert.deepEqual(b.nativeCalls, [], `${status} on retry must not clear native reminders`);
    assert.equal(component(tree, "ErrorScreen").props.signIn, false);
  }

  // Boot/retry 401 clears reminders and shows sign-in ErrorScreen.
  b.resetReminders();
  mode = 401;
  component(tree, "ErrorScreen").props.onRetry();
  await flush();
  tree = home.render();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "401 on retry clears native reminders");
  assert.equal(component(tree, "ErrorScreen").props.signIn, true);

  // Recovering after 401 confirms residual UI state (ProfileDialog) was cleared by expireSession.
  mode = "ok";
  component(tree, "ErrorScreen").props.onRetry();
  await flush();
  tree = home.render();
  assert.equal(component(tree, "ProfileDialog"), undefined, "expireSession cleared residual ProfileDialog state");
});

test("D3: non-session 403 preserves reminders on AccountDeletion while 401 (including non-JSON) clears them via shared helper", async (t) => {
  const b = setupNativeBrowser(t);
  let nextResponse = () => Response.json({ error: "Invalid request origin." }, { status: 403 });
  fetchDelegate = async () => nextResponse();

  const view = mount(() => ui.AccountDeletion());
  b.dispose(() => view.dispose());
  let tree = view.render();
  button(tree, "Review account deletion").props.onClick();
  tree = view.render();

  // Origin/CSRF 403 on code request preserves native reminders.
  await button(tree, "Email deletion code").props.onClick();
  await flush();
  tree = view.render();
  assert.deepEqual(b.nativeCalls, [], "403 on /api/account-deletion/code must preserve native reminders");
  assert.match(text(tree), /Invalid request origin\./);

  // Non-JSON 403 also preserves native reminders without throwing a JSON parse error.
  nextResponse = () => new Response("<html>Forbidden</html>", { status: 403, headers: { "content-type": "text/html" } });
  await button(tree, "Email deletion code").props.onClick();
  await flush();
  tree = view.render();
  assert.deepEqual(b.nativeCalls, [], "non-JSON 403 must preserve native reminders");
  assert.match(text(tree), /Deletion did not finish\. Please try again\./);

  // Non-JSON 401 clears native reminders via shared helper.
  nextResponse = () => new Response("<html>Unauthorized</html>", { status: 401, headers: { "content-type": "text/html" } });
  await button(tree, "Email deletion code").props.onClick();
  await flush();
  tree = view.render();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "non-JSON 401 must clear native reminders");
  assert.match(text(tree), /Deletion did not finish\. Please try again\./);
});

test("D3: ExtensionView preserves reminders on 403/503 and clears native reminders on 401", async (t) => {
  const b = setupNativeBrowser(t);
  const profile = { id: "self", displayName: "Alex", isPrimary: true, lifecycleStage: "VISITOR", statusSubtype: "B1_B2", i94ExpirationDate: "2027-06-01" };
  const person = { name: "Alex", possessive: "Alex’s", possessiveCap: "Alex’s", isSelf: true };
  const notifications = [];
  const sampleExtension = {
    available: true,
    timeline: {
      i94ExpirationDate: "2027-06-01",
      requestedUntilDate: "2027-11-01",
      savedRequestedUntilIgnored: false,
      phase: "before-recommended-date",
      dates: [
        { id: "recommended-file-by", date: "2027-04-17", daysFromToday: 120, note: "45 days before", source: { label: "USCIS", url: "https://www.uscis.gov/i-539" } },
        { id: "deadline", date: "2027-06-01", daysFromToday: 165, note: "I-94 date", source: { label: "USCIS", url: "https://www.uscis.gov/i-539" } },
        { id: "requested-until", date: "2027-11-01", daysFromToday: 318, note: "Chosen date", source: { label: "USCIS", url: "https://www.uscis.gov/i-539" } },
        { id: "earliest-suggested", date: "2026-12-01", daysFromToday: -12, note: "6 months", source: { label: "USCIS", url: "https://www.uscis.gov/i-539" } },
      ],
    },
    checklist: [
      { id: "ext-check-1", group: "forms", title: "Review Form I-539", detail: "Check latest edition", completed: false, optional: false, source: { label: "USCIS", url: "https://www.uscis.gov/i-539" } },
    ],
    progress: { done: 0, total: 1, note: "Worksheet progress" },
    sources: [{ label: "USCIS I-539", url: "https://www.uscis.gov/i-539" }],
  };

  let mode = 403;
  fetchDelegate = async (input, init = {}) => {
    const url = new URL(String(input), "https://app.example.test");
    const method = (init.method ?? "GET").toUpperCase();
    if (typeof mode === "number") {
      return Response.json({ error: `HTTP ${mode}` }, { status: mode });
    }
    if (mode === "action403" && url.pathname === "/api/actions") {
      return Response.json({ error: "Invalid request origin." }, { status: 403 });
    }
    if (mode === "action401" && url.pathname === "/api/actions") {
      return Response.json({ error: "Sign in to access your immigration workspace." }, { status: 401 });
    }
    if (mode === "put403" && method === "PUT") {
      return Response.json({ error: "Invalid request origin." }, { status: 403 });
    }
    if (mode === "put401" && method === "PUT") {
      return Response.json({ error: "Sign in to access your immigration workspace." }, { status: 401 });
    }
    return Response.json({ profileId: "self", extension: sampleExtension });
  };

  const view = mount(() => ui.ExtensionView({
    profile,
    person,
    onBack() {},
    onEdit() {},
    notify(msg, tone) { notifications.push({ msg, tone }); },
  }));
  b.dispose(() => view.dispose());
  view.render();
  await flush();
  let tree = view.render();

  // Initial GET 403 preserves reminders.
  assert.deepEqual(b.nativeCalls, [], "403 on GET /api/extension must preserve native reminders");
  assert.match(text(tree), /HTTP 403/);

  // Retry GET 503 preserves reminders.
  mode = 503;
  await button(tree, "Try again").props.onClick();
  await flush();
  tree = view.render();
  assert.deepEqual(b.nativeCalls, [], "503 on GET /api/extension must preserve native reminders");

  // Retry GET 401 clears reminders.
  mode = 401;
  await button(tree, "Try again").props.onClick();
  await flush();
  tree = view.render();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "401 on GET /api/extension must clear native reminders");

  // Load successfully, then test POST /api/actions and PUT /api/extension for 403 (preserve) vs 401 (clear).
  b.resetReminders();
  mode = "ok";
  await button(tree, "Try again").props.onClick();
  await flush();
  tree = view.render();
  const checklist = component(tree, "Checklist");
  const timelineCards = component(tree, "TimelineCards");
  assert.ok(checklist && timelineCards);

  mode = "action403";
  await checklist.props.onToggle(sampleExtension.checklist[0]);
  await flush();
  assert.deepEqual(b.nativeCalls, [], "403 on ExtensionView POST /api/actions must preserve reminders");

  mode = "put403";
  await timelineCards.props.onSave(null);
  await flush();
  assert.deepEqual(b.nativeCalls, [], "403 on ExtensionView PUT /api/extension must preserve reminders");

  mode = "action401";
  await checklist.props.onToggle(sampleExtension.checklist[0]);
  await flush();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "401 on ExtensionView POST /api/actions must clear reminders");

  b.resetReminders();
  mode = "put401";
  await timelineCards.props.onSave(null);
  await flush();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "401 on ExtensionView PUT /api/extension must clear reminders");
  assert.ok(notifications.length > 0);
});

// ---------------------------------------------------------------------------
// D5a: Strict next=connect login return across /agents, branded, Google, Access
// ---------------------------------------------------------------------------

const INVALID_NEXT_VALUES = [
  "",
  "CONNECT",
  " connect",
  "connect ",
  "connect/",
  "/#connect",
  "#connect",
  "/settings",
  "https://evil.example",
  "//evil.example",
  "javascript:alert(1)",
  "%63onnect",
  "connect%2F..%2Fevil",
  "connect\r\nX-Injected: 1",
  "SETTINGS",
  " settings",
  "settings ",
  "settings/",
  "/#/settings",
  "#/settings",
  "settings/connect",
  "%73ettings",
  "settings\r\nX-Injected: 1",
  "connect,settings",
];

test("D5a: strict login-next allowlist rejects all arbitrary/external/encoded values and duplicate params", () => {
  assert.equal(parseLoginNext("connect"), "connect");
  assert.equal(parseLoginNextParam(new URLSearchParams("next=connect")), "connect");
  assert.equal(parseLoginNextParam(new URLSearchParams("")), undefined);
  assert.equal(parseLoginNextParam(new URLSearchParams("next=connect&next=connect")), undefined, "duplicate next must fail closed");
  assert.equal(parseLoginNextParam(new URLSearchParams("next=connect&next=https://evil.example")), undefined);
  assert.equal(parseLoginNextParam(new URLSearchParams("next=https://evil.example&next=connect")), undefined);
  assert.equal(loginDestination("connect"), "/#connect");
  assert.equal(loginDestination(undefined), "/");
  assert.equal(loginHref({ next: "connect" }), "/auth/login?next=connect");
  assert.equal(loginHref({ step: "verify", next: "connect" }), "/auth/login?step=verify&next=connect");
  assert.equal(loginHref({ error: "google", next: "connect" }), "/auth/login?error=google&next=connect");
  assert.equal(loginHref({}), "/auth/login");

  assert.equal(parseLoginNext("settings"), "settings");
  assert.equal(parseLoginNextParam(new URLSearchParams("next=settings")), "settings");
  assert.equal(parseLoginNextParam(new URLSearchParams("next=settings&next=settings")), undefined, "duplicate next must fail closed");
  assert.equal(parseLoginNextParam(new URLSearchParams("next=settings&next=connect")), undefined);
  assert.equal(loginDestination("settings"), "/#/settings");
  assert.equal(loginHref({ next: "settings" }), "/auth/login?next=settings");
  assert.equal(loginHref({ step: "verify", next: "settings" }), "/auth/login?step=verify&next=settings");
  assert.equal(loginHref({ error: "google", next: "settings" }), "/auth/login?error=google&next=settings");
  assert.equal(loginHref({ next: "/#/settings" }), "/auth/login", "loginHref must drop non-allowlist next values");
  assert.equal(loginDestination("https://evil.example"), "/", "loginDestination must not pass through non-allowlist values");

  for (const bad of INVALID_NEXT_VALUES) {
    assert.equal(parseLoginNext(bad), undefined, `must reject ${JSON.stringify(bad)}`);
    assert.equal(loginDestination(parseLoginNext(bad)), "/");
  }
});

test("D5a: /agents links Connect through sign-in (/auth/login?next=connect) with no static /#connect shortcut", async () => {
  const DB = await migratedDb();
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    BRANDED_LOGIN_ENABLED: "true",
    AGENT_MCP_ENABLED: "true",
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const resp = await worker.fetch(new Request("https://app.example.test/agents"), env, ctx);
  assert.equal(resp.status, 200);
  const html = await resp.text();
  assert.match(html, /class="signin" href="\/auth\/login\?next=connect"/);
  assert.match(html, /class="agent-links"><a href="\/auth\/login\?next=connect">Sign in<\/a>/);
  assert.match(html, /Ready to connect\? <a class="standalone-link" href="\/auth\/login\?next=connect">Sign in and open Connect in Settings<\/a>/);
  assert.doesNotMatch(html, /href="\/#connect"/, "signed-out visitors must not get a dead-end /#connect link");
});

test("D5a: /delete-account Settings link goes through /auth/login?next=settings", async () => {
  const DB = await migratedDb();
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    BRANDED_LOGIN_ENABLED: "true",
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const resp = await worker.fetch(new Request("https://app.example.test/delete-account"), env, ctx);
  assert.equal(resp.status, 200);
  const html = await resp.text();
  assert.match(html, /Ready now\? <a href="\/auth\/login\?next=settings">Sign in and open Settings<\/a>/);
  assert.doesNotMatch(html, /href="\/#\/settings"/, "signed-out visitors must not get a dead-end /#/settings link");
});

test("D5a: branded email-code flow preserves next=connect through error/retry pages and redirects to /#connect; rejects invalid next", async (t) => {
  const sent = [];
  const previousFetch = fetchDelegate;
  fetchDelegate = async (input, options) => {
    if (String(input) === "https://api.resend.com/emails") {
      const body = JSON.parse(options.body);
      const match = /\b(\d{6})\b/.exec(body.text);
      sent.push({ to: body.to[0], code: match[1] });
      return Response.json({ id: randomUUID() }, { status: 200 });
    }
    return previousFetch(input, options);
  };
  t.after(() => { fetchDelegate = previousFetch; });

  const DB = await migratedDb();
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    BRANDED_LOGIN_ENABLED: "true",
    BRANDED_LOGIN_ALLOWLIST: "connect-user@example.test, connect-user-2@example.test",
    GOOGLE_LOGIN_ENABLED: "true",
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csecret",
    RESEND_API_KEY: "re_test_key",
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path, init = {}, e = env) =>
    worker.fetch(new Request(`https://app.example.test${path}`, init), e, ctx);
  const postForm = (path, fields, ip = "198.51.100.1", e = env, extraHeaders = {}) =>
    call(path, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://app.example.test",
        "cf-connecting-ip": ip,
        ...extraHeaders,
      },
      body: new URLSearchParams(fields).toString(),
    }, e);

  // 1. GET /auth/login?next=connect carries next in form, links, and Google button.
  const page1 = await (await call("/auth/login?next=connect")).text();
  assert.match(page1, /<input type="hidden" name="next" value="connect">/);
  assert.match(page1, /href="\/auth\/login\?step=verify&next=connect"/);
  assert.match(page1, /href="\/auth\/google\/start\?next=connect"/);

  // 2. Ordinary error pages on POST /auth/login/code preserve next=connect (400 invalid email, 503 mailer off).
  const badEmail = await postForm("/auth/login/code", { email: "not-an-email", next: "connect" }, "198.51.100.2");
  assert.equal(badEmail.status, 400);
  assert.match(await badEmail.text(), /<input type="hidden" name="next" value="connect">/);

  const mailerOff = await postForm("/auth/login/code", { email: "connect-user@example.test", next: "connect" }, "198.51.100.3", { ...env, RESEND_API_KEY: undefined });
  assert.equal(mailerOff.status, 503);
  assert.match(await mailerOff.text(), /<input type="hidden" name="next" value="connect">/);

  // 3. Cross-site 403 does NOT echo or carry next.
  const cross = await postForm("/auth/login/code", { email: "connect-user@example.test", next: "connect" }, "198.51.100.4", env, { origin: "https://evil.example" });
  assert.equal(cross.status, 403);
  assert.doesNotMatch(await cross.text(), /name="next"/);

  // 4. Successful code request renders verify step with next preserved on verify form, Resend form, and links.
  const step2Resp = await postForm("/auth/login/code", { email: "connect-user@example.test", next: "connect" }, "198.51.100.5");
  assert.equal(step2Resp.status, 200);
  const step2Html = await step2Resp.text();
  assert.equal((step2Html.match(/<input type="hidden" name="next" value="connect">/g) ?? []).length, 2, "verify form + resend form both carry next=connect");
  assert.match(step2Html, /href="\/auth\/login\?next=connect">Use a different email<\/a>/);
  assert.match(step2Html, /href="\/auth\/google\/start\?next=connect"/);

  // 5. Wrong code (401 retry page) preserves next=connect.
  const issued = sent.at(-1);
  assert.ok(issued);
  const wrongCode = issued.code === "000000" ? "111111" : "000000";
  const retryResp = await postForm("/auth/login/verify", { email: "connect-user@example.test", code: wrongCode, next: "connect" }, "198.51.100.5");
  assert.equal(retryResp.status, 401);
  const retryHtml = await retryResp.text();
  assert.equal((retryHtml.match(/<input type="hidden" name="next" value="connect">/g) ?? []).length, 2);

  // 6. Valid code with next=connect redirects 303 to /#connect.
  const okResp = await postForm("/auth/login/verify", { email: "connect-user@example.test", code: issued.code, next: "connect" }, "198.51.100.5");
  assert.equal(okResp.status, 303);
  assert.equal(okResp.headers.get("location"), "/#connect");
  assert.ok(okResp.headers.getSetCookie().some((c) => c.startsWith("immigrant_session=")));

  // 7. Negative tests: invalid/external/encoded next values are dropped and redirect strictly to "/".
  for (const bad of INVALID_NEXT_VALUES) {
    const loginHtml = await (await call(`/auth/login?next=${encodeURIComponent(bad)}`)).text();
    assert.doesNotMatch(loginHtml, /name="next"/, `GET /auth/login must ignore next=${JSON.stringify(bad)}`);
    assert.doesNotMatch(loginHtml, /next=/, `GET /auth/login must not echo next=${JSON.stringify(bad)}`);
  }

  // Request a fresh code with an invalid next and verify with an external URL next -> strictly Location: /.
  await postForm("/auth/login/code", { email: "connect-user@example.test", next: "https://evil.example" }, "198.51.100.6");
  const secondCode = sent.at(-1).code;
  const fallbackResp = await postForm("/auth/login/verify", { email: "connect-user@example.test", code: secondCode, next: "//evil.example" }, "198.51.100.6");
  assert.equal(fallbackResp.status, 303);
  assert.equal(fallbackResp.headers.get("location"), "/");

  // 8. Duplicate next query params and duplicate form fields fail closed (never carry next or redirect to /#connect).
  for (const dupQuery of [
    "/auth/login?next=connect&next=connect",
    "/auth/login?next=connect&next=https%3A%2F%2Fevil.example",
    "/auth/login?next=https%3A%2F%2Fevil.example&next=connect",
  ]) {
    const dupHtml = await (await call(dupQuery)).text();
    assert.doesNotMatch(dupHtml, /name="next"/, `duplicate query ${dupQuery} must fail closed`);
    assert.doesNotMatch(dupHtml, /next=/, `duplicate query ${dupQuery} must not carry next`);
  }
  const postRawForm = (path, rawBody, ip, e = env) =>
    call(path, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://app.example.test",
        "cf-connecting-ip": ip,
      },
      body: rawBody,
    }, e);

  const dupCode1 = await postRawForm("/auth/login/code", "email=connect-user%40example.test&next=connect&next=connect", "198.51.100.7");
  assert.equal(dupCode1.status, 200);
  assert.doesNotMatch(await dupCode1.text(), /name="next"/, "duplicate form next on /auth/login/code must fail closed");
  const dupCodeVal1 = sent.at(-1).code;
  const dupVerify1 = await postRawForm("/auth/login/verify", `email=connect-user%40example.test&code=${dupCodeVal1}&next=https%3A%2F%2Fevil.example&next=connect`, "198.51.100.7");
  assert.equal(dupVerify1.status, 303);
  assert.equal(dupVerify1.headers.get("location"), "/", "duplicate form next on /auth/login/verify must redirect to /");

  // 9. GOOGLE_LOGIN_ENABLED=false with next=connect omits Google button/error, blocks /auth/google/start, and keeps email-code next=connect.
  const noGoogleEnv = { ...env, GOOGLE_LOGIN_ENABLED: "false" };
  const noGoogleHtml = await (await call("/auth/login?next=connect", {}, noGoogleEnv)).text();
  assert.match(noGoogleHtml, /<input type="hidden" name="next" value="connect">/);
  assert.match(noGoogleHtml, /href="\/auth\/login\?step=verify&next=connect"/);
  assert.doesNotMatch(noGoogleHtml, /\/auth\/google\/start/, "GOOGLE_LOGIN_ENABLED=false must not render Google login link");

  const noGoogleErrHtml = await (await call("/auth/login?error=google&next=connect", {}, noGoogleEnv)).text();
  assert.match(noGoogleErrHtml, /<input type="hidden" name="next" value="connect">/);
  assert.doesNotMatch(noGoogleErrHtml, /id="login-error"/, "GOOGLE_LOGIN_ENABLED=false must not render Google login error");
  assert.doesNotMatch(noGoogleErrHtml, /\/auth\/google\/start/);

  const noGoogleStart = await call("/auth/google/start?next=connect", {}, noGoogleEnv);
  assert.equal(noGoogleStart.status, 401, "GOOGLE_LOGIN_ENABLED=false must fail closed on /auth/google/start?next=connect");

  const noGoogleCode = await postForm("/auth/login/code", { email: "connect-user-2@example.test", next: "connect" }, "198.51.100.8", noGoogleEnv);
  assert.equal(noGoogleCode.status, 200);
  const noGoogleCodeHtml = await noGoogleCode.text();
  assert.match(noGoogleCodeHtml, /<input type="hidden" name="next" value="connect">/);
  assert.doesNotMatch(noGoogleCodeHtml, /\/auth\/google\/start/);
  const noGoogleVerify = await postForm("/auth/login/verify", { email: "connect-user-2@example.test", code: sent.at(-1).code, next: "connect" }, "198.51.100.8", noGoogleEnv);
  assert.equal(noGoogleVerify.status, 303);
  assert.equal(noGoogleVerify.headers.get("location"), "/#connect");

  // 10. Raw %63onnect (single URL percent-encoding) normalizes to canonical literal connect / /#connect without reflecting %63onnect;
  // double-encoded %2563onnect, raw %2F%2Fevil.example, and JSON "%63onnect" all fail closed to "/".
  const rawEncodedGet = await (await call("/auth/login?next=%63onnect")).text();
  assert.match(rawEncodedGet, /<input type="hidden" name="next" value="connect">/);
  assert.doesNotMatch(rawEncodedGet, /%63onnect/, "must never echo raw percent-encoded next");

  const rawDoubleEncoded = await (await call("/auth/login?next=%2563onnect")).text();
  assert.doesNotMatch(rawDoubleEncoded, /name="next"/, "double-encoded %2563onnect must fail closed");
  const rawEvilEncoded = await (await call("/auth/login?next=%2F%2Fevil.example")).text();
  assert.doesNotMatch(rawEvilEncoded, /name="next"/, "raw %2F%2Fevil.example must fail closed");

  const rawCodeResp = await postRawForm("/auth/login/code", "email=connect-user-2%40example.test&next=%63onnect", "198.51.100.9");
  assert.equal(rawCodeResp.status, 200);
  const rawCodeHtml = await rawCodeResp.text();
  assert.match(rawCodeHtml, /<input type="hidden" name="next" value="connect">/);
  assert.doesNotMatch(rawCodeHtml, /%63onnect/);
  const rawVerifyResp = await postRawForm("/auth/login/verify", `email=connect-user-2%40example.test&code=${sent.at(-1).code}&next=%63onnect`, "198.51.100.9");
  assert.equal(rawVerifyResp.status, 303);
  assert.equal(rawVerifyResp.headers.get("location"), "/#connect");

  const jsonCodeResp = await call("/auth/login/code", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.example.test", "cf-connecting-ip": "198.51.100.10" },
    body: JSON.stringify({ email: "connect-user-2@example.test", next: "%63onnect" }),
  });
  assert.equal(jsonCodeResp.status, 200);
  const jsonVerifyResp = await call("/auth/login/verify", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.example.test", "cf-connecting-ip": "198.51.100.10" },
    body: JSON.stringify({ email: "connect-user-2@example.test", code: sent.at(-1).code, next: "%63onnect" }),
  });
  assert.equal(jsonVerifyResp.status, 303);
  assert.equal(jsonVerifyResp.headers.get("location"), "/", "JSON literal %63onnect must fail closed without double-decoding");
});

test("D5a: Google OAuth carries strict next=connect inside HMAC cookie without weakening state/cookie checks", async (t) => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "i8-google-kid";
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
  let nextIdToken = null;
  const signIdToken = (claims) => {
    const now = Math.floor(Date.now() / 1000);
    const enc = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const unsigned = `${enc({ alg: "RS256", kid, typ: "JWT" })}.${enc({
      iss: "https://accounts.google.com",
      aud: "cid",
      sub: "sub-1",
      iat: now - 10,
      exp: now + 3600,
      email: "google-user@example.test",
      email_verified: true,
      ...claims,
    })}`;
    return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
  };

  const previousFetch = fetchDelegate;
  fetchDelegate = async (input) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ id_token: nextIdToken, token_type: "Bearer", expires_in: 3600 });
    }
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [jwk] }, { headers: { "cache-control": "no-store" } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  t.after(() => { fetchDelegate = previousFetch; resetGoogleJwksCache(); });

  const DB = await migratedDb();
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    BRANDED_LOGIN_ENABLED: "true",
    BRANDED_LOGIN_ALLOWLIST: "google-user@example.test",
    GOOGLE_LOGIN_ENABLED: "true",
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csecret",
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path, headers = {}) => worker.fetch(new Request(`https://app.example.test${path}`, { headers }), env, ctx);

  // 1. Valid next=connect -> bound in HMAC cookie, never sent to Google, redirects to /#connect.
  const start = await call("/auth/google/start?next=connect");
  assert.equal(start.status, 303);
  const authUrl = new URL(start.headers.get("location"));
  assert.equal(authUrl.searchParams.get("next"), null, "next must not be leaked to Google");
  assert.equal(authUrl.searchParams.get("redirect_uri"), "https://app.example.test/auth/google/callback");
  const oauthCookie = start.headers.getSetCookie().find((c) => c.startsWith("immigrant_google_oauth=")).split(";")[0];

  nextIdToken = signIdToken({ nonce: authUrl.searchParams.get("nonce") });
  const ok = await call(`/auth/google/callback?code=ok&state=${encodeURIComponent(authUrl.searchParams.get("state"))}`, { cookie: oauthCookie });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/#connect");
  assert.ok(ok.headers.getSetCookie().some((c) => c.startsWith("immigrant_session=")));

  // 2. Ineligible failure AFTER verified state+cookie preserves next=connect for retry.
  const start2 = await call("/auth/google/start?next=connect");
  const authUrl2 = new URL(start2.headers.get("location"));
  const oauthCookie2 = start2.headers.getSetCookie().find((c) => c.startsWith("immigrant_google_oauth=")).split(";")[0];
  nextIdToken = signIdToken({ nonce: authUrl2.searchParams.get("nonce"), email: "ineligible@example.test" });
  const denied = await call(`/auth/google/callback?code=ok&state=${encodeURIComponent(authUrl2.searchParams.get("state"))}`, { cookie: oauthCookie2 });
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.get("location"), "/auth/login?error=google&next=connect");

  // 3. State mismatch does NOT carry next (untrusted callback).
  const mismatch = await call(`/auth/google/callback?code=ok&state=wrong-state`, { cookie: oauthCookie2 });
  assert.equal(mismatch.status, 303);
  assert.equal(mismatch.headers.get("location"), "/auth/login?error=google");

  // 4. Even a validly-signed cookie with an arbitrary next value is rejected as invalid_cookie.
  const forgedPayload = Buffer.from(JSON.stringify({
    state: "a".repeat(40),
    code_verifier: "b".repeat(50),
    nonce: "c".repeat(32),
    exp: Math.floor(Date.now() / 1000) + 300,
    next: "https://evil.example",
  })).toString("base64url");
  const forgedSig = createHmac("sha256", SECRET).update(`google-oauth:v1:${forgedPayload}`).digest("base64url");
  const forged = await call(`/auth/google/callback?code=ok&state=${"a".repeat(40)}`, {
    cookie: `immigrant_google_oauth=${forgedPayload}.${forgedSig}`,
  });
  assert.equal(forged.status, 303);
  assert.equal(forged.headers.get("location"), "/auth/login?error=google");

  // 5. Invalid, double-encoded, and duplicate next query params on /auth/google/start fail closed to "/".
  for (const path of [
    `/auth/google/start?next=${encodeURIComponent("https://evil.example")}`,
    `/auth/google/start?next=${encodeURIComponent("//evil.example")}`,
    "/auth/google/start?next=%2563onnect",
    "/auth/google/start?next=%2F%2Fevil.example",
    "/auth/google/start?next=connect&next=connect",
    "/auth/google/start?next=https%3A%2F%2Fevil.example&next=connect",
  ]) {
    const s = await call(path);
    const u = new URL(s.headers.get("location"));
    const c = s.headers.getSetCookie().find((x) => x.startsWith("immigrant_google_oauth=")).split(";")[0];
    nextIdToken = signIdToken({ nonce: u.searchParams.get("nonce") });
    const done = await call(`/auth/google/callback?code=ok&state=${encodeURIComponent(u.searchParams.get("state"))}`, { cookie: c });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), "/", `${path} must redirect strictly to /`);
  }

  // 6. Raw single-encoded ?next=%63onnect decodes via standard URLSearchParams to canonical literal "connect" -> /#connect.
  {
    const s = await call("/auth/google/start?next=%63onnect");
    const u = new URL(s.headers.get("location"));
    assert.equal(u.searchParams.get("next"), null);
    const c = s.headers.getSetCookie().find((x) => x.startsWith("immigrant_google_oauth=")).split(";")[0];
    nextIdToken = signIdToken({ nonce: u.searchParams.get("nonce") });
    const done = await call(`/auth/google/callback?code=ok&state=${encodeURIComponent(u.searchParams.get("state"))}`, { cookie: c });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), "/#connect");
  }
});

test("D5a: Access flow carries strict next=connect safely; dispatch mode remains unchanged", async (t) => {
  const access = accessFixture(t);
  const DB = await migratedDb();
  const env = {
    ...access.env,
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path, headers = {}, e = env) => worker.fetch(new Request(`https://app.example.test${path}`, { headers }), e, ctx);

  // /auth/login forwards strict next=connect to /auth/access?next=connect, drops invalid values.
  const loginConnect = await call("/auth/login?next=connect");
  assert.equal(loginConnect.status, 303);
  assert.equal(loginConnect.headers.get("location"), "/auth/access?next=connect");
  for (const bad of INVALID_NEXT_VALUES) {
    const r = await call(`/auth/login?next=${encodeURIComponent(bad)}`);
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), "/auth/access");
  }

  // Unauthenticated /auth/access?next=connect still fails closed with 401.
  assert.equal((await call("/auth/access?next=connect")).status, 401);

  // Authenticated /auth/access?next=connect redirects to /#connect; invalid next redirects to "/".
  const okConnect = await call("/auth/access?next=connect", { "Cf-Access-Jwt-Assertion": access.jwt({ email: "owner@example.test" }) });
  assert.equal(okConnect.status, 303);
  assert.equal(okConnect.headers.get("location"), "/#connect");
  assert.ok(okConnect.headers.getSetCookie().some((c) => c.startsWith("immigrant_session=")));

  for (const path of [
    `/auth/access?next=${encodeURIComponent("https://evil.example")}`,
    `/auth/access?next=${encodeURIComponent("//evil.example")}`,
    `/auth/access?next=${encodeURIComponent("/#connect")}`,
    "/auth/access?next=%2563onnect",
    "/auth/access?next=%2F%2Fevil.example",
    "/auth/access?next=connect&next=connect",
    "/auth/access?next=https%3A%2F%2Fevil.example&next=connect",
  ]) {
    const r = await call(path, { "Cf-Access-Jwt-Assertion": access.jwt({ email: "owner@example.test" }) });
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), "/", `${path} must redirect to /`);
  }

  // Duplicate next on /auth/login fails closed to /auth/access without query; raw %63onnect normalizes to canonical connect.
  for (const dup of ["/auth/login?next=connect&next=connect", "/auth/login?next=https%3A%2F%2Fevil.example&next=connect", "/auth/login?next=%2563onnect"]) {
    const r = await call(dup);
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), "/auth/access", `${dup} must fail closed`);
  }
  const rawLoginConnect = await call("/auth/login?next=%63onnect");
  assert.equal(rawLoginConnect.status, 303);
  assert.equal(rawLoginConnect.headers.get("location"), "/auth/access?next=connect");
  const rawAccessConnect = await call("/auth/access?next=%63onnect", { "Cf-Access-Jwt-Assertion": access.jwt({ email: "owner@example.test" }) });
  assert.equal(rawAccessConnect.status, 303);
  assert.equal(rawAccessConnect.headers.get("location"), "/#connect");

  // Dispatch mode keeps /signin-with-chatgpt?return_to=%2F unchanged.
  const dispatchResp = await call("/auth/login?next=connect", {}, { ...env, AUTH_MODE: "dispatch" });
  assert.equal(dispatchResp.status, 303);
  assert.equal(dispatchResp.headers.get("location"), "/signin-with-chatgpt?return_to=%2F");
});

test("D5a: next=settings flows through branded email-code, Google and Access sign-in to /#/settings", async (t) => {
  const sent = [];
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "i8-settings-kid";
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
  let nextIdToken = null;
  let tokenCalls = 0;
  const signIdToken = (claims) => {
    const now = Math.floor(Date.now() / 1000);
    const enc = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const unsigned = `${enc({ alg: "RS256", kid, typ: "JWT" })}.${enc({
      iss: "https://accounts.google.com", aud: "cid", sub: "sub-s", iat: now - 10, exp: now + 3600,
      email: "settings-user@example.test", email_verified: true, ...claims,
    })}`;
    return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
  };
  const previousFetch = fetchDelegate;
  fetchDelegate = async (input, options) => {
    const url = String(input);
    if (url === "https://api.resend.com/emails") {
      const body = JSON.parse(options.body);
      sent.push(/\b(\d{6})\b/.exec(body.text)[1]);
      return Response.json({ id: randomUUID() }, { status: 200 });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      tokenCalls += 1;
      return Response.json({ id_token: nextIdToken, token_type: "Bearer", expires_in: 3600 });
    }
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [jwk] }, { headers: { "cache-control": "no-store" } });
    return previousFetch(input, options);
  };
  t.after(() => { fetchDelegate = previousFetch; resetGoogleJwksCache(); });

  const DB = await migratedDb();
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    BRANDED_LOGIN_ENABLED: "true",
    BRANDED_LOGIN_ALLOWLIST: "settings-user@example.test",
    GOOGLE_LOGIN_ENABLED: "true",
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csecret",
    RESEND_API_KEY: "re_test_key",
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path, init = {}, e = env) => worker.fetch(new Request(`https://app.example.test${path}`, init), e, ctx);
  const postForm = (path, fields, ip) => call(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://app.example.test", "cf-connecting-ip": ip },
    body: new URLSearchParams(fields).toString(),
  });

  // Branded login page carries next=settings in hidden input, verify link and Google href.
  const page = await (await call("/auth/login?next=settings")).text();
  assert.match(page, /<input type="hidden" name="next" value="settings">/);
  assert.match(page, /href="\/auth\/login\?step=verify&next=settings"/);
  assert.match(page, /href="\/auth\/google\/start\?next=settings"/);
  assert.doesNotMatch(page, /value="connect"|next=connect/);

  // Email code round trip redirects to /#/settings.
  const step2 = await postForm("/auth/login/code", { email: "settings-user@example.test", next: "settings" }, "198.51.100.40");
  assert.equal(step2.status, 200);
  assert.equal(((await step2.text()).match(/<input type="hidden" name="next" value="settings">/g) ?? []).length, 2);
  const verified = await postForm("/auth/login/verify", { email: "settings-user@example.test", code: sent.at(-1), next: "settings" }, "198.51.100.40");
  assert.equal(verified.status, 303);
  assert.equal(verified.headers.get("location"), "/#/settings");

  // Non-allowlist variants are dropped on the login page.
  for (const bad of ["/#/settings", "#/settings", "SETTINGS", "settings/connect", "%73ettings"]) {
    const html = await (await call(`/auth/login?next=${encodeURIComponent(bad)}`)).text();
    assert.doesNotMatch(html, /name="next"/, `must ignore next=${JSON.stringify(bad)}`);
  }

  // Google: next=settings is bound in the HMAC cookie, not sent to Google, and returns to /#/settings.
  const start = await call("/auth/google/start?next=settings");
  assert.equal(start.status, 303);
  const authUrl = new URL(start.headers.get("location"));
  assert.equal(authUrl.searchParams.get("next"), null);
  const oauthCookie = start.headers.getSetCookie().find((c) => c.startsWith("immigrant_google_oauth=")).split(";")[0];
  nextIdToken = signIdToken({ nonce: authUrl.searchParams.get("nonce") });
  const done = await call(`/auth/google/callback?code=ok&state=${encodeURIComponent(authUrl.searchParams.get("state"))}`, { headers: { cookie: oauthCookie } });
  assert.equal(done.status, 303);
  assert.equal(done.headers.get("location"), "/#/settings");

  // A validly signed, otherwise valid cookie: the mocked token endpoint returns
  // an ID token whose nonce matches this fixture, so the only thing that can
  // stop sign-in is the cookie's next value.
  const forgedState = "a".repeat(40);
  const forgedNonce = "c".repeat(32);
  const forgeCookie = (next) => {
    const payload = Buffer.from(JSON.stringify({
      state: forgedState, code_verifier: "b".repeat(50), nonce: forgedNonce,
      exp: Math.floor(Date.now() / 1000) + 300, next,
    })).toString("base64url");
    const sig = createHmac("sha256", SECRET).update(`google-oauth:v1:${payload}`).digest("base64url");
    return `immigrant_google_oauth=${payload}.${sig}`;
  };
  nextIdToken = signIdToken({ nonce: forgedNonce });

  // Invalid fragment-like next: rejected before any token exchange.
  const tokenCallsBeforeInvalid = tokenCalls;
  const forged = await call(`/auth/google/callback?code=ok&state=${forgedState}`, { headers: { cookie: forgeCookie("/#/settings") } });
  assert.equal(forged.status, 303);
  assert.equal(forged.headers.get("location"), "/auth/login?error=google");
  assert.equal(tokenCalls, tokenCallsBeforeInvalid, "an invalid next in the OAuth cookie must stop the callback before the token exchange");

  // Positive control: the same fixture with next=settings completes sign-in.
  const tokenCallsBeforeValid = tokenCalls;
  const control = await call(`/auth/google/callback?code=ok&state=${forgedState}`, { headers: { cookie: forgeCookie("settings") } });
  assert.equal(control.status, 303);
  assert.equal(control.headers.get("location"), "/#/settings");
  assert.equal(tokenCalls, tokenCallsBeforeValid + 1, "the valid control fixture reaches the token exchange");
});

test("D5a: Access flow carries strict next=settings to /#/settings", async (t) => {
  const access = accessFixture(t);
  const DB = await migratedDb();
  const env = {
    ...access.env,
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path, headers = {}) => worker.fetch(new Request(`https://app.example.test${path}`, { headers }), env, ctx);
  const login = await call("/auth/login?next=settings");
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("location"), "/auth/access?next=settings");
  const dup = await call("/auth/login?next=settings&next=settings");
  assert.equal(dup.headers.get("location"), "/auth/access");
  const ok = await call("/auth/access?next=settings", { "Cf-Access-Jwt-Assertion": access.jwt({ email: "owner@example.test" }) });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/#/settings");
  const bad = await call(`/auth/access?next=${encodeURIComponent("/#/settings")}`, { "Cf-Access-Jwt-Assertion": access.jwt({ email: "owner@example.test" }) });
  assert.equal(bad.headers.get("location"), "/");
});

test("D5b: branded GET/HEAD /auth/login redirects a valid session to the strict next destination; invalid sessions get the unchanged login page", async () => {
  const DB = await migratedDb();
  const env = {
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    BRANDED_LOGIN_ENABLED: "true",
    BRANDED_LOGIN_ALLOWLIST: "signed-in@example.test",
    GOOGLE_LOGIN_ENABLED: "true",
    GOOGLE_CLIENT_ID: "cid",
    GOOGLE_CLIENT_SECRET: "csecret",
    RESEND_API_KEY: "re_test_key",
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const call = (path, init = {}) => worker.fetch(new Request(`https://app.example.test${path}`, init), env, ctx);
  const mintSession = async (owner, expiresAt = new Date(Date.now() + 3600_000)) => {
    const sid = randomUUID();
    const sig = createHmac("sha256", SECRET).update(sid).digest("base64url");
    await DB.prepare("INSERT INTO sessions (id, owner, expires_at) VALUES (?, ?, ?)")
      .bind(sid, owner, expiresAt.toISOString()).run();
    return `immigrant_session=${sid}.${sig}`;
  };

  const valid = await mintSession("signed-in@example.test");
  const cases = [
    ["/auth/login", "/"],
    ["/auth/login?next=connect", "/#connect"],
    ["/auth/login?next=settings", "/#/settings"],
    ["/auth/login?step=verify&next=settings", "/#/settings"],
    [`/auth/login?next=${encodeURIComponent("https://evil.example")}`, "/"],
    [`/auth/login?next=${encodeURIComponent("/#/settings")}`, "/"],
    ["/auth/login?next=%63onnect", "/#connect"], // single URL decoding, same as the existing GET contract
    ["/auth/login?next=%2563onnect", "/"],
    ["/auth/login?next=connect&next=connect", "/"],
    ["/auth/login?next=settings&next=connect", "/"],
  ];
  for (const method of ["GET", "HEAD"]) {
    for (const [path, location] of cases) {
      const resp = await call(path, { method, headers: { cookie: valid } });
      assert.equal(resp.status, 303, `${method} ${path} with a valid session redirects`);
      assert.equal(resp.headers.get("location"), location, `${method} ${path} -> ${location}`);
      assert.equal(resp.headers.get("cache-control"), "private, no-store");
      assert.equal(resp.headers.get("set-cookie"), null, "redirect must not issue or clear cookies");
      assert.equal(await resp.text(), "");
    }
  }

  // POST to the page path stays 405 even with a valid session; code/verify POST handlers are unchanged.
  const postPage = await call("/auth/login?next=connect", { method: "POST", headers: { cookie: valid } });
  assert.equal(postPage.status, 405);
  assert.equal(postPage.headers.get("allow"), "GET, HEAD");
  const postCode = await call("/auth/login/code", {
    method: "POST",
    headers: { cookie: valid, "content-type": "application/x-www-form-urlencoded", origin: "https://app.example.test", "cf-connecting-ip": "198.51.100.77" },
    body: "email=not-an-email&next=connect",
  });
  assert.equal(postCode.status, 400, "code POST still validates input instead of redirecting a signed-in user");

  // Revoked (deleted), expired, tampered, unknown-id, wrong-secret and empty sessions all render the login page unchanged.
  const revoked = await mintSession("signed-in@example.test");
  const logout = await call("/auth/logout", { method: "POST", headers: { cookie: revoked, origin: "https://app.example.test" } });
  assert.equal(logout.status, 303);
  const expired = await mintSession("signed-in@example.test", new Date(Date.now() - 1000));
  const unknownSid = randomUUID();
  const unknown = `immigrant_session=${unknownSid}.${createHmac("sha256", SECRET).update(unknownSid).digest("base64url")}`;
  const tampered = `${valid.slice(0, -2)}${valid.endsWith("AA") ? "BB" : "AA"}`;
  const wrongSecretSid = randomUUID();
  await DB.prepare("INSERT INTO sessions (id, owner, expires_at) VALUES (?, ?, ?)")
    .bind(wrongSecretSid, "signed-in@example.test", new Date(Date.now() + 3600_000).toISOString()).run();
  const wrongSecret = `immigrant_session=${wrongSecretSid}.${createHmac("sha256", "another-secret-".repeat(4)).update(wrongSecretSid).digest("base64url")}`;
  const invalidCookies = [null, revoked, expired, unknown, tampered, wrongSecret, "immigrant_session=", "other_cookie=1"];

  for (const path of ["/auth/login", "/auth/login?next=connect", "/auth/login?next=settings", "/auth/login?step=verify&next=connect"]) {
    const baseline = await call(path);
    assert.equal(baseline.status, 200);
    const baselineHtml = await baseline.text();
    const baselineHeaders = [...baseline.headers].filter(([k]) => k !== "date");
    for (const cookie of invalidCookies) {
      const resp = await call(path, cookie ? { headers: { cookie } } : {});
      assert.equal(resp.status, 200, `${path} with ${cookie ?? "no cookie"} renders the login page`);
      assert.match(resp.headers.get("content-type"), /^text\/html/);
      assert.equal(resp.headers.get("cache-control"), "private, no-store");
      assert.deepEqual([...resp.headers].filter(([k]) => k !== "date"), baselineHeaders, "invalid and absent sessions receive the same login headers");
      assert.equal(await resp.text(), baselineHtml, "invalid and absent sessions receive the same login body");
    }
    const head = await call(path, { method: "HEAD", headers: { cookie: expired } });
    assert.equal(head.status, 200, `HEAD ${path} with an expired session renders the login page`);
  }
  const nextPage = await (await call("/auth/login?next=connect", { headers: { cookie: expired } })).text();
  assert.match(nextPage, /<input type="hidden" name="next" value="connect">/);
  const settingsPage = await (await call("/auth/login?next=settings", { headers: { cookie: revoked } })).text();
  assert.match(settingsPage, /<input type="hidden" name="next" value="settings">/);
});

test("D5b: non-branded Access-mode /auth/login keeps redirecting to /auth/access even with a valid app session", async (t) => {
  const access = accessFixture(t);
  const DB = await migratedDb();
  const env = {
    ...access.env,
    AUTH_MODE: "session",
    SESSION_SECRET: SECRET,
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
  };
  const sid = randomUUID();
  await DB.prepare("INSERT INTO sessions (id, owner, expires_at) VALUES (?, ?, ?)")
    .bind(sid, "owner@example.test", new Date(Date.now() + 3600_000).toISOString()).run();
  const cookie = `immigrant_session=${sid}.${createHmac("sha256", SECRET).update(sid).digest("base64url")}`;
  const resp = await worker.fetch(new Request("https://app.example.test/auth/login?next=connect", { headers: { cookie } }), env, ctx);
  assert.equal(resp.status, 303);
  assert.equal(resp.headers.get("location"), "/auth/access?next=connect");
});

// ---------------------------------------------------------------------------
// D5c: AgentConnect same-name token pileup prevention, labels, refresh, time
// ---------------------------------------------------------------------------

test("D5c: makeConnectTokenLabel includes time, stays <=80 chars, and disambiguates same-minute duplicates", () => {
  const t1 = new Date("2026-12-13T16:35:00Z");
  const t2 = new Date("2026-12-13T16:36:00Z");
  const l1 = ui.makeConnectTokenLabel([], t1);
  const l2 = ui.makeConnectTokenLabel([l1], t1);
  const l3 = ui.makeConnectTokenLabel([l1, l2], t1);
  const l4 = ui.makeConnectTokenLabel([l1, l2, l3], t2);

  assert.match(l1, /^One-click connect · .*\d{1,2}:\d{2}/);
  assert.ok(l1.length <= 80);
  assert.equal(l2, `${l1} (2)`);
  assert.equal(l3, `${l1} (3)`);
  assert.notEqual(l4, l1);
  assert.doesNotMatch(l4, /\(2\)$/);
});

test("D5c: AgentConnect avoids accidental duplicate minting, disables Copy again while busy, clears stale session/manual secrets on refresh, and preserves reminders on 403 while clearing on 401", async (t) => {
  const b = setupNativeBrowser(t);
  let seq = 0;
  let serverTokens = [];
  let postBodies = [];
  let nextStatus = 200;
  let holdFetch = null;

  fetchDelegate = async (input, init = {}) => {
    if (holdFetch) await holdFetch;
    const url = new URL(String(input), "https://app.example.test");
    const method = (init.method ?? "GET").toUpperCase();
    if (nextStatus !== 200) {
      return Response.json({ error: `Synthetic ${nextStatus}` }, { status: nextStatus });
    }
    if (method === "GET") {
      return Response.json({ tokens: serverTokens });
    }
    if (method === "POST") {
      const body = JSON.parse(init.body);
      postBodies.push(body);
      seq++;
      const createdAt = new Date(Date.UTC(2026, 11, 13, 16, 30 + seq, 0)).toISOString();
      const expiresAt = new Date(Date.UTC(2027, 2, 13, 16, 30 + seq, 0)).toISOString();
      const agentToken = {
        id: `tok-${seq}`,
        label: body.label,
        scopes: body.scopes,
        createdAt,
        expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      };
      serverTokens = [agentToken, ...serverTokens];
      return Response.json({ token: `ios_${String(seq).padStart(64, "a")}`, agentToken }, { status: 201 });
    }
    if (method === "DELETE") {
      const id = url.searchParams.get("id");
      serverTokens = serverTokens.map((tok) => tok.id === id ? { ...tok, revokedAt: new Date().toISOString() } : tok);
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected ${method}`);
  };

  const view = mount(() => renderComponents(ui.AgentConnect()));
  b.dispose(() => view.dispose());
  view.render();
  await flush();
  let tree = view.render();

  // Initial state: warnings intact, button is "Copy setup message".
  assert.match(text(tree), /treat it like a password/i);
  assert.match(text(tree), /do not share it publicly/i);
  assert.ok(text(tree).includes("Copy to your personal agent"));
  assert.ok(button(tree, "Copy setup message"));
  assert.equal(button(tree, "Create new setup message"), undefined);

  // 1. First click mints one read token with a timestamped label.
  await button(tree, "Copy setup message").props.onClick();
  await flush();
  tree = view.render();
  assert.equal(postBodies.length, 1);
  assert.equal(postBodies[0].scopes, "read");
  assert.match(postBodies[0].label, /^One-click connect · .*\d{1,2}:\d{2}/);
  assert.equal(b.clipboardCopies.length, 1);
  assert.ok(button(tree, "Copy setup message again"));
  assert.ok(button(tree, "Create new setup message"));
  assert.ok(text(tree).includes("Copying again reuses the same token. To create a new token now, select Create new setup message. For different permissions, change your selection, then select Copy setup message."));
  assert.equal(button(tree, "Copy again").props.disabled, false);
  assert.match(text(tree), /treat it like a password/i);

  // 2. Repeated click on primary button copies again WITHOUT minting a duplicate token.
  await button(tree, "Copy setup message again").props.onClick();
  await flush();
  tree = view.render();
  assert.equal(postBodies.length, 1, "repeated click must not mint a duplicate token");
  assert.equal(b.clipboardCopies.length, 2);
  assert.equal(b.clipboardCopies[1], b.clipboardCopies[0]);

  // 3. While "Create new setup message" is in flight (busy), "Copy again" is disabled; once settled, a distinct token is minted without revoking the first.
  let releasePost;
  holdFetch = new Promise((resolve) => { releasePost = resolve; });
  const pendingCreate = button(tree, "Create new setup message").props.onClick();
  tree = view.render();
  assert.equal(button(tree, "Copy again").props.disabled, true, "Copy again must be disabled while connectBusy");
  assert.equal(button(tree, "Create new setup message").props.disabled, true);
  holdFetch = null;
  releasePost();
  await pendingCreate;
  await flush();
  tree = view.render();
  assert.equal(button(tree, "Copy again").props.disabled, false);
  assert.equal(postBodies.length, 2);
  assert.notEqual(postBodies[1].label, postBodies[0].label, "second same-minute token gets a distinct label");
  assert.equal(serverTokens.filter((tok) => !tok.revokedAt).length, 2, "previous token is never revoked automatically");

  // 4. Switching scope to Read + write hides old read prompt and allows minting a write token.
  const writeRadio = find(tree, (n) => n.type === "input" && n.props?.name === "connect-scopes" && n.props?.value === "write");
  writeRadio.props.onChange();
  tree = view.render();
  assert.ok(button(tree, "Copy setup message"), "scope switch restores Copy setup message");
  assert.equal(find(tree, (n) => n.type === "textarea"), undefined, "old read-scope prompt is hidden when write is selected");

  await button(tree, "Copy setup message").props.onClick();
  await flush();
  tree = view.render();
  assert.equal(postBodies.length, 3);
  assert.equal(postBodies[2].scopes, "write");
  assert.equal(serverTokens.filter((tok) => !tok.revokedAt).length, 3);

  // 5. Refresh list picks up new lastUsedAt from server, displays date + time, and sets a status message.
  const usedAt = "2026-12-13T18:45:00.000Z";
  serverTokens = serverTokens.map((tok) => tok.id === "tok-3" ? { ...tok, lastUsedAt: usedAt } : tok);
  await button(tree, "Refresh list").props.onClick();
  await flush();
  tree = view.render();
  const formattedUsed = ui.formatTokenDateTime(usedAt);
  assert.match(formattedUsed, /\d{1,2}:\d{2}/, "lastUsedAt format includes time");
  assert.ok(text(tree).includes(`Last used: ${formattedUsed}`), "refreshed token list displays last-used time");
  assert.match(text(tree), /Token list refreshed\./);

  // 6. Refresh list clears stale connect session prompt when the active token was revoked elsewhere.
  serverTokens = serverTokens.map((tok) => tok.id === "tok-3" ? { ...tok, revokedAt: "2026-12-13T19:00:00.000Z" } : tok);
  await button(tree, "Refresh list").props.onClick();
  await flush();
  tree = view.render();
  assert.equal(find(tree, (n) => n.type === "textarea"), undefined, "Refresh list must clear stale prompt revoked elsewhere");
  assert.ok(button(tree, "Copy setup message"));
  assert.match(text(tree), /Cleared an inactive token from this page\./);

  // 7. Refresh list also clears an expired connect session prompt AND an expired/revoked manual secret.
  await button(tree, "Copy setup message").props.onClick(); // tok-4
  await flush();
  tree = view.render();
  assert.ok(find(tree, (n) => n.type === "textarea"));
  // Create a manual token as well (tok-5).
  const manualInput = find(tree, (n) => n.type === "input" && n.props?.placeholder === "My personal agent");
  manualInput.props.onChange({ target: { value: "Manual CLI" } });
  tree = view.render();
  await find(tree, (n) => n.type === "form" && n.props?.className === "agent-form").props.onSubmit({ preventDefault() {} });
  await flush();
  tree = view.render();
  assert.match(text(tree), /Copy your token now/);

  serverTokens = serverTokens.map((tok) =>
    tok.id === "tok-4" ? { ...tok, expiresAt: "2020-01-01T00:00:00.000Z" }
    : tok.id === "tok-5" ? { ...tok, revokedAt: "2026-12-13T19:05:00.000Z" }
    : tok,
  );
  await button(tree, "Refresh list").props.onClick();
  await flush();
  tree = view.render();
  assert.equal(find(tree, (n) => n.type === "textarea"), undefined, "Refresh list must clear expired connect session prompt");
  assert.doesNotMatch(text(tree), /Copy your token now/, "Refresh list must clear revoked manual secret");
  assert.match(text(tree), /Cleared an inactive token from this page\./);

  // 8. Revoking the active session token directly clears its connect prompt box.
  await button(tree, "Copy setup message").props.onClick(); // tok-6
  await flush();
  tree = view.render();
  const revokeBtn = find(tree, (n) => n.type === "button" && text(n).startsWith("Revoke") && text(n).includes(postBodies.at(-1).label));
  assert.ok(revokeBtn);
  await revokeBtn.props.onClick();
  await flush();
  tree = view.render();
  assert.equal(find(tree, (n) => n.type === "textarea"), undefined, "revoking active token clears prompt textarea");
  assert.ok(button(tree, "Copy setup message"));

  // 9. Non-session 403 (Origin/CSRF) on POST /api/agent-tokens and DELETE /api/agent-tokens preserves native reminders (D3).
  nextStatus = 403;
  await button(tree, "Copy setup message").props.onClick();
  await flush();
  tree = view.render();
  assert.deepEqual(b.nativeCalls, [], "403 on POST /api/agent-tokens must preserve native reminders");

  const activeRevokeBtn = find(tree, (n) => n.type === "button" && text(n).startsWith("Revoke"));
  assert.ok(activeRevokeBtn);
  await activeRevokeBtn.props.onClick();
  await flush();
  tree = view.render();
  assert.deepEqual(b.nativeCalls, [], "403 on DELETE /api/agent-tokens must preserve native reminders");

  // 10. Refreshing after 503/403 preserves native reminders; 401 clears native reminders (D3).
  for (const status of [503, 403]) {
    nextStatus = status;
    await button(tree, "Refresh list").props.onClick();
    await flush();
    assert.deepEqual(b.nativeCalls, [], `${status} on token refresh must not clear native reminders`);
  }

  nextStatus = 401;
  await button(tree, "Refresh list").props.onClick();
  await flush();
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "401 on token refresh clears native reminders");
});

test("No-profile cold #connect loads Settings and scrolls to #connect once ready without mutating history", async (t) => {
  const b = setupNativeBrowser(t, "#connect");
  fetchDelegate = async (path) => {
    const url = new URL(path, "https://app.example.test");
    const section = url.pathname.split("/").at(-1);
    if (section === "profile") return Response.json({ profile: null, profiles: [] });
    if (section === "plan") return Response.json({ plan: null });
    if (section === "documents") return Response.json({ documents: [] });
    return Response.json({ cases: [] });
  };

  const home = mount(() => ui.default());
  b.dispose(() => home.dispose());
  let tree = home.render();
  b.frame();
  assert.ok(component(tree, "LoadingScreen"), "starts on LoadingScreen");
  assert.equal(b.anchors.length, 0, "must not scroll before SettingsPage mounts");

  b.timers();
  await flush();
  tree = home.render();
  assert.ok(component(tree, "SettingsPage"), "no-profile cold #connect renders SettingsPage");
  b.frame();
  assert.equal(b.anchors.length, 1, "scrolls once to #connect when no-profile SettingsPage mounts");
  assert.equal(b.anchors[0].id, "connect");
  assert.equal(b.replaces(), 0, "must not rewrite history on no-profile onboarding");
  assert.equal(b.entries.length, 1);

  // Navigating back to setup and back to Settings does not replay cold #connect scroll.
  button(tree, "Back to setup").props.onClick();
  tree = home.render();
  b.frame();
  assert.ok(component(tree, "Onboarding"));
  component(tree, "Onboarding").props.onSettings();
  tree = home.render();
  b.frame();
  assert.equal(b.anchors.length, 1, "ordinary Settings click after Back to setup does not replay cold #connect scroll");
});
