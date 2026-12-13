import { confirmedVisitor, visitorGateMessage } from "./extension";
import type { ImmigrationProfile } from "./profile";

export type Source = {
  label: string;
  url: string;
  ruleVersion: string;
};

export type PlanItem = {
  id: string;
  title: string;
  description: string;
  dueDate: string | null;
  // The day this item's action window opens (dueDate minus the rule's lead
  // time). Null for dateless ongoing reviews. Drives segmentation: an item
  // whose window has not opened yet is presented as a one-line "Later" entry,
  // never as the hero, no matter how its due date sorts (UX audit 2026-11-29,
  // spec A).
  opensAt: string | null;
  severity: "critical" | "important" | "planning" | "info";
  confidence: "needs-review" | "preliminary";
  basis: string[];
  // Primary reference. May be null when no official page covers the action
  // (foreign passport renewal): never substitute an unrelated official link —
  // use sourceNote text guidance instead (UX audit spec C).
  source: Source | null;
  // Optional full reference list for items with more than one official reference.
  // Absent on single-reference items; use itemSources() to read all references.
  sources?: Source[];
  // Text guidance shown when there is no direct official link (source null).
  sourceNote?: string;
  completed: boolean;
};

// All official references of an item, in display order. Single-reference items
// return [item.source]; multi-reference items return their sources array;
// items without an official reference return [].
export function itemSources(item: Pick<PlanItem, "source" | "sources">): Source[] {
  if (item.sources?.length) return item.sources;
  return item.source ? [item.source] : [];
}

export type PlanResult = {
  generatedAt: string;
  stageLabel: string;
  coverage: "Beta";
  summary: string;
  items: PlanItem[];
  missingFields: string[];
};

// Urgency segmentation (UX audit spec A2). "attention": due within 90 days or
// overdue. "coming": window open, due more than 90 days out. "later": window
// not open yet. "ongoing": dateless standing reviews. The web plan counts
// "actions to keep in view" from attention + coming only, so dateless reviews
// are never counted there. Completed items are grouped separately by
// segmentPlan.
export type PlanSegment = "attention" | "coming" | "later" | "ongoing";

export function daysUntil(value: string, today: string): number {
  return Math.round((date(value).getTime() - date(today).getTime()) / 86_400_000);
}

export function segmentOf(item: Pick<PlanItem, "dueDate" | "opensAt">, today: string): PlanSegment {
  if (!item.dueDate) return "ongoing";
  if (daysUntil(item.dueDate, today) <= 90) return "attention";
  if (item.opensAt && item.opensAt <= today) return "coming";
  return "later";
}

export function segmentPlan(items: PlanItem[], today: string): Record<PlanSegment | "done", PlanItem[]> {
  const groups: Record<PlanSegment | "done", PlanItem[]> = { attention: [], coming: [], later: [], ongoing: [], done: [] };
  for (const item of items) {
    if (item.completed) groups.done.push(item);
    else groups[segmentOf(item, today)].push(item);
  }
  return groups;
}

// The counting rule for the plan summary and the MCP "N open actions" text:
// an open action is a plan item that is not completed and not informational
// (severity "info"). Informational notes — the visa-expiration note and the
// green-card holder note — stay visible in the plan but are never counted as
// open actions, and completed items stay excluded. Dateless review actions
// (the Visa Bulletin review, "Track your receipts", the N-400 review) are
// still counted: they are real actions a person can complete.
export function countOpenActions(items: Pick<PlanItem, "completed" | "severity">[]): number {
  return items.filter((item) => !item.completed && item.severity !== "info").length;
}

const SOURCES = {
  opt: {
    label: "USCIS: Optional Practical Training for F-1 Students",
    url: "https://www.uscis.gov/working-in-the-united-states/students-and-exchange-visitors/optional-practical-training-opt-for-f-1-students",
    ruleVersion: "Official reference · check current instructions",
  },
  ead: {
    label: "USCIS: Employment Authorization",
    url: "https://www.uscis.gov/i-765",
    ruleVersion: "Official reference · check current instructions",
  },
  i94: {
    label: "CBP: I-94 arrival/departure record",
    url: "https://i94.cbp.dhs.gov",
    ruleVersion: "Official reference · check current instructions",
  },
  visaBulletin: {
    label: "Department of State: Visa Bulletin",
    url: "https://travel.state.gov/content/travel/en/legal/visa-law0/visa-bulletin.html",
    ruleVersion: "Current monthly bulletin required",
  },
  caseStatus: {
    label: "USAGov: Check immigration case status",
    url: "https://www.usa.gov/immigration-case-status",
    ruleVersion: "Official case-status guidance",
  },
  i90: {
    label: "USCIS: Form I-90",
    url: "https://www.uscis.gov/i-90",
    ruleVersion: "Official form reference; review current instructions",
  },
  i751: {
    label: "USCIS: Form I-751",
    url: "https://www.uscis.gov/i-751",
    ruleVersion: "Official form reference; review current instructions",
  },
  i829: {
    label: "USCIS: Form I-829",
    url: "https://www.uscis.gov/i-829",
    ruleVersion: "Official form reference; review current instructions",
  },
  n400: {
    label: "USCIS: Form N-400",
    url: "https://www.uscis.gov/n-400",
    ruleVersion: "Official reference · check current instructions",
  },
  i539: {
    label: "USCIS: Extend Your Stay (Form I-539)",
    url: "https://www.uscis.gov/visit-united-states/extend-your-stay",
    ruleVersion: "Official reference · check current instructions",
  },
  visaExpiration: {
    label: "Department of State: Visa Expiration Date",
    url: "https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/visa-expiration-date.html",
    ruleVersion: "Official reference · check current guidance",
  },
};

// One normalization for every free-text status field the user can pick or
// type: upper case, with spaces, hyphens and underscores removed. "I-140",
// "i 140", "I_140" and "I140" are therefore one saved value. The applicant
// step (Green card stage) and the card-holder types (Permanent resident
// stage) are the same field, so they must be read the same way. Same idea as
// visitorAdmissionClass in lib/extension.ts.
export function normalizeStatusCode(value: string | null | undefined): string {
  return String(value ?? "").trim().toUpperCase().replace(/[\s_\-\u2010-\u2015]+/g, "");
}

// Only an explicit saved category selects category-specific references.
function greenCardKind(profile: ImmigrationProfile): "conditional" | "regular" | "unconfirmed" {
  const status = normalizeStatusCode(profile.statusSubtype);
  return status === "CARD2YEAR" ? "conditional" : status === "CARD10YEAR" ? "regular" : "unconfirmed";
}

// Applicant steps offered by the Green card stage ("Current step" select).
const APPLICANT_STEPS = new Set(["PERM", "I140", "I485", "CONSULAR"]);

// Saved status values that describe someone who already holds a green card.
const HOLDER_STATUS_TYPES = new Set([
  "CARD2YEAR",
  "CARD10YEAR",
  "LPR",
  "PERMANENTRESIDENT",
  "GREENCARDHOLDER",
  "CONDITIONALLPR",
  "CONDITIONALRESIDENT",
]);

// Plain-language names for those saved values, so the note never shows a raw
// code. Same wording the profile form uses in its dropdowns.
const HOLDER_STATUS_LABELS: Record<string, string> = {
  CARD2YEAR: "2-year conditional card",
  CARD10YEAR: "10-year card",
  LPR: "Permanent resident",
  PERMANENTRESIDENT: "Permanent resident",
  GREENCARDHOLDER: "Green card holder",
  CONDITIONALLPR: "Conditional permanent resident",
  CONDITIONALRESIDENT: "Conditional resident",
};

// Stages whose profile form collects a visa expiration date ("Visa expires").
// A saved visa date on any other stage is a leftover field, not a live input.
const VISA_EXPIRATION_STAGES = new Set(["H1B", "VISITOR"]);

export type GreenCardPromptDecision = {
  // True when the applicant-only Visa Bulletin / priority-date prompt is hidden.
  suppressed: boolean;
  // Plain-language reason, shown only when something was suppressed.
  reason: string;
};

// Decide whether the applicant-only Visa Bulletin / priority-date prompt is
// suppressed for a Green card process profile (fix round 2026-12-13).
//
// Priority order, conservative by design:
//  1. An explicit applicant step (PERM / I-140 / I-485 / consular) always wins.
//     Residual card dates left over from an earlier stage never hide it.
//  2. A green-card "resident since" date in the future is not proof of a card
//     that already exists, so it never suppresses the prompt either.
//  3. Only clear evidence suppresses: an explicit card-holder status, or a
//     resident-since date that is today or earlier.
//  4. A lone card expiration date (no resident-since date, no status) is a
//     leftover field, not proof of the current stage, so it does not suppress.
// Nothing here reads a case description, and no legal conclusion is drawn.
export function greenCardApplicantPrompt(profile: ImmigrationProfile, today: string): GreenCardPromptDecision {
  const status = normalizeStatusCode(profile.statusSubtype);
  if (APPLICANT_STEPS.has(status)) return { suppressed: false, reason: "" };
  const since = profile.greenCardSince;
  if (since && since > today) return { suppressed: false, reason: "" };
  if (HOLDER_STATUS_TYPES.has(status)) {
    return { suppressed: true, reason: `Saved status: ${HOLDER_STATUS_LABELS[status] ?? profile.statusSubtype.trim()}` };
  }
  if (since) {
    return { suppressed: true, reason: `Saved resident since date: ${formatDate(since)}` };
  }
  return { suppressed: false, reason: "" };
}

export function buildPlan(profile: ImmigrationProfile, completedKeys: string[] = [], options: { hasSavedCases?: boolean; today?: string } = {}): PlanResult {
  const completed = new Set(completedKeys);
  const items: PlanItem[] = [];
  const missingFields: string[] = [];
  // The plan's "today". Callers may inject it; otherwise it is the server date.
  const today = options.today ?? new Date().toISOString().slice(0, 10);

  const add = (item: Omit<PlanItem, "completed" | "opensAt"> & { leadMonths?: number }) => {
    const { leadMonths, ...rest } = item;
    const id = `${item.id}:${item.dueDate ?? "review"}`;
    const opensAt = item.dueDate ? addMonths(item.dueDate, -(leadMonths ?? 0)) : null;
    items.push({ ...rest, id, opensAt, completed: item.severity === "info" ? false : completed.has(id) });
  };

  if (profile.lifecycleStage === "F1") {
    if (!profile.programEndDate) missingFields.push("Program end date from Form I-20");
    if (!profile.admissionBasis) missingFields.push("I-94 admission basis (D/S or fixed date)");

    if (profile.admissionBasis === "FIXED_DATE" && !profile.i94ExpirationDate) {
      missingFields.push("I-94 admit-until date");
    }

    if (profile.admissionBasis === "FIXED_DATE" && profile.i94ExpirationDate) {
      add({
        id: "f1-i94-end",
        title: "I-94 admission period ends",
        description: "Last day of the admission period on your I-94. If you need more time, talk to your DSO well before this date.",
        dueDate: profile.i94ExpirationDate,
        severity: "critical",
        confidence: "needs-review",
        basis: [`I-94 admit-until date: ${formatDate(profile.i94ExpirationDate)}`],
        source: SOURCES.i94,
        leadMonths: 0,
      });
    }

    if (profile.programEndDate) {
      add({
        id: "f1-program-end", title: "I-20 program ends",
        description: "Confirm this end date with your DSO, and ask about OPT application windows and recommendation deadlines.",
        dueDate: profile.programEndDate, severity: "important", confidence: "needs-review",
        basis: [`Your I-20 date: ${formatDate(profile.programEndDate)}`], source: SOURCES.opt,
        leadMonths: 12,
      });
    }
  }

  if (profile.lifecycleStage === "H1B") {
    if (!profile.i94ExpirationDate) missingFields.push("Most recent I-94 admit-until date");
    if (profile.i94ExpirationDate) {
      add({
        id: "h1b-extension-planning",
        title: "Start planning for your I-94 date",
        description: "Immigrant OS places this planning task six months before your saved I-94 date; it does not send a notification. Start the extension conversation with your employer and counsel now.",
        dueDate: addMonths(profile.i94ExpirationDate, -6),
        severity: "important",
        confidence: "preliminary",
        basis: [`Saved I-94 date: ${formatDate(profile.i94ExpirationDate)}`, "App planning preference: six months before the saved date"],
        source: SOURCES.i94,
        leadMonths: 0,
      });
      add({
        id: "h1b-i94-end",
        title: "Check your I-94 admit-until date",
        description: "Check your latest I-94 record against this date, and review any USCIS notices with qualified counsel.",
        dueDate: profile.i94ExpirationDate,
        severity: "critical",
        confidence: "needs-review",
        basis: [`I-94 admit-until date: ${formatDate(profile.i94ExpirationDate)}`],
        source: SOURCES.i94,
        leadMonths: 0,
      });
    }
  }

  if (profile.lifecycleStage === "VISITOR") {
    if (!profile.i94ExpirationDate) missingFields.push("I-94 admit-until date");
    if (profile.i94ExpirationDate) {
      add({
        id: "visitor-i94-end",
        title: "Review your saved I-94 date and admission class",
        description: confirmedVisitor(profile.statusSubtype) ? "Review your current I-94 and later USCIS notices. For confirmed B-1/B-2 admission, the official I-539 page describes extension requests; this does not establish eligibility or a legal deadline." : visitorGateMessage(profile.statusSubtype),
        dueDate: profile.i94ExpirationDate,
        severity: "critical",
        confidence: "needs-review",
        basis: [
          `I-94 admit-until date: ${formatDate(profile.i94ExpirationDate)}`,
          "App planning preference: planning window opens six months before the saved date (not a legal filing window)",
        ],
        source: SOURCES.i539,
        leadMonths: 6,
      });
    }
  }

  if (profile.lifecycleStage === "GREEN_CARD") {
    const applicantPrompt = greenCardApplicantPrompt(profile, today);
    if (applicantPrompt.suppressed) {
      // Never suppress silently: show a visible, dateless note explaining why
      // the applicant prompt is missing and how to correct the record. It is an
      // informational note, not an action, so it is never counted as an open
      // action and never exported to the calendar.
      add({
        id: "green-card-holder-note",
        title: "The Visa Bulletin review is not shown for this profile",
        description: "This profile already records a green card, so the applicant-only Visa Bulletin and priority-date prompt is not shown. If that is wrong, check the stage and the dates you saved: pick the Green card stage and your Current step if you are still applying, or pick the Permanent resident stage and enter the card dates there (Resident since, Green Card expires).",
        dueDate: null,
        severity: "info",
        confidence: "needs-review",
        basis: [applicantPrompt.reason, "Informational note about the record you saved; it is not an action and not a legal conclusion."],
        source: null,
        sourceNote: "No official page is cited: this note reflects the stage and dates saved in this profile. Check them against your own documents.",
      });
    } else {
      if (!profile.priorityDate) missingFields.push("Priority date");
      add({
        id: "gc-visa-bulletin",
        title: "Review the current Visa Bulletin",
        description: profile.priorityDate
          ? "Open the current month's official Visa Bulletin and compare it with your saved priority date."
          : "Open the official Visa Bulletin for a general review; save a priority date in your profile to compare against it.",
        dueDate: null,
        severity: "important",
        confidence: "needs-review",
        basis: profile.priorityDate ? [`Priority date: ${formatDate(profile.priorityDate)}`] : ["Priority date missing"],
        source: SOURCES.visaBulletin,
      });
    }
    if (!options.hasSavedCases) add({
      id: "gc-case-receipts",
      title: "Track your USCIS receipts in Cases",
      description: "Add each USCIS receipt number under Cases, so every status check starts from one place.",
      dueDate: null,
      severity: "planning",
      confidence: "needs-review",
      basis: ["Green-card journey selected"],
      source: SOURCES.caseStatus,
    });
  }

  if (profile.lifecycleStage === "LPR" || profile.lifecycleStage === "CITIZENSHIP") {
    if (!profile.greenCardSince) missingFields.push("Resident since date");
    if (profile.lifecycleStage === "LPR" && !profile.greenCardExpirationDate) missingFields.push("Green Card expiration date");

    if (profile.greenCardExpirationDate) {
      const kind = greenCardKind(profile);
      if (kind === "conditional") {
        add({
          id: "lpr-card-expiry", title: "Green Card expires",
          description: "If your card is a 2-year conditional card, USCIS lists Form I-751 (marriage-based) or I-829 (investor-based). Verify your card type and current instructions with qualified counsel; this app does not select a form.",
          dueDate: profile.greenCardExpirationDate, severity: "important", confidence: "needs-review",
          basis: [
            `Your card date: ${formatDate(profile.greenCardExpirationDate)}`,
            "You marked this as a 2-year conditional card; verify against your current records",
          ],
          source: SOURCES.i751,
          sources: [SOURCES.i751, SOURCES.i829],
          leadMonths: 6,
        });
      } else {
        add({
          id: "lpr-card-expiry", title: "Green Card expires",
          description: kind === "unconfirmed" ? "Card type not confirmed. Review your card and official guidance with qualified counsel; this app does not select a form. The six-month cue is an app planning preference, not a filing window." : "As this date approaches, check the current Form I-90 instructions on the USCIS site and review questions with qualified counsel.",
          dueDate: profile.greenCardExpirationDate, severity: "important", confidence: "needs-review",
          basis: [`Your card date: ${formatDate(profile.greenCardExpirationDate)}`], source: SOURCES.i90,
          leadMonths: 6,
        });
      }
    }
    if (profile.greenCardSince) {
      add({
        id: "lpr-n400-review", title: "Review naturalization eligibility with official guidance",
        description: "Open the official Form N-400 guidance and review the residence and travel requirements against your own history.",
        dueDate: null, severity: "planning", confidence: "needs-review",
        basis: [`Resident since: ${formatDate(profile.greenCardSince)}`], source: SOURCES.n400,
      });
    }
  }

  if (profile.eadEndDate && profile.lifecycleStage !== "VISITOR") {
    add({
      id: "ead-expiry", title: "Work permit (EAD) expires",
      description: "Check the current Form I-765 instructions for your category on the USCIS site before this date arrives.",
      dueDate: profile.eadEndDate, severity: "important", confidence: "needs-review",
      basis: [`Your EAD date: ${formatDate(profile.eadEndDate)}`], source: SOURCES.ead,
      leadMonths: 6,
    });
  }

  if (profile.visaExpirationDate && VISA_EXPIRATION_STAGES.has(profile.lifecycleStage)) {
    // Dateless informational item: intentionally excluded from calendar export
    // so a visa's entry-travel validity date is never presented as a legal stay
    // deadline or filing due date. Only the stages whose form collects "Visa
    // expires" show it; on other stages a saved date is a leftover field.
    add({
      id: "visa-expiration-info",
      title: "Visa expiration is for travel to a port of entry, not authorized stay",
      description: "A U.S. visa's validity period is the window to travel to a U.S. port of entry and request admission; it does not reflect how long you may stay. CBP determines admission and length of stay at entry, shown as an admit-until date or D/S on your I-94 or admission record.",
      dueDate: null,
      severity: "info",
      confidence: "needs-review",
      basis: [
        `Saved visa expiration date: ${formatDate(profile.visaExpirationDate)}`,
        "Informational reference only; not a stay expiration or filing deadline",
      ],
      source: SOURCES.visaExpiration,
    });
  }

  if (profile.passportExpirationDate) {
    add({
      id: "universal-passport-expiry",
      title: "Passport expires",
      description: "Renewal is handled by your passport's issuing authority, not USCIS. Start by checking that authority's current renewal instructions.",
      dueDate: profile.passportExpirationDate,
      severity: "important",
      confidence: "needs-review",
      basis: [`Passport expiration: ${formatDate(profile.passportExpirationDate)}`],
      source: null,
      sourceNote: "Renewal guidance comes from your passport's issuing authority (such as its official passport office, embassy, or consulate). No U.S. government page covers foreign passport renewal, so no U.S. link is shown.",
      leadMonths: 12,
    });
  }

  // Sort by urgency segment first (attention, then window-open, then later,
  // then dateless ongoing), by due date inside each segment; completed last.
  // A far-future item can no longer outrank a near one just because its due
  // date is earlier than another item's window (UX audit spec A).
  const rank: Record<PlanSegment, number> = { attention: 0, coming: 1, later: 2, ongoing: 3 };
  items.sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    if (a.completed) return 0;
    const ra = rank[segmentOf(a, today)];
    const rb = rank[segmentOf(b, today)];
    if (ra !== rb) return ra - rb;
    if (!a.dueDate || !b.dueDate) return 0;
    return a.dueDate.localeCompare(b.dueDate);
  });

  const labels: Record<ImmigrationProfile["lifecycleStage"], string> = {
    F1: "F-1 / OPT",
    H1B: "H-1B / H-4",
    VISITOR: "Visitor",
    GREEN_CARD: "Green card process",
    LPR: "Permanent resident",
    CITIZENSHIP: "Citizenship",
  };
  const coverage = "Beta";

  // "Open actions" counts the actions a person can still act on: every plan
  // item that is not completed and not informational. Informational notes
  // (severity "info", e.g. the visa-expiration note or the green-card holder
  // note) are visible in the plan but are never counted as open actions, and
  // completed items stay excluded.
  const openActions = countOpenActions(items);

  return {
    generatedAt: new Date().toISOString(),
    stageLabel: labels[profile.lifecycleStage],
    coverage,
    summary: missingFields.length
      ? `${missingFields.length} item${missingFields.length === 1 ? " is" : "s are"} needed to complete your timeline.`
      : `${openActions} open action${openActions === 1 ? "" : "s"} calculated from your saved profile.`,
    items,
    missingFields,
  };
}

function date(value: string) {
  return new Date(`${value}T12:00:00Z`);
}

function iso(value: Date) {
  return value.toISOString().slice(0, 10);
}

function addMonths(value: string, months: number) {
  const original = date(value);
  const day = original.getUTCDate();
  const result = new Date(Date.UTC(original.getUTCFullYear(), original.getUTCMonth() + months, 1, 12));
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0, 12)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return iso(result);
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date(value));
}

export { SOURCES };
