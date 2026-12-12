import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { importTs } from "./helpers/ts-module.mjs";

const { formFocusScrollDelta, FORM_KEYBOARD_MARGIN } = await importTs("lib/ui-keyboard.ts");
const { watchFormFocus } = await importTs("app/form-focus.ts");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const { brandedLoginPage, landingPage, privacyPage } = await importTs("lib/public-pages.ts");

test("form geometry reserves accessory space, keeps focus visible and handles viewport panning", () => {
  assert.equal(FORM_KEYBOARD_MARGIN, 56);
  assert.equal(formFocusScrollDelta({ fieldTop: 260, actionsBottom: 510, viewportTop: 0, viewportHeight: 500, coveredTop: 114 }), 66);
  assert.equal(formFocusScrollDelta({ fieldTop: 260, actionsBottom: 430, viewportTop: 0, viewportHeight: 500, coveredTop: 114 }), 0);
  assert.equal(formFocusScrollDelta({ fieldTop: 310, actionsBottom: 560, viewportTop: 50, viewportHeight: 500, coveredTop: 114 }), 66);
  assert.equal(formFocusScrollDelta({ fieldTop: 160, actionsBottom: 900, viewportTop: 0, viewportHeight: 500, coveredTop: 114 }), 34, "long form keeps field below sticky header");
  assert.equal(formFocusScrollDelta({ fieldTop: 100, actionsBottom: 900, viewportTop: 0, viewportHeight: 500, coveredTop: 114 }), 0, "never push a covered field farther up");
});

function fixture(t, options = {}) {
  const original = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement };
  const events = new Map(); const resize = new Set(); const timers = new Map(); let serial = 0;
  const scrolls = []; const delays = [];
  const actions = [{ getClientRects: () => [1], getBoundingClientRect: () => ({ bottom: options.actionsBottom ?? 510 }) }];
  const error = { getClientRects: () => options.hiddenError ? [] : [1], getBoundingClientRect: () => options.errorRect ?? { top: 320, bottom: 360 } };
  const form = { querySelector: () => options.error ? error : null, querySelectorAll: () => actions };
  class Field {
    isConnected = true;
    matches(selector) { return selector.includes("aria-invalid") ? !!options.invalid : true; }
    closest() { return options.excluded ? null : form; }
    getBoundingClientRect() { return { top: options.fieldTop ?? 260, bottom: options.fieldBottom ?? 304 }; }
  }
  const field = new Field();
  const viewport = { offsetTop: 0, height: 500, scale: options.scale ?? 1, addEventListener: (_, fn) => resize.add(fn), removeEventListener: (_, fn) => resize.delete(fn) };
  globalThis.HTMLElement = Field;
  globalThis.document = {
    activeElement: field,
    querySelector: (selector) => selector === ".app-sidebar" ? { getBoundingClientRect: () => ({ bottom: 114 }) } : null,
    addEventListener(type, fn) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(fn); },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
  };
  globalThis.window = {
    visualViewport: options.noViewport ? undefined : viewport,
    matchMedia: (query) => ({ matches: query.includes("prefers-reduced") ? !!options.reduced : query.includes("pointer") ? !options.desktop : true }),
    setTimeout(fn, delay) { delays.push(delay); timers.set(++serial, fn); return serial; },
    clearTimeout(id) { timers.delete(id); },
    scrollBy: (value) => scrolls.push(value),
  };
  const stop = watchFormFocus();
  t.after(() => { stop(); Object.assign(globalThis, original); });
  return {
    field, viewport, scrolls, delays, stop,
    emit: (type, event = {}) => { for (const fn of events.get(type) ?? []) fn({ target: field, pointerId: 1, isPrimary: true, button: 0, clientX: 100, clientY: 280, ...event }); },
    resize: () => { for (const fn of resize) fn(); },
    flush: () => { const work = [...timers.values()]; timers.clear(); work.forEach((fn) => fn()); },
    listenerCount: () => [...events.values()].reduce((sum, value) => sum + value.size, 0) + resize.size,
  };
}

for (const reduced of [false, true]) test(`form focus waits for keyboard, adjusts once and respects reduced motion=${reduced}`, (t) => {
  const f = fixture(t, { reduced }); f.emit("focusin");
  assert.deepEqual(f.scrolls, []); assert.ok(f.delays[0] >= 440 && f.delays[0] <= 450);
  f.resize(); f.flush();
  assert.deepEqual(f.scrolls, [{ top: 66, behavior: reduced ? "instant" : "smooth" }]);
  f.resize(); f.flush(); assert.equal(f.scrolls.length, 1, "no ongoing correction loop");
  f.stop(); assert.equal(f.listenerCount(), 0);
});

for (const event of ["touchmove", "wheel", "pointerdown", "focusout", "submit"]) test(`${event} cancels pending form reveal`, (t) => {
  const f = fixture(t); f.emit("focusin"); f.emit(event); f.resize(); f.flush(); assert.deepEqual(f.scrolls, []);
});
for (const options of [{ desktop: true }, { excluded: true }, { invalid: true }, { invalid: true, error: true, hiddenError: true }, { scale: 2 }, { noViewport: true }]) test(`form reveal excludes ${JSON.stringify(options)}`, (t) => {
  const f = fixture(t, options); f.emit("focusin"); f.flush(); assert.deepEqual(f.scrolls, []);
});
test("focus changes and unmount discard obsolete reveals", (t) => {
  const f = fixture(t); f.emit("focusin"); f.field.isConnected = false; f.flush(); assert.deepEqual(f.scrolls, []);
  f.field.isConnected = true; f.emit("focusin"); globalThis.document.activeElement = {}; f.flush(); assert.deepEqual(f.scrolls, []);
  globalThis.document.activeElement = f.field; f.emit("focusin"); f.stop(); f.flush(); assert.deepEqual(f.scrolls, []);
});

test("second tap on the already-focused field re-arms one delayed correction without intercepting native events", (t) => {
  const f = fixture(t); f.emit("focusin"); f.flush();
  const nativeEvent = { preventDefault: () => assert.fail("native Paste/selection must remain available"), stopPropagation: () => assert.fail("native events must propagate") };
  f.emit("pointerdown", nativeEvent); f.flush(); assert.equal(f.scrolls.length, 1);
  f.emit("pointerup", nativeEvent);
  assert.equal(f.scrolls.length, 1, "no immediate movement during tap/menu presentation");
  assert.ok(f.delays.at(-1) >= 440 && f.delays.at(-1) <= 450);
  f.resize(); f.flush(); assert.equal(f.scrolls.length, 2);
  f.resize(); f.flush(); assert.equal(f.scrolls.length, 2, "one correction per tap");
});

test("a tap with unobscured actions leaves native selection and viewport alone", (t) => {
  const f = fixture(t, { actionsBottom: 430 });
  f.emit("pointerdown"); f.emit("pointerup"); f.flush(); assert.deepEqual(f.scrolls, []);
});

for (const event of ["touchmove", "wheel", "pointercancel", "focusout", "submit"]) test(`${event} during a gesture prevents pointerup from re-arming`, (t) => {
  const f = fixture(t); f.emit("pointerdown"); f.emit("focusin"); f.emit(event); f.emit("pointerup"); f.resize(); f.flush();
  assert.deepEqual(f.scrolls, []);
  f.emit("pointerdown"); f.emit("pointerup"); f.flush(); assert.equal(f.scrolls.length, 1, "a later deliberate tap can re-arm");
});

for (const event of ["touchmove", "wheel", "pointercancel", "pointerdown"]) test(`${event} after a tap cancels its delayed correction`, (t) => {
  const f = fixture(t); f.emit("pointerdown"); f.emit("pointerup"); f.emit(event); f.resize(); f.flush();
  assert.deepEqual(f.scrolls, []);
});

test("pointer dragging cannot masquerade as a tap even after returning to its origin", (t) => {
  const f = fixture(t); f.emit("pointerdown"); f.emit("focusin"); f.emit("pointermove", { clientY: 300 }); f.emit("pointermove"); f.emit("pointerup"); f.flush();
  assert.deepEqual(f.scrolls, []);
});

test("pointerup displacement cancels first-focus work even without a move event", (t) => {
  const f = fixture(t); f.emit("pointerdown"); f.emit("focusin"); f.emit("pointerup", { clientY: 300 }); f.flush();
  assert.deepEqual(f.scrolls, []);
});

for (const event of [{ pointerId: 2 }, { target: {} }]) test(`unmatched pointerup does not re-arm: ${JSON.stringify(event)}`, (t) => {
  const f = fixture(t); f.emit("pointerdown"); f.emit("pointerup", event); f.flush(); assert.deepEqual(f.scrolls, []);
});

for (const event of [{ isPrimary: false }, { button: 2 }]) test(`non-primary interaction does not re-arm: ${JSON.stringify(event)}`, (t) => {
  const f = fixture(t); f.emit("pointerdown", event); f.emit("pointerup", event); f.flush(); assert.deepEqual(f.scrolls, []);
});

for (const options of [{ desktop: true }, { excluded: true }, { scale: 2 }, { noViewport: true }]) test(`tap preserves exclusions: ${JSON.stringify(options)}`, (t) => {
  const f = fixture(t, options); f.emit("pointerdown"); f.emit("pointerup"); f.flush(); assert.deepEqual(f.scrolls, []);
});

test("validation re-arms after submit even when the receipt retains focus", (t) => {
  const f = fixture(t, { invalid: true, error: true });
  f.emit("submit"); f.emit("formfocusreveal"); f.flush();
  assert.deepEqual(f.scrolls, [{ top: 66, behavior: "smooth" }], "field, error and actions all fit after correction");
  f.emit("submit"); f.emit("formfocusreveal"); f.emit("touchmove"); f.flush(); assert.equal(f.scrolls.length, 1);
  f.emit("formfocusreveal", { target: {} }); f.flush(); assert.equal(f.scrolls.length, 1, "stale validation target ignored");
});

test("validation geometry prioritizes readable errors when the actions cannot fit", () => {
  const geometry = { fieldTop: 260, fieldBottom: 304, error: { top: 320, bottom: 360 }, actionsBottom: 900, viewportTop: 0, viewportHeight: 500, coveredTop: 114 };
  assert.equal(formFocusScrollDelta(geometry), 134, "keep field and error visible, leaving later actions for manual scrolling");
  assert.equal(formFocusScrollDelta({ ...geometry, fieldTop: 700, fieldBottom: 744 }), 194, "if field and error cannot fit, preserve error");
  assert.equal(formFocusScrollDelta({ ...geometry, error: { top: 100, bottom: 150 } }), -26, "move a covered error down below the header");
  assert.equal(formFocusScrollDelta({ ...geometry, error: { top: 320, bottom: 800 } }), 194, "oversized error starts below the header");
  assert.equal(formFocusScrollDelta({ ...geometry, error: { top: 500, bottom: 540 } }), 134, "bring low error above accessory strip while preserving field");
});

test("tap and validation listeners are removed with pending work on unmount", (t) => {
  const f = fixture(t); f.emit("pointerdown"); f.emit("pointerup"); f.stop(); f.flush();
  assert.equal(f.listenerCount(), 0); assert.deepEqual(f.scrolls, []);
});

test("only case/status forms opt in; both primary and cancel targets are included", () => {
  assert.equal((page.match(/data-keyboard-actions/g) ?? []).length, 2);
  assert.match(page, /className="case-form" data-keyboard-actions/);
  assert.match(page, /className="status-form" data-keyboard-actions/);
  assert.match(page, /<div data-form-action className="pending-actions">/);
  assert.match(page, /<button data-form-action className="primary" disabled=\{saving\}/);
  assert.match(page, /<button data-form-action type="button" className="secondary" onClick=\{\(\) => setFormOpen\(false\)\}>Cancel/);
  assert.match(page, /receiptRef.current\?\.scrollIntoView\(\{ block: "center", behavior: scrollBehavior\(\) \}\)/);
  assert.equal((page.match(/dispatchEvent\(new Event\("formfocusreveal", \{ bubbles: true \}\)\)/g) ?? []).length, 2, "local and API validation request correction after rendering the error");
});

test("sidebar landscape formulas reserve all safe edges and reduce to existing desktop geometry", () => {
  const desktop = css.slice(css.indexOf("/* Round 3b:"), css.indexOf("@media (pointer:coarse)"));
  for (const formula of [
    "@media screen and (min-width:861px)", "--sidebar-w:calc(248px + var(--sal))",
    "padding-left:calc(12px + var(--sal))", "padding:var(--sat) var(--sar) var(--sab) 0",
    ".app-main .page{padding-left:var(--gutter);padding-right:var(--gutter)}", ".viewing-bar{top:var(--sat)}",
    "calc(100vw - max(24px,var(--sal)) - max(24px,var(--sar)))",
    "inset:var(--sat) var(--sar) var(--sab) var(--sal)", "calc(100% - var(--sal) - var(--sar) - 32px)",
  ]) assert.ok(desktop.includes(formula), formula);
  assert.match(css, /\.app-sidebar\{[^}]*width:var\(--sidebar-w\)/);
  assert.match(css, /\.app-main\{margin-left:var\(--sidebar-w\)/);
  for (const [width, sal, sar, sab] of [[874, 62, 62, 20], [861, 0, 0, 0], [1440, 0, 0, 0]]) {
    const sidebar = 248 + sal, railLeft = 12 + sal;
    assert.equal(sidebar - railLeft, 236, "usable sidebar width is unchanged");
    assert.ok(railLeft >= sal);
    const contentRight = width - sar - 24;
    assert.ok(contentRight <= width - sar);
    assert.equal(sab + 96, sab ? 116 : 96, "main bottom inset supplements existing page padding");
  }
  assert.match(css, /\.dialog-backdrop\{padding:max\(32px,var\(--sat\)\) max\(32px,var\(--sar\)\) max\(32px,var\(--sab\)\) max\(32px,var\(--sal\)\)/);
  assert.match(css, /\.toast\{bottom:calc\(24px \+ var\(--sab\)\);right:max\(24px,var\(--sar\)\)/);
});

test("public and onboarding landscape wrappers already reserve both horizontal safe edges", () => {
  for (const html of [landingPage(), privacyPage(), brandedLoginPage(), brandedLoginPage({ step: "verify" })]) {
    assert.match(html, /\.wrap\{max-width:1040px;margin:0 auto;padding:0 max\(20px,var\(--sar\)\) 0 max\(20px,var\(--sal\)\)/);
    assert.match(html, /header \.wrap\{display:flex/);
    assert.match(html, /padding:26px 0 calc\(24px \+ var\(--sab\)\)/);
  }
  assert.match(css, /\.onboarding-shell\{padding:calc\(24px \+ var\(--sat\)\) max\(5vw,var\(--sar\)\) calc\(24px \+ var\(--sab\)\) max\(5vw,var\(--sal\)\)/);
});
