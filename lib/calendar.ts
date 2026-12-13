import type { PlanResult } from "./rules";

// Extra all-day events that are exported but are not plan/action items (for
// example the Form I-539 extension dates). They carry no completion state.
export type CalendarEvent = {
  id: string;
  dueDate: string;
  title: string;
  description: string;
  source: { url: string };
  reminder?: "same-day";
};

// All-day dates avoid timezone shifts. This is a snapshot, not a calendar subscription.
export function calendarFile(profileId: string, plan: Pick<PlanResult, "items">, extraEvents: CalendarEvent[] = []) {
  // Profile IDs are random UUIDs, not names/emails. Encoded fields separated by
  // raw colons cannot collide, even if a future ID contains separators.
  const namespace = `:profile:${encodeURIComponent(profileId)}@immigrantos`;
  const escape = (value: string) => value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
  // Validate at the serialization boundary: Date otherwise normalizes impossible
  // days (e.g. February 30), or throws later when formatting a malformed date.
  const isDate = (value: string | null | undefined): value is string => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Immigrant OS//Action plan//EN", "CALSCALE:GREGORIAN"];
  const seen = new Set<string>();
  // DATE starts at local midnight in the importing calendar. Relative triggers
  // intend 09:00: seven days before = -7 days + 9 hours = -P6DT15H;
  // same-day morning = PT9H. App handling varies; no client import is verified.
  const dueAlarms = ["-P6DT15H", "PT9H"];
  const emit = (uid: string, day: string, title: string, description: string, alarms: string[]) => {
    // Plan items precede extras; the first occurrence of each UID wins.
    if (seen.has(uid)) return;
    seen.add(uid);
    const end = new Date(`${day}T12:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    lines.push("BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day.replace(/-/g, "")}`);
    // 9999-12-31 has no representable next day in RFC 5545's four-digit DATE.
    // Omitting DTEND/DURATION preserves its implicit one-day length (§3.6.1).
    if (end.getUTCFullYear() <= 9999) {
      lines.push(`DTEND;VALUE=DATE:${end.toISOString().slice(0, 10).replace(/-/g, "")}`);
    }
    lines.push(
      `SUMMARY:${escape(title)}`, `DESCRIPTION:${escape(description)}`, "TRANSP:TRANSPARENT");
    for (const trigger of alarms) {
      lines.push("BEGIN:VALARM", `TRIGGER;RELATED=START:${trigger}`, "ACTION:DISPLAY",
        `DESCRIPTION:${escape(title)}`, "END:VALARM");
    }
    lines.push("END:VEVENT");
  };
  const events = [
    ...plan.items.filter((item) => item.dueDate && !item.completed).map((item) => ({ kind: "plan" as const, item })),
    ...extraEvents.map((item) => ({ kind: "extra" as const, item })),
  ];
  for (const { kind, item } of events) {
    if (!isDate(item.dueDate)) continue;
    const sources = (("sources" in item && item.sources?.length) ? item.sources : item.source ? [item.source] : []).map((source) => source.url);
    emit(`${encodeURIComponent(item.id)}${namespace}`, item.dueDate, item.title,
      [item.description, ...sources].join("\n"), kind === "extra" && item.reminder === "same-day" ? ["PT9H"] : dueAlarms);
    if (kind === "plan" && isDate(item.opensAt) && item.opensAt < item.dueDate) {
      // Raw ':' cannot appear in encodeURIComponent(id), so this namespace
      // cannot collide with any existing due UID, even an id ending in ':window'.
      emit(`${encodeURIComponent(item.id)}:window${namespace}`, item.opensAt,
        `${item.title} — planning window opens`,
        [`Immigrant OS's planning window opens for: ${item.title}`,
          `Saved plan date: ${item.dueDate}`,
          "This is an app planning preference, not an official filing window or deadline.",
          ...sources].join("\n"), ["PT9H"]);
    }
  }
  // RFC 5545 requires a component; callers must not download an empty calendar.
  if (seen.size === 0) return null;
  lines.push("END:VCALENDAR");
  // Fold at 75 UTF-8 octets, as required by iCalendar.
  return lines.map((line) => {
    let result = "", width = 0;
    for (const char of line) {
      const size = new TextEncoder().encode(char).length;
      if (width + size > 75) { result += "\r\n "; width = 1; }
      result += char; width += size;
    }
    return result;
  }).join("\r\n") + "\r\n";
}
