import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { ensureDatabase, getDb } from "../db";
import { waitlist } from "../db/schema";
import { createMailer, isMailerConfigured, type MailerEnv } from "./mailer";

// Waitlist approval notifications (UX audit 2026-11-29, P1-5). Approving a
// waitlist row was an operator action in D1 (status flipped to "approved");
// this endpoint is the repeatable send step the operator runs afterwards.
// It emails approved rows that have not been emailed yet and stamps
// approval_email_sent_at, so re-running it never sends a duplicate.
//
// Instant access (2026-12-05): new waitlist submissions are inserted
// already approved, with decided_at == created_at. Those users are told
// on the spot that access is open and sign in themselves, so this
// endpoint must NEVER email them. The query below only selects rows an
// operator approved after the fact (decided_at set and different from
// created_at) — the only population this notification exists for.
// Auth is a shared secret header (the route is wired in the Worker
// entry, outside the session/Access flow, like /waitlist itself).

export type WaitlistApprovalEnv = MailerEnv & {
  WAITLIST_APPROVAL_SECRET?: string;
};

const MAX_BATCH = 50;
const PRIVATE_HEADERS = { "cache-control": "private, no-store" };

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: PRIVATE_HEADERS });
}

function secretMatches(provided: string, expected: string): boolean {
  if (!provided || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export async function handleWaitlistApprovals(request: Request, env: WaitlistApprovalEnv): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }
  const secret = env.WAITLIST_APPROVAL_SECRET?.trim();
  if (!secret || !secretMatches(request.headers.get("x-approval-secret") ?? "", secret)) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }
  if (!isMailerConfigured(env)) {
    return jsonResponse({ error: "Email delivery is not configured." }, 503);
  }

  await ensureDatabase();
  const db = getDb();
  const rows = await db
    .select()
    .from(waitlist)
    .where(
      and(
        eq(waitlist.status, "approved"),
        isNull(waitlist.approvalEmailSentAt),
        // Instant-access gate: rows approved at insert carry
        // decided_at == created_at and must never be emailed here;
        // only operator-approved-later rows are selected.
        isNotNull(waitlist.decidedAt),
        sql`${waitlist.decidedAt} <> ${waitlist.createdAt}`,
      ),
    )
    .limit(MAX_BATCH);

  const mailer = createMailer(env);
  const sent: string[] = [];
  const failed: { email: string; error: string }[] = [];
  for (const row of rows) {
    try {
      await mailer.sendWaitlistApproval(row.email);
      const now = new Date().toISOString();
      await db
        .update(waitlist)
        .set({ approvalEmailSentAt: now, updatedAt: now })
        .where(eq(waitlist.id, row.id));
      sent.push(row.email);
    } catch (error) {
      failed.push({ email: row.email, error: error instanceof Error ? error.message : "Delivery failed." });
    }
  }
  return jsonResponse({ ok: true, sent, failed });
}
