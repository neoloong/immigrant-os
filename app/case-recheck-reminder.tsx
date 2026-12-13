"use client";
import { useId, useState, type FormEvent } from "react";
import { caseRecheckCalendar, localToday, recheckDateError, RECHECK_COPY as C } from "../lib/case-recheck";
import { NUDGE_LINKS } from "../lib/case-nudge";

export default function CaseRecheckReminder() {
  const id = useId();
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  function download(event: FormEvent) {
    event.preventDefault(); setMessage("");
    const invalid = recheckDateError(date);
    setError(invalid ?? "");
    if (invalid) return;
    try {
      // A fresh UID per download, so a corrected date is a separate event
      // rather than one a calendar app may dedupe away.
      const calendar = caseRecheckCalendar(date, crypto.randomUUID());
      const url = URL.createObjectURL(new Blob([calendar], { type: "text/calendar;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url; link.download = "immigrant-os-recheck.ics";
      document.body.appendChild(link);
      try { link.click(); }
      finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
      setMessage(C.downloaded);
    } catch { setError(C.failed); }
  }
  return <section aria-labelledby={`${id}-title`}>
    <h4 id={`${id}-title`}>{C.title}</h4>
    <p>{C.boundary}</p>
    <p><a href={NUDGE_LINKS.processingTimes} target="_blank" rel="noreferrer">{C.link}</a></p>
    <p id={`${id}-hint`}>{C.hint}</p>
    <form className="case-recheck-form" onSubmit={download} noValidate>
      <label htmlFor={`${id}-date`}>{C.label}</label>
      <input id={`${id}-date`} type="date" required min={localToday()} value={date} aria-invalid={!!error} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`} onChange={(event) => { setDate(event.target.value); setError(""); setMessage(""); }} />
      {error && <p id={`${id}-error`} className="form-error" role="alert">{error}</p>}
      <button type="submit" className="secondary">{C.button}</button>
    </form>
    {message && <p role="status">{message}</p>}
  </section>;
}
