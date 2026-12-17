"use client";
import { clearDateReminders, clearDateRemindersOnAuthError } from "../lib/native-notifications";
import { clearAccountSignal } from "../lib/account-reminder-sync";
import { useState, type FormEvent } from "react";
import { ACCOUNT_DELETION_BOUNDARIES, ACCOUNT_DELETION_SCOPE } from "../lib/account-data";

export default function AccountDeletion() {
  const [expanded, setExpanded] = useState(false);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [deleted, setDeleted] = useState(false);
  async function submit(sending: boolean) {
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/account-deletion${sending ? "/code" : ""}`, {
        method: "POST", headers: { "content-type": "application/json" }, cache: "no-store",
        body: JSON.stringify(sending ? {} : { code, confirmation }),
      });
      const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string };
      if (!response.ok || data.ok !== true) {
        clearDateRemindersOnAuthError(response.status);
        throw new Error(data.error ?? "Deletion did not finish. Please try again.");
      }
      if (sending) { setSent(true); setMessage(data.message ?? ""); }
      else {
        setDeleted(true);
        clearAccountSignal();
        let deviceCleanupFailed = false;
        try { await clearDateReminders(); } catch { deviceCleanupFailed = true; }
        // Leave the authenticated UI and its in-memory records. The destination
        // explains remaining local copies without claiming success from a URL.
        window.location.replace(deviceCleanupFailed ? "/delete-account#device-reminders" : "/delete-account");
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "We could not confirm the result. Reload before trying again."); }
    finally { setBusy(false); }
  }
  return <section className="settings-card settings-stack account-deletion" aria-labelledby="delete-account-title">
    <h2 id="delete-account-title">Delete account</h2>
    <p>Remove your whole account, including every family member’s records. This cannot be undone.</p>
    <p><a href="/support">Support</a> · <a href="/privacy">Privacy</a> · <a href="/delete-account">Deletion details</a></p>
    {!expanded && <button type="button" className="secondary" onClick={() => setExpanded(true)}>Review account deletion</button>}
    {expanded && <>
      <h3>What will be deleted</h3>
      <ul>{ACCOUNT_DELETION_SCOPE.map((item) => <li key={item}>{item}</li>)}</ul>
      <p>{ACCOUNT_DELETION_BOUNDARIES}</p>
      <p>Close other tabs and finish uploads before continuing. We will email a fresh deletion code to your sign-in address. A sign-in code will not work here.</p>
      <button type="button" className="secondary" disabled={busy || deleted} onClick={() => void submit(true)}>{sent ? "Send a new deletion code" : "Email deletion code"}</button>
      {sent && <form className="agent-form" onSubmit={(event: FormEvent) => { event.preventDefault(); void submit(false); }}>
        <label>Deletion code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value)} /></label>
        <label>Type DELETE to confirm<input required autoComplete="off" spellCheck={false} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></label>
        <button type="submit" className="secondary danger-text" disabled={busy || deleted || confirmation !== "DELETE" || !/^\d{6}$/.test(code)}>{busy ? "Working…" : "Permanently delete my account"}</button>
      </form>}
      <button type="button" className="text-button" disabled={busy || deleted} onClick={() => { setExpanded(false); setCode(""); setConfirmation(""); setMessage(""); }}>Cancel</button>
    </>}
    {message && <p role="status">{message}</p>}
    {deleted && <p role="status">Your account and its active server data have been deleted. <a href="/delete-account">Review remaining local copies</a>.</p>}
  </section>;
}
