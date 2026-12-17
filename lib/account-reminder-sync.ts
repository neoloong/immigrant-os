import { clearDateReminders } from "./native-notifications";

export const ACCOUNT_SIGNAL_STORAGE_KEY = "immigrant-os:account-signal:v1";

let syncGeneration = 0;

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

/** Remove this device's marker without blocking successful account deletion. */
export function clearAccountSignal(): void {
  // Invalidate pending account-switch cleanup so it cannot restore the marker.
  ++syncGeneration;
  try {
    readStorage()?.removeItem(ACCOUNT_SIGNAL_STORAGE_KEY);
  } catch {
    // Fail open if storage removal is blocked.
  }
}

function writeSignal(storage: Storage, signal: string): void {
  try {
    storage.setItem(ACCOUNT_SIGNAL_STORAGE_KEY, signal);
  } catch {
    // Fail open if storage writes are blocked.
  }
}

/**
 * Compares the server-derived account signal against the last observed signal
 * stored on this device. When a different signed-in account loads the workspace
 * directly (e.g. session cookie replaced without explicit sign-out), clears the
 * previous account's local date reminders and advances the stored signal only
 * after cleanup resolves (and only if no newer signal has arrived).
 *
 * If cleanup fails, the previous signal stays stored so the next load retries.
 * A detected account change clears old reminders only and does not
 * auto-schedule reminders for the new account (opt-in in Settings is required).
 */
export function syncAccountReminders(
  signal: string | null | undefined,
  clearReminders: () => Promise<void> = clearDateReminders,
): void {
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

  const generation = ++syncGeneration;

  if (previous === null) {
    // First run or post-upgrade load: bind this device to the current account
    // without clearing pre-existing reminders whose owner cannot be attributed.
    writeSignal(storage, signal);
    return;
  }

  if (previous === signal) return;

  // Proven account change (or secret rotation): clear prior reminders on the
  // existing serial() queue without auto-scheduling for the new account.
  // Advance the stored signal only after clearDateReminders() resolves and
  // only if this sync is still the latest generation; on failure keep the
  // previous signal so the next load retries.
  let pendingClear: Promise<void>;
  try {
    pendingClear = Promise.resolve(clearReminders());
  } catch {
    return;
  }
  void pendingClear.then(
    () => {
      if (generation !== syncGeneration) return;
      writeSignal(storage, signal);
    },
    () => undefined,
  );
}
