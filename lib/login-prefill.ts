import { getAuthConfig, hmacSha256, timingSafeEqual } from "./auth";

// Convenience only: never an identity or an eligibility signal. Signed to
// reject tampering, bounded server-side as well as by the browser's Max-Age.
const NAME = "immigrant_login_email";
const TTL_SECONDS = 600;
export function validPrefillEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"'\\]+@[^\s@<>"'\\]+\.[^\s@<>"'\\]+$/.test(email) ? email : null;
}
const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export async function prefillCookie(request: Request, value?: string): Promise<string> {
  const email = validPrefillEmail(value);
  const secret = getAuthConfig().sessionSecret;
  let cookieValue = "";
  if (email && secret) {
    const data = encodeURIComponent(JSON.stringify({ email, at: Date.now() }));
    cookieValue = `${data}.${hex(await hmacSha256(secret, `login-prefill:v1:${data}`))}`;
  }
  return `${NAME}=${cookieValue}; Path=/auth/login; HttpOnly; SameSite=Lax; Max-Age=${cookieValue ? TTL_SECONDS : 0}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}`;
}
export async function readPrefillEmail(request: Request): Promise<string | undefined> {
  const secret = getAuthConfig().sessionSecret;
  if (!secret) return undefined;
  const value = (request.headers.get("cookie") ?? "").split(";").map((v) => v.trim()).find((v) => v.startsWith(`${NAME}=`))?.slice(NAME.length + 1);
  if (!value || value.length > 2200) return undefined;
  const split = value.lastIndexOf(".");
  const data = value.slice(0, split), signature = value.slice(split + 1);
  if (!/^[a-f0-9]{64}$/.test(signature)) return undefined;
  const expected = await hmacSha256(secret, `login-prefill:v1:${data}`);
  const supplied = Uint8Array.from(signature.match(/../g)!, (s) => parseInt(s, 16));
  if (!timingSafeEqual(expected, supplied)) return undefined;
  try {
    const parsed = JSON.parse(decodeURIComponent(data));
    if (!Number.isFinite(parsed.at) || parsed.at > Date.now() || Date.now() - parsed.at >= TTL_SECONDS * 1000) return undefined;
    return validPrefillEmail(parsed.email) ?? undefined;
  } catch { return undefined; }
}
