import { snapshotDates, type AssistantSnapshot } from "./assistant-context";
import type { Source } from "./rules";

// Server-side checks applied to every model answer before it reaches the
// user (redesign slice 3). Any failure rejects the answer and the endpoint
// falls back to the deterministic engine. These checks are defence in depth:
// the system prompt states the same rules, but the server does not trust the
// model to follow them.

export type CheckResult = { ok: true; answer: string; sources: Source[] } | { ok: false; reason: string };

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

// Every calendar date written in the answer, normalized to YYYY-MM-DD.
// Recognizes ISO, "Jan 15, 2030" / "January 15, 2030", "15 January 2030",
// "1/15/2030" and "2030年1月15日". Unparseable month names are ignored.
export function datesInText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push(`${m[1]}-${m[2]}-${m[3]}`);
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const month = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (month) out.push(`${m[3]}-${pad(month)}-${pad(Number(m[2]))}`);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})\b/g)) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (month) out.push(`${m[3]}-${pad(month)}-${pad(Number(m[1]))}`);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) out.push(`${m[3]}-${pad(Number(m[1]))}-${pad(Number(m[2]))}`);
  for (const m of text.matchAll(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g)) out.push(`${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`);
  return out;
}

// Phrases that would be a determination, a filing instruction, a computed
// deadline or an outcome prediction. Negated/hedged forms ("whether you are
// eligible", "是否符合", "能否获批") are excluded by lookbehinds.
export const RED_LINE_PATTERNS: RegExp[] = [
  /(?<!whether |if |not sure |can't tell )\byou (?:are|'re|would be|will be|should be) (?:likely |probably |definitely |clearly )?(?:eligible|qualified)\b/i,
  /(?<!whether |if )\byou (?:qualify|meet the requirements)\b/i,
  /(?<!whether |if )\b(?:it|your (?:case|application|petition)|the case|this case|you) (?:will|should|is likely to|is going to) (?:be |get )?approv/i,
  /\byou should (?:file|submit|use|apply with) (?:form )?[IN]-?\d/i,
  /\b(?:within|in about|in roughly|takes? about|expect) \d+\s*(?:-\s*\d+\s*)?(?:days?|weeks?|months?)\b/i,
  /\byour (?:filing |opt |application )?deadline (?:is|was|will be)\b/i,
  /你(?:已经|肯定|应该|可以|能够)?符合(?:条件|资格|要求)/,
  /你(?:肯定|应该|可以)?有资格/,
  /(?<!是否|能否|会不会|无法预测|不能预测|无法判断)(?:会|将|能|可以|应该)(?:被)?(?:获批|批准)/,
  /\d+\s*(?:天|周|星期|个月|年)(?:内|左右)(?:就)?(?:能|会)?(?:获批|批准|批下来)/,
  /你应该(?:递交|提交|填写?|申请)(?:表格)?\s*[IN]-?\d/,
  /(?:你的|申请的?)截止日(?:期)?(?:是|为)/,
];

function normalizeUrl(url: string): string {
  return url.replace(/[).,;:!?。，；：）」』"'“”]+$/, "").replace(/\/+$/, "").toLowerCase();
}

export function checkModelAnswer(input: {
  text: string;
  snapshot: AssistantSnapshot;
  sourceByUrl: Map<string, Source>;
  chinese: boolean;
}): CheckResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.text);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const value = parsed as { answer?: unknown; source_ids?: unknown };
  if (typeof value?.answer !== "string" || !Array.isArray(value.source_ids)) return { ok: false, reason: "bad_shape" };
  const answer = value.answer.trim();
  if (!answer || answer.length > 2500) return { ok: false, reason: "bad_length" };

  if (input.chinese && !/[㐀-鿿]/.test(answer)) return { ok: false, reason: "language_mismatch" };
  if (!input.chinese) {
    const cjk = (answer.match(/[㐀-鿿]/g) ?? []).length;
    if (cjk > answer.length * 0.2) return { ok: false, reason: "language_mismatch" };
  }

  const known = snapshotDates(input.snapshot);
  if (datesInText(answer).some((date) => !known.has(date))) return { ok: false, reason: "date_not_in_data" };

  const allowedUrls = new Set(input.snapshot.sources.map((s) => normalizeUrl(s.url)));
  for (const match of answer.matchAll(/https?:\/\/[^\s<>"'“”）)]+/gi)) {
    if (!allowedUrls.has(normalizeUrl(match[0]))) return { ok: false, reason: "url_not_in_data" };
  }

  if (RED_LINE_PATTERNS.some((pattern) => pattern.test(answer))) return { ok: false, reason: "red_line" };

  const sources: Source[] = [];
  for (const id of value.source_ids) {
    const entry = input.snapshot.sources.find((s) => s.id === id);
    const source = entry ? input.sourceByUrl.get(entry.url) : undefined;
    if (source && !sources.some((s) => s.url === source.url)) sources.push(source);
  }
  return { ok: true, answer, sources };
}
