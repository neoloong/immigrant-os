import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";
import React from "react";

const require = createRequire(import.meta.url);
const source = await readFile(new URL("../app/account-settings.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
const signalSource = await readFile(new URL("../lib/account-reminder-sync.ts", import.meta.url), "utf8");
const signalCode = ts.transpileModule(signalSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const markerKey = "immigrant-os:account-signal:v1";
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...React.Children.toArray(node.props?.children).flatMap(nodes)];

function component({ status = 200, ok = true, cleanupFails = false, networkFails = false, nonJson = false, storageFails = false, storageUnavailable = false } = {}) {
  const calls = [], redirects = [], states = [true, true, "654321", "DELETE", false, "", false]; let cursor = 0;
  const storage = new Map([[markerKey, "synthetic-account"], ["unrelated", "keep"]]);
  const win = {
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem(key) {
        calls.push("remove-marker");
        assert.equal(key, markerKey);
        if (storageFails) throw Error("synthetic blocked storage");
        storage.delete(key);
      },
    },
    location: { replace(path) { calls.push("redirect"); redirects.push(path); } },
  };
  if (storageUnavailable) Object.defineProperty(win, "localStorage", { get() { throw Error("synthetic unavailable storage"); } });
  const signalExports = {};
  vm.runInNewContext(signalCode, { exports: signalExports, window: win, require: () => ({}) });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require(name) {
      if (name === "react") return { useState() { const index = cursor++; return [states[index], (next) => { states[index] = next; }]; } };
      if (name === "../lib/native-notifications") {
        const clearDateReminders = async () => { calls.push("clear"); if (cleanupFails) throw Error("synthetic device failure"); };
        return {
          clearDateReminders,
          clearDateRemindersOnAuthError(code) { if (code === 401) void clearDateReminders().catch(() => undefined); },
        };
      }
      if (name === "../lib/account-reminder-sync") return signalExports;
      if (name === "../lib/account-data") return { ACCOUNT_DELETION_SCOPE: [], ACCOUNT_DELETION_BOUNDARIES: "Synthetic test" };
      return require(name);
    },
    async fetch() {
      calls.push("server");
      if (networkFails) throw Error("synthetic offline");
      return {
        ok: status < 400,
        status,
        async json() {
          if (nonJson) throw new SyntaxError("Unexpected token < in JSON");
          calls.push("confirmed");
          return { ok, error: "Synthetic failure", message: "Synthetic code sent" };
        },
      };
    },
    window: win,
  });
  const tree = exports.default();
  return { calls, redirects, states, storage, async submit(sending = false) {
    if (sending) nodes(tree).find((n) => n.type === "button" && n.props.children === "Send a new deletion code").props.onClick();
    else nodes(tree).find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
  } };
}

for (const status of [400, 403, 409, 503]) test(`deletion UI: server ${status} preserves device reminders`, async () => {
  const c = component({ status, ok: false }); await c.submit();
  assert.deepEqual(c.calls, ["server", "confirmed"]); assert.deepEqual(c.redirects, []); assert.equal(c.states[6], false);
});
test("deletion UI: unconfirmed or offline result preserves reminders", async () => {
  for (const options of [{ ok: false }, { networkFails: true }]) {
    const c = component(options); await c.submit(); assert.ok(!c.calls.includes("clear")); assert.deepEqual(c.redirects, []);
  }
});
test("deletion UI: confirmed server success precedes device cleanup and redirect", async () => {
  const c = component(); await c.submit();
  assert.equal(c.storage.has(markerKey), false);
  assert.equal(c.storage.get("unrelated"), "keep");
  assert.deepEqual(c.calls, ["server", "confirmed", "remove-marker", "clear", "redirect"]); assert.deepEqual(c.redirects, ["/delete-account"]); assert.equal(c.states[6], true);
});
test("deletion UI: cleanup failure after success retains device-reminder guidance", async () => {
  const c = component({ cleanupFails: true }); await c.submit();
  assert.equal(c.storage.has(markerKey), false);
  assert.equal(c.storage.get("unrelated"), "keep");
  assert.deepEqual(c.calls, ["server", "confirmed", "remove-marker", "clear", "redirect"]); assert.deepEqual(c.redirects, ["/delete-account#device-reminders"]); assert.equal(c.states[6], true);
});
test("deletion UI: requesting a code does not clear reminders", async () => {
  const c = component(); await c.submit(true); assert.deepEqual(c.calls, ["server", "confirmed"]); assert.deepEqual(c.redirects, []);
});
test("deletion UI: expired session (401) clears device reminders without redirecting", async () => {
  const c = component({ status: 401, ok: false }); await c.submit();
  assert.ok(c.calls.includes("clear"), "expected clear on 401");
  assert.deepEqual(c.redirects, []);
  assert.equal(c.states[6], false);
});
test("deletion UI: non-JSON responses do not throw raw parse errors; 401 clears reminders while 403/503/200 preserve them", async () => {
  const expired = component({ status: 401, ok: false, nonJson: true });
  await expired.submit();
  assert.ok(expired.calls.includes("clear"), "non-JSON 401 must still clear reminders");
  assert.equal(expired.states[5], "Deletion did not finish. Please try again.");
  assert.deepEqual(expired.redirects, []);
  assert.equal(expired.states[6], false);

  for (const status of [200, 403, 503]) {
    const other = component({ status, ok: false, nonJson: true });
    await other.submit();
    assert.ok(!other.calls.includes("clear"), `non-JSON ${status} must preserve reminders`);
    assert.equal(other.states[5], "Deletion did not finish. Please try again.");
    assert.deepEqual(other.redirects, []);
    assert.equal(other.states[6], false);
  }
});

test("Android app explicitly removes the notification plugin's exact-alarm permission", async () => {
  const manifest = await readFile(new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  assert.match(manifest, /xmlns:tools="http:\/\/schemas.android.com\/tools"/);
  assert.match(manifest, /<uses-permission\s+android:name="android.permission.SCHEDULE_EXACT_ALARM"\s+tools:node="remove"\s*\/>/);
});

test("Android app disables cloud/ADB backup in AndroidManifest.xml", async () => {
  const manifest = await readFile(new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  assert.match(manifest, /android:allowBackup="false"/);
  assert.doesNotMatch(manifest, /android:allowBackup="true"/);
});


test("deletion UI: every unconfirmed result and code request preserves the account marker", async () => {
  for (const options of [
    ...[400, 401, 403, 409, 503].map(status => ({ status, ok: false })),
    ...[400, 401, 403, 409, 503].map(status => ({ status, ok: true })),
    { ok: "true" }, { ok: 1 },
    { ok: false }, { networkFails: true },
    ...[200, 401, 403, 503].map(status => ({ status, nonJson: true })),
  ]) {
    const c = component(options); await c.submit();
    assert.equal(c.storage.get(markerKey), "synthetic-account");
    assert.ok(!c.calls.includes("remove-marker"));
    assert.deepEqual(c.redirects, []);
  }
  const c = component(); await c.submit(true);
  assert.equal(c.storage.get(markerKey), "synthetic-account");
  assert.ok(!c.calls.includes("remove-marker"));
});

test("deletion UI: blocked marker storage never prevents reminder cleanup or redirect", async () => {
  for (const options of [{ storageFails: true }, { storageUnavailable: true }]) {
    for (const cleanupFails of [false, true]) {
      const c = component({ ...options, cleanupFails }); await c.submit();
      assert.ok(c.calls.includes("clear"));
      assert.deepEqual(c.redirects, [cleanupFails ? "/delete-account#device-reminders" : "/delete-account"]);
      assert.equal(c.states[6], true);
    }
  }
});
