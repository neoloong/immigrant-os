import assert from "node:assert/strict";
import test from "node:test";
import { importTs } from "./helpers/ts-module.mjs";
const { buildDateReminders, REMINDER_ID_START, MAX_DATE_REMINDERS } = await importTs("lib/date-notifications.ts");
const native = await importTs("lib/native-notifications.ts");
const at = (year, month, day, hour = 9) => new Date(year, month - 1, day, hour);
const profile = (passportExpirationDate, visaExpirationDate = null) => ({ passportExpirationDate, visaExpirationDate });

test("device reminders: use entered expiry dates only, local 9 a.m., seven days before and on date", () => {
  const { notifications, omitted } = buildDateReminders([{ ...profile("2027-04-15"), displayName: "Private name", receiptNumber: "IOE0000000000", i94ExpirationDate: "2027-01-01", priorityDate: "2027-02-01" }], at(2026, 12, 12));
  assert.deepEqual(notifications.map((n) => n.schedule.at), [at(2027, 4, 8), at(2027, 4, 15)]);
  assert.equal(omitted, 0); assert.equal(notifications[0].id, REMINDER_ID_START);
  for (const item of notifications) { assert.equal(item.isExactNotification, false); assert.match(item.body, /Planning reference only/); assert.doesNotMatch(JSON.stringify(item), /Private name|IOE|deadline|file by|eligible|passport|visa/i); }
});
test("device reminders: impossible dates, missing dates and past instants never schedule", () => {
  const plan = buildDateReminders([profile("2027-02-30"), profile("2027-13-01"), profile("0099-01-01"), profile(null, "bad"), profile("2026-01-01"), profile("2027-04-15")], at(2027, 4, 15, 10));
  assert.deepEqual(plan, { notifications: [], omitted: 0 });
  assert.deepEqual(buildDateReminders([profile("2027-04-15")], at(2027, 4, 10)).notifications.map((n) => n.schedule.at), [at(2027, 4, 15)]);
});
test("device reminders: deduplicate same-day family records and keep a deterministic bounded schedule", () => {
  const profiles = Array.from({ length: 80 }, (_, i) => profile(`2027-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + i % 28).padStart(2, "0")}`));
  const first = buildDateReminders(profiles.concat(profiles), at(2026, 1, 1));
  assert.equal(first.notifications.length, MAX_DATE_REMINDERS); assert.ok(first.omitted > 0);
  assert.deepEqual(first, buildDateReminders(profiles.reverse(), at(2026, 1, 1)));
  assert.equal(new Set(first.notifications.map((n) => n.id)).size, 60);
});
test("device reminders: calendar arithmetic across leap day, year rollover and DST", () => {
  const previous = process.env.TZ; process.env.TZ = "America/Los_Angeles";
  try {
    for (const [saved, expected] of [["2028-03-01", [2028, 2, 23]], ["2027-01-03", [2026, 12, 27]], ["2027-03-15", [2027, 3, 8]]]) {
      const result = buildDateReminders([profile(saved)], at(2026, 1, 1));
      assert.deepEqual(result.notifications[0].schedule.at, at(...expected));
      assert.equal(result.notifications[1].schedule.at.getHours(), 9);
    }
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

function device(t, permission = "granted") {
  const previous = globalThis.window; let pending = [{ id: 123 }, { id: REMINDER_ID_START }]; const calls = [];
  const plugin = {
    async checkPermissions() { calls.push("check"); return { display: permission }; },
    async requestPermissions() { calls.push("request"); return { display: "granted" }; },
    async getPending() { return { notifications: pending }; },
    async cancel({ notifications }) { calls.push("cancel"); const ids = notifications.map((n) => n.id); pending = pending.filter((n) => !ids.includes(n.id)); },
    async removeDeliveredNotificationsById({ ids }) { calls.push("delivered"); assert.equal(ids.length, 60); assert.ok(!ids.includes(123)); },
    async schedule({ notifications }) { calls.push("schedule"); pending.push(...notifications); },
  };
  globalThis.window = { Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { LocalNotifications: plugin } } };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  return { plugin, calls, pending: () => pending };
}
test("native bridge: web and old shells are unavailable and never request permission", async (t) => {
  const previous = globalThis.window; t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  for (const window of [undefined, {}, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: {} } }]) {
    globalThis.window = window; assert.equal(native.nativeNotifications(), null);
    assert.equal(await native.pendingDateReminders(), null); await native.clearDateReminders();
    await assert.rejects(native.replaceDateReminders([]), /unavailable/);
  }
});
test("native bridge: explicit opt-in prompts then replaces only reserved reminders", async (t) => {
  const d = device(t, "prompt");
  assert.equal(await native.pendingDateReminders(), 1); assert.deepEqual(d.calls, []);
  const reminders = buildDateReminders([profile("2027-04-15")], at(2026, 1, 1)).notifications;
  assert.equal(await native.replaceDateReminders(reminders), 2);
  assert.deepEqual(d.calls, ["check", "request", "cancel", "delivered", "schedule"]);
  assert.ok(d.pending().some((n) => n.id === 123));
  await native.clearDateReminders(); assert.deepEqual(d.pending(), [{ id: 123 }]);
});
test("native bridge: denied permission preserves current reminders and does not repeatedly prompt", async (t) => {
  const d = device(t, "denied");
  const reminders = buildDateReminders([profile("2027-04-15")], at(2026, 1, 1)).notifications;
  await assert.rejects(native.replaceDateReminders(reminders), /not allowed/); assert.deepEqual(d.calls, ["check"]);
  assert.equal(await native.pendingDateReminders(), 1);
});
test("native bridge: failures and partial schedules never report success; cleanup follows queued replacement", async (t) => {
  const d = device(t);
  d.plugin.schedule = async () => { throw Error("synthetic schedule failure"); };
  const reminders = buildDateReminders([profile("2027-04-15")], at(2026, 1, 1)).notifications;
  await assert.rejects(native.replaceDateReminders(reminders), /synthetic schedule failure/);
  d.plugin.schedule = async () => {};
  await assert.rejects(native.replaceDateReminders(reminders), /could not confirm/);
  const replacement = native.replaceDateReminders([]); const clearing = native.clearDateReminders();
  await Promise.all([replacement, clearing]); assert.equal(await native.pendingDateReminders(), 0);
});
test("native bridge: Android pending count excludes delivered notifications via getAll(SCHEDULED) or future schedule.at fallback", async (t) => {
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const past = new Date(Date.now() - 86_400_000);
  const future = new Date(Date.now() + 86_400_000 * 30);
  // 1. Android without getAll: getPending() returns both delivered (past) and future notifications.
  let androidStored = [
    { id: 123, schedule: { at: future.toISOString() } },
    { id: REMINDER_ID_START, schedule: { at: past.toISOString() } },
    { id: REMINDER_ID_START + 1, schedule: { at: past } },
    { id: REMINDER_ID_START + 2, schedule: { at: future.toISOString() } },
    { id: REMINDER_ID_START + 3, schedule: { at: future } },
  ];
  const calls = [];
  const basePlugin = {
    async checkPermissions() { return { display: "granted" }; },
    async requestPermissions() { return { display: "granted" }; },
    async getPending() { calls.push("getPending"); return { notifications: androidStored }; },
    async cancel({ notifications }) { const drop = notifications.map((n) => n.id); androidStored = androidStored.filter((n) => !drop.includes(n.id)); },
    async removeDeliveredNotificationsById() {},
    async schedule({ notifications }) { androidStored.push(...notifications); },
  };
  globalThis.window = { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android", Plugins: { LocalNotifications: basePlugin } } };
  assert.equal(await native.pendingDateReminders(), 2);
  assert.deepEqual(calls, ["getPending"]);

  // 2. Android with getAll: prefers getAll({ state: "SCHEDULED" }) over getPending().
  calls.length = 0;
  const getAllPlugin = {
    ...basePlugin,
    async getAll(options) {
      calls.push(`getAll:${options?.state ?? "ALL"}`);
      return {
        notifications: androidStored.filter((n) => {
          if (options?.state !== "SCHEDULED") return true;
          const time = n.schedule?.at instanceof Date ? n.schedule.at.getTime() : Date.parse(String(n.schedule?.at));
          return time > Date.now();
        }),
      };
    },
  };
  globalThis.window = { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android", Plugins: { LocalNotifications: getAllPlugin } } };
  assert.equal(await native.pendingDateReminders(), 2);
  assert.deepEqual(calls, ["getAll:SCHEDULED"]);

  // replaceDateReminders confirms scheduled count via getAll({ state: "SCHEDULED" }) on Android.
  const scheduled = [{ id: REMINDER_ID_START, title: "Review a saved date", body: "Planning reference only.", schedule: { at: future }, isExactNotification: false }];
  assert.equal(await native.replaceDateReminders(scheduled), 1);

  // 3. iOS with getAll also uses getAll({ state: "SCHEDULED" }) and counts pending reminders without schedule.at too.
  calls.length = 0;
  const iosPlugin = {
    ...basePlugin,
    async getAll(options) {
      calls.push(`ios:getAll:${options?.state ?? "ALL"}`);
      return { notifications: [{ id: 123 }, { id: REMINDER_ID_START }, { id: REMINDER_ID_START + 1, schedule: { at: future.toISOString() } }] };
    },
  };
  globalThis.window = { Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { LocalNotifications: iosPlugin } } };
  assert.equal(await native.pendingDateReminders(), 2);
  assert.deepEqual(calls, ["ios:getAll:SCHEDULED"]);
});
test("native bridge: empty refresh clears previous reminders without checking or requesting permission", async (t) => {
  for (const permission of ["prompt", "prompt-with-rationale", "denied"]) {
    const d = device(t, permission);
    assert.equal(await native.pendingDateReminders(), 1);
    assert.equal(await native.replaceDateReminders([]), 0);
    assert.deepEqual(d.calls, ["cancel", "delivered"], `no permission check/request for ${permission}`);
    assert.equal(await native.pendingDateReminders(), 0);
    assert.deepEqual(d.pending(), [{ id: 123 }], "unrelated reminders remain untouched");
  }
});
