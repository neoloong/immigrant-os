import { calendarFile } from "./calendar";
import { NUDGE_LINKS } from "./case-nudge";

export const RECHECK_COPY = {
  title: "Choose your own re-check date",
  label: "Your re-check date",
  boundary: "This is a date you choose for yourself, not a USCIS date or a legal deadline. Immigrant OS does not know when USCIS will act or whether an inquiry is available. Check the official USCIS processing-times tool. This is not legal advice; Immigrant OS is not affiliated with USCIS or any government agency.",
  hint: "Download and import this one-event .ics file into your calendar. It requests an alert at 9 a.m. on your chosen date in your calendar’s time zone, with no earlier alert. If that time has passed today, the alert may not appear. Calendar apps control alerts; delivery is not guaranteed. The event contains no case or personal details. This date is not saved in Immigrant OS; later edits do not update imported events. Remove unwanted copies in your calendar.",
  link: "USCIS processing-times tool (new tab)",
  button: "Download re-check reminder (.ics)",
  invalid: "Choose a valid date before downloading.",
  past: "That date is in the past. Choose today or a future date; we have not changed your date.",
  downloaded: "Calendar file downloaded. Import it into your calendar to use the reminder.",
  failed: "Could not download the calendar file. Try again.",
  eventTitle: "Review saved records",
} as const;

// The user's local calendar day as YYYY-MM-DD (not the UTC day).
export function localToday(now = new Date()): string {
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function recheckDateError(value: string, now = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return RECHECK_COPY.invalid;
  const parsed = new Date(`${value}T12:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return RECHECK_COPY.invalid;
  return value < localToday(now) ? RECHECK_COPY.past : null;
}

// Only the chosen date and a random identifier enter the export. No case,
// profile, receipt, name or free-text fields are accepted.
export function caseRecheckCalendar(date: string, randomId: string, now = new Date()): string {
  const error = recheckDateError(date, now);
  if (error) throw new Error(error);
  return calendarFile("recheck", { items: [] }, [{
    id: randomId, dueDate: date, title: RECHECK_COPY.eventTitle,
    description: `You chose ${date} to review your saved records. ${RECHECK_COPY.boundary}`,
    source: { url: NUDGE_LINKS.processingTimes }, reminder: "same-day",
  }])!;
}
