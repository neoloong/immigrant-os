import assert from "node:assert/strict";
import test from "node:test";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { importTs } from "./helpers/ts-module.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";

const realFetch = globalThis.fetch;
let fetchDelegate = realFetch;
globalThis.fetch = (input, options) => fetchDelegate(input, options);
const { default: worker } = await import("../dist/server/index.js");

const root = resolve(import.meta.dirname, "..");
const auth = await importTs("lib/auth.ts");
const { REMINDER_ID_START } = await importTs("lib/date-notifications.ts");
const { privacyPage } = await importTs("lib/public-pages.ts");

const SECRET_A = "account-signal-test-secret-alpha-".repeat(2);
const SECRET_B = "account-signal-test-secret-bravo-".repeat(2);
const ctx = { waitUntil() {}, passThroughOnException() {} };

function expectedSignal(secret, owner) {
  return createHmac("sha256", secret)
    .update(`account-signal:v1:${owner.trim().toLowerCase()}`)
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

function setAuthConfig(t, next) {
  const prev = globalThis.__IMMIGRANT_AUTH_CONFIG__;
  globalThis.__IMMIGRANT_AUTH_CONFIG__ = next;
  t.after(() => {
    if (prev === undefined) delete globalThis.__IMMIGRANT_AUTH_CONFIG__;
    else globalThis.__IMMIGRANT_AUTH_CONFIG__ = prev;
  });
}

async function migratedDb(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  const files = (await readdir(join(root, "drizzle"))).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) DB.exec(await readFile(join(root, "drizzle", file), "utf8"));
  return DB;
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const calls = [];
  return {
    calls,
    map,
    storage: {
      getItem(key) { calls.push(["get", key]); return map.has(key) ? map.get(key) : null; },
      setItem(key, value) { calls.push(["set", key, String(value)]); map.set(key, String(value)); },
      removeItem(key) { calls.push(["remove", key]); map.delete(key); },
    },
  };
}

function setupNativeEnv(t, { storage = createMemoryStorage().storage, onCancel, onDelivered, onSchedule } = {}) {
  const prevWindow = globalThis.window;
  let pending = [{ id: 123 }, { id: REMINDER_ID_START }];
  const nativeCalls = [];
  const plugin = {
    async checkPermissions() { nativeCalls.push("check"); return { display: "granted" }; },
    async requestPermissions() { nativeCalls.push("request"); return { display: "granted" }; },
    async getPending() { return { notifications: pending }; },
    async cancel({ notifications }) {
      nativeCalls.push("cancel");
      if (onCancel) await onCancel();
      const ids = notifications.map((n) => n.id);
      pending = pending.filter((n) => !ids.includes(n.id));
    },
    async removeDeliveredNotificationsById({ ids }) {
      nativeCalls.push("delivered");
      if (onDelivered) await onDelivered();
      assert.equal(ids.length, 60);
      assert.ok(!ids.includes(123));
    },
    async schedule({ notifications }) {
      nativeCalls.push("schedule");
      if (onSchedule) await onSchedule();
      pending.push(...notifications);
    },
  };
  const win = {
    Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { LocalNotifications: plugin } },
  };
  if (storage !== undefined) win.localStorage = storage;
  globalThis.window = win;
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });
  return {
    win,
    plugin,
    nativeCalls,
    pending: () => pending,
    resetReminders() { pending = [{ id: 123 }, { id: REMINDER_ID_START }]; nativeCalls.length = 0; },
  };
}

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

// Compile the real Home component with a lightweight hook harness (same pattern
// as tests/i8-closeout.test.mjs) so SF2 exercises the actual loadWorkspace,
// applyWorkspace, refresh, selectProfile, and 404-fallback paths.
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const tempDir = await mkdtemp(join(cache, "account-signal-"));
let ui;
try {
  const pageSource = await readFile(join(root, "app/page.tsx"), "utf8");
  await build({
    stdin: {
      contents: `
        ${pageSource}
        export { syncAccountReminders, clearAccountSignal, ACCOUNT_SIGNAL_STORAGE_KEY } from "../lib/account-reminder-sync";
        export { replaceDateReminders, pendingDateReminders } from "../lib/native-notifications";
      `,
      loader: "tsx",
      resolveDir: join(root, "app"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    packages: "external",
    outfile: join(tempDir, "page.mjs"),
    plugins: [{
      name: "account-signal-hooks",
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: "hooks", namespace: "hooks" }));
        builder.onLoad({ filter: /.*/, namespace: "hooks" }, () => ({
          contents: `
            export const useState = (...args) => globalThis.__asHooks.useState(...args);
            export const useEffect = (...args) => globalThis.__asHooks.useEffect(...args);
            export const useRef = (...args) => globalThis.__asHooks.useRef(...args);
            export const useId = () => globalThis.__asHooks.useId();
            export const useMemo = (fn) => fn();
          `,
        }));
      },
    }],
  });
  ui = await import(pathToFileURL(join(tempDir, "page.mjs")).href);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
const sync = { clearAccountSignal: ui.clearAccountSignal, syncAccountReminders: ui.syncAccountReminders, ACCOUNT_SIGNAL_STORAGE_KEY: ui.ACCOUNT_SIGNAL_STORAGE_KEY };
const native = { replaceDateReminders: ui.replaceDateReminders, pendingDateReminders: ui.pendingDateReminders };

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
    useId() { return hooks.useState(() => `as-${cursor}`)[0]; },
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
        globalThis.__asHooks = hooks;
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
const find = (tree, predicate) => nodes(tree).find(predicate);
const component = (tree, name) => find(tree, (node) => node.type?.name === name);

function setupHomeBrowser(t, memStorage = createMemoryStorage()) {
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    fetch: fetchDelegate,
  };
  const cleanups = [];
  t.after(() => {
    cleanups.forEach((fn) => fn());
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    globalThis.requestAnimationFrame = saved.requestAnimationFrame;
    globalThis.cancelAnimationFrame = saved.cancelAnimationFrame;
    fetchDelegate = saved.fetch;
  });

  let pending = [{ id: 123 }, { id: REMINDER_ID_START }];
  const nativeCalls = [];
  const plugin = {
    async checkPermissions() { nativeCalls.push("check"); return { display: "granted" }; },
    async requestPermissions() { nativeCalls.push("request"); return { display: "granted" }; },
    async getPending() { return { notifications: pending }; },
    async cancel({ notifications }) {
      nativeCalls.push("cancel");
      const ids = notifications.map((n) => n.id);
      pending = pending.filter((n) => !ids.includes(n.id));
    },
    async removeDeliveredNotificationsById() { nativeCalls.push("delivered"); },
    async schedule({ notifications }) { nativeCalls.push("schedule"); pending.push(...notifications); },
  };

  const entries = [new URL("https://app.example.test/")];
  let index = 0;
  let timer = 0;
  let frameId = 0;
  const timers = new Map();
  const frames = new Map();
  const events = new Map();
  const win = {
    get location() { return entries[index]; },
    history: {
      state: null,
      scrollRestoration: "auto",
      replaceState(_, __, next) { entries[index] = new URL(next, entries[index]); },
      pushState(_, __, next) { entries.splice(index + 1); entries.push(new URL(next, entries[index])); index++; },
    },
    scrollY: 0,
    matchMedia: () => ({ matches: true }),
    scrollTo() {},
    addEventListener(type, fn) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(fn); },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
    setTimeout(fn) { const id = ++timer; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    localStorage: memStorage.storage,
    Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { LocalNotifications: plugin } },
  };
  globalThis.window = win;
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    documentElement: { classList: { remove() {} } },
    getElementById() { return null; },
  };
  globalThis.requestAnimationFrame = (fn) => { const id = ++frameId; frames.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (id) => { frames.delete(id); };

  return {
    memStorage,
    nativeCalls,
    pending: () => pending,
    resetReminders() { pending = [{ id: 123 }, { id: REMINDER_ID_START }]; nativeCalls.length = 0; },
    dispose(fn) { cleanups.push(fn); },
    timers() { const work = [...timers.values()]; timers.clear(); work.forEach((fn) => fn()); },
  };
}

// ---------------------------------------------------------------------------
// 1. Derivation (accountSignalForOwner): determinism, SF1, domain separation,
//    truncation length, null without secret, SF4 secret rotation
// ---------------------------------------------------------------------------

test("accountSignalForOwner: deterministic, 22-char base64url, distinct per owner, domain-separated, SF1 normalized", async (t) => {
  setAuthConfig(t, { authMode: "session", sessionSecret: SECRET_A, brandedLoginEnabled: false, googleLoginEnabled: false });

  const alice = await auth.accountSignalForOwner("alice@example.test");
  const bob = await auth.accountSignalForOwner("bob@example.test");

  assert.equal(alice, expectedSignal(SECRET_A, "alice@example.test"));
  assert.equal(bob, expectedSignal(SECRET_A, "bob@example.test"));
  assert.equal(alice.length, 22);
  assert.match(alice, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(alice, bob);
  assert.doesNotMatch(alice, /alice|example/i);

  // Determinism on repeated calls.
  assert.equal(await auth.accountSignalForOwner("alice@example.test"), alice);

  // SF1: defensive normalization at derivation regardless of caller casing/whitespace.
  for (const variant of ["ALICE@EXAMPLE.TEST", "  Alice@Example.Test \t\n", "aLiCe@eXaMpLe.tEsT"]) {
    assert.equal(await auth.accountSignalForOwner(variant), alice, `variant ${JSON.stringify(variant)} must normalize`);
  }
  assert.equal(await auth.accountSignalForOwner(""), null);
  assert.equal(await auth.accountSignalForOwner("   "), null);

  // Domain separation from unprefixed and sibling HMAC namespaces.
  for (const rawInput of [
    "alice@example.test",
    "login-code:v1:alice@example.test",
    "deletion-session:v1:alice@example.test",
    "account-deletion:v1:alice@example.test",
    "google-oauth:v1:alice@example.test",
  ]) {
    const otherDigest = createHmac("sha256", SECRET_A).update(rawInput).digest().subarray(0, 16).toString("base64url");
    assert.notEqual(alice, otherDigest, `must differ from namespace input ${rawInput}`);
  }
});

test("accountSignalForOwner: returns null when SESSION_SECRET is absent or under 32 chars", async (t) => {
  for (const sessionSecret of ["", "short-secret-under-32-chars"]) {
    setAuthConfig(t, { authMode: "dispatch", sessionSecret, brandedLoginEnabled: false, googleLoginEnabled: false });
    assert.equal(await auth.accountSignalForOwner("alice@example.test"), null);
  }
});

test("SF4: secret rotation changes accountSignal for the same owner", async (t) => {
  setAuthConfig(t, { authMode: "session", sessionSecret: SECRET_A, brandedLoginEnabled: false, googleLoginEnabled: false });
  const before = await auth.accountSignalForOwner("alice@example.test");

  setAuthConfig(t, { authMode: "session", sessionSecret: SECRET_B, brandedLoginEnabled: false, googleLoginEnabled: false });
  const after = await auth.accountSignalForOwner("alice@example.test");

  assert.ok(before && after);
  assert.notEqual(before, after, "rotating SESSION_SECRET must produce a different signal");
  assert.equal(after, expectedSignal(SECRET_B, "alice@example.test"));
});

// ---------------------------------------------------------------------------
// 2. Server route integration: GET /api/profile returns accountSignal only
//    when authenticated + secret configured; null in dispatch mode without secret
// ---------------------------------------------------------------------------

test("GET /api/profile returns accountSignal in session mode, normalizes legacy row casing (SF1), rotates with secret (SF4), and returns null without secret", async (t) => {
  const DB = await migratedDb(t);
  const sign = (id, secret) => `${id}.${createHmac("sha256", secret).update(id).digest("base64url")}`;
  const insertSession = (id, owner) =>
    DB.prepare("INSERT INTO sessions (id, owner, expires_at) VALUES (?, ?, ?)").bind(id, owner, new Date(Date.now() + 3600_000).toISOString()).run();

  const call = (env, path, headers = {}, method = "GET", body) =>
    worker.fetch(
      new Request(`https://app.example.test${path}`, {
        method,
        headers: body ? { "content-type": "application/json", ...headers } : headers,
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
      ctx,
    );

  const sessionEnv = (secret) => ({
    DB,
    BUCKET: {},
    ASSETS: { fetch: () => new Response("Not found", { status: 404 }) },
    AUTH_MODE: "session",
    SESSION_SECRET: secret,
    BRANDED_LOGIN_ENABLED: "true",
  });

  // Unauthenticated 401 must never include accountSignal.
  const unauth = await call(sessionEnv(SECRET_A), "/api/profile");
  assert.equal(unauth.status, 401);
  assert.equal((await unauth.json()).accountSignal, undefined);

  // Authenticated session A (even with no profile yet) gets expected accountSignal and no-store header.
  const idA = randomUUID();
  await insertSession(idA, "alice@example.test");
  const cookieA = { cookie: `immigrant_session=${sign(idA, SECRET_A)}` };

  const resA = await call(sessionEnv(SECRET_A), "/api/profile", cookieA);
  assert.equal(resA.status, 200);
  assert.equal(resA.headers.get("cache-control"), "private, no-store");
  const bodyA = await resA.json();
  assert.equal(bodyA.profile, null);
  assert.equal(bodyA.accountSignal, expectedSignal(SECRET_A, "alice@example.test"));

  // Create primary + spouse profiles under A; member switch returns the same accountSignal.
  const savedPrimary = await (await call(sessionEnv(SECRET_A), "/api/profile", cookieA, "PUT", { displayName: "Alice", lifecycleStage: "F1" })).json();
  const savedSpouse = await (await call(sessionEnv(SECRET_A), "/api/profile", cookieA, "POST", { displayName: "Alex", lifecycleStage: "H1B" })).json();
  const resSpouse = await (await call(sessionEnv(SECRET_A), `/api/profile?profileId=${savedSpouse.profile.id}`, cookieA)).json();
  assert.equal(resSpouse.profile.id, savedSpouse.profile.id);
  assert.equal(resSpouse.accountSignal, bodyA.accountSignal);
  assert.equal(savedPrimary.profile.isPrimary, true);

  // Missing profile returns 404 without accountSignal.
  const resMissing = await call(sessionEnv(SECRET_A), "/api/profile?profileId=does-not-exist", cookieA);
  assert.equal(resMissing.status, 404);
  assert.equal((await resMissing.json()).accountSignal, undefined);

  // Account B gets a distinct accountSignal.
  const idB = randomUUID();
  await insertSession(idB, "bob@example.test");
  const cookieB = { cookie: `immigrant_session=${sign(idB, SECRET_A)}` };
  const bodyB = await (await call(sessionEnv(SECRET_A), "/api/profile", cookieB)).json();
  assert.equal(bodyB.accountSignal, expectedSignal(SECRET_A, "bob@example.test"));
  assert.notEqual(bodyB.accountSignal, bodyA.accountSignal);

  // SF1: non-normalized owner in a session row still yields normalized accountSignal.
  const idMixed = randomUUID();
  await insertSession(idMixed, "  Alice@Example.TEST  ");
  const bodyMixed = await (await call(sessionEnv(SECRET_A), "/api/profile", { cookie: `immigrant_session=${sign(idMixed, SECRET_A)}` })).json();
  assert.equal(bodyMixed.accountSignal, bodyA.accountSignal);

  // SF4: rotating SESSION_SECRET yields a different accountSignal for the same owner.
  const idRotated = randomUUID();
  await insertSession(idRotated, "alice@example.test");
  const bodyRotated = await (await call(sessionEnv(SECRET_B), "/api/profile", { cookie: `immigrant_session=${sign(idRotated, SECRET_B)}` })).json();
  assert.equal(bodyRotated.accountSignal, expectedSignal(SECRET_B, "alice@example.test"));
  assert.notEqual(bodyRotated.accountSignal, bodyA.accountSignal);

  // Dispatch mode without SESSION_SECRET returns accountSignal: null.
  const dispatchEnv = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("Not found", { status: 404 }) }, AUTH_MODE: "dispatch" };
  const bodyDispatch = await (await call(dispatchEnv, "/api/profile", { "oai-authenticated-user-email": "alice@example.test" })).json();
  assert.equal(bodyDispatch.accountSignal, null);
});

// ---------------------------------------------------------------------------
// 3. Client helper (syncAccountReminders): state machine, SF3 fail-open
//    storage, SF4 rotation clear, N2 no auto-schedule, serial() ordering
// ---------------------------------------------------------------------------

test("syncAccountReminders: null no-op, absent->store, equal->no-op, differ->clear+store (no auto-schedule), rotation->clear+store", async (t) => {
  const mem = createMemoryStorage();
  const dev = setupNativeEnv(t, { storage: mem.storage });
  const sigA = expectedSignal(SECRET_A, "alice@example.test");
  const sigB = expectedSignal(SECRET_A, "bob@example.test");
  const sigARotated = expectedSignal(SECRET_B, "alice@example.test");

  // Null / undefined / empty -> pure no-op, never writes or clears.
  for (const empty of [null, undefined, ""]) {
    sync.syncAccountReminders(empty);
  }
  await flush();
  assert.deepEqual(mem.calls, []);
  assert.deepEqual(dev.nativeCalls, []);
  assert.equal(dev.pending().length, 2);

  // First load (absent) -> stores signal, does NOT clear pre-existing reminders.
  sync.syncAccountReminders(sigA);
  await flush();
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA);
  assert.deepEqual(dev.nativeCalls, []);
  assert.equal(dev.pending().length, 2);

  // Same account (equal) -> no-op.
  sync.syncAccountReminders(sigA);
  await flush();
  assert.deepEqual(dev.nativeCalls, []);
  assert.equal(dev.pending().length, 2);

  // Different account -> clears reserved reminders, preserves unrelated id 123,
  // never calls schedule/requestPermissions (N2), updates stored signal.
  sync.syncAccountReminders(sigB);
  await flush();
  assert.deepEqual(dev.nativeCalls, ["cancel", "delivered"]);
  assert.deepEqual(dev.pending(), [{ id: 123 }]);
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigB);

  // Subsequent load as Account B -> no-op.
  dev.resetReminders();
  sync.syncAccountReminders(sigB);
  await flush();
  assert.deepEqual(dev.nativeCalls, []);
  assert.equal(dev.pending().length, 2);

  // SF4: secret rotation changes signal -> one-time clear, then re-store.
  mem.map.set(sync.ACCOUNT_SIGNAL_STORAGE_KEY, sigA);
  sync.syncAccountReminders(sigARotated);
  await flush();
  assert.deepEqual(dev.nativeCalls, ["cancel", "delivered"]);
  assert.deepEqual(dev.pending(), [{ id: 123 }]);
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigARotated);
});

test("SF3: syncAccountReminders fails open (no clear, no throw) when storage is absent or throws", async (t) => {
  const sigA = expectedSignal(SECRET_A, "alice@example.test");
  const sigB = expectedSignal(SECRET_A, "bob@example.test");

  // 1. window is undefined (SSR/non-browser).
  const prevWindow = globalThis.window;
  t.after(() => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });
  globalThis.window = undefined;
  assert.doesNotThrow(() => sync.syncAccountReminders(sigA));

  // 2. window.localStorage is absent.
  const devAbsent = setupNativeEnv(t, { storage: undefined });
  assert.doesNotThrow(() => sync.syncAccountReminders(sigA));
  await flush();
  assert.deepEqual(devAbsent.nativeCalls, []);
  assert.equal(devAbsent.pending().length, 2);

  // 3. Accessing window.localStorage throws SecurityError.
  const devGetterThrows = setupNativeEnv(t, { storage: undefined });
  Object.defineProperty(devGetterThrows.win, "localStorage", {
    configurable: true,
    get() { throw new Error("SecurityError: storage blocked"); },
  });
  assert.doesNotThrow(() => sync.syncAccountReminders(sigA));
  await flush();
  assert.deepEqual(devGetterThrows.nativeCalls, []);
  assert.equal(devGetterThrows.pending().length, 2);

  // 4. localStorage.getItem throws.
  const devGetThrows = setupNativeEnv(t, {
    storage: {
      getItem() { throw new Error("storage read blocked"); },
      setItem() { assert.fail("setItem must not run when getItem throws"); },
    },
  });
  assert.doesNotThrow(() => sync.syncAccountReminders(sigA));
  await flush();
  assert.deepEqual(devGetThrows.nativeCalls, []);
  assert.equal(devGetThrows.pending().length, 2);

  // 5. localStorage.setItem throws on first load -> no clear, no throw.
  const devSetThrowsFirst = setupNativeEnv(t, {
    storage: {
      getItem() { return null; },
      setItem() { throw new Error("QuotaExceededError"); },
    },
  });
  assert.doesNotThrow(() => sync.syncAccountReminders(sigA));
  await flush();
  assert.deepEqual(devSetThrowsFirst.nativeCalls, []);
  assert.equal(devSetThrowsFirst.pending().length, 2);

  // 6. localStorage.setItem throws on account change -> clears reminders, does not throw.
  const devSetThrowsSwitch = setupNativeEnv(t, {
    storage: {
      getItem() { return sigA; },
      setItem() { throw new Error("QuotaExceededError"); },
    },
  });
  assert.doesNotThrow(() => sync.syncAccountReminders(sigB));
  await flush();
  assert.deepEqual(devSetThrowsSwitch.nativeCalls, ["cancel", "delivered"]);
  assert.deepEqual(devSetThrowsSwitch.pending(), [{ id: 123 }]);
});

test("syncAccountReminders: native clear failure keeps previous signal for retry, causes no unhandledRejection, and queues behind in-flight replaceDateReminders", async (t) => {
  const mem = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: "old-signal" });
  let failCancel = true;
  let failDelivered = false;
  const devFail = setupNativeEnv(t, {
    storage: mem.storage,
    async onCancel() {
      if (failCancel) throw new Error("synthetic cancel failure");
    },
    async onDelivered() {
      if (failDelivered) throw new Error("synthetic delivered failure");
    },
  });
  let unhandled = null;
  const onUnhandled = (reason) => { unhandled = reason; };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.removeListener("unhandledRejection", onUnhandled));

  // 1. Plugin failure during cancel(): no throw, no unhandledRejection, previous signal stays, reminders not cleared.
  assert.doesNotThrow(() => sync.syncAccountReminders("new-signal"));
  await flush();
  assert.equal(unhandled, null);
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), "old-signal", "failed clear must keep previous signal");
  assert.deepEqual(mem.calls, [["get", sync.ACCOUNT_SIGNAL_STORAGE_KEY]], "failed clear must not call setItem");
  assert.deepEqual(devFail.nativeCalls, ["cancel"]);
  assert.equal(devFail.pending().length, 2);

  // 2. Plugin failure during removeDeliveredNotificationsById(): still keeps previous signal so next load retries.
  failCancel = false;
  failDelivered = true;
  mem.calls.length = 0;
  devFail.resetReminders();
  assert.doesNotThrow(() => sync.syncAccountReminders("new-signal"));
  await flush();
  assert.equal(unhandled, null);
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), "old-signal", "partial clear failure must keep previous signal");
  assert.deepEqual(mem.calls, [["get", sync.ACCOUNT_SIGNAL_STORAGE_KEY]]);
  assert.deepEqual(devFail.nativeCalls, ["cancel", "delivered"]);

  // 3. Subsequent load once plugin recovers: retries clear, clears reminders, and advances stored signal.
  failDelivered = false;
  mem.calls.length = 0;
  devFail.resetReminders();
  assert.doesNotThrow(() => sync.syncAccountReminders("new-signal"));
  await flush();
  assert.equal(unhandled, null);
  assert.deepEqual(devFail.nativeCalls, ["cancel", "delivered"]);
  assert.deepEqual(devFail.pending(), [{ id: 123 }]);
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), "new-signal");
  assert.deepEqual(mem.calls, [
    ["get", sync.ACCOUNT_SIGNAL_STORAGE_KEY],
    ["set", sync.ACCOUNT_SIGNAL_STORAGE_KEY, "new-signal"],
  ]);

  // 4. Following load as new-signal is now a no-op (no repeated clear).
  mem.calls.length = 0;
  devFail.resetReminders();
  sync.syncAccountReminders("new-signal");
  await flush();
  assert.deepEqual(devFail.nativeCalls, []);
  assert.deepEqual(mem.calls, [["get", sync.ACCOUNT_SIGNAL_STORAGE_KEY]]);

  // Ordering with in-flight replaceDateReminders via shared serial() queue:
  // stored signal must not advance until the queued clear finishes.
  let releaseSchedule;
  const scheduleBlocked = new Promise((resolve) => { releaseSchedule = resolve; });
  const memQueue = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: "account-a" });
  const devQueue = setupNativeEnv(t, {
    storage: memQueue.storage,
    async onSchedule() { await scheduleBlocked; },
  });
  const future = new Date(Date.now() + 86_400_000 * 30);
  const replacement = native.replaceDateReminders([
    { id: REMINDER_ID_START, title: "Review a saved date", body: "Planning reference only.", schedule: { at: future }, isExactNotification: false },
  ]);
  // Trigger account switch while replacement is mid-flight.
  sync.syncAccountReminders("account-b");
  await flush();
  assert.equal(memQueue.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), "account-a", "signal must stay previous while queued clear is still pending");
  releaseSchedule();
  await replacement;
  await flush();
  assert.equal(await native.pendingDateReminders(), 0, "account-switch clear runs after in-flight schedule and removes it");
  assert.deepEqual(devQueue.pending(), [{ id: 123 }]);
  assert.equal(memQueue.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), "account-b");
});

test("syncAccountReminders: rapid A->B->C and out-of-order completions preserve newest switch without stale overwrite", async (t) => {
  const sigA = expectedSignal(SECRET_A, "alice@example.test");
  const sigB = expectedSignal(SECRET_A, "bob@example.test");
  const sigC = expectedSignal(SECRET_A, "carol@example.test");

  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  let unhandled = null;
  const onUnhandled = (reason) => { unhandled = reason; };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.removeListener("unhandledRejection", onUnhandled));

  // 1. Serialized rapid A->B->C through real clearDateReminders():
  //    B's completion must NOT advance storage to B because C superseded it;
  //    storage advances directly to C once C's clear resolves.
  const memSerial = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: sigA });
  const cancelGates = [deferred(), deferred()];
  let cancelIndex = 0;
  const devSerial = setupNativeEnv(t, {
    storage: memSerial.storage,
    async onCancel() {
      const gate = cancelGates[cancelIndex++];
      if (gate) await gate.promise;
    },
  });

  sync.syncAccountReminders(sigB);
  sync.syncAccountReminders(sigC);
  await flush();
  assert.equal(memSerial.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA, "signal stays A while both clears are pending");

  // Release B's clear first: superseded by C, so storage must NOT write B.
  cancelGates[0].resolve();
  await flush();
  assert.equal(memSerial.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA, "superseded B completion must not write B");

  // Release C's clear: latest generation commits C.
  cancelGates[1].resolve();
  await flush();
  assert.equal(memSerial.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigC);
  assert.deepEqual(
    memSerial.calls.filter(([op]) => op === "set"),
    [["set", sync.ACCOUNT_SIGNAL_STORAGE_KEY, sigC]],
    "only the latest switch C writes to storage",
  );
  assert.deepEqual(devSerial.nativeCalls, ["cancel", "delivered", "cancel", "delivered"]);
  assert.deepEqual(devSerial.pending(), [{ id: 123 }]);

  // 2. Out-of-order completion (C resolves BEFORE B): stale B completion must NOT overwrite C.
  const memOko = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: sigA });
  setupNativeEnv(t, { storage: memOko.storage });
  const clearB = deferred();
  const clearC = deferred();
  sync.syncAccountReminders(sigB, () => clearB.promise);
  sync.syncAccountReminders(sigC, () => clearC.promise);
  await flush();
  assert.equal(memOko.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA);

  clearC.resolve();
  await flush();
  assert.equal(memOko.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigC, "newer C commits when its clear resolves");

  clearB.resolve();
  await flush();
  assert.equal(memOko.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigC, "late B completion must never overwrite newer C");
  assert.deepEqual(
    memOko.calls.filter(([op]) => op === "set"),
    [["set", sync.ACCOUNT_SIGNAL_STORAGE_KEY, sigC]],
  );

  // 3. Rapid A->B->A while B's clear is still in flight: B's late resolution must NOT overwrite A.
  const memBack = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: sigA });
  setupNativeEnv(t, { storage: memBack.storage });
  const clearBackB = deferred();
  sync.syncAccountReminders(sigB, () => clearBackB.promise);
  sync.syncAccountReminders(sigA);
  clearBackB.resolve();
  await flush();
  assert.equal(memBack.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA, "returning to A invalidates in-flight B write");
  assert.deepEqual(memBack.calls.filter(([op]) => op === "set"), []);

  // 4. Rapid A->B (resolves) -> C (fails): neither B nor C is written, so next load as C retries.
  const memFailLatest = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: sigA });
  setupNativeEnv(t, { storage: memFailLatest.storage });
  const clearFirstOk = deferred();
  const clearSecondFail = deferred();
  sync.syncAccountReminders(sigB, () => clearFirstOk.promise);
  sync.syncAccountReminders(sigC, () => clearSecondFail.promise);
  clearFirstOk.resolve();
  clearSecondFail.reject(new Error("synthetic C clear failure"));
  await flush();
  assert.equal(unhandled, null);
  assert.equal(memFailLatest.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA, "failed latest switch leaves previous A for retry");
  assert.deepEqual(memFailLatest.calls.filter(([op]) => op === "set"), []);

  // Retry as C succeeds and stores C.
  let retried = 0;
  sync.syncAccountReminders(sigC, async () => { retried++; });
  await flush();
  assert.equal(retried, 1);
  assert.equal(memFailLatest.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigC);
});

// ---------------------------------------------------------------------------
// 4. SF2 Call-site integration: real Home component (app/page.tsx) exercising
//    applyWorkspace, 401/403/5xx/404-only non-invocation, and 404-fallback
// ---------------------------------------------------------------------------

test("SF2(a): Home invokes syncAccountReminders in applyWorkspace on direct account switch (with profile and with profile: null) without auto-scheduling", async (t) => {
  const mem = createMemoryStorage();
  const b = setupHomeBrowser(t, mem);
  const sigA = expectedSignal(SECRET_A, "alice@example.test");
  const sigB = expectedSignal(SECRET_A, "bob@example.test");
  const sigC = expectedSignal(SECRET_A, "carol@example.test");
  const selfA = { id: "self-a", displayName: "Alice", isPrimary: true, lifecycleStage: "F1" };
  const spouseA = { id: "spouse-a", displayName: "Alex", isPrimary: false, lifecycleStage: "H1B" };
  const selfB = { id: "self-b", displayName: "Bob", isPrimary: true, lifecycleStage: "H1B" };

  let current = { profile: selfA, profiles: [selfA, spouseA], accountSignal: sigA };
  fetchDelegate = async (path) => {
    const url = new URL(path, "https://app.example.test");
    const section = url.pathname.split("/").at(-1);
    if (section === "profile") {
      const requested = url.searchParams.get("profileId");
      if (requested) {
        const match = current.profiles.find((p) => p.id === requested);
        if (!match) return Response.json({ error: "Profile not found." }, { status: 404 });
        return Response.json({ profile: match, profiles: current.profiles, accountSignal: current.accountSignal });
      }
      return Response.json(current);
    }
    if (section === "plan") return Response.json({ plan: { items: [], missingFields: [] } });
    if (section === "documents") return Response.json({ documents: [] });
    return Response.json({ cases: [] });
  };

  // 1. Initial authenticated load as Account A: stores sigA, does NOT clear pre-existing reminders.
  const homeA = mount(() => ui.default());
  b.dispose(() => homeA.dispose());
  homeA.render();
  b.timers();
  await flush();
  let tree = homeA.render();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "self-a");
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA);
  assert.deepEqual(b.nativeCalls, [], "first load binds signal without clearing pre-existing reminders");

  // 2. Family member switch under same Account A: same signal -> preserves reminders.
  await component(tree, "FamilySwitcher").props.onSelect("spouse-a");
  await flush();
  tree = homeA.render();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "spouse-a");
  assert.deepEqual(b.nativeCalls, [], "same-owner member switch preserves reminders");

  // 3. Direct account switch (session cookie replaced by Account B, new app load):
  //    applyWorkspace calls syncAccountReminders(sigB) -> clears A's reminders, never auto-schedules.
  homeA.dispose();
  current = { profile: selfB, profiles: [selfB], accountSignal: sigB };
  const homeB = mount(() => ui.default());
  b.dispose(() => homeB.dispose());
  homeB.render();
  b.timers();
  await flush();
  tree = homeB.render();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "self-b");
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigB);
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "direct account switch clears old reminders and never schedules");
  assert.deepEqual(b.pending(), [{ id: 123 }]);

  // 4. Direct account switch to Account C with profile: null (new onboarding user):
  //    applyWorkspace still runs and clears B's reminders.
  homeB.dispose();
  b.resetReminders();
  current = { profile: null, profiles: [], accountSignal: sigC };
  const homeC = mount(() => ui.default());
  b.dispose(() => homeC.dispose());
  homeC.render();
  b.timers();
  await flush();
  tree = homeC.render();
  assert.ok(component(tree, "Onboarding"), "new account with no profile renders Onboarding");
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigC);
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "switching to a profile-less account still clears old reminders");
  assert.deepEqual(b.pending(), [{ id: 123 }]);
});

test("SF2(b): Home does NOT invoke syncAccountReminders on 401, 403, 5xx, network, or 404-only failures", async (t) => {
  const sigA = expectedSignal(SECRET_A, "alice@example.test");
  const mem = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: sigA });
  const b = setupHomeBrowser(t, mem);
  const selfA = { id: "self-a", displayName: "Alice", isPrimary: true, lifecycleStage: "F1" };
  const spouseA = { id: "spouse-a", displayName: "Alex", isPrimary: false, lifecycleStage: "H1B" };

  let mode = "ok";
  fetchDelegate = async (path) => {
    const url = new URL(path, "https://app.example.test");
    if (mode === "network") throw new TypeError("Failed to fetch");
    if (mode === "404-only") return Response.json({ error: "Profile not found." }, { status: 404 });
    if (typeof mode === "number") return Response.json({ error: `HTTP ${mode}` }, { status: mode });
    const section = url.pathname.split("/").at(-1);
    if (section === "profile") return Response.json({ profile: selfA, profiles: [selfA, spouseA], accountSignal: sigA });
    if (section === "plan") return Response.json({ plan: { items: [], missingFields: [] } });
    if (section === "documents") return Response.json({ documents: [] });
    return Response.json({ cases: [] });
  };

  // Boot cleanly as Account A, then reset call trackers.
  const home = mount(() => ui.default());
  b.dispose(() => home.dispose());
  home.render();
  b.timers();
  await flush();
  let tree = home.render();
  // Navigate to Plan so we can invoke PlanView.onRefresh() directly.
  component(tree, "HomeView").props.onNavigate("plan");
  tree = home.render();
  assert.ok(component(tree, "PlanView"));

  // Non-401 failures (403, 500, 503, network, 404-only where fallback also 404s):
  // applyWorkspace never runs -> zero localStorage reads/writes and zero reminder clears.
  for (const failure of [403, 500, 503, "network", "404-only"]) {
    mem.calls.length = 0;
    b.resetReminders();
    mode = failure;
    await component(tree, "PlanView").props.onRefresh();
    await flush();
    tree = home.render();
    assert.deepEqual(mem.calls, [], `${failure}: syncAccountReminders must not be called`);
    assert.deepEqual(b.nativeCalls, [], `${failure}: reminders must be preserved`);
    assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA);
    assert.equal(b.pending().length, 2);
  }
  assert.ok(component(tree, "ErrorScreen"), "404-only fallback failure transitions to ErrorScreen without applying workspace");

  // Retry 404-only again from ErrorScreen (where activeProfileId is still set) and 401 from ErrorScreen:
  // 401 must NOT invoke syncAccountReminders (storage untouched), while the existing 401 path clears reminders.
  mem.calls.length = 0;
  b.resetReminders();
  mode = 401;
  component(tree, "ErrorScreen").props.onRetry();
  await flush();
  tree = home.render();
  assert.deepEqual(mem.calls, [], "401 must not invoke syncAccountReminders");
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "existing 401 path still clears reminders");
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA);
  assert.equal(component(tree, "ErrorScreen").props.signIn, true);

  // Fresh cold-boot 404 (targetId === null, no fallback branch) also never invokes syncAccountReminders.
  home.dispose();
  mem.calls.length = 0;
  b.resetReminders();
  mode = "404-only";
  const cold404 = mount(() => ui.default());
  b.dispose(() => cold404.dispose());
  cold404.render();
  b.timers();
  await flush();
  const coldTree = cold404.render();
  assert.deepEqual(mem.calls, [], "cold-boot 404 must not invoke syncAccountReminders");
  assert.deepEqual(b.nativeCalls, [], "cold-boot 404 must preserve reminders");
  assert.ok(component(coldTree, "ErrorScreen"));
});

test("SF2(c): Home 404-fallback path reaches applyWorkspace and compares accountSignal (same owner preserves, switched owner clears)", async (t) => {
  const sigA = expectedSignal(SECRET_A, "alice@example.test");
  const sigB = expectedSignal(SECRET_A, "bob@example.test");
  const selfA = { id: "self-a", displayName: "Alice", isPrimary: true, lifecycleStage: "F1" };
  const spouseA = { id: "spouse-a", displayName: "Alex", isPrimary: false, lifecycleStage: "H1B" };
  const selfB = { id: "self-b", displayName: "Bob", isPrimary: true, lifecycleStage: "H1B" };

  const mem = createMemoryStorage();
  const b = setupHomeBrowser(t, mem);

  let serverOwner = "A-both";
  const profileRequests = [];
  fetchDelegate = async (path) => {
    const url = new URL(path, "https://app.example.test");
    const section = url.pathname.split("/").at(-1);
    if (section === "profile") {
      const requested = url.searchParams.get("profileId");
      profileRequests.push(requested ?? null);
      if (serverOwner === "A-both") {
        const match = requested ? [selfA, spouseA].find((p) => p.id === requested) : selfA;
        if (!match) return Response.json({ error: "Profile not found." }, { status: 404 });
        return Response.json({ profile: match, profiles: [selfA, spouseA], accountSignal: sigA });
      }
      if (serverOwner === "A-spouse-deleted") {
        if (requested === "spouse-a") return Response.json({ error: "Profile not found." }, { status: 404 });
        return Response.json({ profile: selfA, profiles: [selfA], accountSignal: sigA });
      }
      // Account B replaced session cookie; spouse-a does not exist under B -> 404 -> fallback loads selfB + sigB.
      if (requested === "spouse-a") return Response.json({ error: "Profile not found." }, { status: 404 });
      return Response.json({ profile: selfB, profiles: [selfB], accountSignal: sigB });
    }
    if (section === "plan") return Response.json({ plan: { items: [], missingFields: [] } });
    if (section === "documents") return Response.json({ documents: [] });
    return Response.json({ cases: [] });
  };

  // Boot as Account A and switch to spouse-a on PlanView.
  const home = mount(() => ui.default());
  b.dispose(() => home.dispose());
  home.render();
  b.timers();
  await flush();
  let tree = home.render();
  await component(tree, "FamilySwitcher").props.onSelect("spouse-a");
  await flush();
  tree = home.render();
  component(tree, "HomeView").props.onNavigate("plan");
  tree = home.render();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "spouse-a");
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), sigA);

  // Case 1: 404-fallback for the SAME owner (spouse-a deleted on another tab) ->
  // applyWorkspace runs on fallback, compares sigA === sigA -> NO spurious clear.
  profileRequests.length = 0;
  mem.calls.length = 0;
  b.resetReminders();
  serverOwner = "A-spouse-deleted";
  await component(tree, "PlanView").props.onRefresh();
  await flush();
  tree = home.render();
  assert.deepEqual(profileRequests, ["spouse-a", null], "404 triggers loadWorkspace(null) fallback");
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "self-a");
  assert.deepEqual(mem.calls, [["get", sync.ACCOUNT_SIGNAL_STORAGE_KEY]], "fallback reached applyWorkspace and compared signal");
  assert.deepEqual(b.nativeCalls, [], "same-owner 404-fallback must not spuriously clear reminders");

  // Re-select spouse-a under A, then silently replace session cookie with Account B.
  serverOwner = "A-both";
  await component(tree, "PlanView").props.onRefresh();
  await flush();
  tree = home.render();
  await component(tree, "FamilySwitcher").props.onSelect("spouse-a");
  await flush();
  tree = home.render();
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "spouse-a");

  // Case 2: 404-fallback after direct account switch (spouse-a -> 404 under B -> fallback loads selfB + sigB) ->
  // applyWorkspace runs on fallback, sees sigA !== sigB -> clears A's reminders and stores sigB.
  profileRequests.length = 0;
  mem.calls.length = 0;
  b.resetReminders();
  serverOwner = "B";
  await component(tree, "PlanView").props.onRefresh();
  await flush();
  tree = home.render();
  assert.deepEqual(profileRequests, ["spouse-a", null], "404 triggers loadWorkspace(null) fallback");
  assert.equal(component(tree, "FamilySwitcher").props.active.id, "self-b");
  assert.deepEqual(mem.calls, [
    ["get", sync.ACCOUNT_SIGNAL_STORAGE_KEY],
    ["set", sync.ACCOUNT_SIGNAL_STORAGE_KEY, sigB],
  ]);
  assert.deepEqual(b.nativeCalls, ["cancel", "delivered"], "account switch via 404-fallback clears old reminders");
  assert.deepEqual(b.pending(), [{ id: 123 }]);
});

// ---------------------------------------------------------------------------
// 5. SF5: Privacy note factual disclosure for both browsers and app builds
// ---------------------------------------------------------------------------

test("SF5: /privacy discloses the local one-way keyed account-change marker in browsers and apps", () => {
  const html = privacyPage();
  assert.match(html, /Effective December 21, 2026/);
  const section = html.split("<h2>Account-change marker</h2>")[1]?.split("<h2>")[0] ?? "";
  assert.match(section, /the website or app saves a marker in your browser’s or device’s local storage \(data saved by the website or app\), if that storage is available/);
  assert.match(section, /even if reminders are off or unavailable in your browser/);
  assert.match(section, /made from the signed-in email address using a secret key and a one-way calculation/);
  assert.match(section, /without keeping the address in readable form in the marker/);
  assert.match(section, /Deleting your account tries to clear this marker in the browser or app where you delete it/);
  assert.match(section, /If your device blocks local storage changes, the marker may remain until you clear its site or app data/);
  assert.match(section, /other browsers or on other devices; those remain until their site data or app data is cleared/);
  assert.match(section, /Signing out or turning reminders off does not remove this marker/);
  assert.match(section, /detect an account change and clear that device’s reminders/);
});


test("clearAccountSignal removes only the marker and invalidates pending sync writes", async (t) => {
  const mem = createMemoryStorage({ [sync.ACCOUNT_SIGNAL_STORAGE_KEY]: "account-a", unrelated: "keep" });
  setupNativeEnv(t, { storage: mem.storage });
  let finish;
  sync.syncAccountReminders("account-b", () => new Promise(resolve => { finish = resolve; }));
  sync.clearAccountSignal();
  assert.equal(mem.map.has(sync.ACCOUNT_SIGNAL_STORAGE_KEY), false);
  finish();
  await flush();
  assert.equal(mem.map.has(sync.ACCOUNT_SIGNAL_STORAGE_KEY), false, "pending sync must not restore the deleted marker");
  assert.equal(mem.map.get("unrelated"), "keep");
  sync.clearAccountSignal();
  sync.syncAccountReminders("later-signed-in-account");
  assert.equal(mem.map.get(sync.ACCOUNT_SIGNAL_STORAGE_KEY), "later-signed-in-account");
});

test("clearAccountSignal fails open without window, storage, or storage removal access", (t) => {
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  delete globalThis.window;
  assert.doesNotThrow(() => sync.clearAccountSignal());
  for (const win of [
    {},
    { get localStorage() { throw Error("blocked"); } },
    { localStorage: { getItem() {}, setItem() {}, removeItem() { throw Error("blocked"); } } },
  ]) {
    globalThis.window = win;
    assert.doesNotThrow(() => sync.clearAccountSignal());
  }
});
