/**
 * USCIS Torch Case Status API client (sandbox-first).
 *
 * Official references:
 * - Access tokens: https://developer.uscis.gov/node/103
 * - Sandbox rules/quotas: https://developer.uscis.gov/get-started/sandbox
 *
 * The Torch APIs use OAuth 2.0 client credentials. Client credentials are
 * issued when a Developer Team App is created on the portal; the sandbox app
 * selects the "Case Status API - Sandbox" product. Access tokens expire
 * after 30 minutes, so this client requests a fresh token per sync run
 * instead of caching one.
 *
 * This module is deliberately self-contained (no relative imports) so it can
 * be unit-tested by transpiling this single file, and so the HTTP surface can
 * be exercised with an injected fetch implementation.
 *
 * Nothing in the product calls this in a user path yet: sync stays behind
 * USCIS_SYNC_ENABLED plus configured credentials, and the base URL defaults
 * to the sandbox host. Production endpoints are only issued by USCIS after
 * the affidavit + demo process, so there is no production URL to default to.
 */

export type UscisTorchEnv = {
  USCIS_SYNC_ENABLED?: string;
  USCIS_TORCH_CLIENT_ID?: string;
  USCIS_TORCH_CLIENT_SECRET?: string;
  USCIS_TORCH_BASE_URL?: string;
};

export const TORCH_SANDBOX_BASE_URL = "https://api-int.uscis.gov";

/** Sample receipt the portal documentation uses for the sandbox API. */
export const TORCH_SANDBOX_SAMPLE_RECEIPT = "EAC9999103402";

/**
 * RFC-9457 Problem Details entry, in the exact shape the Torch platform
 * returns (see the sandbox documentation). The portal requires the
 * error.message to be displayable in the consuming application, so it is
 * preserved verbatim on TorchApiError.
 */
export type TorchProblem = {
  code: string;
  message: string;
  category: string;
  reference: string;
  status: number;
  traceId: string;
};

export class TorchApiError extends Error {
  readonly httpStatus: number;
  readonly problem: TorchProblem | null;

  constructor(message: string, httpStatus: number, problem: TorchProblem | null) {
    super(message);
    this.name = "TorchApiError";
    this.httpStatus = httpStatus;
    this.problem = problem;
  }
}

export type TorchCaseStatus = {
  receiptNumber: string;
  formType: string;
  submittedDate: string;
  modifiedDate: string;
  statusTextEn: string;
  statusDescEn: string;
  statusTextEs: string;
  statusDescEs: string;
  history: unknown;
};

export type TorchAccessToken = {
  accessToken: string;
  expiresIn: number;
  apiProducts: string[];
};

export function torchBaseUrl(env: UscisTorchEnv): string {
  const raw = (env.USCIS_TORCH_BASE_URL ?? "").trim();
  return (raw || TORCH_SANDBOX_BASE_URL).replace(/\/+$/, "");
}

/**
 * Sync is available only when the operator explicitly enabled it AND both
 * client credentials are configured. Mirrors the GOOGLE_LOGIN_ENABLED gate.
 */
export function isUscisSyncEnabled(env: UscisTorchEnv): boolean {
  return (
    env.USCIS_SYNC_ENABLED === "true" &&
    Boolean(env.USCIS_TORCH_CLIENT_ID?.trim()) &&
    Boolean(env.USCIS_TORCH_CLIENT_SECRET?.trim())
  );
}

export function parseProblemDetails(payload: unknown): TorchProblem | null {
  if (!payload || typeof payload !== "object") return null;
  const errors = (payload as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const first = errors[0] as Record<string, unknown> | null;
  if (!first || typeof first !== "object") return null;
  return {
    code: String(first.code ?? ""),
    message: String(first.message ?? ""),
    category: String(first.category ?? ""),
    reference: String(first.reference ?? ""),
    status: Number(first.status ?? 0) || 0,
    traceId: String(first.traceId ?? ""),
  };
}

export function parseCaseStatusResponse(payload: unknown): TorchCaseStatus {
  const cs = (payload as { case_status?: Record<string, unknown> } | null)?.case_status;
  if (!cs || typeof cs !== "object") {
    throw new TorchApiError(
      "Torch case status response did not include a case_status object.",
      0,
      null,
    );
  }
  return {
    receiptNumber: String(cs.receiptNumber ?? ""),
    formType: String(cs.formType ?? ""),
    submittedDate: String(cs.submittedDate ?? ""),
    modifiedDate: String(cs.modifiedDate ?? ""),
    statusTextEn: String(cs.current_case_status_text_en ?? ""),
    statusDescEn: String(cs.current_case_status_desc_en ?? ""),
    statusTextEs: String(cs.current_case_status_text_es ?? ""),
    statusDescEs: String(cs.current_case_status_desc_es ?? ""),
    history: cs.hist_case_status ?? null,
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function requestTorchAccessToken(
  env: UscisTorchEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<TorchAccessToken> {
  const clientId = env.USCIS_TORCH_CLIENT_ID?.trim();
  const clientSecret = env.USCIS_TORCH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new TorchApiError("USCIS Torch client credentials are not configured.", 0, null);
  }
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
  });
  const response = await fetchImpl(`${torchBaseUrl(env)}/oauth/accesstoken`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    const problem = parseProblemDetails(payload);
    throw new TorchApiError(
      problem?.message || `Torch access token request failed with HTTP ${response.status}.`,
      response.status,
      problem,
    );
  }
  const record = (payload ?? {}) as {
    access_token?: unknown;
    expires_in?: unknown;
    api_product_list_json?: unknown;
  };
  const accessToken = String(record.access_token ?? "");
  if (!accessToken) {
    throw new TorchApiError("Torch access token response did not include an access_token.", 0, null);
  }
  return {
    accessToken,
    expiresIn: Number(record.expires_in ?? 0) || 0,
    apiProducts: Array.isArray(record.api_product_list_json)
      ? record.api_product_list_json.map((item) => String(item))
      : [],
  };
}

export async function fetchTorchCaseStatusWithToken(
  env: UscisTorchEnv,
  accessToken: string,
  receiptNumber: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TorchCaseStatus> {
  const receipt = String(receiptNumber ?? "").trim();
  if (!receipt) {
    throw new TorchApiError("A receipt number is required to query case status.", 0, null);
  }
  const response = await fetchImpl(
    `${torchBaseUrl(env)}/case-status/${encodeURIComponent(receipt)}`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  );
  const payload = await readJson(response);
  if (!response.ok) {
    const problem = parseProblemDetails(payload);
    throw new TorchApiError(
      problem?.message || `Torch case status request failed with HTTP ${response.status}.`,
      response.status,
      problem,
    );
  }
  return parseCaseStatusResponse(payload);
}

/** Convenience wrapper: fresh token, then one case status query. */
export async function fetchTorchCaseStatus(
  env: UscisTorchEnv,
  receiptNumber: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TorchCaseStatus> {
  const token = await requestTorchAccessToken(env, fetchImpl);
  return fetchTorchCaseStatusWithToken(env, token.accessToken, receiptNumber, fetchImpl);
}

/**
 * The sync writes through the single case-status write path only when the
 * fetched status actually differs from the stored one, so repeated checks do
 * not spam the status history. Pure decision, kept here for unit testing.
 */
export function decideStatusSync(
  currentStatusText: string | null | undefined,
  fetchedStatusText: string,
): "append" | "skip" {
  const fetched = (fetchedStatusText ?? "").trim();
  if (!fetched) return "skip";
  return fetched === (currentStatusText ?? "").trim() ? "skip" : "append";
}
