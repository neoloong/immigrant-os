import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/calendar.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { calendarFile: scopedCalendarFile } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const calendarFile = (plan, extras) => scopedCalendarFile("test-profile", plan, extras);

const action = (changes = {}) => ({
  id: "action:2028-03-01", dueDate: "2028-03-01", opensAt: "2028-02-29",
  title: "Review saved date", description: "Saved record",
  source: { url: "https://www.uscis.gov/i-765" }, completed: false,
  ...changes,
});
const unfold = (value) => value.replace(/\r\n[ \t]/g, "");

// A small output-side reader: checks the exported component grammar and property
// cardinality without sharing any escaping, date, or folding code with the writer.
function readCalendar(value) {
  assert.ok(value.endsWith("\r\n"));
  assert.doesNotMatch(value.replaceAll("\r\n", ""), /[\r\n]/, "only CRLF delimiters");
  const stack = [];
  let calendar;
  for (const line of unfold(value).slice(0, -2).split("\r\n")) {
    if (line.startsWith("BEGIN:")) {
      const name = line.slice(6);
      const parent = stack.at(-1);
      assert.equal(parent?.name, { VCALENDAR: undefined, VEVENT: "VCALENDAR", VALARM: "VEVENT" }[name]);
      assert.ok(["VCALENDAR", "VEVENT", "VALARM"].includes(name));
      const component = { name, properties: [], children: [] };
      if (parent) parent.children.push(component);
      else { assert.equal(calendar, undefined); calendar = component; }
      stack.push(component);
    } else if (line.startsWith("END:")) {
      assert.equal(stack.pop()?.name, line.slice(4));
    } else {
      assert.ok(stack.length > 0);
      assert.match(line, /^[A-Z-]+(?:;[^:]*)?:/);
      stack.at(-1).properties.push(line);
    }
  }
  assert.equal(stack.length, 0);
  assert.equal(calendar?.name, "VCALENDAR");
  assert.equal(property(calendar, "VERSION"), "2.0");
  assert.equal(property(calendar, "PRODID"), "-//Immigrant OS//Action plan//EN");
  return calendar;
}
function property(component, name) {
  const matches = component.properties.filter((line) => line.startsWith(`${name}:`));
  assert.equal(matches.length, 1, `${component.name} has exactly one ${name}`);
  return matches[0].slice(name.length + 1);
}
const events = (value) => readCalendar(value).children;
const uids = (value) => events(value).map((event) => property(event, "UID"));

function decodeText(value) {
  assert.doesNotMatch(value, /[\r\n]/);
  let result = "";
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\") {
      const escaped = value[++i];
      assert.ok(["\\", ";", ",", "n", "N"].includes(escaped), "valid TEXT escape");
      result += /[nN]/.test(escaped) ? "\n" : escaped;
    } else {
      assert.ok(![",", ";"].includes(value[i]), "TEXT separators must be escaped");
      result += value[i];
    }
  }
  return result;
}

test("RFC calendar structure, required event properties, UTC DTSTAMP and DISPLAY alarm grammar", () => {
  const before = Date.now();
  const output = calendarFile({ items: [action()] }, [action({ id: "extra" })]);
  const after = Date.now();
  const all = events(output);
  assert.equal(all.length, 3);
  for (const [index, event] of all.entries()) {
    assert.ok(property(event, "UID"));
    const stamp = property(event, "DTSTAMP");
    assert.match(stamp, /^\d{8}T\d{6}Z$/);
    const stampMs = Date.parse(stamp.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"));
    assert.ok(stampMs >= Math.floor(before / 1000) * 1000 && stampMs <= after);
    assert.match(property(event, "DTSTART;VALUE=DATE"), /^\d{8}$/);
    assert.match(property(event, "DTEND;VALUE=DATE"), /^\d{8}$/);
    const expected = index === 1 ? ["PT9H"] : ["-P6DT15H", "PT9H"];
    assert.deepEqual(event.children.map((alarm) => property(alarm, "TRIGGER;RELATED=START")), expected);
    for (const alarm of event.children) {
      assert.equal(alarm.name, "VALARM");
      assert.equal(alarm.properties.length, 3);
      assert.equal(alarm.children.length, 0);
      assert.equal(property(alarm, "ACTION"), "DISPLAY");
      assert.equal(decodeText(property(alarm, "DESCRIPTION")), decodeText(property(event, "SUMMARY")));
      assert.match(property(alarm, "TRIGGER;RELATED=START"), /^-?P(?:\d+D)?T\d+H$/);
    }
  }
  assert.equal(new Set(all.map((event) => property(event, "DTSTAMP"))).size, 1);
});

test("RFC TEXT escaping preserves backslashes, separators, colon, Unicode and every newline form", () => {
  const text = "文件📅: \\n literal; comma,\rbare\nline\r\npair\nBEGIN:VEVENT\rEND:VCALENDAR";
  const normalized = "文件📅: \\n literal; comma,\nbare\nline\npair\nBEGIN:VEVENT\nEND:VCALENDAR";
  const all = events(calendarFile({ items: [action({ title: text, description: text, source: null })] }));
  assert.equal(all.length, 2);
  assert.equal(decodeText(property(all[0], "SUMMARY")), normalized);
  assert.equal(decodeText(property(all[0], "DESCRIPTION")), normalized);
  assert.equal(decodeText(property(all[1], "SUMMARY")), `${normalized} — planning window opens`);
  for (const event of all) for (const alarm of event.children) {
    assert.equal(decodeText(property(alarm, "DESCRIPTION")), decodeText(property(event, "SUMMARY")));
  }
});

test("75-octet folds round-trip ASCII, multibyte code points and long source URLs at every boundary", () => {
  const url = `https://www.uscis.gov/${"long-path/".repeat(30)}?a=1,b=2;c=3`;
  for (let padding = 0; padding < 76; padding++) {
    const title = "a".repeat(padding) + "é文📅".repeat(30);
    const output = calendarFile({ items: [action({ title, sources: [{ url }] })] });
    const physical = output.slice(0, -2).split("\r\n");
    assert.ok(physical.some((line) => line.startsWith(" ")), "long fields are folded");
    for (const line of physical) {
      assert.ok(Buffer.byteLength(line, "utf8") <= 75);
      // Fatal decoding and exact round-trip catch split surrogate pairs as well
      // as multibyte corruption; the leading folding space counts toward 75.
      assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(line)), line);
      assert.ok(!line.startsWith("\t"), "continuations use a space, not a tab");
      // The original content may itself start with a space. Exact unfolded
      // values below prove that only one folding space was inserted.
    }
    const all = events(output);
    assert.equal(decodeText(property(all[0], "SUMMARY")), title);
    assert.equal(decodeText(property(all[0], "DESCRIPTION")), `Saved record\n${url}`);
    assert.ok(decodeText(property(all[1], "DESCRIPTION")).endsWith(url));
  }
  for (const [length, expected] of [[67, "SUMMARY:" + "x".repeat(67)], [68, "SUMMARY:" + "x".repeat(67) + "\r\n x"]]) {
    const output = calendarFile({ items: [action({ title: "x".repeat(length), opensAt: null })] });
    assert.ok(output.includes(expected + "\r\n"));
  }
});

test("UIDs remain stable across snapshots and text edits, and distinct across actions and windows", () => {
  const ids = ["action", "action:window", "action%3Awindow", "person:action", "文件📅", "comma,semi;slash\\"];
  const items = ids.map((id) => action({ id }));
  const first = uids(calendarFile({ items }));
  const edited = uids(calendarFile({ items: items.map((item) => ({ ...item, title: "Changed", description: "Changed", opensAt: "2028-02-28" })) }));
  assert.deepEqual(first, edited);
  assert.equal(first.length, ids.length * 2);
  assert.equal(new Set(first).size, first.length);
  assert.ok(first.every((uid) => uid.endsWith(":profile:test-profile@immigrantos")));
});

test("DATE events have an exclusive next-day end across leap, month, year and DST boundaries", () => {
  for (const [day, end] of [
    ["2028-02-28", "20280229"], ["2028-02-29", "20280301"], ["2100-02-28", "21000301"],
    ["2028-04-30", "20280501"], ["2028-12-31", "20290101"],
    ["2028-03-12", "20280313"], ["2028-11-05", "20281106"], ["0099-12-31", "01000101"],
  ]) {
    const [event] = events(calendarFile({ items: [action({ dueDate: day, opensAt: null })] }));
    assert.equal(property(event, "DTSTART;VALUE=DATE"), day.replaceAll("-", ""));
    assert.equal(property(event, "DTEND;VALUE=DATE"), end);
    assert.ok(event.properties.every((line) => !line.includes("TZID")));
  }
});

test("the final four-digit date uses the RFC implicit one-day duration without an invalid DTEND", () => {
  const all = events(calendarFile({ items: [action({ dueDate: "9999-12-31", opensAt: "9999-12-30" })] }));
  assert.equal(property(all[0], "DTSTART;VALUE=DATE"), "99991231");
  assert.ok(!all[0].properties.some((line) => /^(DTEND|DURATION)[;:]/.test(line)));
  assert.equal(property(all[1], "DTEND;VALUE=DATE"), "99991231");
});

const invalidDates = [null, undefined, "", "not-a-date", "2027-02-29", "2028-02-30", "2028-04-31", "2028-13-01", "2028-00-01", "2028-01-00", "2028-3-01", "20280301", " 2028-03-01", "2028-03-01T00:00:00Z", "2028-03-01\r\nBEGIN:VEVENT", "+010000-01-01"];

test("invalid/missing due dates are omitted with their windows, without throwing or losing valid events", () => {
  for (const dueDate of invalidDates) {
    const all = events(calendarFile({ items: [action({ id: "invalid", dueDate }), action({ id: "valid", opensAt: null })] }));
    assert.deepEqual(all.map((event) => property(event, "UID")), ["valid:profile:test-profile@immigrantos"], String(dueDate));
  }
});

test("invalid/missing extra dates are omitted without throwing or losing valid plan events", () => {
  for (const dueDate of invalidDates) {
    const output = calendarFile({ items: [action({ id: "valid", opensAt: null })] }, [action({ id: "invalid-extra", dueDate })]);
    assert.deepEqual(uids(output), ["valid:profile:test-profile@immigrantos"], String(dueDate));
  }
});

test("invalid, equal and later planning-window dates never emit a window", () => {
  for (const opensAt of [...invalidDates, "2028-03-01", "2028-03-02"]) {
    const output = calendarFile({ items: [action({ opensAt })] });
    assert.deepEqual(uids(output), ["action%3A2028-03-01:profile:test-profile@immigrantos"], String(opensAt));
  }
});

test("omitted invalid dates do not reserve a UID before a later valid event", () => {
  const output = calendarFile({ items: [action({ dueDate: "2027-02-29" }), action()] });
  const all = events(output);
  assert.equal(all.length, 2);
  assert.equal(property(all[0], "DTSTART;VALUE=DATE"), "20280301");
});

test("duplicate plan and extra UIDs collapse first-wins while distinct same-day actions remain", () => {
  const original = action();
  const duplicate = action({ title: "Do not replace" });
  const output = calendarFile({ items: [original, duplicate, action({ id: "same-day" })] }, [duplicate, action({ id: "extra" }), action({ id: "extra", title: "Do not replace" })]);
  assert.equal(uids(output).length, 5);
  assert.equal(new Set(uids(output)).size, 5);
  assert.doesNotMatch(output, /Do not replace/);
});

test("empty, completed and dateless plans contain no invented events or alarms; extras still export", () => {
  for (const items of [[], [action({ completed: true })], [action({ dueDate: null })]]) {
    // No component means no export.
    assert.equal(calendarFile({ items }), null);
    const all = events(calendarFile({ items }, [action({ id: "extra" })]));
    assert.equal(all.length, 1);
    assert.equal(all[0].children.length, 2);
  }
});
