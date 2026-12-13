import type { ImmigrationProfile } from "./profile";

export const REMINDER_ID_START = 1_760_000_000;
export const MAX_DATE_REMINDERS = 60; // Below iOS's 64 pending-notification ceiling.
export type DateReminder = { id: number; title: string; body: string; schedule: { at: Date }; isExactNotification: false };

// Only explicit document expiry dates, never case status, eligibility, derived
// filing dates, priority dates or an assumed I-94 admission period.
export function buildDateReminders(profiles: Pick<ImmigrationProfile, "passportExpirationDate" | "visaExpirationDate">[], now = new Date()): { notifications: DateReminder[]; omitted: number } {
  const times = new Set<number>();
  for (const profile of profiles) {
    for (const value of [profile.passportExpirationDate, profile.visaExpirationDate]) {
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) continue;
      const [year, month, day] = value.split("-").map(Number);
      if (year < 100 || year > 9999) continue;
      const date = new Date(year, month - 1, day, 9);
      if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) continue;
      for (const lead of [7, 0]) {
        const at = new Date(date); at.setDate(at.getDate() - lead);
        if (at.getTime() > now.getTime()) times.add(at.getTime());
      }
    }
  }
  const ordered = [...times].sort((a, b) => a - b);
  return {
    notifications: ordered.slice(0, MAX_DATE_REMINDERS).map((time, index) => ({
      id: REMINDER_ID_START + index,
      title: "Review a saved date",
      body: "Open Immigrant OS to review your saved document dates. Planning reference only.",
      schedule: { at: new Date(time) },
      isExactNotification: false,
    })),
    omitted: Math.max(0, ordered.length - MAX_DATE_REMINDERS),
  };
}
