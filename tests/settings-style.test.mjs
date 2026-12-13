import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const root = resolve(import.meta.dirname, "..");
const read = (path) => readFile(join(root, path), "utf8");
const [css, pageTsx, notifTsx, accountTsx] = await Promise.all([
  read("app/globals.css"),
  read("app/page.tsx"),
  read("app/notification-settings.tsx"),
  read("app/account-settings.tsx"),
]);

// Compile real SettingsPage, NotificationSettings, and AccountDeletion components.
const cache = join(root, "node_modules/.cache");
await mkdir(cache, { recursive: true });
const tempDir = await mkdtemp(join(cache, "settings-style-"));
let components;
try {
  await build({
    stdin: {
      contents: `
        ${pageTsx}
        export { SettingsPage };
        export { default as NotificationSettings, AccountSignOut } from "./notification-settings";
        export { default as AccountDeletion } from "./account-settings";
      `,
      loader: "tsx",
      resolveDir: join(root, "app"),
    },
    bundle: true,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    packages: "external",
    outfile: join(tempDir, "settings.mjs"),
    plugins: [{
      name: "settings-hooks",
      setup(builder) {
        builder.onResolve({ filter: /^react$/ }, () => ({ path: "react-proxy", namespace: "settings-hooks" }));
        builder.onLoad({ filter: /.*/, namespace: "settings-hooks" }, () => ({
          contents: `
            const R = () => globalThis.__settingsRealReact;
            export default { get createElement() { return R().createElement; } };
            export const useState = (...args) => globalThis.__settingsHooks ? globalThis.__settingsHooks.useState(...args) : R().useState(...args);
            export const useEffect = (...args) => globalThis.__settingsHooks ? globalThis.__settingsHooks.useEffect(...args) : R().useEffect(...args);
            export const useRef = (...args) => globalThis.__settingsHooks ? globalThis.__settingsHooks.useRef(...args) : R().useRef(...args);
            export const useId = () => globalThis.__settingsHooks ? globalThis.__settingsHooks.useId() : R().useId();
            export const useMemo = (fn, deps) => globalThis.__settingsHooks ? fn() : R().useMemo(fn, deps);
          `,
        }));
      },
    }],
  });
  globalThis.__settingsRealReact = React;
  components = await import(pathToFileURL(join(tempDir, "settings.mjs")).href);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

function renderWithStates(fn, initialStates) {
  let cursor = 0;
  globalThis.__settingsHooks = {
    useState(initial) {
      const i = cursor++;
      const val = i in initialStates ? initialStates[i] : (typeof initial === "function" ? initial() : initial);
      return [val, () => {}];
    },
    useEffect() {},
    useRef(initial) { return { current: initial }; },
    useId() { return `settings-test-${cursor++}`; },
  };
  try {
    return renderToStaticMarkup(fn());
  } finally {
    delete globalThis.__settingsHooks;
  }
}

test("SettingsPage renders reminders and account deletion inside stacked .settings-card containers", () => {
  const html = renderToStaticMarkup(
    React.createElement(components.SettingsPage, {
      memberCount: 2,
      notificationProfiles: [],
      onManageFamily: () => {},
      onConnect: () => {},
    }),
  );

  // All four Settings cards (Family members, Account, Device date reminders, Delete account) use .settings-card.
  const cardMatches = html.match(/<section class="settings-card\b[^"]*"[^>]*>/g) ?? [];
  assert.equal(cardMatches.length, 4, `expected 4 .settings-card sections in SettingsPage, got ${cardMatches.length}`);

  // NotificationSettings uses .settings-card.settings-stack (not bare .section-block).
  assert.match(html, /<section class="settings-card settings-stack" aria-labelledby="device-reminders-title">/);
  assert.doesNotMatch(html, /<section class="section-block" aria-labelledby="device-reminders-title">/);

  // AccountDeletion uses .settings-card.settings-stack.account-deletion (not bare .section-block).
  assert.match(html, /<section class="settings-card settings-stack account-deletion" aria-labelledby="delete-account-title">/);
  assert.doesNotMatch(html, /<section class="section-block account-deletion"/);
});

test("NotificationSettings (native available) and AccountDeletion (expanded + sent) preserve structure and styling hooks", () => {
  // NotificationSettings states: [available, count, busy, message]
  const notifHtml = renderWithStates(
    () => components.NotificationSettings({ profiles: [] }),
    [true, 2, false, "2 reminders scheduled on this device."],
  );
  assert.match(notifHtml, /<section class="settings-card settings-stack" aria-labelledby="device-reminders-title">/);
  assert.match(notifHtml, /<div class="settings-actions">.*Schedule or refresh reminders.*Turn off device reminders.*<\/div>/);
  assert.match(notifHtml, /<p role="status">2 reminders scheduled on this device\.<\/p>/);

  // AccountDeletion states: [expanded, sent, code, confirmation, busy, message, deleted]
  const deleteHtml = renderWithStates(
    () => components.AccountDeletion(),
    [true, true, "123456", "DELETE", false, "Code sent.", false],
  );
  assert.match(deleteHtml, /<section class="settings-card settings-stack account-deletion" aria-labelledby="delete-account-title">/);
  assert.match(deleteHtml, /<h3>What will be deleted<\/h3><ul>/);
  assert.match(deleteHtml, /<form class="agent-form">/);
  assert.match(deleteHtml, /<button type="submit" class="secondary danger-text">Permanently delete my account<\/button>/);
  assert.match(deleteHtml, /<p role="status">Code sent\.<\/p>/);
});

test("globals.css styles .settings-stack, .account-deletion, wrap-safe card actions, status boxes, and #connect spacing", () => {
  // Stacked card container rules (vertical flex stacking + gap)
  assert.match(css, /\.settings-card\.settings-stack\{[^}]*display:flex[^}]*flex-direction:column[^}]*gap:/);
  assert.match(css, /\.settings-card\.settings-stack>button\{align-self:flex-start\}/);

  // Wrap-safe secondary buttons inside settings cards to avoid mobile horizontal overflow
  assert.match(css, /\.settings-card \.secondary\{[^}]*white-space:normal[^}]*max-width:100%/);

  // Status notices inside settings cards / sign-out fallback without clobbering MemberDetails .stage-change-note
  assert.match(css, /\.settings-stack p\[role=status\],\.settings-actions p\[role=status\]\{[^}]*background:var\(--surface-2\)/);
  assert.doesNotMatch(css, /\.settings-card p\[role=status\]\{/);

  // AccountDeletion danger-zone styling, typography, bulleted list, and inset form
  assert.match(css, /\.account-deletion\{[^}]*border-color:#efc7c1/);
  assert.match(css, /\.account-deletion h2\{[^}]*color:var\(--red\)/);
  assert.match(css, /\.account-deletion h3\{[^}]*font-size:var\(--fs-base\)[^}]*font-weight:650/);
  assert.match(css, /\.account-deletion ul\{[^}]*list-style:disc[^}]*padding-left:20px/);
  assert.match(css, /\.account-deletion \.agent-form\{[^}]*background:var\(--surface-2\)[^}]*box-shadow:none/);

  // #connect top separation and intro paragraph styling
  assert.match(css, /#connect\{margin-top:32px\}/);
  assert.match(css, /#connect>p\{[^}]*font-size:var\(--fs-sm\)[^}]*color:var\(--muted\)/);

  // Mobile breakpoint adapts card and deletion form padding/label sizing for narrow screens
  assert.match(css, /@media\(max-width:480px\)\{[\s\S]*?\.settings-card\{padding:18px 16px\}[\s\S]*?\.account-deletion \.agent-form\{padding:14px\}[\s\S]*?\.account-deletion \.agent-form label\{min-width:0;flex-basis:100%\}/);
});

test("Settings style fix preserves copy, logic, and Section 508 accessibility semantics", () => {
  // Exact ARIA labelling and heading hierarchy intact
  assert.match(notifTsx, /aria-labelledby="device-reminders-title"/);
  assert.match(notifTsx, /<h2 id="device-reminders-title">Device date reminders<\/h2>/);
  assert.match(accountTsx, /aria-labelledby="delete-account-title"/);
  assert.match(accountTsx, /<h2 id="delete-account-title">Delete account<\/h2>/);
  assert.match(accountTsx, /<h3>What will be deleted<\/h3>/);

  // No logic or endpoint drift in notification/account deletion components
  assert.match(notifTsx, /action="\/auth\/logout" method="post"/);
  assert.match(accountTsx, /\/api\/account-deletion\$\{sending \? "\/code" : ""\}/);
  assert.match(accountTsx, /confirmation !== "DELETE"/);
});
