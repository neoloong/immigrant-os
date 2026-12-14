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
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...React.Children.toArray(node.props?.children).flatMap(nodes)];

function component({ status = 200, ok = true, cleanupFails = false, networkFails = false } = {}) {
  const calls = [], redirects = [], states = [true, true, "654321", "DELETE", false, "", false]; let cursor = 0;
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require(name) {
      if (name === "react") return { useState() { const index = cursor++; return [states[index], (next) => { states[index] = next; }]; } };
      if (name === "../lib/native-notifications") return { async clearDateReminders() { calls.push("clear"); if (cleanupFails) throw Error("synthetic device failure"); } };
      if (name === "../lib/account-data") return { ACCOUNT_DELETION_SCOPE: [], ACCOUNT_DELETION_BOUNDARIES: "Synthetic test" };
      return require(name);
    },
    async fetch() { calls.push("server"); if (networkFails) throw Error("synthetic offline"); return { ok: status < 400, status, async json() { calls.push("confirmed"); return { ok, error: "Synthetic failure", message: "Synthetic code sent" }; } }; },
    window: { location: { replace(path) { calls.push("redirect"); redirects.push(path); } } },
  });
  const tree = exports.default();
  return { calls, redirects, states, async submit(sending = false) {
    if (sending) nodes(tree).find((n) => n.type === "button" && n.props.children === "Send a new deletion code").props.onClick();
    else nodes(tree).find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
  } };
}

for (const status of [400, 409, 503]) test(`deletion UI: server ${status} preserves device reminders`, async () => {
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
  assert.deepEqual(c.calls, ["server", "confirmed", "clear", "redirect"]); assert.deepEqual(c.redirects, ["/delete-account"]); assert.equal(c.states[6], true);
});
test("deletion UI: cleanup failure after success retains device-reminder guidance", async () => {
  const c = component({ cleanupFails: true }); await c.submit();
  assert.deepEqual(c.calls, ["server", "confirmed", "clear", "redirect"]); assert.deepEqual(c.redirects, ["/delete-account#device-reminders"]); assert.equal(c.states[6], true);
});
test("deletion UI: requesting a code does not clear reminders", async () => {
  const c = component(); await c.submit(true); assert.deepEqual(c.calls, ["server", "confirmed"]); assert.deepEqual(c.redirects, []);
});
for (const status of [401, 403]) test(`deletion UI: expired session (${status}) clears device reminders without redirecting`, async () => {
  const c = component({ status, ok: false }); await c.submit();
  assert.ok(c.calls.includes("clear"), `expected clear on ${status}`);
  assert.deepEqual(c.redirects, []);
  assert.equal(c.states[6], false);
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
