import { clearDateReminders } from "./native-notifications";

export const ACCOUNT_SIGNAL_STORAGE_KEY = "immigrant-os:account-signal:v1";

function readStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    const storage = window.localStorage;
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      return null;
    }
    return storage;
  } catch {
    return null;
  }
}

/**
 * Compares the server-derived account signal against the last observed signal
 * stored on this device. When a different signed-in account loads the workspace
 * directly (e.g. session cookie replaced without explicit sign-out), clears the
 * previous account's local date reminders and updates the stored signal.
 *
 * A detected account change clears old reminders only and does not
 * auto-schedule reminders for the new account (opt-in in Settings is required).
 */
export function syncAccountReminders(signal: string | null | undefined): void {
  if (!signal) return;
  const storage = readStorage();
  if (!storage) return;

  let previous: string | null;
  try {
    previous = storage.getItem(ACCOUNT_SIGNAL_STORAGE_KEY);
  } catch {
    // Storage unavailable: fail open without clearing or throwing; 401-based
    // cleanup still applies on session revocation/expiry.
    return;
  }

  if (previous === null) {
    // First run or post-upgrade load: bind this device to the current account
    // without clearing pre-existing reminders whose owner cannot be attributed.
    try {
      storage.setItem(ACCOUNT_SIGNAL_STORAGE_KEY, signal);
    } catch {
      // Fail open if storage writes are blocked.
    }
    return;
  }

  if (previous === signal) return;

  // Proven account change (or secret rotation): clear prior reminders on the
  // existing serial() queue without auto-scheduling for the new account.
  void clearDateReminders().catch(() => undefined);
  try {
    storage.setItem(ACCOUNT_SIGNAL_STORAGE_KEY, signal);
  } catch {
    // Fail open if storage writes are blocked.
  }
}
