import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/calendar.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { calendarFile } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const item = { id: "same-date", dueDate: "2028-03-01", opensAt: "2028-02-29", title: "Review date", description: "Saved date", source: { url: "https://example.test/" }, completed: false };
const extra = { ...item, id: "extra" };
const uids = (ics) => [...ics.replace(/\r\n /g, "").matchAll(/^UID:([^\r]+)/gm)].map((m) => m[1]);

test("profile identity separates plan, window and extra UIDs and survives re-export", () => {
  const first = uids(calendarFile("person-a", { items: [item] }, [extra]));
  const second = uids(calendarFile("person-b", { items: [item] }, [extra]));
  assert.equal(first.length, 3);
  assert.equal(new Set([...first, ...second]).size, 6);
  assert.deepEqual(uids(calendarFile("person-a", { items: [{ ...item, title: "Edited" }] }, [extra])), first);
  // Encoding must prevent a profile/action boundary or window suffix collision.
  const pairs = [["a", "x:profile:b"], ["b:profile:a", "x"], ["a", "x:window"], ["a:window", "x"]];
  const adversarial = pairs.flatMap(([profile, id]) => uids(calendarFile(profile, { items: [{ ...item, id }] })));
  assert.equal(new Set(adversarial).size, adversarial.length);
});

test("zero surviving events explicitly means no export", () => {
  for (const items of [[], [{ ...item, completed: true }], [{ ...item, dueDate: null }], [{ ...item, dueDate: "2028-02-30" }]]) {
    assert.equal(calendarFile("person-a", { items }), null);
    assert.equal(uids(calendarFile("person-a", { items }, [extra])).length, 1);
  }
});

// Execute the actual web click handler with browser effects captured. This tests
// the no-download branch without a browser dependency or a duplicate handler.
const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
const handler = page.split("  const exportCalendar = () => {\n")[1].split("\n  };", 1)[0];
function clickExport(profile, plan, extensionEvents) {
  const messages = [], downloads = [], blobs = [], revoked = [];
  const URL = { createObjectURL(blob) { blobs.push(blob); return "blob:test"; }, revokeObjectURL(url) { revoked.push(url); } };
  const document = { createElement(tag) { assert.equal(tag, "a"); return { click() { downloads.push({ href: this.href, download: this.download }); } }; } };
  const window = { setTimeout(fn) { fn(); } };
  new Function("profile", "plan", "extensionEvents", "calendarFile", "notify", "URL", "document", "window", handler)(profile, plan, extensionEvents, calendarFile, (message) => messages.push(message), URL, document, window);
  return { messages, downloads, blobs, revoked };
}

test("web empty, completed, dateless and invalid plans show a message without downloading", () => {
  for (const plan of [null, { items: [] }, { items: [{ ...item, completed: true }] }, { items: [{ ...item, dueDate: null }] }, { items: [{ ...item, dueDate: "invalid" }] }]) {
    const result = clickExport({ id: "person-a" }, plan, []);
    assert.deepEqual(result.downloads, []);
    assert.deepEqual(result.blobs, []);
    assert.match(result.messages[0], /No dates to export yet/);
  }
  assert.match(clickExport({}, { items: [item] }, []).messages[0], /Save your details/);
});

test("web exports selected profile dates and extras with the existing file and success message", async () => {
  for (const plan of [{ items: [item] }, null]) {
    const result = clickExport({ id: "selected-person" }, plan, [extra]);
    assert.deepEqual(result.downloads, [{ href: "blob:test", download: "immigrant-os-dates.ics" }]);
    assert.equal(result.blobs[0].type, "text/calendar;charset=utf-8");
    const text = await result.blobs[0].text();
    assert.ok(uids(text).every((uid) => uid.endsWith(":profile:selected-person@immigrantos")));
    assert.equal(uids(text).length, plan ? 3 : 1);
    assert.match(result.messages[0], /Calendar downloaded: a snapshot/);
    assert.deepEqual(result.revoked, ["blob:test"]);
  }
});
