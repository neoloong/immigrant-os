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
    password: "Removed something that looked like a password. It will not be saved.",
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

// Two views of the same text, line for line:
// - cleanPastedText is the light cleanup applied to text that is shown and
//   saved: line breaks, whitespace variants, invisible and control characters.
//   Letters, digits, dashes, quotes and punctuation stay exactly as pasted, so
//   "1½ months", "March 1–5" or "状态：已批准" are not rewritten.
// - screeningText additionally folds compatibility forms (NFKC: full-width
//   letters and digits), Unicode dashes and quotes, so every sensitive-data,
//   receipt, chrome and date rule sees plain ASCII shapes. It is never stored,
//   except for a line where a value was redacted (that line is saved in its
//   screened form with the value replaced).
const DASHES = /[‐-―⁃−➖﹘﹣－]/g;
const SPACES = /[\t\v\f   -   　]/g;
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

const tidyLines = (value: string) => value.split("\n").map((line) => line.replace(/ {2,}/g, " ").trim()).join("\n");

export function cleanPastedText(value: string): string {
  return tidyLines(String(value)
    .replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n")
    .replace(SPACES, " ")
    .replace(INVISIBLE, "")
    .replace(CONTROLS, ""));
}

/** The folded view every screening rule runs on. Same number of lines as
 *  cleanPastedText(value); never shown or stored by itself. */
export function screeningText(value: string): string {
  return tidyLines(cleanPastedText(value)
    .normalize("NFKC")
    .replace(SPACES, " ")
    .replace(INVISIBLE, "")
    .replace(DASHES, "-")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(CONTROLS, ""));
}

const singleLine = (value: string) => cleanPastedText(value).replace(/\s+/g, " ").trim();
const multiLine = (value: string) => cleanPastedText(value).replace(/\n{3,}/g, "\n\n").trim();

// ---------- sensitive material ----------
// Line rules drop the whole line (the secret's format is unknown, only its
// label is); value rules replace just the matched value. Warnings name the
// type only and never repeat the value. All rules run on screeningText output
// (single ASCII spaces and hyphens) and use bounded quantifiers only, so
// matching stays linear in the input length.
//
// Balance: a labelled secret is always removed. An unlabelled number in prose
// is removed only when its shape is specific (SSN 3-2-4, A + 7-9 digits, a
// standalone 6-8 digit code or 9-digit number); numbers embedded in longer identifiers
// (tracking numbers, referral IDs, I-94 numbers) and year ranges are kept.

const CODE_WORDS = "verification|one-?time|security|authentication|access|log-?in|sign-?in|backup|recovery|two-?factor|2-?factor|two-?step|2-?step|confirmation";
// The label grammar shared by every rule. After a label word may come, in any
// order and any mix: qualifier words ("Code", "Backup Code", "Number", "No."),
// required-field stars, a short parenthetical or bracketed qualifier
// ("(required)", "[if any]", "(12 chars)", up to 80 characters) and separators (":", "#", "=",
// ">", "-"; "." only after a word, as in "No."), so "2FA Backup Code:", "Password: (required)", "Password
// [required]:" and "Account No.:" all read as a label. Each step consumes at
// least one character and the alternatives start differently, so matching is
// linear and bounded.
const QUALIFIER_WORDS = `numbers?|no|codes?|pass ?codes?|pins?|${CODE_WORDS}|required|optional|if any|new|current`;
const QUALIFIER = `(?:${QUALIFIER_WORDS})\\b\\.?|\\([^()\\n]{0,80}\\)|\\[[^\\[\\]\\n]{0,80}\\]|[:#=>*-]`;
const QUALIFIERS = `(?: ?(?:${QUALIFIER})){0,10}`;
type LineRule = { type: SensitiveType; rule: RegExp; weakWrap?: boolean };
const DROP_LINE: LineRule[] = [
  { type: "password", rule: /\b(pass ?words?|pass ?phrases?|passcodes?|pwd)\b/i },
  { type: "code", rule: new RegExp(`\\b(${CODE_WORDS}) ?(pass)?codes?\\b|\\b(otp|2fa|mfa|totp)\\b`, "i") },
  // Plain code labels also cover short and alphanumeric values.
  { type: "code", rule: /(?<!\bzip |\bpostal |\barea )\bcode\b(?= ?(?:is\b|was\b|[:#=]|\d{4,8}\b|$))/i },
  // A PIN label: in capitals anywhere ("PIN", "PIN:"); "Pin"/"pin" only with
  // a separator ("pin: 4829"), so "pin your notice to the fridge" is prose.
  // Qualifiers may sit before the separator ("Pin (4 digits):", "pin *:").
  { type: "code", rule: /\bPINs?\b|\b[Pp]ins?(?: ?(?:[Nn]umbers?|[Nn]o\b\.?|[Cc]odes?|\([^()\n]{0,40}\)|\[[^\[\]\n]{0,40}\]|\*)){0,4} ?[:#=]/ },
  // A line holding nothing but a 6-8 digit code, optionally split in two
  // groups; a year range ("2025-2026", "2025 2026") is not a code.
  { type: "code", rule: /^\d{6,8}$|^(?!(?:19|20)\d\d[- ](?:19|20)\d\d$)\d{3,4}[- ]\d{3,4}$/ },
  { type: "a-number", rule: /\bA-(number|no\b\.?|#)|\bAlien (Registration ?)?(Number|No\b\.?|#)|\bUSCIS (Online )?Account ?(Number|No\b\.?|#)/i },
  // Case-sensitive on purpose: "a number of notices" is ordinary prose. A
  // single "A" ending a line ("Schedule A") is not joined with the next line
  // unless a value follows (weakWrap). Qualifiers between the label and the
  // value ("A No. *: 12345678", "A No. (if any): 12345678") still count. A
  // short reference ("Part A No. 1 of your application") is not a value.
  { type: "a-number", rule: new RegExp(`\\bA ?Number\\b|\\bA ?(?:No\\.?|#)${QUALIFIERS} ?(?=\\d[\\d -]{5}|$)|\\bA#`), weakWrap: true },
  // Any case, with a 7+ digit value, plain or grouped: "a no. 12345678",
  // "A No. - 12345678", "a no. 12-345-678".
  { type: "a-number", rule: new RegExp(`\\bA ?(?:No\\.?|#)${QUALIFIERS} ?(?:\\d{7}|\\d{1,3}[- ]\\d{3}[- ]\\d{3}|\\d{4}[- ]\\d{4})`, "i") },
  // A Social Security label, not a mention: "Social Security card" and
  // "Social Security Administration" are ordinary prose.
  { type: "ssn", rule: /\b(?:SSN|Social Security (?:numbers?|no\b\.?|#))(?= ?(?:[:#=]|is\b|-? ?\d|$|\*|\(|\[))|\bSocial Security ?[:#=]/i },
];
const REDACT: Array<[SensitiveType, RegExp]> = [
  // Starts only at a token boundary and is length-bounded, so a long run of
  // address-like characters cannot cause quadratic rescanning.
  ["email", /(?<![^\s@<>()"',;:])[^\s@<>()"',;:]{1,64}@[^\s@<>()"',;:]{1,253}\.[a-z]{2,24}(?![a-z])/gi],
  // 3-2-4, not inside a longer digit group ("9400 111 22 3333 44"). Spaced
  // groups ending in a month and a year ("Section 245 03 2026") are a
  // reference plus a date, not an SSN.
  ["ssn", /(?<![\d-]|\d[-. ])\d{3}[-.]\d{2}[-.]\d{4}(?![\d-]|[-. ]\d)|(?<![\d.-]|\d[-. ])\d{3} (?!(?:0[1-9]|1[0-2]) (?:19|20)\d\d(?!\d))\d{2} \d{4}(?![\d-]|[-. ]\d)/g],
  // A-Numbers: capital A + 7-9 digits, plain or grouped, after an optional
  // "#", ":", "-" or space; lowercase only when attached ("a123456789") or
  // hyphen-grouped ("a-123-456-789", "a-1234-5678").
  ["a-number", /\bA(?:[#:-] ?| [#:-]? ?)?(?:\d{7,9}|\d{1,3}[- ]\d{3}[- ]\d{3})(?!\d)|\bA-\d{4}-\d{4}(?!\d)|\ba[#-]?\d{7,9}(?!\d)|\ba-(?:\d{1,3}-\d{3}-\d{3}|\d{4}-\d{4})(?!\d)/g],
  // A standalone 9-digit number, plain or 3-3-3 grouped. Digits attached to
  // letters (RA123456789US, T1B123456789MSC, 123456789A1) or inside a longer
  // grouped number are part of another identifier and are kept.
  ["id-number", /(?<![A-Za-z\d])\d{9}(?![A-Za-z\d])|(?<![\d-]|\d[-. ])\d{3}[-. ]\d{3}[-. ]\d{3}(?![\d-]|[-. ]\d)/g],
  // Keep currency, year ranges and groups inside longer tracking numbers.
  ["code", /(?<!\$|\$ |\bPart [A-Z]\. )\b\d{6,8}\b|(?<!\$|\$ |\d[- ])\b(?!(?:19|20)\d\d[- ](?:19|20)\d\d\b)\d{3,4}[- ]\d{3,4}\b(?![- ]\d)/g],
];
export const REMOVED = "[removed]";

// Nothing but label grammar after the label word ("Password (required):",
// "2FA Backup Code:", "Account No.:", "Password: [required]").
const LABEL_REST = new RegExp(`^${QUALIFIERS} ?$`, "i");
const LABEL_HEAD = new RegExp(`^${QUALIFIERS} ?`, "i");
// After a label wrapped across two lines: a value with a digit right after it
// ("code is 482913.", "Number: 12345678").
const VALUE_REST = /^(?: ?(?:numbers?|no\.?))? ?(?:(?:is|was|[:#=-]) ?){0,3}(?=[^\s]*\d)[^\s]{4,}/i;

// label: the dropped line reads as a form label or field (not prose), so the
// line after it may hold the value. labelOnly: nothing but label grammar
// follows the label word. separated: labelOnly with a ":", "#", "=", ">" or
// "*", which always takes the next line.
type Drop = { type: SensitiveType; label: boolean; labelOnly: boolean; separated: boolean; rest: string; weakWrap: boolean };
function dropRule(line: string): Drop | null {
  for (const { type, rule, weakWrap } of DROP_LINE) {
    const match = rule.exec(line);
    if (match) {
      // A dropped label line ("Password:", "Online Access Code (OAC) *",
      // "2FA Code", "PIN: 4829") may have its value on the next line (copied
      // <dt>/<dd> or form layouts). A sentence that only mentions a label
      // ("Never share your password with anyone.") keeps the next line. A
      // bare code line is not a label.
      const rest = line.slice(match.index + match[0].length);
      const lettered = /\p{L}/u.test(match[0]);
      const labelOnly = lettered && LABEL_REST.test(rest);
      const separated = labelOnly && /[:#=>*]/.test(match[0] + rest);
      // A label with a separator and then a value ("Password: hunter2")
      // holds its value on the same line, so the next line is left alone.
      const grammar = LABEL_HEAD.exec(rest)?.[0] ?? "";
      const inlineValue = !labelOnly && /[:#=]/.test(match[0] + grammar) && rest.length > grammar.length;
      // Nothing but label grammar ("Account No.", "A-No.") is a label even
      // though "No." ends like a sentence.
      const label = labelOnly || (lettered && !inlineValue && !isSentence(line));
      return { type, label, labelOnly, separated, rest, weakWrap: !!weakWrap };
    }
  }
  return null;
}

// Clearly a status headline: "Case Was Received", "Response To USCIS'
// Request For Evidence Was Received", "Sign Out". Two to twenty words made of
// letters only (apostrophes and inner hyphens allowed), the first one
// capitalised, at least one with lowercase letters. A digit, a symbol or an
// all-capitals run ("ZX81 QQ 1234", "ABCD EFGH", "K7M9 P2Q4") is not.
// Also allowed: letters in any script ("Se Recibió el Caso"), words joined by
// "/" ("Petition/Application"), dotted initials ("U.S.") and form numbers
// ("Form G-28", "I-130A", "AR-11"), with an optional trailing comma.
const HEADLINE_WORD = /^(?:\p{L}+(?:[-/]\p{L}+)*(?:'s?)?|(?:\p{Lu}\.){2,}|[A-Z]{1,2}-\d{1,4}[A-Z]?),?$/u;
const isClearHeadline = (line: string) => {
  const words = line.split(" ");
  return words.length > 1 && words.length <= 20 && /^\p{Lu}/u.test(words[0])
    && words.every((word) => HEADLINE_WORD.test(word)) && words.some((word) => /\p{Ll}{2}/u.test(word));
};
// Clearly a status sentence: the dated opening ("On March 5, 2026, ..."), a
// long line, or four or more words ending like a sentence. "hunter2-Secret!"
// and "My Secret 2026!" are not.
const isClearSentence = (line: string) =>
  line.length > 150 || /^(on|as of)\s/i.test(line) || (line.split(" ").length >= 4 && isSentence(line));

// Whether a dropped label line takes the next line as its value. After a
// separator it always does. Otherwise ("Change Password", "Online Access
// Code", "2FA Code", "Account No.") the next line goes too unless it is
// clearly a status headline or sentence, so a copied "Reset Password" link
// keeps "Case Was Received" but "ZX81 QQ 1234" is removed. A sentence that
// mentions a label, or a label with its value inline ("Password: hunter2"),
// never takes the next line.
// A one-line "Your Current Status: Case Was Received" header counts as a
// clear headline when its value is one.
const isStatusHeadline = (line: string) => {
  const value = CURRENT_STATUS.exec(line)?.[1].trim();
  return !!value && isClearHeadline(value);
};
const takesValue = (drop: Drop, next: string) =>
  drop.separated || (drop.label && !(isClearHeadline(next) || isStatusHeadline(next) || isClearSentence(next)));

function redact(line: string, found: Set<SensitiveType>): string {
  let out = line;
  for (const [type, rule] of REDACT) {
    rule.lastIndex = 0;
    out = out.replace(rule, (match: string) => {
      if (type === "code" && isCompactDate(match)) return match;
      found.add(type);
      return REMOVED;
    });
  }
  return out.replace(/\S+/g, (token) => {
    if (!looksLikePassword(token)) return token;
    found.add("password");
    return REMOVED;
  });
}

// Preserve valid YYYYMMDD and MMDDYYYY dates in prose. Explicit code
// labels and bare code lines have already been handled by DROP_LINE.
function isCompactDate(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  return !!(realDate(+value.slice(0, 4), +value.slice(4, 6), +value.slice(6))
    || realDate(+value.slice(4), +value.slice(0, 2), +value.slice(2, 4)));
}

// Unlabelled passwords have no fixed format. Prefer removing an ambiguous
// mixed token in full, while preserving form numbers, dates and identifiers.
function looksLikePassword(token: string): boolean {
  const value = token.replace(/^[("'“]+|[.,;:)"'”]{1,8}$/g, "");
  if (value.length < 7 || !/[a-z]/i.test(value)) return false;
  if (/^https?:\/\//i.test(value) || /^[a-z]{1,2}-\d{1,4}[a-z]?$/i.test(value)) return false;
  if (/^[a-z]{3}-?\d{2}-?\d{3}-?\d{5}$/i.test(value)) return false;
  if (/^[a-z0-9-]+$/i.test(value) && /\d{9}/.test(value)) return false;
  if (/^\d{1,2}[-/]?[a-z]{3,9}[-/]?\d{4}$/i.test(value)) return false;

  const symbol = /[!@$%^&*+=_~]/.test(value);
  if (!/\d/.test(value)) return /[!@$%^&*+=_~]./.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value);
  return symbol || /[a-z]/.test(value);
}

/** Screens lines (as cleanPastedText produced them): drops labelled lines
 *  (with their value line when the label stands alone, through any chain of
 *  label-only lines, and both halves of a label wrapped across two lines) and
 *  redacts value-shaped secrets. Returns one entry per input line, null where
 *  the line was dropped. Unchanged lines are returned as given; a redacted
 *  line is returned in its screened form. */
function screenLines(lines: string[], found: Set<SensitiveType>): Array<string | null> {
  const views = lines.map(screeningText);
  const out: Array<string | null> = lines.slice();
  // Next non-empty line index, computed once (linear in the line count).
  const nextOf: number[] = new Array(lines.length).fill(-1);
  for (let i = lines.length - 2, next = lines[lines.length - 1] ? lines.length - 1 : -1; i >= 0; i -= 1) {
    nextOf[i] = next;
    if (lines[i]) next = i;
  }
  const dropValue = (drop: Drop, i: number) => {
    const next = nextOf[i];
    if (next !== -1 && takesValue(drop, views[next])) out[next] = null;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const view = views[i];
    if (!view) continue;
    const drop = dropRule(view);
    if (out[i] === null) {
      // Already removed as the value of the label above. If it is itself a
      // label ("Old Password:" / "New Password:" / value), the chain goes on.
      if (drop) {
        if (drop.label) dropValue(drop, i);
        continue;
      }
      // It may also be the first half of a wrapped label ("A-Number:" /
      // "Online Access" / "Code:" / value).
      const nextIndex = nextOf[i];
      if (nextIndex !== -1 && out[nextIndex] !== null && !dropRule(views[nextIndex])) {
        const joined = dropRule(`${view.split(" ").slice(-3).join(" ")} ${views[nextIndex].split(" ").slice(0, 3).join(" ")}`);
        if (joined?.labelOnly && views[nextIndex].split(" ").length <= 3) {
          found.add(joined.type);
          out[nextIndex] = null;
          dropValue(joined, nextIndex);
        }
      }
      continue;
    }
    if (drop) {
      found.add(drop.type);
      out[i] = null;
      if (drop.label) dropValue(drop, i);
      continue;
    }
    // A multi-word label wrapped across lines ("Your verification" / "code is ...").
    const nextIndex = nextOf[i];
    if (nextIndex !== -1 && out[nextIndex] !== null && !dropRule(views[nextIndex])) {
      const nextWords = views[nextIndex].split(" ");
      const tail = view.split(" ").slice(-3).join(" ");
      const head = nextWords.slice(0, 3).join(" ");
      const joined = dropRule(`${tail} ${head}`);
      const wholeNext = nextWords.length <= 3;
      // Wrapped mentions without a value are dropped like one-line mentions,
      // except where the next line carries other digits ("Online Access" /
      // "Code 3 biometrics appointment...") or the label is a lone "A" ending
      // a line ("Schedule A" / "Number of beneficiaries: 1.").
      if (joined && ((joined.labelOnly && wholeNext) || VALUE_REST.test(joined.rest) || (!joined.weakWrap && !/\d/.test(head)))) {
        found.add(joined.type);
        out[i] = null;
        out[nextIndex] = null;
        if (joined.labelOnly && wholeNext) dropValue(joined, nextIndex);
        continue;
      }
    }
    const redacted = redact(view, found);
    if (redacted !== view) out[i] = redacted;
  }
  return out;
}

/** Sensitive types present in text, for the server re-screen. Never returns values. */
export function findSensitive(text: string): SensitiveType[] {
  const found = new Set<SensitiveType>();
  screenLines(cleanPastedText(text).split("\n"), found);
  return [...found];
}

// ---------- receipts ----------

// Three letters and ten digits as printed on notices: contiguous
// (EAC2112350001), grouped 2-3-5 (EAC-21-123-50001, EAC 21 123 50001), or a
// known service-center prefix in any case ("eac 21 123 50001") or with one
// separator (EAC-2112350001), or an asylum-office Z prefix with one separator
// (ZLA-2112350001). A word
// before a phone or tracking number ("TTY 8007671833", "was 1234567890") or
// letters/digits continuing the token ("ref1234567890abc") are not receipts.
// Runs on screeningText, so Unicode dashes and full-width forms are folded.
const RECEIPT_CORE = "([A-Z]{3})[- ]?(\\d{2})[- ]?(\\d{3})[- ]?(\\d{5})";
const CENTERS = "EAC|WAC|LIN|SRC|NBC|MSC|IOE|YSC|NSC|TSC|VSC|CSC";
// Asylum-office receipts start with Z and two capitals (ZLA, ZNY, ZSF).
const RECEIPTS = [
  /\b[A-Za-z]{3}\d{10}(?![A-Za-z\d])/g,
  /\b[A-Z]{3}[- ]?\d{2}[- ]\d{3}[- ]\d{5}(?![A-Za-z\d])/g,
  new RegExp(`\\b(?:${CENTERS})[- ]?\\d{2}[- ]\\d{3}[- ]\\d{5}(?![A-Za-z\\d])`, "gi"),
  new RegExp(`\\b(?:${CENTERS})[- ]\\d{10}(?![A-Za-z\\d])`, "gi"),
  /\bZ[A-Z]{2}[- ]\d{10}(?![A-Za-z\d])/g,
];
export function receiptsIn(text: string): string[] {
  const view = screeningText(text);
  return [...new Set(RECEIPTS.flatMap((rule) => [...view.matchAll(rule)].map((m) => m[0].replace(/[- ]/g, "").toUpperCase())))];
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
const TRAILING_MARKS = new Set([" ", ":", "›", ">", "»", "|"]);
const isChrome = (line: string) => {
  if (CHROME_PREFIX.some((rule) => rule.test(line))) return true;
  // Chrome lines are short; a plain loop strips trailing marks in linear time.
  if (line.length > 120) return false;
  let end = line.length;
  while (end > 0 && TRAILING_MARKS.has(line[end - 1])) end -= 1;
  return CHROME.has(line.slice(0, end).toLowerCase().trim());
};
const RECEIPT_ONLY = new RegExp(`^(?:receipt(?: (?:number|no\\.?|#))? ?:? ?)?${RECEIPT_CORE}\\.?$`, "i");
const CURRENT_STATUS = /^your current status ?:? ?(.*)$/i;

// ---------- shapes ----------

const isSentence = (line: string) =>
  line.length > 150 || /[.!?…。！？．]["')\]”’）」]?$/.test(line) || /^(on|as of)\s/i.test(line);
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
  // Screening sees the page as pasted, chrome included (as the server
  // re-screen does), so a label takes the line right under it ("Password:" /
  // "Reset") and never reaches past page furniture to the status. Chrome is
  // removed afterwards.
  const pasted = text.split("\n").filter(Boolean);
  const screenedAll = screenLines(pasted, found);
  const pageLines: string[] = [];
  const screenedLines: Array<string | null> = [];
  pasted.forEach((original, index) => {
    const view = screeningText(original);
    if (!CURRENT_STATUS.test(view) && (isChrome(view) || RECEIPT_ONLY.test(view))) {
      if (screenedAll[index] !== null) warnings.add("chrome-removed");
      return;
    }
    pageLines.push(original);
    screenedLines.push(screenedAll[index]);
  });
  pageLines.forEach((original, index) => {
    // A line removed by screening (for example the value under a label) is
    // gone before anything else looks at it.
    const screened = screenedLines[index];
    if (!screened) return;
    const current = CURRENT_STATUS.exec(original) ?? CURRENT_STATUS.exec(screeningText(original));
    if (current) {
      warnings.add("chrome-removed");
      if (current[1].trim()) {
        const value = screenLines([current[1].trim()], found)[0];
        if (value) { labelled = value; labelIndex = lines.length; }
      } else labelledNext = true;
      return;
    }
    if (labelledNext) { labelled = screened; labelIndex = lines.length; labelledNext = false; return; }
    lines.push(screened);
  });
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
  const lead = LEADING_DATE.exec(screeningText(bodyLines[0] ?? ""));
  const read = lead ? readDate(lead[1].trim()) : { kind: "none" as const };
  if (read.kind === "date") {
    result.date = read.iso;
    result.recognized.date = true;
  } else if (read.kind === "invalid") warnings.add("date-invalid");
  else if (read.kind === "numeric") warnings.add("date-numeric");
  else if (ANY_DATE.test(screeningText(result.body))) warnings.add("date-other");
  else warnings.add("date-missing");

  const kept = `${headline} ${result.body}`;
  if (/\p{L}/u.test(kept) && !mostlyEnglish(screeningText(kept))) warnings.add("not-english");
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

/** Length problems in the fields as currently edited, measured exactly as the
 *  save check measures them, so the form can flag them before Save. */
export function fieldLengthIssues(headline: string, body: string): { headline: boolean; body: boolean } {
  return { headline: singleLine(headline).length > PASTE_LIMITS.headline, body: multiLine(body).length > PASTE_LIMITS.body };
}

/** The ISO date of a pasted history entry's "Status date:" line, or null when
 *  the line is not exactly that shape or not a real calendar date. */
export function eventDateLine(line: string): string | null {
  const parts = /^Status date: (\d{4})-(\d{2})-(\d{2})$/.exec(line);
  return parts ? realDate(Number(parts[1]), Number(parts[2]), Number(parts[3])) : null;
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
