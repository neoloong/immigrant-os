import type { LocalNotificationsPlugin } from "@capacitor/local-notifications";
import { MAX_DATE_REMINDERS, REMINDER_ID_START, type DateReminder } from "./date-notifications";

export function nativeNotifications(): LocalNotificationsPlugin | null {
  if (typeof window === "undefined") return null;
  const capacitor = (window as typeof window & { Capacitor?: {
    isNativePlatform?: () => boolean; getPlatform?: () => string;
    Plugins?: { LocalNotifications?: LocalNotificationsPlugin };
  } }).Capacitor;
  const plugin = capacitor?.Plugins?.LocalNotifications;
  return capacitor?.isNativePlatform?.() && ["ios", "android"].includes(capacitor.getPlatform?.() ?? "")
    && plugin && ["checkPermissions", "requestPermissions", "schedule", "getPending", "cancel", "removeDeliveredNotificationsById"].every((method) => typeof plugin[method as keyof LocalNotificationsPlugin] === "function") ? plugin : null;
}

// Serialize replacement, sign-out and deletion cleanup in this WebView.
let work: Promise<unknown> = Promise.resolve();
function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = work.then(run, run); work = next.catch(() => undefined); return next;
}
const ids = Array.from({ length: MAX_DATE_REMINDERS }, (_, i) => REMINDER_ID_START + i);
async function clear(plugin: LocalNotificationsPlugin) {
  await plugin.cancel({ notifications: ids.map((id) => ({ id })) });
  await plugin.removeDeliveredNotificationsById({ ids });
}
export async function clearDateReminders(): Promise<void> {
  return serial(async () => { const plugin = nativeNotifications(); if (plugin) await clear(plugin); });
}
let pendingAuthClear: Promise<void> | null = null;
export function clearDateRemindersOnAuthError(status: number): void {
  if (status !== 401 && status !== 403) return;
  if (pendingAuthClear) return;
  pendingAuthClear = clearDateReminders().catch(() => undefined).finally(() => { pendingAuthClear = null; });
}
function isPendingReminder(item: { id?: unknown; schedule?: { at?: unknown } }, now: number): boolean {
  if (!ids.includes(Number(item.id))) return false;
  const at = item.schedule?.at;
  if (at === undefined || at === null) return true;
  const time = at instanceof Date ? at.getTime() : typeof at === "number" ? at : Date.parse(String(at));
  return Number.isFinite(time) ? time > now : true;
}
export async function pendingDateReminders(): Promise<number | null> {
  const plugin = nativeNotifications();
  if (!plugin) return null;
  const pending = typeof plugin.getAll === "function"
    ? await plugin.getAll({ state: "SCHEDULED" })
    : await plugin.getPending();
  const now = Date.now();
  return pending.notifications.filter((item) => isPendingReminder(item, now)).length;
}
export async function replaceDateReminders(notifications: DateReminder[]): Promise<number> {
  return serial(async () => {
    const plugin = nativeNotifications();
    if (!plugin) throw new Error("Device reminders are unavailable in this browser or app version.");
    if (notifications.length) {
      let permission = await plugin.checkPermissions();
      if (permission.display === "prompt" || permission.display === "prompt-with-rationale") permission = await plugin.requestPermissions();
      if (permission.display !== "granted") throw new Error("Notifications are not allowed. You can change this in your device’s notification settings.");
    }
    await clear(plugin);
    if (notifications.length) await plugin.schedule({ notifications });
    const count = await pendingDateReminders();
    if (count !== notifications.length) throw new Error("We could not confirm every reminder was scheduled. Turn reminders off, then try again.");
    return count;
  });
}
