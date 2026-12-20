export type LoginNext = "connect" | "settings";

const LOGIN_NEXT_VALUES: readonly LoginNext[] = ["connect", "settings"];

// Strict allowlist for post-login destinations. Never accept arbitrary URLs,
// paths, fragments, or client-supplied payloads: only exact internal tokens.
export function parseLoginNext(value: unknown): LoginNext | undefined {
  return typeof value === "string" ? LOGIN_NEXT_VALUES.find((item) => item === value) : undefined;
}

export function parseLoginNextParam(params: URLSearchParams): LoginNext | undefined {
  const values = params.getAll("next");
  return values.length === 1 ? parseLoginNext(values[0]) : undefined;
}

export function loginDestination(next?: LoginNext): "/" | "/#connect" | "/#/settings" {
  const parsed = parseLoginNext(next);
  if (parsed === "connect") return "/#connect";
  if (parsed === "settings") return "/#/settings";
  return "/";
}

export function loginHref(options: { step?: "verify"; error?: string; next?: LoginNext } = {}): string {
  const params = new URLSearchParams();
  if (options.step === "verify") params.set("step", "verify");
  if (options.error) params.set("error", options.error);
  const next = parseLoginNext(options.next);
  if (next) params.set("next", next);
  const query = params.toString();
  return query ? `/auth/login?${query}` : "/auth/login";
}
