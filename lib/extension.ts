// Extension of stay (Form I-539) helper for VISITOR (B-1/B-2) profiles.
//
// Pure, dependency-free date and checklist logic so it can be unit tested by
// transpiling this single file. Compliance boundary: this module only
// (1) computes dates from dates the user entered, and (2) lists checklist
// source-based preparation topics; not a complete filing checklist.
// It makes no eligibility determination and gives no legal advice. Every
// timing note cites an official USCIS source. No filing fee is stated as fact.

export type ExtensionSource = {
  label: string;
  url: string;
  section?: string;
};

export const I539_SOURCES = {
  form: {
    label: "USCIS: Form I-539, Application to Extend/Change Nonimmigrant Status",
    url: "https://www.uscis.gov/i-539",
  },
  instructions: {
    label: "USCIS: Form I-539 Instructions (08/28/24 timing reference; verify current edition)",
    url: "https://www.uscis.gov/sites/default/files/document/forms/i-539instr.pdf",
  },
  receipt: {
    label: "8 CFR 103.2(a)(7): Receipt and rejection",
    url: "https://www.ecfr.gov/current/title-8/section-103.2#p-103.2(a)(7)",
  },
  extendStay: {
    label: "USCIS: Extend Your Stay",
    url: "https://www.uscis.gov/visit-united-states/extend-your-stay",
  },
  fileOnline: {
    label: "USCIS: File Online",
    url: "https://www.uscis.gov/file-online",
  },
} as const satisfies Record<string, ExtensionSource>;

const cite = (base: ExtensionSource, section?: string): ExtensionSource =>
  section ? { ...base, section } : { ...base };

export const DRAFT_LABEL = "User-entered dates and app-generated planning references only. Not legal advice, a legal deadline determination, or an eligibility determination. Checklist completion does not establish filing readiness.";
export const TIMING_NOTE = "USCIS generally requires an extension request before the current authorized stay expires. A mailed application generally must be received at the designated filing location; mailing it is not enough. A rejected request does not retain its filing date. Do not assume weekends or holidays extend any filing cutoff or authorized stay; this app does not determine your legal deadline. If the date is near or has passed, consult an immigration attorney or accredited representative promptly.";

export function visitorAdmissionClass(value: string | null | undefined): "B1" | "B2" | "WT" | "WB" | "unconfirmed" {
  const key = String(value ?? "").toUpperCase().replace(/[\s_\-/\u2010-\u2015]/g, "");
  if (key === "WTWB" || key === "WBWT") return "WT";
  return key === "B1" || key === "B2" || key === "WT" || key === "WB" ? key : "unconfirmed";
}
export function visitorGateMessage(value: string | null | undefined, zh = false): string {
  const cls = visitorAdmissionClass(value);
  if (cls === "WT" || cls === "WB") return zh
    ? "免签计划（WT/WB）入境者不能用 I-539 延期停留。本工具不适用；请咨询移民律师或经认可的代表。"
    : "Visa Waiver Program (WT/WB) entrants cannot use Form I-539 to extend their stay. This helper is unavailable; consult an immigration attorney or accredited representative.";
  return zh ? "请先核对现行 I-94 及之后 USCIS 通知上的入境类别，并在档案中确认 B-1 或 B-2；签证类别不等于入境类别。"
    : "First verify the admission class on your current I-94 and any later USCIS notices, then confirm B-1 or B-2 in your profile. A visa category is not an admission class.";
}
export function confirmedVisitor(value: string | null | undefined) {
  return ["B1", "B2"].includes(visitorAdmissionClass(value));
}

export const FEE_NOTE =
  "Check the currently accepted form edition, filing location, fee and payment method on the USCIS Form I-539 page before you submit. This app does not state a fee or address.";

export const RECOMMENDED_LEAD_DAYS = 45;
export const EARLIEST_SUGGESTED_LEAD_MONTHS = 6;


// ---------------------------------------------------------------------------
// Dates (ISO yyyy-mm-dd, interpreted as calendar dates in UTC)
// ---------------------------------------------------------------------------

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function toDate(value: string) {
  if (!isIsoDate(value)) throw new Error(`Invalid date: ${value}`);
  return new Date(`${value}T12:00:00Z`);
}

function iso(value: Date) {
  return value.toISOString().slice(0, 10);
}

export function addDays(value: string, days: number) {
  const result = toDate(value);
  result.setUTCDate(result.getUTCDate() + days);
  return iso(result);
}

// Calendar-month arithmetic, clamped to the last day of the target month
// (e.g. Aug 31 + 6 months = Feb 28/29). Matches lib/rules.ts addMonths.
export function addMonths(value: string, months: number) {
  const original = toDate(value);
  const day = original.getUTCDate();
  const result = new Date(Date.UTC(original.getUTCFullYear(), original.getUTCMonth() + months, 1, 12));
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0, 12)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return iso(result);
}

export function daysBetween(from: string, to: string) {
  return Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000);
}


// Input validation only (an extension request date must come after the
// current I-94 date). This is not a judgment about what USCIS may grant.
export function validateRequestedUntil(i94ExpirationDate: string, requestedUntil: unknown): string {
  if (!isIsoDate(requestedUntil)) throw new Error("Enter the requested-until date as YYYY-MM-DD.");
  if (requestedUntil <= i94ExpirationDate) {
    throw new Error("The requested-until date must be after the I-94 admit-until date.");
  }
  return requestedUntil;
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

export type ExtensionDate = {
  id: "earliest-suggested" | "recommended-file-by" | "deadline" | "requested-until";
  label: string;
  date: string;
  daysFromToday: number;
  note: string;
  source: ExtensionSource;
};

// Neutral, purely date-based position of "today" relative to the entered dates.
export type ExtensionPhase =
  | "before-suggested-window"
  | "suggested-window"
  | "after-recommended-date"
  | "after-i94-date";

export type ExtensionTimeline = {
  i94ExpirationDate: string;
  earliestSuggestedFileDate: string;
  recommendedFileByDate: string;
  deadlineDate: string;
  requestedUntilDate: string;
  dateBasis: "user-entered dates and app planning references";
  todayBasis: "client-local" | "server-UTC";
  // True when a saved requested-until date was ignored because it is not after
  // the current I-94 date (for example, left over from an earlier round).
  savedRequestedUntilIgnored: boolean;
  today: string;
  phase: ExtensionPhase;
  dates: ExtensionDate[];
};

export function buildExtensionTimeline(
  i94ExpirationDate: string,
  savedRequestedUntil?: string | null,
  today?: string,
): ExtensionTimeline {
  toDate(i94ExpirationDate);
  const todayBasis = today ? "client-local" : "server-UTC";
  today = today ?? iso(new Date());
  toDate(today);

  const earliestSuggestedFileDate = addMonths(i94ExpirationDate, -EARLIEST_SUGGESTED_LEAD_MONTHS);
  const recommendedFileByDate = addDays(i94ExpirationDate, -RECOMMENDED_LEAD_DAYS);
  const deadlineDate = i94ExpirationDate;

  const savedUsable = isIsoDate(savedRequestedUntil) && savedRequestedUntil > i94ExpirationDate;
  const requestedUntilDate = savedUsable ? savedRequestedUntil : "";

  let phase: ExtensionPhase;
  if (today > deadlineDate) phase = "after-i94-date";
  else if (today > recommendedFileByDate) phase = "after-recommended-date";
  else if (today >= earliestSuggestedFileDate) phase = "suggested-window";
  else phase = "before-suggested-window";

  const timingSection = "When Should I Use Form I-539?";
  const dates: ExtensionDate[] = [
    {
      id: "earliest-suggested",
      label: "Six-month suggestion reference (not a filing window)",
      date: earliestSuggestedFileDate,
      daysFromToday: daysBetween(today, earliestSuggestedFileDate),
      note: "App planning preference: 6 months before your I-94 date (not a filing window or a legal deadline). The Form I-539 instructions describe filing \"generally not more than 6 months\" before your stay expires; check the current instructions for the exact wording.",
      source: cite(I539_SOURCES.instructions, timingSection),
    },
    {
      id: "recommended-file-by",
      label: "45-day suggestion reference (not a deadline)",
      date: recommendedFileByDate,
      daysFromToday: daysBetween(today, recommendedFileByDate),
      note: "45 days before your I-94 date. The I-539 instructions suggest filing at least 45 days before your stay expires; this computed reference is not a legal deadline.",
      source: cite(I539_SOURCES.instructions, timingSection),
    },
    {
      id: "deadline",
      label: "I-94 admit-until date you entered — verify your records",
      date: deadlineDate,
      daysFromToday: daysBetween(today, deadlineDate),
      note: `The date you entered from your I-94; verify against your current records. ${TIMING_NOTE}`,
      source: cite(I539_SOURCES.instructions, timingSection),
    },
    ...(savedUsable ? [{
      id: "requested-until" as const,
      label: "Requested-until date (your choice)",
      date: requestedUntilDate,
      daysFromToday: daysBetween(today, requestedUntilDate),
      note: "The date you entered, not a recommendation or a departure plan. USCIS decides whether and until when to approve any extension.",
      source: cite(I539_SOURCES.form),
    }] : []),
  ];

  return {
    i94ExpirationDate,
    earliestSuggestedFileDate,
    recommendedFileByDate,
    deadlineDate,
    requestedUntilDate,
    dateBasis: "user-entered dates and app planning references",
    todayBasis,
    savedRequestedUntilIgnored: savedRequestedUntil != null && savedRequestedUntil !== "" && !savedUsable,
    today,
    phase,
    dates,
  };
}

// ---------------------------------------------------------------------------
// Checklist (source-based preparation overview, not a sufficiency assessment)
// ---------------------------------------------------------------------------

export type ChecklistGroup = "account" | "form" | "statement" | "documents" | "preparer" | "fee";

export const CHECKLIST_GROUP_LABELS: Record<ChecklistGroup, string> = {
  account: "USCIS online account",
  form: "Form I-539 answers",
  statement: "Written statement",
  documents: "Supporting documents",
  preparer: "Preparer and interpreter",
  fee: "Filing fee",
};

export type ExtensionChecklistItem = {
  id: string; // completion key: i539:<i94 date>:<item>
  itemId: string;
  group: ChecklistGroup;
  title: string;
  detail: string;
  optional: boolean;
  source: ExtensionSource;
  completed: boolean;
};

type ChecklistTemplate = Omit<ExtensionChecklistItem, "id" | "completed">;

export function visitorStatusLabel(statusSubtype: string | null | undefined) {
  const cls = visitorAdmissionClass(statusSubtype);
  return cls === "B1" ? "B-1 (visitor for business)" : cls === "B2" ? "B-2 (visitor for pleasure)" : "Admission class not confirmed as B-1 or B-2";
}

export function checklistTemplate(input: {
  statusSubtype?: string | null;
  i94ExpirationDate: string;
  requestedUntilDate: string;
}): ChecklistTemplate[] {
  const status = visitorStatusLabel(input.statusSubtype);
  const i94 = input.i94ExpirationDate;
  const until = input.requestedUntilDate || "not entered";
  const instr = (section: string) => cite(I539_SOURCES.instructions, section);

  return [
    {
      itemId: "account-ready",
      group: "account",
      title: "Check filing method (online is single-applicant only)",
      detail: "Eligible individuals may file online without co-applicants, including through an authorized representative. Separate online applications are independent filings with separate fees. Check current eligibility; this worksheet does not recommend a method.",
      optional: true,
      source: { label: "USCIS: I-539 online eligibility", url: "https://www.uscis.gov/i539online" },
    },
    {
      itemId: "form-basis",
      group: "form",
      title: `Basis: current status ${status}`,
      detail: `Enter your current nonimmigrant status exactly as shown on your I-94, whether you were granted Duration of Status (D/S), and the date your current status expires (your entered I-94 date: ${i94}).`,
      optional: false,
      source: cite(I539_SOURCES.form),
    },
    {
      itemId: "form-applicants",
      group: "form",
      title: "Applicants listed",
      detail: "Online filing cannot include co-applicants. Eligible families applying together use paper Form I-539 with required I-539A forms. Sharing an app account does not establish eligibility to file together; check current instructions.",
      optional: false,
      source: instr("Who May File Form I-539? — Multiple Applicants"),
    },
    {
      itemId: "form-reason",
      group: "form",
      title: "Reason: extension of stay in current status",
      detail: "Choose the extension-of-stay option (not change of status) if that is what you are requesting.",
      optional: false,
      source: cite(I539_SOURCES.form),
    },
    {
      itemId: "form-requested-until",
      group: "form",
      title: `Requested-until date: ${until}`,
      detail: "Enter the date you are requesting your stay be extended until. This should match the date in your written statement.",
      optional: false,
      source: cite(I539_SOURCES.form),
    },
    {
      itemId: "statement-letter",
      group: "statement",
      title: "Written statement letter",
      detail: "For B-1/B-2 extensions, the instructions ask for a statement explaining: (1) the reasons for your request; (2) why your extended stay would be temporary, including your departure arrangements; (3) any effect on your foreign employment or residency; and (4) how you will financially support yourself while in the United States.",
      optional: false,
      source: instr("B-1, Visitor for Business, or B-2, Visitor for Pleasure"),
    },
    {
      itemId: "doc-passport",
      group: "documents",
      title: "Passport biographic page",
      detail: "Copy of the passport page showing your name, photo and passport validity.",
      optional: true,
      source: cite(I539_SOURCES.form),
    },
    {
      itemId: "doc-visa",
      group: "documents",
      title: "Visa page",
      detail: "Reference item, not universally required: check current instructions for your category before including a visa-page copy.",
      optional: true,
      source: cite(I539_SOURCES.form),
    },
    {
      itemId: "doc-i94",
      group: "documents",
      title: "Current I-94 record",
      detail: `Your most recent I-94 showing the admit-until date you entered (${i94}). Include any later USCIS-issued I-94. Official instructions and the evidence checklist differ on original/copy wording; confirm requirements for your filing method before sending an original paper record.`,
      optional: false,
      source: instr("B-1, Visitor for Business, or B-2, Visitor for Pleasure"),
    },
    {
      itemId: "doc-prior-approval",
      group: "documents",
      title: "Prior approval notice (if any)",
      detail: "If you have an earlier I-539 approval notice, you may choose to include a copy as a record of your past stays.",
      optional: true,
      source: cite(I539_SOURCES.form),
    },
    {
      itemId: "preparer",
      group: "preparer",
      title: "Preparer details (if someone helps you)",
      detail: "Required if applicable: follow the current certification and signature instructions. If someone other than the applicant prepares the application, have the preparer's name, mailing address and contact details ready.",
      optional: false,
      source: instr("Part 7. Contact Information, Declaration, and Signature of the Person Preparing this Application, if Other Than the Applicant"),
    },
    {
      itemId: "interpreter",
      group: "preparer",
      title: "Interpreter details (if used)",
      detail: "Required if applicable: follow the current certification and signature instructions. If someone read the form and instructions to the applicant in another language, have the interpreter's name, contact details and language ready. The same person may act as both preparer and interpreter.",
      optional: false,
      source: instr("Part 6. Interpreter's Contact Information, Certification, and Signature"),
    },
    {
      itemId: "doc-financial-support", group: "documents", title: "Financial support evidence",
      detail: "Review evidence showing how you will support yourself during the requested stay, such as financial records. Check the current instructions for your circumstances.",
      optional: false, source: instr("B-1, Visitor for Business, or B-2, Visitor for Pleasure"),
    },
    {
      itemId: "doc-temporary-stay", group: "documents", title: "Temporary stay and departure arrangements evidence",
      detail: "Review records supporting why the stay is temporary and your departure arrangements. The older USCIS M-752 tips sheet gives a return ticket as an example, not a universal purchase requirement; current instructions control.",
      optional: false, source: { label: "USCIS: older M-752 filing tips", url: "https://www.uscis.gov/sites/default/files/document/tips/m-752.pdf" },
    },
    {
      itemId: "doc-translation", group: "documents", title: "English translations (required if applicable)",
      detail: "For foreign-language documents, include a full English translation and certification that it is complete and accurate and that the translator is competent to translate from the original language into English.",
      optional: false, source: instr("Translations"),
    },
    {
      itemId: "fee-check",
      group: "fee",
      title: "Check the current filing fee",
      detail: FEE_NOTE,
      optional: false,
      source: cite(I539_SOURCES.form),
    },
  ];
}

export function checklistKey(i94ExpirationDate: string, itemId: string) {
  return `i539:${i94ExpirationDate}:${itemId}`;
}

// Completion keys include the I-94 date, so a new I-94 (a new round) starts a
// fresh checklist while old records stay attached to the old round.
export function buildExtensionChecklist(
  input: { statusSubtype?: string | null; i94ExpirationDate: string; requestedUntilDate: string },
  completedKeys: Iterable<string> = [],
): ExtensionChecklistItem[] {
  const completed = new Set(completedKeys);
  return checklistTemplate(input).map((item) => {
    const id = checklistKey(input.i94ExpirationDate, item.itemId);
    return { ...item, id, completed: completed.has(id) };
  });
}

export function extensionChecklistKeys(i94ExpirationDate: string) {
  return checklistTemplate({ i94ExpirationDate, requestedUntilDate: i94ExpirationDate }).map((item) =>
    checklistKey(i94ExpirationDate, item.itemId),
  );
}

// ---------------------------------------------------------------------------
// Combined helper view for a profile
// ---------------------------------------------------------------------------

export type ExtensionProfileInput = {
  lifecycleStage: string;
  statusSubtype?: string | null;
  i94ExpirationDate: string | null;
  extensionRequestedUntil?: string | null;
};

export type ExtensionHelper =
  | { available: false; reason: "not-visitor" | "missing-i94" | "visa-waiver" | "unconfirmed-class"; message?: string; disclaimer: string; sources: ExtensionSource[] }
  | {
      available: true;
      disclaimer: string;
      feeNote: string;
      timeline: ExtensionTimeline;
      checklist: ExtensionChecklistItem[];
      progress: { done: number; total: number; note: string };
      sources: ExtensionSource[];
    };

const ALL_SOURCES: ExtensionSource[] = [I539_SOURCES.form, I539_SOURCES.instructions, I539_SOURCES.extendStay, I539_SOURCES.receipt];

export function buildExtensionHelper(
  profile: ExtensionProfileInput,
  completedKeys: Iterable<string> = [],
  today?: string,
): ExtensionHelper {
  if (profile.lifecycleStage !== "VISITOR") {
    return { available: false, reason: "not-visitor", disclaimer: DRAFT_LABEL, sources: ALL_SOURCES };
  }
  if (!confirmedVisitor(profile.statusSubtype)) {
    const cls = visitorAdmissionClass(profile.statusSubtype);
    return { available: false, reason: cls === "WT" || cls === "WB" ? "visa-waiver" : "unconfirmed-class", message: visitorGateMessage(profile.statusSubtype), disclaimer: DRAFT_LABEL, sources: ALL_SOURCES };
  }
  if (!isIsoDate(profile.i94ExpirationDate)) {
    return { available: false, reason: "missing-i94", disclaimer: DRAFT_LABEL, sources: ALL_SOURCES };
  }
  const timeline = buildExtensionTimeline(profile.i94ExpirationDate, profile.extensionRequestedUntil ?? null, today);
  const checklist = buildExtensionChecklist(
    {
      statusSubtype: profile.statusSubtype,
      i94ExpirationDate: timeline.i94ExpirationDate,
      requestedUntilDate: timeline.requestedUntilDate,
    },
    completedKeys,
  );
  return {
    available: true,
    disclaimer: DRAFT_LABEL,
    feeNote: FEE_NOTE,
    timeline,
    checklist,
    progress: {
      done: checklist.filter((item) => item.completed).length,
      total: checklist.length,
      note: "Worksheet items checked; not a complete list or a finding that an application is sufficient.",
    },
    sources: ALL_SOURCES,
  };
}

// ---------------------------------------------------------------------------
// Calendar export events (export-only; never added to the action plan)
// ---------------------------------------------------------------------------

export type ExtensionCalendarEvent = {
  id: string;
  dueDate: string;
  title: string;
  description: string;
  source: ExtensionSource;
};

const CALENDAR_NOTE = DRAFT_LABEL;

// All-day planning references retain legacy event IDs for calendar stability.
// Only confirmed B-1/B-2 profiles with a valid entered I-94 get these extras.
export function extensionCalendarEvents(profile: ExtensionProfileInput): ExtensionCalendarEvent[] {
  if (profile.lifecycleStage !== "VISITOR" || !confirmedVisitor(profile.statusSubtype) || !isIsoDate(profile.i94ExpirationDate)) return [];
  const timeline = buildExtensionTimeline(profile.i94ExpirationDate, null, profile.i94ExpirationDate);
  const titles: Partial<Record<ExtensionDate["id"], string>> = {
    "recommended-file-by": "Form I-539: 45-day suggestion reference — not a deadline",
    deadline: "Form I-539: entered I-94 date — verify current records",
  };
  return timeline.dates
    .filter((entry) => titles[entry.id])
    .map((entry) => ({
      id: `i539-${entry.id}:${entry.date}`,
      dueDate: entry.date,
      title: titles[entry.id]!,
      description: `${entry.note}\n${CALENDAR_NOTE}\nReceipt and rejection: ${I539_SOURCES.receipt.url}\nSource: ${entry.source.label}${entry.source.section ? ` — ${entry.source.section}` : ""}`,
      source: entry.source,
    }));
}
