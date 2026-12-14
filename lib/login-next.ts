export type LoginNext = "connect";

// Strict allowlist for post-login destinations. Never accept arbitrary URLs,
// paths, fragments, or client-supplied payloads.
export function parseLoginNext(value: unknown): LoginNext | undefined {
  return value === "connect" ? "connect" : undefined;
}

export function parseLoginNextParam(params: URLSearchParams): LoginNext | undefined {
  const values = params.getAll("next");
  return values.length === 1 ? parseLoginNext(values[0]) : undefined;
}

export function loginDestination(next?: LoginNext): "/" | "/#connect" {
  return next === "connect" ? "/#connect" : "/";
}

export function loginHref(options: { step?: "verify"; error?: string; next?: LoginNext } = {}): string {
  const params = new URLSearchParams();
  if (options.step === "verify") params.set("step", "verify");
  if (options.error) params.set("error", options.error);
  if (options.next === "connect") params.set("next", "connect");
  const query = params.toString();
  return query ? `/auth/login?${query}` : "/auth/login";
}
