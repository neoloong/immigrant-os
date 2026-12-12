import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/calendar.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { calendarFile: scopedCalendarFile } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const calendarFile = (plan, extras) => scopedCalendarFile("test-profile", plan, extras);

test("calendar is an all-day snapshot of open dated actions with safe UTF-8 folding", () => {
  const base = { id: "ead:2028-02-29", dueDate: "2028-02-29", title: "Date, review; needed", description: "文件".repeat(60) + "\nReview", source: { url: "https://www.uscis.gov/" }, completed: false };
  const value = calendarFile({ items: [base, { ...base, id: "done", completed: true }, { ...base, id: "no-date", dueDate: null }] });
  const unfolded = value.replace(/\r\n /g, "");
  assert.equal((value.match(/BEGIN:VEVENT/g) ?? []).length, 1);
  assert.match(unfolded, /DTSTART;VALUE=DATE:20280229\r\nDTEND;VALUE=DATE:20280301/);
  assert.ok(unfolded.includes("SUMMARY:Date\\, review\\; needed"));
  assert.ok(unfolded.includes("\\nReview"));
  assert.ok(value.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
});

const base = {
  id: "ead:2028-03-01", dueDate: "2028-03-01", opensAt: "2028-02-29",
  title: "Review, 文件; \\record\nnext", description: "Saved, date; \\record\nreview",
  source: { url: "https://www.uscis.gov/i-765" },
  sources: [{ url: "https://www.uscis.gov/i-765" }, { url: "https://www.uscis.gov/forms" }],
  completed: false,
};
const events = (value) => (value ?? "").replace(/\r\n /g, "").match(/BEGIN:VEVENT\r\n[\s\S]*?END:VEVENT/g) ?? [];
const uid = (event) => event.match(/\r\nUID:([^\r]+)/)[1];
const triggers = (event) => [...event.matchAll(/TRIGGER;RELATED=START:([^\r]+)/g)].map((m) => m[1]);

test("profile-scoped UIDs and event text stay stable; window UIDs are stable and cannot collide with encoded due ids", () => {
  const collision = { ...base, id: `${base.id}:window`, opensAt: null };
  const first = events(calendarFile({ items: [base, collision] }));
  const second = events(calendarFile({ items: [base, collision] }));
  assert.deepEqual(first.map(uid), second.map(uid));
  assert.deepEqual(first.map(uid), ["ead%3A2028-03-01:profile:test-profile@immigrantos", "ead%3A2028-03-01:window:profile:test-profile@immigrantos", "ead%3A2028-03-01%3Awindow:profile:test-profile@immigrantos"]);
  assert.ok(first[0].includes("SUMMARY:Review\\, 文件\\; \\\\record\\nnext\r\n"));
  assert.ok(first[0].includes("DESCRIPTION:Saved\\, date\\; \\\\record\\nreview\\nhttps://www.uscis.gov/i-765\\nhttps://www.uscis.gov/forms\r\n"));
  assert.ok(first[1].includes("SUMMARY:Review\\, 文件\\; \\\\record\\nnext — planning window opens\r\n"));
  assert.ok(first[1].includes("DESCRIPTION:Immigrant OS's planning window opens for: Review\\, 文件\\; \\\\record\\nnext\\nSaved plan date: 2028-03-01\\n"));
  assert.match(first[1], /not an official filing window or deadline/);
  for (const source of base.sources) assert.ok(first[1].includes(source.url));
});

test("only strictly earlier planning windows export; completed and dateless actions export neither event", () => {
  for (const [opensAt, count] of [["2028-02-29", 2], ["2028-03-01", 1], ["2028-03-02", 1], [null, 1]]) {
    assert.equal(events(calendarFile({ items: [{ ...base, opensAt }] })).length, count);
  }
  assert.deepEqual(events(calendarFile({ items: [{ ...base, completed: true }, { ...base, dueDate: null }] })), []);
});

test("due and extra events have two relative morning alarms; planning windows have one", () => {
  const extra = { id: "i539:2028-03-01", dueDate: base.dueDate, title: "Extra, date", description: "Extra", source: base.source };
  const all = events(calendarFile({ items: [base] }, [extra]));
  assert.equal(all.length, 3);
  assert.deepEqual(all.map(triggers), [["-P6DT15H", "PT9H"], ["PT9H"], ["-P6DT15H", "PT9H"]]);
  assert.deepEqual(all.map((e) => (e.match(/BEGIN:VALARM/g) ?? []).length), [2, 1, 2]);
  for (const event of all) {
    for (const alarm of event.match(/BEGIN:VALARM[\s\S]*?END:VALARM/g)) {
      assert.match(alarm, /ACTION:DISPLAY\r\nDESCRIPTION:.+/);
      assert.doesNotMatch(alarm, /VALUE=DATE-TIME|TRIGGER[^\r]*Z/);
    }
  }
  assert.ok(all[0].includes("ACTION:DISPLAY\r\nDESCRIPTION:Review\\, 文件\\; \\\\record\\nnext\r\n"));
  // Relative to midnight: six days + fifteen hours earlier is seven days ago at 09:00.
  const start = Date.parse("2028-03-01T00:00:00Z");
  assert.equal(new Date(start - (6 * 24 + 15) * 3600_000).toISOString(), "2028-02-23T09:00:00.000Z");
  assert.equal(new Date(start + 9 * 3600_000).toISOString(), "2028-03-01T09:00:00.000Z");
});

test("duplicate UIDs collapse with first occurrence winning for plan and extra events", () => {
  const duplicate = { ...base, title: "Must not replace first" };
  const extra = { ...base, id: "extra", opensAt: undefined };
  const all = events(calendarFile({ items: [base, duplicate] }, [duplicate, extra, { ...extra, title: "Must not replace extra" }]));
  assert.equal(all.length, 3);
  assert.equal(new Set(all.map(uid)).size, 3);
  assert.doesNotMatch(all.join(""), /Must not replace/);
});

test("extra events never emit planning windows even when they carry opensAt", () => {
  // Deliberately retain plan-shaped fields to exercise a future extra-event shape.
  const extra = { ...base, id: "extra-with-opensAt" };
  const all = events(calendarFile({ items: [base] }, [extra]));
  assert.deepEqual(all.map(uid), [
    "ead%3A2028-03-01:profile:test-profile@immigrantos",
    "ead%3A2028-03-01:window:profile:test-profile@immigrantos",
    "extra-with-opensAt:profile:test-profile@immigrantos",
  ]);
  assert.deepEqual(triggers(all[2]), ["-P6DT15H", "PT9H"]);
});

test("window and due DTEND cross leap days and year boundaries; all new text folds to 75 UTF-8 octets", () => {
  for (const [opensAt, dueDate, windowEnd, dueEnd] of [
    ["2028-02-29", "2028-12-31", "20280301", "20290101"],
    ["2027-12-31", "2028-02-29", "20280101", "20280301"],
  ]) {
    const value = calendarFile({ items: [{ ...base, opensAt, dueDate, title: "文件📅,;\\\n".repeat(60) }] });
    const [due, window] = events(value);
    assert.match(due, new RegExp(`DTSTART;VALUE=DATE:${dueDate.replaceAll("-", "")}\\r\\nDTEND;VALUE=DATE:${dueEnd}`));
    assert.match(window, new RegExp(`DTSTART;VALUE=DATE:${opensAt.replaceAll("-", "")}\\r\\nDTEND;VALUE=DATE:${windowEnd}`));
    assert.ok(value.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
    assert.ok(window.includes("文件📅\\,\\;\\\\\\n".repeat(60)));
  }
});
