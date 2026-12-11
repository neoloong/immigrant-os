import { prefillCookie } from "./login-prefill";
import { eq } from "drizzle-orm";
import { ensureDatabase, getDb } from "../db";
import { waitlist } from "../db/schema";
import { normalizeEmail } from "./branded-login";
import { landingPage, landingPageResponse, UNIFORM_WAITLIST_MESSAGE, WAITLIST_THANKS_HREF } from "./public-pages";

// Public waitlist intake (instant access, 2026-11-29 spec). The landing page
// form posts here; a new entry is inserted as status "approved" with
// decided_at set, so the email is immediately eligible to sign in (see
// isEmailEligible in ./branded-login). Re-submitting an existing email never
// touches status/decided_at, so a declined row stays declined. Rollback:
// restore the "pending" / null insert defaults. The success response is
// uniform: it never reveals whether the email was already on the list or
// what its status is.
// Form posts get a 303 to the generic WAITLIST_THANKS_HREF (POST/Redirect/
// GET), so the browser lands on the thank-you banner inside #access.
export const WAITLIST_PATH = "/waitlist";
export { UNIFORM_WAITLIST_MESSAGE };

const PRIVATE_HEADERS = { "cache-control": "private, no-store" };
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const IP_WAITLIST_LIMIT = 10;
const MAX_TRACKED_KEYS = 2000;
const MAX_NAME_LENGTH = 120;
const MAX_NOTE_LENGTH = 500;
// Bots that auto-fill every field reveal themselves here; humans never see
// this field (it is rendered off-screen and skipped by keyboard navigation).
const HONEYPOT_FIELD = "website";

const ipWaitlistWindows = new Map<string, number[]>();

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { ...PRIVATE_HEADERS, ...extraHeaders } });
}

function isCrossSite(request: Request): boolean {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const secFetchSite = request.headers.get("sec-fetch-site");
  // Same rules as the branded-login endpoints (aligned 2026-11-28):
  // Origin "null" (Chrome form POSTs from no-referrer pages) is trusted
  // only with Sec-Fetch-Site: same-origin; a real Origin is authoritative;
  // Sec-Fetch-Site is the fallback when no Origin is present, because
  // real mobile browsers report "cross-site" on some legitimate posts.
  if (origin === "null") return secFetchSite !== "same-origin";
  if (origin) return origin !== url.origin;
  return secFetchSite === "cross-site";
}

function clientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "unknown";
}

function consumeRateLimit(store: Map<string, number[]>, key: string, limit: number, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const existing = (store.get(key) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= limit) {
    store.set(key, existing);
    const retryAfterSeconds = Math.max(1, Math.ceil((existing[0] + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  existing.push(now);
  store.set(key, existing);
  if (store.size > MAX_TRACKED_KEYS) {
    for (const [entryKey, timestamps] of store) {
      if (timestamps.every((ts) => ts <= cutoff)) store.delete(entryKey);
      if (store.size <= MAX_TRACKED_KEYS) break;
    }
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

type ParsedPayload =
  | { ok: true; isJson: boolean; data: Record<string, string> }
  | { ok: false; status: number; isJson: boolean; message: string };

async function parseRequestPayload(request: Request): Promise<ParsedPayload> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  const wantsJson = contentType === "application/json" || (request.headers.get("accept") ?? "").includes("application/json");
  if (contentType === "application/json") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return { ok: false, status: 400, isJson: true, message: "Invalid request body." };
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { ok: false, status: 400, isJson: true, message: "Invalid request body." };
    }
    const data: Record<string, string> = {};
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (typeof value === "string") data[key] = value;
    }
    return { ok: true, isJson: true, data };
  }
  if (contentType === "application/x-www-form-urlencoded") {
    const text = await request.text();
    const params = new URLSearchParams(text);
    const data: Record<string, string> = {};
    for (const [key, value] of params.entries()) {
      data[key] = value;
    }
    return { ok: true, isJson: wantsJson, data };
  }
  return { ok: false, status: 415, isJson: wantsJson, message: "Unsupported content type." };
}

function cleanField(value: string | undefined, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.trim().slice(0, maxLength);
  return cleaned ? cleaned : undefined;
}

function submittedValues(data: Record<string, string>): { email: string; name: string; note: string } {
  return {
    email: (data.email ?? "").trim().slice(0, 254),
    name: (data.name ?? "").slice(0, MAX_NAME_LENGTH),
    note: (data.note ?? "").slice(0, MAX_NOTE_LENGTH),
  };
}

export async function handleWaitlist(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { ...PRIVATE_HEADERS, allow: "POST" } });
  }
  if (isCrossSite(request)) {
    // A human submitting the form gets the landing page back with an
    // explanation; only JSON callers get a JSON error (same rule as the
    // branded-login endpoints).
    if ((request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
      return landingPageResponse(
        request,
        landingPage({ waitlistError: "We could not confirm this request came from our page. Please reload the page and try again." }),
        403,
      );
    }
    return jsonResponse({ error: "Invalid request origin." }, 403);
  }
  const payload = await parseRequestPayload(request);
  if (!payload.ok) {
    return payload.isJson
      ? jsonResponse({ error: payload.message }, payload.status)
      : landingPageResponse(request, landingPage({ waitlistError: payload.message }), payload.status);
  }

  const ipLimit = consumeRateLimit(ipWaitlistWindows, clientIp(request), IP_WAITLIST_LIMIT);
  if (!ipLimit.allowed) {
    const message = "Too many registration requests. Please wait and try again.";
    const retryHeader = { "retry-after": String(ipLimit.retryAfterSeconds) };
    return payload.isJson
      ? jsonResponse({ error: message }, 429, retryHeader)
      : landingPageResponse(request, landingPage({ waitlistError: message, waitlistValues: submittedValues(payload.data) }), 429, retryHeader);
  }

  // A filled honeypot means a bot: answer with the uniform success response
  // and store nothing, so the trap is invisible from the outside.
  const honeypotTripped = Boolean((payload.data[HONEYPOT_FIELD] ?? "").trim());
  if (!honeypotTripped) {
    const email = normalizeEmail(payload.data.email);
    if (!email) {
      const message = "Please enter a valid email address.";
      // Direct re-render (no redirect) with what the visitor typed, like the
      // branded-login verify page; the form's #access action fragment keeps
      // the error banner in view.
      return payload.isJson
        ? jsonResponse({ error: message }, 400)
        : landingPageResponse(request, landingPage({ waitlistError: message, waitlistValues: submittedValues(payload.data) }), 400);
    }

    const name = cleanField(payload.data.name, MAX_NAME_LENGTH);
    const note = cleanField(payload.data.note, MAX_NOTE_LENGTH);
    await ensureDatabase();
    const db = getDb();
    const [existing] = await db
      .select()
      .from(waitlist)
      .where(eq(waitlist.email, email))
      .limit(1);
    const now = new Date().toISOString();
    if (existing) {
      // Re-submitting refreshes the contact details but never the decision:
      // status and decided_at are left exactly as the operator set them.
      await db
        .update(waitlist)
        .set({
          ...(name ? { name } : {}),
          ...(note ? { note } : {}),
          updatedAt: now,
        })
        .where(eq(waitlist.id, existing.id));
    } else {
      await db.insert(waitlist).values({
        id: crypto.randomUUID(),
        email,
        name: name ?? "",
        note: note ?? "",
        status: "approved",
        createdAt: now,
        updatedAt: now,
        decidedAt: now,
      });
    }
  }

  if (payload.isJson) {
    return jsonResponse({ ok: true, message: UNIFORM_WAITLIST_MESSAGE }, 200);
  }
  // Same redirect for every accepted form post (new, duplicate, approved,
  // honeypot): the target and banner carry no waitlist state.
  return new Response(null, { status: 303, headers: { ...PRIVATE_HEADERS, location: WAITLIST_THANKS_HREF, "set-cookie": await prefillCookie(request, payload.data.email) } });
}
