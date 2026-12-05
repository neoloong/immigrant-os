/**
 * Glue between the USCIS Torch client and the workspace write path.
 *
 * Status writes go through updateCaseStatus() — the single write path shared
 * by web, MCP and (now) the official sync — with source "uscis_api", which
 * stamps tracked_cases.status_source and the appended case_status_events row.
 * An event is appended only when the fetched status differs from the stored
 * one (see decideStatusSync in uscis-torch.ts).
 *
 * This module is not wired into any route or schedule yet. It becomes
 * reachable only when a caller passes an env for which
 * isUscisSyncEnabled(env) is true; production Torch access additionally
 * requires the USCIS affidavit + demo process, so the sandbox is the only
 * environment this can talk to today.
 */
import {
  decideStatusSync,
  fetchTorchCaseStatus,
  type UscisTorchEnv,
} from "./uscis-torch";
import { updateCaseStatus } from "./workspace";

export type CaseSyncTarget = {
  id: string;
  profileId: string;
  receiptNumber: string;
  statusText: string;
};

export type CaseSyncOutcome =
  | { outcome: "appended"; statusText: string }
  | { outcome: "unchanged"; statusText: string };

export async function syncCaseFromTorch(
  owner: string,
  target: CaseSyncTarget,
  env: UscisTorchEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<CaseSyncOutcome> {
  const status = await fetchTorchCaseStatus(env, target.receiptNumber, fetchImpl);
  if (decideStatusSync(target.statusText, status.statusTextEn) === "skip") {
    return { outcome: "unchanged", statusText: status.statusTextEn };
  }
  await updateCaseStatus(
    owner,
    target.id,
    status.statusTextEn,
    target.profileId || null,
    "uscis_api",
  );
  return { outcome: "appended", statusText: status.statusTextEn };
}
