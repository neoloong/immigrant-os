import type { ImmigrationProfile, LifecycleStage } from "./profile";

// Centralized display terminology for immigration statuses, stages, subtypes,
// dates, case categories and document kinds. Every UI view, rule explanation,
// public page and MCP human-readable string pulls labels from here so the same
// status never drifts across surfaces. Machine codes and DB enums stay in
// lib/profile.ts and lib/workspace.ts unchanged.

// Formal legal full name for LPR, reserved for formal/legal contexts only.
export const LPR_LEGAL_FULL_NAME = "Lawful Permanent Resident";

// Canonical short display labels for the six lifecycle stages.
export const STAGE_LABELS: Record<LifecycleStage, string> = {
  F1: "Student (F-1)",
  H1B: "H-1B / H-4",
  VISITOR: "Visitor",
  GREEN_CARD: "Green Card process",
  LPR: "Green Card",
  CITIZENSHIP: "Citizenship",
};

// Stage picker options (Onboarding and Edit details stage selector).
export const STAGE_OPTIONS: { id: LifecycleStage; label: string; short: string }[] = [
  { id: "F1", label: STAGE_LABELS.F1, short: "Study & OPT" },
  { id: "H1B", label: STAGE_LABELS.H1B, short: "Work visa" },
  { id: "VISITOR", label: STAGE_LABELS.VISITOR, short: "Temporary visitor" },
  { id: "GREEN_CARD", label: STAGE_LABELS.GREEN_CARD, short: "Applying for a Green Card" },
  { id: "LPR", label: STAGE_LABELS.LPR, short: "Maintain & renew" },
  { id: "CITIZENSHIP", label: STAGE_LABELS.CITIZENSHIP, short: "Naturalization" },
];

// Canonical visitor admission-class labels (format: Common Name (Code)).
export const VISITOR_B1_B2_LABEL = "Visitor (B-1/B-2)";
export const VISITOR_ADMISSION_LABELS: Record<"B1" | "B2" | "WT" | "WB", string> = {
  B1: "Visitor (B-1)",
  B2: "Visitor (B-2)",
  WT: "Visa Waiver (WT)",
  WB: "Visa Waiver (WB)",
};

export const VISITOR_ADMISSION_OPTIONS: [string, string][] = [
  ["unconfirmed", "Not confirmed / other"],
  ["B1", VISITOR_ADMISSION_LABELS.B1],
  ["B2", VISITOR_ADMISSION_LABELS.B2],
  ["WT", VISITOR_ADMISSION_LABELS.WT],
  ["WB", VISITOR_ADMISSION_LABELS.WB],
];

// Canonical short labels for profile statusSubtype codes.
export const STATUS_SUBTYPE_LABELS: Record<string, string> = {
  STUDENT: "Student (F-1)",
  OPT: "OPT (F-1)",
  STEM_OPT: "STEM OPT (F-1)",
  H1B: "H-1B",
  H4: "H-4",
  B1: VISITOR_ADMISSION_LABELS.B1,
  B2: VISITOR_ADMISSION_LABELS.B2,
  B1_B2: VISITOR_B1_B2_LABEL,
  WT: VISITOR_ADMISSION_LABELS.WT,
  WB: VISITOR_ADMISSION_LABELS.WB,
  PERM: "Labor certification (PERM)",
  I140: "Immigrant petition (I-140)",
  I485: "Applying from inside the U.S. (I-485)",
  CONSULAR: "Visa interview abroad (consular)",
};

// Compact step labels for GREEN_CARD profile status summaries.
export const GREEN_CARD_STEP_SHORT_LABELS: Record<string, string> = {
  PERM: "PERM",
  I140: "I-140",
  I485: "I-485",
  CONSULAR: "Consular",
};

// Subtype dropdown options per lifecycle stage.
export const STAGE_STATUS_OPTIONS: Record<string, string[]> = {
  F1: ["STUDENT", "OPT", "STEM_OPT"],
  H1B: ["H1B", "H4"],
  GREEN_CARD: ["PERM", "I140", "I485", "CONSULAR"],
};

// LPR card-validity dropdown options.
export const LPR_CARD_VALIDITY_OPTIONS: [string, string][] = [
  ["", "Not confirmed"],
  ["CARD_10_YEAR", "10-year card"],
  ["CARD_2_YEAR", "2-year conditional card"],
];

// Normalized card-holder statusSubtype values -> canonical Green Card label.
// Keys match normalizeStatusKey() (uppercase, whitespace/hyphens/underscores removed).
export const HOLDER_STATUS_LABELS: Record<string, string> = {
  CARD2YEAR: "Green Card (2-year conditional)",
  CARD10YEAR: "Green Card (10-year)",
  LPR: STAGE_LABELS.LPR,
  PERMANENTRESIDENT: STAGE_LABELS.LPR,
  GREENCARDHOLDER: STAGE_LABELS.LPR,
  CONDITIONALLPR: "Green Card (2-year conditional)",
  CONDITIONALRESIDENT: "Green Card (2-year conditional)",
};

// Canonical Green Card and work permit date/field labels.
export const GREEN_CARD_SINCE_LABEL = "Green Card since";
export const GREEN_CARD_SINCE_DATE_LABEL = "Green Card since date";
export const GREEN_CARD_EXPIRES_LABEL = "Green Card expires";
export const GREEN_CARD_EXPIRATION_DATE_LABEL = "Green Card expiration date";
export const WORK_PERMIT_LABEL = "Work permit (EAD)";

// Case category display labels (stored category enum values unchanged).
export const CASE_CATEGORY_OPTIONS: [string, string][] = [
  ["H1B", "H-1B case"],
  ["GREEN_CARD", "Green Card case"],
  ["OPT", "OPT case"],
  ["CPT", "CPT case"],
  ["F1", "Student (F-1) case"],
  ["VISITOR_EXT", "Visitor extension"],
  ["NATURALIZATION", "Naturalization"],
  ["EAD", `${WORK_PERMIT_LABEL} case`],
  ["OTHER", "Other case"],
];
export const CASE_CATEGORY_LABELS: Record<string, string> = Object.fromEntries(CASE_CATEGORY_OPTIONS);

// Document kind display labels (stored kind values unchanged).
export const DOCUMENT_KIND_OPTIONS: [string, string][] = [
  ["Passport", "Passport"],
  ["Visa", "Visa (in passport)"],
  ["Form I-20", "Form I-20"],
  ["I-94", "I-94 arrival record"],
  ["EAD", WORK_PERMIT_LABEL],
  ["USCIS notice", "USCIS notice (I-797)"],
  ["Green Card", STAGE_LABELS.LPR],
  ["Other", "Other"],
];
export const DOCUMENT_KIND_LABELS: Record<string, string> = Object.fromEntries(DOCUMENT_KIND_OPTIONS);

export function normalizeStatusKey(value: string | null | undefined): string {
  return String(value ?? "").trim().toUpperCase().replace(/[\s_\-\u2010-\u2015]+/g, "");
}

export function stageLabel(stage: LifecycleStage): string {
  return STAGE_LABELS[stage] ?? "Not set";
}

export function statusSubtypeLabel(code: string): string {
  return STATUS_SUBTYPE_LABELS[code] ?? "Not set";
}

export function holderStatusLabel(rawStatus: string | null | undefined): string {
  const key = normalizeStatusKey(rawStatus);
  return HOLDER_STATUS_LABELS[key] ?? (rawStatus?.trim() || STAGE_LABELS.LPR);
}

export function greenCardSinceLabel(formattedDate: string): string {
  return `${GREEN_CARD_SINCE_LABEL} ${formattedDate}`;
}

// Single canonical short status label for a profile across every surface
// (person switcher, Home, Family members, Action Plan stageLabel, Assistant).
export function profileStatusLabel(profile: Pick<ImmigrationProfile, "lifecycleStage" | "statusSubtype">): string {
  const stage = profile.lifecycleStage;
  const raw = profile.statusSubtype ?? "";
  const norm = normalizeStatusKey(raw);

  if (stage === "LPR") return STAGE_LABELS.LPR;
  if (stage === "CITIZENSHIP") return STAGE_LABELS.CITIZENSHIP;

  if (stage === "F1") {
    if (norm === "OPT") return STATUS_SUBTYPE_LABELS.OPT;
    if (norm === "STEMOPT") return STATUS_SUBTYPE_LABELS.STEM_OPT;
    return STAGE_LABELS.F1;
  }

  if (stage === "H1B") {
    if (norm === "H1B") return STATUS_SUBTYPE_LABELS.H1B;
    if (norm === "H4") return STATUS_SUBTYPE_LABELS.H4;
    return STAGE_LABELS.H1B;
  }

  if (stage === "VISITOR") {
    const visitorKey = String(raw).toUpperCase().replace(/[\s_\-/\u2010-\u2015]/g, "");
    if (visitorKey === "B1") return VISITOR_ADMISSION_LABELS.B1;
    if (visitorKey === "B2") return VISITOR_ADMISSION_LABELS.B2;
    if (visitorKey === "WT" || visitorKey === "WTWB" || visitorKey === "WBWT") return VISITOR_ADMISSION_LABELS.WT;
    if (visitorKey === "WB") return VISITOR_ADMISSION_LABELS.WB;
    if (visitorKey === "B1B2") return VISITOR_B1_B2_LABEL;
    return STAGE_LABELS.VISITOR;
  }

  if (stage === "GREEN_CARD") {
    const step = GREEN_CARD_STEP_SHORT_LABELS[norm];
    return step ? `${STAGE_LABELS.GREEN_CARD} · ${step}` : STAGE_LABELS.GREEN_CARD;
  }

  return stageLabel(stage);
}

export function caseCategoryLabel(category?: string): string {
  return category ? (CASE_CATEGORY_LABELS[category] ?? category) : "";
}

export function documentKindLabel(kind: string): string {
  return DOCUMENT_KIND_LABELS[kind] ?? kind;
}
