"use client";
import { useId, useState, type FormEvent } from "react";
import {
  PASTE_COPY as C, PastedStatusError, parsePastedStatus, validateConfirmedStatus,
  type ConfirmedStatus, type PasteParse,
} from "../lib/case-paste";

// Paste-your-USCIS-status form. The raw paste stays in this component's state
// on this device; only the fields the user confirms are handed to onSave.
// Nothing is saved automatically. All text renders through React escaping.
export default function CaseStatusPaste({ receiptNumber, saving, error, onSave, onCancel, onTypeInstead }: {
  receiptNumber: string; saving: boolean; error: string;
  onSave: (status: ConfirmedStatus) => void; onCancel: () => void; onTypeInstead: () => void;
}) {
  const id = useId();
  const [paste, setPaste] = useState("");
  const [parsed, setParsed] = useState<PasteParse | null>(null);
  const [headline, setHeadline] = useState("");
  const [date, setDate] = useState("");
  const [body, setBody] = useState("");
  const [localError, setLocalError] = useState("");
  const read = (value: string) => {
    setPaste(value); setLocalError("");
    const next = parsePastedStatus(value, receiptNumber);
    setParsed(next.empty ? null : next);
    setHeadline(next.headline); setDate(next.date ?? ""); setBody(next.body);
  };
  const blocked = parsed?.blocks.includes("too-long") || parsed?.receipt === "mismatch";
  const showFields = !!parsed && !parsed.blocks.includes("too-long");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (blocked || saving) return;
    try { onSave(validateConfirmedStatus({ headline, date: date || null, body }, receiptNumber)); }
    catch (problem) { setLocalError(problem instanceof PastedStatusError ? problem.message : C.errors.invalid); }
  };
  const blocks = parsed?.blocks.filter((block) => block === "too-long" || block === "receipt-mismatch") ?? [];
  const shownError = localError || error;
  const found = parsed ? (Object.keys(C.parts) as Array<keyof typeof C.parts>).filter((part) => parsed.recognized[part]) : [];
  const missing = parsed ? (Object.keys(C.parts) as Array<keyof typeof C.parts>).filter((part) => !parsed.recognized[part]) : [];
  return <form className="status-form status-paste" data-keyboard-actions onSubmit={submit} noValidate>
    <label htmlFor={`${id}-paste`}><span>{C.label}</span></label>
    <p id={`${id}-hint`} className="paste-hint">{C.hint}</p>
    <textarea id={`${id}-paste`} autoFocus rows={4} autoComplete="off" autoCorrect="off" spellCheck={false} aria-describedby={`${id}-hint ${id}-device`} value={paste} onChange={(event) => read(event.target.value)} />
    <p id={`${id}-device`} className="paste-hint">{C.device}</p>
    {blocks.length > 0 && <div role="alert">{blocks.map((block) => <p key={block} className="form-error">{C.blocks[block].replaceAll("{receipt}", receiptNumber)}</p>)}</div>}
    <div role="status" aria-live="polite">{parsed && showFields && <div className="paste-notes">
      <p>{found.length > 0 && <>{C.found} {found.map((part) => C.parts[part]).join(", ")}. </>}{missing.length > 0 && <>{C.notFound} {missing.map((part) => C.parts[part]).join(", ")}.</>}</p>
      {(parsed.sensitive.length > 0 || parsed.warnings.length > 0) && <ul>
        {parsed.sensitive.map((type) => <li key={type}>{C.sensitive[type]}</li>)}
        {parsed.warnings.map((warning) => <li key={warning}>{C.warnings[warning]}</li>)}
      </ul>}
      <p>{C.review}</p>
    </div>}</div>
    {showFields && <>
      <label htmlFor={`${id}-headline`}><span>{C.headline}</span></label>
      <input id={`${id}-headline`} enterKeyHint="next" autoComplete="off" aria-describedby={`${id}-headline-hint`} aria-invalid={!!shownError && !headline.trim()} value={headline} onChange={(event) => { setHeadline(event.target.value); setLocalError(""); }} />
      <small id={`${id}-headline-hint`}>{C.headlineHint}</small>
      <label htmlFor={`${id}-date`}><span>{C.date}</span></label>
      <input id={`${id}-date`} type="date" aria-describedby={`${id}-date-hint`} value={date} onChange={(event) => { setDate(event.target.value); setLocalError(""); }} />
      <small id={`${id}-date-hint`}>{C.dateHint}</small>
      <label htmlFor={`${id}-body`}><span>{C.body}</span></label>
      <textarea id={`${id}-body`} rows={5} aria-describedby={`${id}-body-hint`} value={body} onChange={(event) => { setBody(event.target.value); setLocalError(""); }} />
      <small id={`${id}-body-hint`}>{C.bodyHint}</small>
    </>}
    {shownError && <p className="form-error" role="alert">{shownError}</p>}
    <div data-form-action className="pending-actions">
      <button className="primary" disabled={saving || !showFields || blocked || !headline.trim()}>{saving ? C.saving : C.save}</button>
      <button type="button" className="text-button" disabled={saving} onClick={onCancel}>{C.cancel}</button>
    </div>
    <button type="button" className="text-button" disabled={saving} onClick={onTypeInstead}>{C.typeInstead}</button>
  </form>;
}

/** History text for an event: pasted entries show headline, status date and message on separate lines. */
export function CaseEventText({ text, source, formatDate }: { text: string; source: string; formatDate: (iso: string) => string }) {
  if (source !== "user-pasted") return <span className="event-text">{text}</span>;
  const [headline, ...rest] = text.split("\n");
  return <span className="event-text pasted"><strong>{headline}</strong>{rest.map((line, index) => {
    const dated = new RegExp(`^${C.dateLine} (\\d{4}-\\d{2}-\\d{2})$`).exec(line);
    return <span key={index} className="event-line">{dated ? `${C.dateLine} ${formatDate(dated[1])}` : line}</span>;
  })}</span>;
}
