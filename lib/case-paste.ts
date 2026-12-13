// Paste-your-USCIS-status: a pure parser for text the user copied from the
// official USCIS case-status page themselves. Nothing here fetches, opens or
// reads any USCIS page. The browser runs parsePastedStatus so the raw paste
// never leaves the device; the server re-runs validateConfirmedStatus on the
// fields the user confirmed (client checks are not a security boundary).
//
// The parser only records what was pasted. It never interprets what a status
// means, classifies outcomes, or computes deadlines or next steps.

export const PASTE_LIMITS = {
  // Generous enough for a whole-page copy (header and footer included) so a
  // careless select-all is still read; anything longer is refused with an
  // honest error rather than cut.
  paste: 10_000,
  // Matches the existing status-text limit for the case row.
  headline: 300,
  // Status messages are a few sentences; this leaves wide room without
  // storing whole pages. Longer text is refused at save, never truncated.
  body: 2_000,
} as const;

export type SensitiveType = "password" | "code" | "a-number" | "ssn" | "id-number" | "email";
export type ReceiptMatch = "match" | "mismatch" | "none";
export type PasteWarning =
  | "chrome-removed" | "left-out" | "no-headline" | "no-body" | "date-missing" | "date-other"
  | "date-numeric" | "date-invalid" | "not-english" | "unrecognized";
export type PasteBlock = "too-long" | "receipt-mismatch" | "headline-too-long" | "body-too-long";

export type PasteParse = {
  empty: boolean;
  headline: string;
  date: string | null;
  body: string;
  recognized: { headline: boolean; date: boolean; body: boolean };
  confidence: "high" | "low";
  warnings: PasteWarning[];
  blocks: PasteBlock[];
  sensitive: SensitiveType[];
  receipt: ReceiptMatch;
};

export type ConfirmedStatus = { headline: string; date: string | null; body: string };

const n = (value: number) => value.toLocaleString("en-US");

export const PASTE_COPY = {
  label: "Paste the status from USCIS",
  hint: "On the USCIS page, copy the bold status headline and the message under it, then paste it here. Paste only the status section. Do not paste passwords, verification or access codes, A-Numbers or Social Security numbers.",
  device: "Your paste is read on this device and is not uploaded. Only the headline, date and message you confirm below are saved to this case.",
  review: "Check and edit each field. Nothing is saved until you choose Save status.",
  found: "Found:",
  notFound: "Not found:",
  parts: { headline: "headline", date: "status date", body: "message" },
  headline: "Headline",
  headlineHint: "The bold line at the top of the status, as written.",
  date: "Status date (optional)",
  dateHint: "The date the message starts with, if any. Immigrant OS does not calculate anything from it.",
  body: "Status message (optional)",
  bodyHint: "The message under the headline, saved as written.",
  save: "Save status",
  saving: "Saving…",
  cancel: "Cancel",
  typeInstead: "Type it instead",
  pasteInstead: "Paste from USCIS instead",
  returnPrompt: "Back from USCIS? Paste the status you copied.",
  returnButton: "Paste status",
  sourceLabel: "Pasted by you",
  dateLine: "Status date:",
  warnings: {
    "chrome-removed": "Page text around the status, like menus and links, was left out.",
    "left-out": "Some short lines that did not look like part of the status were left out. Add them back if they belong.",
    "no-headline": "No headline found. Type the bold headline from the USCIS page.",
    "no-body": "No status message found. You can save the headline alone, or paste the message too.",
    "date-missing": "No status date found. Add it if the message starts with one.",
    "date-other": "The message mentions a date, but not at its start, so it was not used as the status date. Add the status date yourself if you know it.",
    "date-numeric": "A date written only in numbers was not used, because it can be read more than one way. Choose it with the date field instead.",
    "date-invalid": "The date at the start of the message is not a real calendar date, so it was not used.",
    "not-english": "This text was not recognized as an English USCIS status. Check each field; it is saved only as you confirm it.",
    "unrecognized": "The headline and message could not be told apart. Check each field.",
  } satisfies Record<PasteWarning, string>,
  sensitive: {
    password: "Removed a line that mentioned a password. It will not be saved.",
    code: "Removed something that looked like a verification or access code. It will not be saved.",
    "a-number": "Removed something that looked like an A-Number. It will not be saved.",
    ssn: "Removed something that looked like a Social Security number. It will not be saved.",
    "id-number": "Removed a 9-digit number that could be an A-Number or Social Security number. It will not be saved.",
    email: "Removed an email address. It will not be saved.",
  } satisfies Record<SensitiveType, string>,
  blocks: {
    "too-long": `This paste is longer than ${n(PASTE_LIMITS.paste)} characters, so it was not read. Copy only the status headline and message, then paste again.`,
    "receipt-mismatch": "This text mentions a different receipt number from this case ({receipt}), so it cannot be saved here. Check that you copied the status for {receipt}.",
    "headline-too-long": `The headline is longer than ${n(PASTE_LIMITS.headline)} characters. Keep only the bold headline.`,
    "body-too-long": `The status message is longer than ${n(PASTE_LIMITS.body)} characters. Remove any text that is not part of the status message.`,
  } satisfies Record<PasteBlock, string>,
  errors: {
    headlineRequired: "Enter the headline shown on the USCIS page.",
    headlineTooLong: `The headline is longer than ${n(PASTE_LIMITS.headline)} characters. Keep only the bold headline.`,
    bodyTooLong: `The status message is longer than ${n(PASTE_LIMITS.body)} characters. Remove any text that is not part of the status message.`,
    dateInvalid: "Enter a real calendar date, or leave the status date empty.",
    sensitive: "This status includes something that looks like a password, code, A-Number, Social Security number or email address. Remove it and try again.",
    mismatch: "This status mentions a different receipt number from this case. Record it on the matching case.",
    invalid: "Enter the status as headline, optional date and optional message.",
  },
} as const;

// ---------- text normalization ----------

export function cleanPastedText(value: string): string {
  return String(value)
    .replace(/\r\n?/g, "\n")
    .replace(/[   \t\v\f]/g, " ")
    .replace(/[​-‍⁠﻿‪-‮⁦-⁩]/g, "")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    // Remaining C0/C1 control characters (newline is kept).
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "")
    .split("\n").map((line) => line.replace(/ {2,}/g, " ").trim()).join("\n");
}

const singleLine = (value: string) => cleanPastedText(value).replace(/\s+/g, " ").trim();
const multiLine = (value: string) => cleanPastedText(value).replace(/\n{3,}/g, "\n\n").trim();

// ---------- sensitive material ----------
// Line rules drop the whole line (the secret's format is unknown, only its
// label is); value rules replace just the matched value. Warnings name the
// type only and never repeat the value.

const DROP_LINE: Array<[SensitiveType, RegExp]> = [
  ["password", /\b(pass ?words?|passcodes?|pwd)\b/i],
  ["code", /\b(verification|one[- ]?time|security|authentication|access|log[- ]?in|sign[- ]?in)\s*(pass)?codes?\b|\b(otp|2fa|mfa)\b/i],
  ["code", /^\d{6,8}$/],
  ["a-number", /\bA-(number|no\.?|#)|\bAlien (Registration )?(Number|No\b)|\bUSCIS (Online )?Account Number\b/i],
  // Case-sensitive on purpose: "a number of notices" is ordinary prose.
  ["a-number", /\bA ?Number\b/],
  ["ssn", /\b(SSN|Social Security)\b/i],
];
const REDACT: Array<[SensitiveType, RegExp]> = [
  ["email", /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi],
  ["ssn", /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g],
  ["a-number", /\bA[- #]?0?\d{2,3}[- ]?\d{3}[- ]?\d{3}\b/gi],
  ["id-number", /(?<![\w-])\d{9}(?![\w-])/g],
];
export const REMOVED = "[removed]";

function screenLine(line: string, found: Set<SensitiveType>): string | null {
  for (const [type, rule] of DROP_LINE) {
    if (rule.test(line)) { found.add(type); return null; }
  }
  let out = line;
  for (const [type, rule] of REDACT) {
    out = out.replace(rule, () => { found.add(type); return REMOVED; });
  }
  return out;
}

/** Sensitive types present in text, for the server re-screen. Never returns values. */
export function findSensitive(text: string): SensitiveType[] {
  const found = new Set<SensitiveType>();
  for (const line of cleanPastedText(text).split("\n")) {
    if (line) screenLine(line, found);
  }
  return [...found];
}

// ---------- receipts ----------

const RECEIPT = /\b([A-Z]{3})[- ]?(\d{10})\b/gi;
export function receiptsIn(text: string): string[] {
  return [...new Set([...String(text).matchAll(RECEIPT)].map((m) => `${m[1]}${m[2]}`.toUpperCase()))];
}
export function receiptMatch(text: string, caseReceipt: string): ReceiptMatch {
  const mine = String(caseReceipt).replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  const found = receiptsIn(text);
  if (!found.length) return "none";
  return found.every((receipt) => receipt === mine) ? "match" : "mismatch";
}

// ---------- dates ----------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAME = "(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\\.?";

/** ISO date for a real calendar day, or null. Never guesses. */
export function realDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

type DateRead = { kind: "date"; iso: string } | { kind: "invalid" } | { kind: "numeric" } | { kind: "none" };
function readDate(text: string): DateRead {
  const words = new RegExp(`^${MONTH_NAME}\\s+(\\d{1,2}),?\\s+(\\d{4})$`, "i").exec(text);
  if (words) {
    const iso = realDate(Number(words[3]), MONTHS.indexOf(words[1].slice(0, 3).toLowerCase()) + 1, Number(words[2]));
    return iso ? { kind: "date", iso } : { kind: "invalid" };
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) {
    const value = realDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return value ? { kind: "date", iso: value } : { kind: "invalid" };
  }
  if (/^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(text)) return { kind: "numeric" };
  return { kind: "none" };
}

const ANY_DATE = new RegExp(`\\b${MONTH_NAME}\\s+\\d{1,2},?\\s+\\d{4}\\b|\\b\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{1,4}\\b`, "i");
const LEADING_DATE = new RegExp(`^(?:on|as of)\\s+(${MONTH_NAME}\\s+\\d{1,2},?\\s+\\d{4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{1,4})(?![\\d/.-]*\\d)`, "i");

// ---------- page chrome ----------

const CHROME = new Set([
  "case status online", "case status", "check another case", "check status", "check case status",
  "enter a receipt number", "enter your receipt number", "receipt number", "your current status",
  "home", "menu", "search", "close", "back", "next", "previous", "submit", "reset", "print", "share",
  "sign in", "sign up", "log in", "login", "log out", "sign out", "create account", "create an account",
  "english", "español", "espanol", "skip to main content", "contact us", "about us", "accessibility",
  "site map", "sitemap", "privacy and legal disclaimers", "privacy policy", "foia requests", "no fear act data",
  "plain writing", "website policies", "office of the inspector general", "usa.gov", "uscis.gov", "dhs.gov",
  "return to top", "back to top", "feedback", "here's how you know", "help", "topics", "forms", "newsroom",
  "tools", "laws", "more information", "processing times", "was this page helpful?", "yes", "no",
  "an official website of the united states government", "official websites use .gov",
  "secure .gov websites use https", "u.s. citizenship and immigration services",
  "u.s. department of homeland security", "department of homeland security",
]);
const CHROME_PREFIX = [
  /^(©|copyright\b)/i, /^last (reviewed|updated)\b/i, /^a \.gov website belongs/i, /^a lock\b/i,
  /^share sensitive information only/i, /^(follow|connect with) us\b/i, /^(sign up|subscribe) (for|to)\b/i,
];
const isChrome = (line: string) => {
  const key = line.toLowerCase().replace(/[\s:›>»|]+$/g, "").trim();
  return CHROME.has(key) || CHROME_PREFIX.some((rule) => rule.test(line));
};
const RECEIPT_ONLY = /^(?:receipt\s*(?:number|no\.?|#)?\s*:?\s*)?[A-Z]{3}[- ]?\d{10}\.?$/i;
const CURRENT_STATUS = /^your current status\s*:?\s*(.*)$/i;

// ---------- shapes ----------

const isSentence = (line: string) =>
  line.length > 150 || /[.!?…。！？]["')\]]?$/.test(line) || /^(on|as of)\s/i.test(line);
const isHeadlineShape = (line: string) =>
  /\p{L}/u.test(line) && !isSentence(line) && line.split(/\s+/).length <= 20;

function mostlyEnglish(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (!letters.length) return false;
  const ascii = letters.filter((ch) => /[A-Za-z]/.test(ch)).length;
  return ascii / letters.length >= 0.8;
}

// ---------- parser ----------

export function parsePastedStatus(raw: string, caseReceipt: string): PasteParse {
  const result: PasteParse = {
    empty: false, headline: "", date: null, body: "",
    recognized: { headline: false, date: false, body: false }, confidence: "low",
    warnings: [], blocks: [], sensitive: [], receipt: "none",
  };
  const input = String(raw ?? "");
  if (!input.trim()) return { ...result, empty: true };
  if (input.length > PASTE_LIMITS.paste) return { ...result, blocks: ["too-long"] };

  const text = cleanPastedText(input);
  result.receipt = receiptMatch(text, caseReceipt);
  if (result.receipt === "mismatch") result.blocks.push("receipt-mismatch");

  const found = new Set<SensitiveType>();
  const warnings = new Set<PasteWarning>();
  let labelled: string | null = null;
  let labelIndex = 0;
  let labelledNext = false;
  const lines: string[] = [];
  for (const original of text.split("\n")) {
    if (!original) continue;
    const current = CURRENT_STATUS.exec(original);
    if (current) {
      warnings.add("chrome-removed");
      if (current[1].trim()) {
        const screened = screenLine(current[1].trim(), found);
        if (screened) { labelled = screened; labelIndex = lines.length; }
      } else labelledNext = true;
      continue;
    }
    if (isChrome(original) || RECEIPT_ONLY.test(original)) { warnings.add("chrome-removed"); continue; }
    const screened = screenLine(original, found);
    if (!screened) continue;
    if (labelledNext) { labelled = screened; labelIndex = lines.length; labelledNext = false; continue; }
    lines.push(screened);
  }
  result.sensitive = [...found];

  let headline = "";
  let bodyLines: string[] = [];
  const takeBody = (from: number) => {
    const after = lines.slice(from);
    bodyLines = after.filter(isSentence);
    if (bodyLines.length !== after.length) warnings.add("left-out");
  };
  // The headline is the short line right before the first sentence of the
  // message ("Case Was Received" / "On March 5, 2026, we received...").
  const anchored = lines.findIndex((line, index) => index > 0 && isSentence(line) && isHeadlineShape(lines[index - 1]));
  const firstSentence = lines.findIndex(isSentence);
  if (labelled !== null) {
    headline = labelled;
    result.recognized.headline = true;
    if (labelIndex > 0) warnings.add("left-out");
    takeBody(labelIndex);
  } else if (anchored !== -1) {
    headline = lines[anchored - 1];
    result.recognized.headline = true;
    if (anchored > 1) warnings.add("left-out");
    takeBody(anchored);
  } else if (firstSentence !== -1) {
    if (firstSentence > 0) warnings.add("left-out");
    takeBody(firstSentence);
  } else if (lines.length === 1 && isHeadlineShape(lines[0])) {
    headline = lines[0];
    result.recognized.headline = true;
  } else if (lines.length) {
    // No sentence-shaped text: we cannot tell headline from message.
    headline = lines[0];
    bodyLines = lines.slice(1);
    warnings.add("unrecognized");
  }

  result.headline = headline;
  result.body = bodyLines.join("\n");
  result.recognized.body = !!result.body && !warnings.has("unrecognized");
  if (!headline) warnings.add("no-headline");
  if (!result.body) warnings.add("no-body");

  // Only the date that opens the message ("On March 5, 2026, ..." or
  // "As of ...") is taken as the status date. Other dates stay in the text.
  const lead = LEADING_DATE.exec(bodyLines[0] ?? "");
  const read = lead ? readDate(lead[1].trim()) : { kind: "none" as const };
  if (read.kind === "date") {
    result.date = read.iso;
    result.recognized.date = true;
  } else if (read.kind === "invalid") warnings.add("date-invalid");
  else if (read.kind === "numeric") warnings.add("date-numeric");
  else if (ANY_DATE.test(result.body)) warnings.add("date-other");
  else warnings.add("date-missing");

  const kept = `${headline} ${result.body}`;
  if (/\p{L}/u.test(kept) && !mostlyEnglish(kept)) warnings.add("not-english");
  if (headline.length > PASTE_LIMITS.headline) result.blocks.push("headline-too-long");
  if (result.body.length > PASTE_LIMITS.body) result.blocks.push("body-too-long");

  result.warnings = [...warnings];
  result.confidence = result.recognized.headline && result.recognized.body && result.recognized.date &&
    !result.blocks.length && !warnings.has("left-out") && !warnings.has("not-english") ? "high" : "low";
  return result;
}

// ---------- confirmed fields (client and server) ----------

export class PastedStatusError extends Error {}

/** Normalizes the user-confirmed fields and enforces every save rule. Throws
 *  PastedStatusError with a message that never repeats the offending value. */
export function validateConfirmedStatus(input: unknown, caseReceipt: string): ConfirmedStatus {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new PastedStatusError(PASTE_COPY.errors.invalid);
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    if (!["headline", "date", "body"].includes(key)) throw new PastedStatusError(PASTE_COPY.errors.invalid);
  }
  if (typeof value.headline !== "string" || (value.body !== undefined && typeof value.body !== "string") ||
    (value.date !== undefined && value.date !== null && typeof value.date !== "string")) {
    throw new PastedStatusError(PASTE_COPY.errors.invalid);
  }
  const headline = singleLine(value.headline);
  const body = multiLine((value.body as string | undefined) ?? "");
  const dateText = String(value.date ?? "").trim();
  if (!headline) throw new PastedStatusError(PASTE_COPY.errors.headlineRequired);
  if (headline.length > PASTE_LIMITS.headline) throw new PastedStatusError(PASTE_COPY.errors.headlineTooLong);
  if (body.length > PASTE_LIMITS.body) throw new PastedStatusError(PASTE_COPY.errors.bodyTooLong);
  let date: string | null = null;
  if (dateText) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
    date = parts ? realDate(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
    if (!date) throw new PastedStatusError(PASTE_COPY.errors.dateInvalid);
  }
  if (findSensitive(`${headline}\n${body}`).length) throw new PastedStatusError(PASTE_COPY.errors.sensitive);
  if (receiptMatch(`${headline}\n${body}`, caseReceipt) === "mismatch") throw new PastedStatusError(PASTE_COPY.errors.mismatch);
  return { headline, date, body };
}

/** The history entry for a confirmed paste: headline, optional date line, message. */
export function pastedEventText(status: ConfirmedStatus): string {
  return [status.headline, status.date ? `${PASTE_COPY.dateLine} ${status.date}` : "", status.body].filter(Boolean).join("\n");
}

/** Plain-words label for a status source. Nothing here implies a live USCIS connection. */
export function statusSourceLabel(source: string | undefined, place: "card" | "history"): string {
  if (source === "uscis_api") return "Legacy source label (not live USCIS data)";
  if (source === "user-pasted") return PASTE_COPY.sourceLabel;
  return place === "card" ? "Entered by you" : "You";
}
