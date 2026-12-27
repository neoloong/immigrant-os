import { and, eq, gt, lt, sql } from "drizzle-orm";
import { ensureDatabase, getDb } from "../db";
import { accountDeletionCodes, agentTokens, assistantUsage, caseStatusEvents, completedActions, documents, documentUploads, loginCodes, profiles, sessions, trackedCases, waitlist } from "../db/schema";
import { getAuthConfig, hmacSha256, ownerFromSessionCookie, sessionCookieFromRequest, timingSafeEqual, unauthorized } from "./auth";
import { CODE_TTL_MS, generateSixDigitCode, isCrossSite, MAX_VERIFY_ATTEMPTS } from "./branded-login";
import { createMailer, type DeletionConfirmation, type MailerEnv } from "./mailer";
import { prefillCookie } from "./login-prefill";
import { getRuntimeBindings } from "./runtime-env";
import { deletionLockCutoff, uploadMarkerCutoff } from "./account-operation-limits";

const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
const invalid = () => reply({ error: "Invalid or expired deletion code. Request a new code if needed." }, 400);
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
export async function ownerObjectPrefix(owner: string): Promise<string> {
  return `${hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(owner))))}/`;
}
export async function hashDeletionCode(secret: string, id: string, owner: string, code: string): Promise<string> {
  return hex(await hmacSha256(secret, `account-deletion:v1:${id}:${owner}:${code}`));
}

// Object removal precedes the single D1 deletion transaction. Keep metadata and
// credentials on any failure, so already-gone files can be retried idempotently.
type DeletionClaim = { owner: string; id: string; claimedAt: string };
const availableClaim = () => sql`(${accountDeletionCodes.busy} = 0 OR ${accountDeletionCodes.claimedAt} < ${deletionLockCutoff()})`;
async function eraseAccount({ owner, id, claimedAt }: DeletionClaim) {
  const db = getDb();
  // A stale invocation must not commit or unlock a replacement claim. Check
  // before each storage operation and atomically with the final D1 deletions.
  const fence = () => db.select({ valid: sql`json(CASE WHEN EXISTS (
    SELECT 1 FROM account_deletion_codes WHERE owner = ${owner} AND id = ${id}
    AND busy = 1 AND claimed_at = ${claimedAt} AND claimed_at >= ${deletionLockCutoff()}
  ) THEN 'true' ELSE 'deletion claim expired' END)` }).from(sql`(SELECT 1)`);
  const bucket = getRuntimeBindings().BUCKET;
  if (typeof bucket.list !== "function" || typeof bucket.delete !== "function") throw new Error("Storage unavailable");
  const prefix = await ownerObjectPrefix(owner);
  const stored = await db.select({ key: documents.objectKey }).from(documents).where(eq(documents.owner, owner));
  const keys = new Set(stored.map(({ key }) => key));
  let cursor: string | undefined;
  do {
    await fence();
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) keys.add(object.key);
    if (page.truncated && (!page.cursor || page.cursor === cursor)) throw new Error("Incomplete object listing");
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  // A corrupt metadata row must never authorize deleting another owner's file.
  if ([...keys].some((key) => !key.startsWith(prefix))) throw new Error("Unexpected object key");
  const keyList = [...keys];
  for (let offset = 0; offset < keyList.length; offset += 1000) {
    await fence();
    await bucket.delete(keyList.slice(offset, offset + 1000));
  }
  await db.batch([
    fence(),
    db.delete(caseStatusEvents).where(eq(caseStatusEvents.owner, owner)),
    db.delete(completedActions).where(eq(completedActions.owner, owner)),
    db.delete(documents).where(eq(documents.owner, owner)),
    db.delete(documentUploads).where(eq(documentUploads.owner, owner)),
    db.delete(trackedCases).where(eq(trackedCases.owner, owner)),
    db.delete(profiles).where(eq(profiles.owner, owner)),
    db.delete(agentTokens).where(eq(agentTokens.owner, owner)),
    db.delete(assistantUsage).where(eq(assistantUsage.owner, owner)),
    db.delete(loginCodes).where(eq(loginCodes.email, owner)),
    db.delete(waitlist).where(eq(waitlist.email, owner)),
    db.delete(accountDeletionCodes).where(eq(accountDeletionCodes.owner, owner)),
    db.delete(sessions).where(eq(sessions.owner, owner)),
  ]);
}

// Read before erasure: afterwards no record of the name remains. A failed lookup
// only drops the greeting; it must not stop someone deleting their account.
async function accountDisplayName(owner: string): Promise<string> {
  try {
    const [row] = await getDb().select({ name: profiles.displayName }).from(profiles)
      .where(and(eq(profiles.owner, owner), eq(profiles.isPrimary, true))).limit(1);
    return row?.name ?? "";
  } catch { return ""; }
}

// Called only after the deletion transaction commits. Never rejects: the account
// is already gone, so a mail failure is logged and cannot change the outcome.
// The log has no address or name, because those were just deleted.
async function confirmDeletion(env: MailerEnv, owner: string, details: DeletionConfirmation): Promise<void> {
  try { await createMailer(env).sendDeletionConfirmation(owner, details); }
  catch (error) {
    const status = error instanceof Error ? /failed with status (\d{3})$/.exec(error.message)?.[1] : undefined;
    const reason = status ? `status_${status}` : error instanceof Error ? error.name : "unknown";
    console.error(`account_deletion_confirmation_mail_failed completed_at=${details.completedAt.toISOString()} reason=${reason}`);
  }
}

export async function handleAccountDeletion(request: Request, env: MailerEnv, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST", "cache-control": "no-store" } });
  if (isCrossSite(request)) return reply({ error: "Invalid request origin." }, 403);
  // Require a browser session even in dispatch mode. Neither MCP bearer tokens
  // nor client-supplied owner/email values can authorize account deletion.
  let claimed: DeletionClaim | undefined;
  try {
    const owner = await ownerFromSessionCookie(request);
    if (!owner) return unauthorized();
    const secret = getAuthConfig().sessionSecret;
    if (!secret) return reply({ error: "Account verification is unavailable." }, 503);
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return reply({ error: "Use application/json." }, 415);
    let body: unknown;
    try { body = await request.json(); } catch { return reply({ error: "Invalid request body." }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return reply({ error: "Invalid request body." }, 400);
    const input = body as Record<string, unknown>;
    const sending = new URL(request.url).pathname.endsWith("/code");
    if (Object.keys(input).some((key) => !(sending ? [] : ["code", "confirmation"]).includes(key))) return reply({ error: "Unexpected request fields." }, 400);
    await ensureDatabase();
    const db = getDb();
    const now = new Date();
    const nowIso = now.toISOString();
    const sessionHash = hex(await hmacSha256(secret, `deletion-session:v1:${sessionCookieFromRequest(request)}`));
    if (sending) {
      // Unlike sign-in's isolate-local throttle, this limit survives requests
      // across Workers. Resending cannot reset attempts without spending a send.
      if (!env.RESEND_API_KEY?.trim()) return reply({ error: "Deletion email delivery is unavailable. Your account has not been deleted." }, 503);
      const id = crypto.randomUUID();
      const code = generateSixDigitCode();
      const values = { owner, id, sessionHash, codeHash: await hashDeletionCode(secret, id, owner, code), expiresAt: new Date(now.getTime() + CODE_TTL_MS).toISOString(), attempts: 0, sends: 1, windowStart: nowIso, sentAt: nowIso, busy: false, claimedAt: null };
      const windowCutoff = new Date(now.getTime() - 15 * 60_000).toISOString();
      const [saved] = await db.insert(accountDeletionCodes).values(values).onConflictDoUpdate({
        target: accountDeletionCodes.owner,
        set: { ...values, sends: sql`CASE WHEN ${accountDeletionCodes.windowStart} <= ${windowCutoff} THEN 1 ELSE ${accountDeletionCodes.sends} + 1 END`, windowStart: sql`CASE WHEN ${accountDeletionCodes.windowStart} <= ${windowCutoff} THEN ${nowIso} ELSE ${accountDeletionCodes.windowStart} END` },
        setWhere: and(availableClaim(), lt(accountDeletionCodes.sentAt, new Date(now.getTime() - 60_000).toISOString()), sql`(${accountDeletionCodes.windowStart} <= ${windowCutoff} OR ${accountDeletionCodes.sends} < 5)`),
      }).returning({ id: accountDeletionCodes.id });
      if (!saved) return reply({ error: "Please wait before requesting another deletion code. At most five codes can be sent in 15 minutes, at least one minute apart." }, 429);
      try { await createMailer(env).sendDeletionCode(owner, code); }
      catch {
        // Invalidate the undelivered code but preserve the durable send limit.
        await db.update(accountDeletionCodes).set({ expiresAt: nowIso }).where(eq(accountDeletionCodes.id, id));
        return reply({ error: "We could not send the deletion code. Please try again later. Your account has not been deleted." }, 503);
      }
      return reply({ ok: true, message: "A deletion code was sent to your sign-in email. It expires in 10 minutes." });
    }
    if (input.confirmation !== "DELETE") return reply({ error: "Type DELETE to confirm removal of the whole account." }, 400);
    if (typeof input.code !== "string" || !/^\d{6}$/.test(input.code)) return invalid();
    // Count before comparison, atomically, so concurrent guesses cannot exceed
    // the attempt limit. Bind to the session that requested this specific code.
    const [row] = await db.update(accountDeletionCodes).set({ attempts: sql`${accountDeletionCodes.attempts} + 1` }).where(and(
      eq(accountDeletionCodes.owner, owner), eq(accountDeletionCodes.sessionHash, sessionHash),
      availableClaim(), gt(accountDeletionCodes.expiresAt, nowIso), lt(accountDeletionCodes.attempts, MAX_VERIFY_ATTEMPTS),
    )).returning();
    if (!row) return invalid();
    const expected = await hashDeletionCode(secret, row.id, owner, input.code);
    if (!timingSafeEqual(new TextEncoder().encode(expected), new TextEncoder().encode(row.codeHash))) return invalid();
    const claimedAt = new Date().toISOString();
    const [claim] = await db.update(accountDeletionCodes).set({ busy: true, claimedAt }).where(and(
      eq(accountDeletionCodes.owner, owner), eq(accountDeletionCodes.id, row.id), availableClaim(),
      gt(accountDeletionCodes.expiresAt, new Date().toISOString()),
      sql`NOT EXISTS (SELECT 1 FROM document_uploads WHERE owner = ${owner} AND created_at >= ${uploadMarkerCutoff()})`,
    )).returning({ id: accountDeletionCodes.id });
    if (!claim) return reply({ error: "An upload or deletion is already in progress. Wait for it to finish, then try again. If it stays blocked, contact support." }, 409);
    claimed = { owner, id: row.id, claimedAt };
    // Prepare cookies and the greeting name before the irreversible step;
    // nothing after successful D1 deletion may turn it into a reported failure.
    const prefill = await prefillCookie(request);
    const displayName = await accountDisplayName(owner);
    await eraseAccount(claimed);
    claimed = undefined;
    // The recipient is the session's own account address, never request input.
    // waitUntil keeps the send alive without delaying the response.
    const confirmation = confirmDeletion(env, owner, { displayName, completedAt: new Date() });
    try { ctx.waitUntil(confirmation); } catch { /* already started; never report a finished deletion as failed */ }
    const response = reply({ ok: true, message: "Your account and its active server data have been deleted." });
    response.headers.append("set-cookie", `${getAuthConfig().sessionCookieName}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`);
    response.headers.append("set-cookie", prefill);
    return response;
  } catch {
    return reply({ error: "Deletion did not finish. Some uploaded files may already be removed. Your session and account records are kept so you can retry. Request a new code if needed. If retry stays blocked, contact support." }, 503);
  } finally {
    if (claimed) {
      // Ordinary storage/DB failures restore write access and permit retry. If
      // the database itself is unavailable, the timed lease permits recovery.
      try { await getDb().update(accountDeletionCodes).set({ busy: false, claimedAt: null }).where(and(eq(accountDeletionCodes.owner, claimed.owner), eq(accountDeletionCodes.id, claimed.id), eq(accountDeletionCodes.claimedAt, claimed.claimedAt))); } catch { /* no sensitive logging */ }
    }
  }
}
