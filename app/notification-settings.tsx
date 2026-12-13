"use client";
import { useEffect, useState, type FormEvent } from "react";
import type { ImmigrationProfile } from "../lib/profile";
import { buildDateReminders } from "../lib/date-notifications";
import { clearDateReminders, nativeNotifications, pendingDateReminders, replaceDateReminders } from "../lib/native-notifications";

export default function NotificationSettings({ profiles }: { profiles: ImmigrationProfile[] }) {
  const [available, setAvailable] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    setAvailable(Boolean(nativeNotifications()));
    void pendingDateReminders().then(setCount).catch(() => setMessage("We could not read this device’s reminders. Try turning them off before scheduling again."));
  }, []);
  async function update(enable: boolean) {
    setBusy(true); setMessage("");
    try {
      if (!enable) { await clearDateReminders(); setCount(0); setMessage("Date reminders on this device are off."); return; }
      const plan = buildDateReminders(profiles);
      const scheduled = await replaceDateReminders(plan.notifications); setCount(scheduled);
      setMessage(scheduled ? `${scheduled} reminders scheduled on this device.${plan.omitted ? ` ${plan.omitted} later reminders were not scheduled; refresh after earlier reminders have passed.` : ""}` : "No future passport or visa expiry dates to schedule. Previous date reminders were removed.");
    } catch (error) {
      setCount(null);
      setMessage(`${error instanceof Error ? error.message : "Unable to update device reminders."} Some reminders may have changed. You can turn them off and try again.`);
    } finally { setBusy(false); }
  }
  return <section className="settings-card settings-stack" aria-labelledby="device-reminders-title">
    <h2 id="device-reminders-title">Device date reminders</h2>
    {!available ? <p>Local reminders are unavailable in this browser or app version. They require an app build with notification support.</p> : <>
      <p>Optional reminders for passport and visa expiry dates saved across your family profiles: seven days before and on each date, around 9 a.m. using this device’s time zone when scheduled. They are planning references, not filing instructions. They do not assess immigration status.</p>
      <p>Notifications say “Review a saved date” and include no names, case numbers or document details. Anyone who can see your lock screen may see them. They are scheduled only on this device; no push server is used.</p>
      <p>This is a snapshot. After editing dates or changing time zones, select Schedule or refresh. Up to 60 upcoming reminders are kept; reminders on the same day are combined. Delivery depends on your device settings and is not guaranteed.</p>
      {count !== null && <p>{count} date reminders pending on this device.</p>}
      <div className="settings-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void update(true)}>Schedule or refresh reminders</button><button type="button" className="secondary" disabled={busy} onClick={() => void update(false)}>Turn off device reminders</button></div>
      <p>Signing out or deleting your account here attempts to clear these reminders on this device. Clear reminders separately on other devices.</p>
    </>}
    {message && <p role="status">{message}</p>}
  </section>;
}

export function AccountSignOut() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function signOut(event: FormEvent<HTMLFormElement>) {
    if (!nativeNotifications()) return;
    event.preventDefault(); const form = event.currentTarget; setBusy(true); setFailed(false);
    try { await clearDateReminders(); form.submit(); }
    catch { setBusy(false); setFailed(true); }
  }
  return <form action="/auth/logout" method="post" onSubmit={(event) => void signOut(event)}>
    <button type="submit" className="secondary" disabled={busy}>{busy ? "Signing out…" : "Sign out"}</button>
    {failed && <><p role="status">Device reminders could not be cleared. Retry, or sign out and remove them in your device’s notification settings.</p><button type="button" className="secondary" onClick={(event) => event.currentTarget.form?.submit()}>Sign out without clearing reminders</button></>}
  </form>;
}
