"use client";

// Extension of stay (Form I-539) workspace for a VISITOR profile: plain-language
// dates computed from the I-94 date the user entered, the per-profile checklist,
// and official preparation topics. No eligibility determinations, no legal advice;
// every date note links its official USCIS source and the fee is never stated.

import { useEffect, useId, useState } from "react";
import type { ImmigrationProfile } from "../lib/profile";
import {
  CHECKLIST_GROUP_LABELS,
  DRAFT_LABEL,
  I539_SOURCES,
  type ChecklistGroup,
  type ExtensionChecklistItem,
  type ExtensionHelper,
  type ExtensionSource,
} from "../lib/extension";
import Icon from "./icon";
import { clearDateRemindersOnAuthError } from "../lib/native-notifications";

type Person = { name: string; possessive: string; possessiveCap: string; isSelf: boolean };
type Notify = (message: string, tone?: "success" | "error") => void;
type HelperResponse = { profileId: string; extension: ExtensionHelper };
type Available = Extract<ExtensionHelper, { available: true }>;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store", headers: { "content-type": "application/json" } });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    clearDateRemindersOnAuthError(response.status);
    throw new Error(payload.error || `Request failed (${response.status}).`);
  }
  return payload;
}

const plain = (value: string) => value ? new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`)) : "Not entered";
function relative(days: number) {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}
function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function SourceLink({ source }: { source: ExtensionSource }) {
  return <a className="ext-source" href={source.url} target="_blank" rel="noreferrer">{source.label}{source.section ? ` — “${source.section}”` : ""} <Icon name="external" size={16} /></a>;
}

export default function ExtensionView({ profile, person, onBack, onEdit, notify }: {
  profile: ImmigrationProfile;
  person: Person;
  onBack: () => void;
  onEdit: () => void;
  notify: Notify;
}) {
  const [loaded, setLoaded] = useState<{ key: string; data: ExtensionHelper } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const query = `?today=${localToday()}${profile.id ? `&profileId=${encodeURIComponent(profile.id)}` : ""}`;

  const dataKey = JSON.stringify([query, profile.lifecycleStage, profile.statusSubtype, profile.i94ExpirationDate]);
  const data = loaded?.key === dataKey ? loaded.data : null;
  const load = async () => {
    try {
      const result = await request<HelperResponse>(`/api/extension${query}`);
      setLoaded({ key: dataKey, data: result.extension }); setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load the extension helper.");
    }
  };
  useEffect(() => {
    let active = true;
    request<HelperResponse>(`/api/extension${query}`)
      .then((result) => { if (active) setLoaded({ key: dataKey, data: result.extension }); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : "Unable to load the extension helper."); });
    return () => { active = false; };
  }, [query, dataKey]);

  const toggle = async (item: ExtensionChecklistItem) => {
    setBusy(item.id);
    try {
      await request("/api/actions", { method: "POST", body: JSON.stringify({ actionKey: item.id, completed: !item.completed, profileId: profile.id }) });
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Unable to update the checklist.", "error");
    } finally { setBusy(""); }
  };

  const saveRequestedUntil = async (value: string | null) => {
    setBusy("requested-until");
    try {
      const result = await request<HelperResponse>(`/api/extension${query}`, { method: "PUT", body: JSON.stringify({ requestedUntil: value }) });
      setLoaded({ key: dataKey, data: result.extension });
      notify(value ? "Requested-until date saved." : "Requested-until date cleared.");
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : "Unable to save the date.", "error");
      return false;
    } finally { setBusy(""); }
  };

  const intro = <section className="page-intro"><div><p className="eyebrow">Extension of stay · Form I-539</p><h1>{person.possessiveCap} extension of stay</h1><p>User-entered dates, app-generated planning references and preparation topics. This does not determine legal deadlines or eligibility. USCIS decides every application.</p></div><div className="intro-actions"><button type="button" className="secondary" onClick={onBack}><Icon name="back" /> Back to plan</button></div></section>;

  if (error && !data) return <div className="page ext-page">{intro}<section className="plan-empty"><span className="plan-empty-icon"><Icon name="alert" /></span><h2>Couldn’t load the extension helper</h2><p>{error}</p><button type="button" className="primary" onClick={() => void load()}>Try again</button></section></div>;
  if (!data) return <div className="page ext-page">{intro}<p className="ext-loading" role="status"><span className="spinner" aria-hidden="true" /> Loading…</p></div>;
  if (!data.available) {
    const missing = data.reason === "missing-i94";
    return <div className="page ext-page">{intro}<section className="plan-empty"><span className="plan-empty-icon"><Icon name={missing ? "calendar" : "info"} /></span>
      <h2>{missing ? "Add the I-94 admit-until date first" : data.reason === "visa-waiver" ? "I-539 helper unavailable for WT/WB" : "Confirm your I-94 admission class"}</h2>
      <p>{missing ? "Every date here is worked out from the “Admit Until Date” on the most recent I-94 record (i94.cbp.dhs.gov)." : data.message ?? "This helper is for profiles with an explicitly confirmed B-1 or B-2 admission class."}</p>
      <button type="button" className="primary" onClick={onEdit}><Icon name="edit" /> Edit details</button>
    </section><Sources sources={data.sources} /></div>;
  }

  return <div className="page ext-page">
    {intro}
    <p className="ext-draft-label" role="note"><Icon name="alert" size={18} /><strong>{DRAFT_LABEL}</strong></p>
    <TimelineCards data={data} busy={busy === "requested-until"} onSave={saveRequestedUntil} />
    <Checklist data={data} busy={busy} onToggle={(item) => void toggle(item)} />
    <p className="review-note">A receipt confirms filing, not approval. This app does not determine status, work permission, travel consequences or ability to remain while a request is pending. Consult qualified counsel about those questions.</p>
    <Sources sources={data.sources} />
    <p className="legal-note">Immigrant OS provides general administrative information, not legal advice. It does not determine eligibility or replace an accredited representative or immigration attorney.</p>
  </div>;
}

function TimelineCards({ data, busy, onSave }: { data: Available; busy: boolean; onSave: (value: string | null) => Promise<boolean> }) {
  const t = data.timeline;
  const byId = Object.fromEntries(t.dates.map((d) => [d.id, d]));
  const fileBy = byId["recommended-file-by"], deadline = byId.deadline, until = byId["requested-until"], opens = byId["earliest-suggested"];
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(t.requestedUntilDate);
  const inputId = useId();

  const phaseNote = t.phase === "after-i94-date" || t.phase === "after-recommended-date"
    ? <>The saved date or 45-day suggestion reference has passed in this date comparison. This does not determine timeliness or your status. If your date is near or has passed, seek qualified immigration advice promptly.</>
    : <>The six-month and 45-day references reflect USCIS suggestions, not a legal filing window or deadline.</>;

  return <section className="section-block" aria-labelledby="ext-dates-title">
    <div className="section-heading"><div><h2 id="ext-dates-title">Key dates</h2></div><span>From the I-94 date you entered: {plain(t.i94ExpirationDate)}</span></div>
    {phaseNote && <p className={`review-note ${t.phase === "after-i94-date" || t.phase === "after-recommended-date" ? "warn" : ""}`}><Icon name="info" size={18} /><span>{phaseNote}</span></p>}
    <div className="ext-dates">
      <article className={`ext-date-card ${fileBy.daysFromToday < 0 ? "past" : fileBy.daysFromToday <= 30 ? "soon" : ""}`}>
        <p className="ext-date-kicker">45-day reference (USCIS suggestion)</p>
        <strong>{plain(fileBy.date)}</strong>
        <span className="ext-when">{relative(fileBy.daysFromToday)}</span>
        <p>{fileBy.note}</p>
        <SourceLink source={fileBy.source} />
      </article>
      <article className={`ext-date-card ${deadline.daysFromToday < 0 ? "past" : deadline.daysFromToday <= 30 ? "soon" : ""}`}>
        <p className="ext-date-kicker">Entered I-94 date — verify current records</p>
        <strong>{plain(deadline.date)}</strong>
        <span className="ext-when">{relative(deadline.daysFromToday)}</span>
        <p>{deadline.note}</p>
        <SourceLink source={deadline.source} />
      </article>
      <article className="ext-date-card accent">
        <p className="ext-date-kicker">Requested end date you entered</p>
        {editing
          ? <form className="ext-until-form" onSubmit={async (event) => { event.preventDefault(); if (await onSave(value)) setEditing(false); }}>
              <label htmlFor={inputId} className="visually-hidden">Requested-until date</label>
              <input id={inputId} type="date" value={value} min={t.i94ExpirationDate} required onChange={(event) => setValue(event.target.value)} />
              <div><button type="submit" className="primary" disabled={busy || !value}>Save</button><button type="button" className="secondary" onClick={() => { setEditing(false); setValue(t.requestedUntilDate); }}>Cancel</button></div>
            </form>
          : <strong>{plain(t.requestedUntilDate)}</strong>}
        <span className="ext-when">{t.requestedUntilDate ? "Your chosen date" : "No date selected by the app"}</span>
        <p>{until?.note ?? "Enter the date you intend to request. This app does not select a duration or departure plan."}</p>
        {until && until.daysFromToday < 0 && <p className="ext-small-warn">This date is earlier than today. It is kept exactly as you entered it; this app does not determine timeliness or your status.</p>}
        {t.savedRequestedUntilIgnored && <p className="ext-small-warn">A previously saved date was on or before the current I-94 date, so no requested date is shown. The saved value has not been deleted.</p>}
        {!editing && <div className="ext-card-actions"><button type="button" className="secondary" onClick={() => { setValue(t.requestedUntilDate); setEditing(true); }}><Icon name="edit" size={18} /> Change</button>{Boolean(t.requestedUntilDate) && <button type="button" className="secondary" disabled={busy} onClick={() => void onSave(null)}>Clear date</button>}</div>}
        <SourceLink source={I539_SOURCES.form} />
      </article>
    </div>
    <p className="ext-window">Six-month suggestion reference: {plain(opens.date)} (6 months before the entered I-94 date; not a legal filing window). <SourceLink source={opens.source} /></p>
  </section>;
}

function Checklist({ data, busy, onToggle }: { data: Available; busy: string; onToggle: (item: ExtensionChecklistItem) => void }) {
  const groups = Array.from(new Set(data.checklist.map((item) => item.group))) as ChecklistGroup[];
  const p = data.progress;
  return <section className="section-block" aria-labelledby="ext-checklist-title">
    <div className="section-heading"><div><h2 id="ext-checklist-title">Checklist</h2></div><span>{p.done} of {p.total} worksheet items checked</span></div>
    <div className="ext-progress" role="progressbar" aria-label="Worksheet items checked" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done}><span style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} /></div>
    <p>{p.note}</p>
    {groups.map((group) => <div className="ext-group" key={group}>
      <h3>{CHECKLIST_GROUP_LABELS[group]}</h3>
      <div className="action-list">{data.checklist.filter((item) => item.group === group).map((item) => <article className={`action-row ext-check-row ${item.completed ? "done" : ""}`} key={item.id}>
        <button type="button" className="check-button" disabled={busy === item.id} onClick={() => onToggle(item)} aria-label={item.completed ? `Mark “${item.title}” not done` : `Mark “${item.title}” done`} aria-pressed={item.completed}>{item.completed && <Icon name="check" size={14} />}</button>
        <div className="action-copy">
          {item.optional && <div className="tag-row"><span className="tag ongoing">Reference item — check applicability</span></div>}
          <h4>{item.title}</h4>
          <p>{item.detail}</p>
          {item.group === "fee" && <p><a className="ext-inline-link" href={I539_SOURCES.form.url} target="_blank" rel="noreferrer">Check the current fee on the USCIS I-539 page <Icon name="external" size={14} /></a></p>}
          <details><summary>Source</summary><a href={item.source.url} target="_blank" rel="noreferrer">{item.source.label}{item.source.section ? ` — “${item.source.section}”` : ""} <Icon name="external" /></a></details>
        </div>
      </article>)}</div>
    </div>)}
  </section>;
}

function Sources({ sources }: { sources: ExtensionSource[] }) {
  return <section className="info-strip"><Icon name="info" /><div><strong>Official sources</strong><p>Check every date and requirement against these USCIS pages before you file. The filing fee changes; check the current fee on the <a href={I539_SOURCES.form.url} target="_blank" rel="noreferrer">USCIS I-539 page</a>.</p><ul className="ext-source-list">{sources.map((source) => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.label} <Icon name="external" size={14} /></a></li>)}</ul></div></section>;
}
