import assert from "node:assert/strict";
import test from "node:test";
import { readFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importTs } from "./helpers/ts-module.mjs";

const { caseRecheckCalendar, localToday, recheckDateError, RECHECK_COPY: C } = await importTs("lib/case-recheck.ts");
const { calendarFile } = await importTs("lib/calendar.ts");
const now = new Date(2026, 11, 12, 23, 59);
const unfold = value => value.replace(/\r\n /g, "");
test("re-check export is one private all-day event with only a same-day DISPLAY alarm", () => {
  const output = caseRecheckCalendar("2026-12-13", "random-test-id", now);
  const text = unfold(output);
  assert.equal((text.match(/BEGIN:VEVENT/g) ?? []).length, 1);
  assert.equal((text.match(/BEGIN:VALARM/g) ?? []).length, 1);
  assert.match(text, /UID:random-test-id:profile:recheck@immigrantos\r\n/);
  assert.match(text, /DTSTAMP:\d{8}T\d{6}Z\r\n/);
  assert.match(text, /DTSTART;VALUE=DATE:20261213\r\nDTEND;VALUE=DATE:20261214/);
  assert.match(text, /SUMMARY:Review saved records\r\n/);
  assert.match(text, /TRIGGER;RELATED=START:PT9H\r\nACTION:DISPLAY\r\nDESCRIPTION:Review saved records/);
  assert.match(text, /You chose 2026-12-13/);
  assert.match(text, /https:\/\/egov.uscis.gov\/processing-times\//);
  assert.doesNotMatch(text, /I-485|IOE0123456789|Synthetic Person|receipt|nickname|-P6DT15H/);
  assert.doesNotMatch(output.replaceAll("\r\n", ""), /[\r\n]/);
  for (const line of output.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75);
  assert.ok(output.endsWith("END:VCALENDAR\r\n"));
});
test("blank, impossible, injected and past dates fail without rolling forward", () => {
  for (const date of ["", "2026-02-29", "2026-02-30", "2026-13-01", "2026-1-01", "0000-01-01", "10000-01-01", "2026-12-13T00:00:00Z", "2026-12-13\r\nBEGIN:VEVENT", " 2026-12-13"]) {
    assert.equal(recheckDateError(date, now), C.invalid, date);
    assert.throws(() => caseRecheckCalendar(date, "id", now), { message: C.invalid });
  }
  assert.equal(recheckDateError("2026-12-11", now), C.past);
  assert.throws(() => caseRecheckCalendar("2026-12-11", "id", now), { message: C.past });
});
test("today uses the local calendar day, and leap/year-end dates retain their chosen day", () => {
  for (const hour of [0, 23]) assert.equal(recheckDateError("2026-12-12", new Date(2026, 11, 12, hour)), null);
  for (const [date, end] of [["2028-02-29", "20280301"], ["2026-12-31", "20270101"], ["2027-03-14", "20270315"]]) {
    const text = unfold(caseRecheckCalendar(date, "id", now));
    assert.match(text, new RegExp(`DTSTART;VALUE=DATE:${date.replaceAll("-", "")}`));
    assert.match(text, new RegExp(`DTEND;VALUE=DATE:${end}`));
  }
  assert.doesNotMatch(caseRecheckCalendar("9999-12-31", "id", now), /DTEND/);
});
test("same-day extras reuse TEXT escaping, UTF-8 folding and injection-safe UIDs", () => {
  const text = "记录📅,semi;slash\\\r\nBEGIN:VEVENT\rEND:VCALENDAR";
  const output = calendarFile("generic", { items: [] }, [{ id: "random\r\nBEGIN:VEVENT", dueDate: "2028-02-29", title: text, description: text, source: { url: "https://example.test/" }, reminder: "same-day" }]);
  const raw = unfold(output);
  assert.equal((raw.match(/\r\nBEGIN:VEVENT\r\n/g) ?? []).length, 1);
  assert.ok(raw.includes("SUMMARY:记录📅\\,semi\\;slash\\\\\\nBEGIN:VEVENT\\nEND:VCALENDAR\r\n"));
  assert.match(raw, /UID:random%0D%0ABEGIN%3AVEVENT/);
  const uid = value => unfold(value).match(/^UID:.*$/m)[0];
  assert.notEqual(uid(caseRecheckCalendar("2026-12-13", "one", now)), uid(caseRecheckCalendar("2026-12-13", "two", now)));
});
test("existing plan/extra exports without a reminder setting keep both seven-day and same-day alarms", () => {
  const raw = unfold(calendarFile("generic", { items: [] }, [{ id: "extension", dueDate: "2027-03-14", title: "Synthetic extra", description: "Synthetic", source: { url: "https://example.test/" } }]));
  assert.equal((raw.match(/BEGIN:VALARM/g) ?? []).length, 2);
  assert.match(raw, /TRIGGER;RELATED=START:-P6DT15H\r\n/);
  assert.match(raw, /TRIGGER;RELATED=START:PT9H\r\n/);
});
test("localToday is the local calendar day", () => {
  assert.equal(localToday(new Date(2026, 11, 12, 0, 0)), "2026-12-12");
  assert.equal(localToday(new Date(2026, 11, 12, 23, 59)), "2026-12-12");
  assert.equal(localToday(new Date(2028, 1, 29, 12)), "2028-02-29");
});
test("reminder copy keeps user choice, uncertainty, legal boundary and delivery limits explicit", () => {
  for (const phrase of ["date you choose for yourself", "not a USCIS date or a legal deadline", "does not know when USCIS will act or whether an inquiry is available", "not legal advice", "not affiliated"]) assert.ok(C.boundary.includes(phrase));
  for (const phrase of ["no earlier alert", "passed today", "not guaranteed", "not saved", "Remove unwanted copies"]) assert.ok(C.hint.includes(phrase));
  assert.equal(C.link, "USCIS processing-times tool (new tab)");
  assert.doesNotMatch(JSON.stringify(C), /overdue|days late|eligible|you should check in|service request|will be approved/i);
});

const root = resolve(import.meta.dirname, "..");
await mkdir(join(root, "node_modules/.cache"), { recursive: true });
const temp = await mkdtemp(join(root, "node_modules/.cache/recheck-"));
let component;
try {
  const source = await readFile(join(root, "app/case-recheck-reminder.tsx"), "utf8");
  const contents = source.replace('import { useId, useState, type FormEvent } from "react";', 'import type { FormEvent } from "react";') + `
let states = [], cursor = 0;
function useId() { return "test-recheck"; }
function useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], value => { states[i] = value; }]; }
export function reset() { states = []; cursor = 0; }
export function render() { cursor = 0; return CaseRecheckReminder(); }
`;
  await build({ stdin: { contents, loader: "tsx", resolveDir: join(root, "app") }, bundle: true, platform: "node", format: "esm", jsx: "automatic", packages: "external", outfile: join(temp, "component.mjs") });
  component = await import(pathToFileURL(join(temp, "component.mjs")).href);
} finally { await rm(temp, { recursive: true, force: true }); }
function nodes(node) { return !node || typeof node !== "object" ? [] : [node, ...React.Children.toArray(node.props?.children).flatMap(nodes)]; }
const find = (tree, type) => nodes(tree).find(node => node.type === type);
const submit = () => find(component.render(), "form").props.onSubmit({ preventDefault() {} });
const change = value => find(component.render(), "input").props.onChange({ target: { value } });
test("re-check UI starts empty and exposes honest blank/past errors beside the field", () => {
  component.reset();
  assert.equal(find(component.render(), "input").props.value, "");
  assert.equal(find(component.render(), "input").props.min, localToday());
  const anchor = find(component.render(), "a");
  assert.equal(anchor.props.children, C.link); assert.equal(anchor.props.target, "_blank");
  submit();
  assert.match(renderToStaticMarkup(component.render()), /role="alert">Choose a valid date/);
  change("2000-01-01"); submit();
  assert.equal(find(component.render(), "input").props.value, "2000-01-01");
  assert.equal(find(component.render(), "input").props["aria-invalid"], true);
  assert.ok(renderToStaticMarkup(component.render()).includes(C.past));
});
test("re-check UI downloads a generic file and tells the user to import it", async (t) => {
  component.reset();
  let blob, clicks = 0, removes = 0, revoked;
  const link = { click() { clicks++; }, remove() { removes++; } };
  t.mock.method(URL, "createObjectURL", value => { blob = value; return "blob:synthetic"; });
  t.mock.method(URL, "revokeObjectURL", value => { revoked = value; });
  t.mock.method(globalThis, "setTimeout", callback => { callback(); });
  const prior = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => link, body: { appendChild() {} } } });
  try {
    change("9999-12-31"); submit();
    assert.equal(clicks, 1); assert.equal(removes, 1); assert.equal(revoked, "blob:synthetic");
    assert.equal(link.download, "immigrant-os-recheck.ics");
    assert.equal(blob.type, "text/calendar;charset=utf-8");
    assert.match(await blob.text(), /DTSTART;VALUE=DATE:99991231/);
    assert.ok(renderToStaticMarkup(component.render()).includes(C.downloaded));
    t.mock.method(URL, "createObjectURL", () => { throw new Error("unavailable"); });
    submit();
    const html = renderToStaticMarkup(component.render());
    assert.ok(html.includes(C.failed)); assert.ok(!html.includes(C.downloaded));
  } finally { if (prior) Object.defineProperty(globalThis, "document", prior); else delete globalThis.document; }
});
test("each download gets a fresh UID, so a corrected date is not a duplicate event", async (t) => {
  component.reset();
  const blobs = [];
  t.mock.method(URL, "createObjectURL", value => { blobs.push(value); return "blob:synthetic"; });
  t.mock.method(URL, "revokeObjectURL", () => {});
  t.mock.method(globalThis, "setTimeout", callback => { callback(); });
  const prior = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } } });
  try {
    change("9999-12-20"); submit();
    change("9999-12-27"); submit();
    assert.equal(blobs.length, 2);
    const [first, second] = await Promise.all(blobs.map(blob => blob.text().then(unfold)));
    assert.match(first, /DTSTART;VALUE=DATE:99991220/); assert.match(second, /DTSTART;VALUE=DATE:99991227/);
    const uidOf = text => text.match(/^UID:.*$/m)[0];
    assert.notEqual(uidOf(first), uidOf(second));
    for (const text of [first, second]) assert.match(uidOf(text), /^UID:[0-9a-f-]{36}:profile:recheck@immigrantos$/);
  } finally { if (prior) Object.defineProperty(globalThis, "document", prior); else delete globalThis.document; }
});
