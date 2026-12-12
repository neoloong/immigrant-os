import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir } from "node:fs/promises";
import { importTs } from "./helpers/ts-module.mjs";
import { sqliteD1 } from "./helpers/sqlite-d1.mjs";
import worker from "../dist/server/index.js";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [css, page, layout, interactions] = await Promise.all([read("app/globals.css"), read("app/page.tsx"), read("app/layout.tsx"), read("app/ui-interactions.tsx")]);
const router = await read("app/use-view-router.ts");
const { landingPage, privacyPage, brandedLoginPage } = await importTs("lib/public-pages.ts");
const { agentGuide } = await importTs("lib/agent-onboarding.ts");
const { httpBoundary } = await importTs("lib/http-boundary.ts");
const { normalizeReceipt, matchesCase, matchesDocument } = await importTs("lib/ui-search.ts");
const { requestHistory } = await importTs("lib/ui-history.ts");

const publicPages = [landingPage(), privacyPage(), brandedLoginPage(), brandedLoginPage({ step: "verify", email: "synthetic@example.test" }), agentGuide("https://example.test", false), await httpBoundary(new Request("https://immigrantos.com/missing", { headers: { accept: "text/html" } })).text()];

test("every app/public entry covers the viewport without disabling zoom", () => {
  assert.match(layout, /viewportFit: "cover"/);
  assert.match(layout, /themeColor: "#ffffff"/);
  for (const html of publicPages) {
    assert.match(html, /content="width=device-width,initial-scale=1,viewport-fit=cover"/);
    assert.match(html, /<header>.*class="brand"/s);
    assert.match(html, /<main class="wrap/);
    assert.match(html, /<footer>/);
    assert.match(html, /color-scheme:light/);
    assert.doesNotMatch(html, /maximum-scale|user-scalable/);
  }
  assert.doesNotMatch(layout, /maximumScale|userScalable/);
});

test("safe-area environment reads exist only in four overrideable tokens", () => {
  for (const source of [css, ...publicPages]) {
    for (const [token, side] of [["sat", "top"], ["sab", "bottom"], ["sal", "left"], ["sar", "right"]]) {
      assert.match(source, new RegExp(`--${token}:env\\(safe-area-inset-${side},0px\\)`));
    }
    assert.doesNotMatch(source.replace(/--s(?:at|ab|al|ar):env\(safe-area-inset-(?:top|bottom|left|right),0px\)/g, ""), /env\(/);
  }
  for (const match of css.matchAll(/([\w-]+):([^;{}]*\d+vh[^;{}]*)(?=[;}])/g)) {
    const paired = `${match[1]}:${match[2].replaceAll("vh", "dvh")}`;
    assert.ok(css.slice(match.index + match[0].length + 1).startsWith(paired), `missing dynamic fallback for ${match[0]}`);
  }
  assert.doesNotMatch(css, /overflow-x:\s*hidden|top:61px/);
});

test("page, overlays, toast and composer reserve the safe edges", () => {
  for (const formula of ["calc(var(--tabbar-h) + var(--sab) + 24px)", "calc(var(--tabbar-h) + var(--sab) + 12px)", "calc(var(--tabbar-h) + var(--sab) + 128px)", "bottom:calc(var(--tabbar-h) + var(--sab))", "max(12px,var(--sal))", "max(12px,var(--sar))", "calc(100dvh - var(--sat) - 24px)", "calc(20px + var(--sab))"]) assert.ok(css.includes(formula), formula);
  assert.match(css, /\.kb-open \.bottom-nav\{display:none\}/);
  assert.match(interactions, /prefers-reduced-motion: reduce/);
  assert.match(interactions, /focus\(\{ preventScroll: true \}\)/);
  assert.match(router, /positions\.current\.set/);
  assert.doesNotMatch(page, /window\.confirm/);
});

test("editable controls and the readonly connection prompt have 16px type", () => {
  assert.match(css, /--fs-base:16px/);
  assert.match(css, /input,select,textarea\{font-size:16px\}/);
  assert.match(css, /\.ext-letter-text,\.connect-prompt\{font-size:16px\}/);
  assert.match(css, /\.case-form select,\.status-form input\{height:48px/);
  for (const html of publicPages) assert.match(html, /input,select,textarea\{font-size:16px\}/);
  assert.match(css, /\.icon-action\{min-width:44px/);
  assert.match(css, /\.primary\{min-height:48px/);
});

test("code step is compact, escaped, keeps expiry/autofill and has a working resend form", () => {
  const code = brandedLoginPage({ step: "verify", email: 'synthetic+<script>@example.test' });
  assert.match(code, /<h1>Enter your code<\/h1>/);
  assert.match(code, /If your email is authorized for Immigrant OS/);
  assert.equal((code.match(/10 minutes/g) ?? []).length, 1);
  assert.doesNotMatch(code, /We sent a 6-digit code to|class="notice"/);
  assert.match(code, /name="email" type="hidden" value="synthetic\+&lt;script&gt;@example.test"/);
  assert.match(code, /inputmode="numeric".*maxlength="6".*autocomplete="one-time-code"/);
  assert.match(code, /action="\/auth\/login\/code".*Resend code/s);
  assert.match(code, /Use a different email/);
  assert.doesNotMatch(code, /First time here\?|<div class="boundaries">|autofocus|<script/);
  // An old bookmark without a signed email prefill must still allow entry.
  assert.match(brandedLoginPage({ step: "verify" }), /id="email" name="email" type="email"/);
});

const row = { receiptNumber: "IOE0123456789", nickname: "Work permit", formType: "I-765", category: "OPT", statusText: "Case Was Received" };
test("receipt cleanup and case search match the requested fields without reordering", () => {
  assert.equal(normalizeReceipt("ioe-0123 456789"), "IOE0123456789");
  for (const q of ["", "IOE-0123 456789", "work", "I-765", "opt", "received", "Work authorization"]) assert.equal(matchesCase(row, q, "Work authorization"), true, q);
  assert.equal(matchesCase(row, "missing"), false);
  assert.equal(matchesCase(row, "---"), false);
  const rows = [row, { ...row, nickname: "Passport", receiptNumber: "MSC1234567890" }];
  assert.deepEqual(rows.filter((item) => matchesCase(item, "ioe")), [row]);
  assert.match(page, /cases.length >= 4/);
  assert.match(page, /documents.length >= 5/);
});

test("document search uses names, type labels and linked cases within supplied profile rows", () => {
  const file = { filename: "travel-notice.pdf", kind: "Other" };
  for (const q of ["TRAVEL", "Other document", "work permit", "ioe-0123 456789"]) assert.equal(matchesDocument(file, q, "Other document", row), true, q);
  assert.equal(matchesDocument(file, "Mia", "Other document", row), false);
  assert.equal(matchesDocument(file, "IOE0123456789", "Other document"), false);
  assert.match(page, /searching \|\| !pinnedIds.has\(entry.id\)/);
});

test("history distinguishes a failed request from an empty result and can retry", async () => {
  let attempts = 0;
  const fetchEvents = async () => { if (++attempts === 1) throw new Error("offline"); return { events: [{ id: "event", statusText: "Received" }] }; };
  assert.deepEqual(await requestHistory(fetchEvents), { state: "error", events: [] });
  assert.equal((await requestHistory(fetchEvents)).state, "loaded");
  assert.equal(attempts, 2);
  assert.deepEqual(await requestHistory(async () => ({ events: [] })), { state: "loaded", events: [] });
  assert.match(page, /history.state === "error".*Couldn't load history.*Try again/s);
});

test("cold starts select self after visiting other profiles, without persisted client selection", async (t) => {
  const DB = sqliteD1(); t.after(() => DB.close());
  for (const file of (await readdir(new URL("../drizzle/", import.meta.url))).filter((name) => name.endsWith(".sql")).sort()) DB.exec(await readFile(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
  const env = { DB, BUCKET: {}, ASSETS: { fetch: () => new Response("missing", { status: 404 }) } };
  const call = async (path, method = "GET", body) => {
    const response = await worker.fetch(new Request(`https://ui99.test${path}`, { method, headers: { "oai-authenticated-user-email": "ui99-synthetic@example.test", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), env, { waitUntil() {}, passThroughOnException() {} });
    assert.ok(response.ok, await response.clone().text()); return response.json();
  };
  const self = (await call("/api/profile", "PUT", { displayName: "Alex", lifecycleStage: "F1" })).profile;
  const spouse = (await call("/api/profile", "POST", { displayName: "Mia", relationship: "spouse", lifecycleStage: "H1B" })).profile;
  const child = (await call("/api/profile", "POST", { displayName: "Leo", relationship: "child", lifecycleStage: "F1" })).profile;
  assert.equal(self.isPrimary, true);
  for (const member of [spouse, child, spouse]) {
    assert.equal((await call(`/api/profile?profileId=${member.id}`)).profile.id, member.id);
    for (const path of ["plan", "cases", "documents"]) await call(`/api/${path}?profileId=${member.id}`);
    assert.equal((await call(`/api/profile?profileId=${member.id}`)).profile.id, member.id, "in-session selection stays explicit");
    assert.equal((await call("/api/profile")).profile.id, self.id, "a cold start omits the profile id");
  }
  assert.match(page, /const \[activeProfileId, setActiveProfileId\] = useState<string \| null>\(null\)/);
  assert.doesNotMatch(page, /localStorage|sessionStorage/);
});

function luminance(hex) {
  const values = hex.match(/[a-f\d]{2}/gi).map((value) => parseInt(value, 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
}
test("faint text clears 4.5:1 on every specified background", (t) => {
  const foreground = css.match(/--faint:(#[a-f\d]{6})/i)[1];
  for (const [name, background] of Object.entries({ white: "#ffffff", paper: "#f6f7f6", greenSoft: "#e8f3ed", warnSoft: "#fcf1e9" })) {
    const ratio = (luminance(background) + .05) / (luminance(foreground) + .05);
    t.diagnostic(`${foreground} on ${name} ${background}: ${ratio.toFixed(2)}:1`);
    assert.ok(ratio >= 4.5);
  }
});
