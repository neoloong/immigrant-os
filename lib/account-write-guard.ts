import { AsyncLocalStorage } from "node:async_hooks";
import { and, eq } from "drizzle-orm";
import { ensureDatabase, getDb } from "../db";
import { agentTokens, documentUploads } from "../db/schema";
import { ownerFromSessionCookie, sessionIdFromRequest } from "./auth";
import { extractAgentBearerToken, hashAgentToken } from "./agent-tokens";
import type { D1BindingLike } from "./runtime-env";
import { deletionLockCutoff } from "./account-operation-limits";

type Guard = { owner: string; id: string; kind: "session" | "agent" };
const context = new AsyncLocalStorage<Guard>();

// The credential is captured once, before the request runs. Recheck it inside
// each D1 write transaction, so a request that outlives deletion cannot recreate
// records, even if that email later creates a new account.
export async function withAccountWriteGuard(request: Request, run: () => Promise<Response>): Promise<Response> {
  let guard: Guard | undefined;
  if (new URL(request.url).pathname === "/mcp") {
    const bearer = extractAgentBearerToken(request);
    if (bearer) {
      try {
        await ensureDatabase();
        const [token] = await getDb().select().from(agentTokens).where(eq(agentTokens.tokenHash, await hashAgentToken(bearer))).limit(1);
        if (token && !token.revokedAt && token.expiresAt > new Date().toISOString()) guard = { owner: token.owner, id: token.id, kind: "agent" };
      } catch {
        return Response.json({ error: "Agent service unavailable." }, { status: 503, headers: { "cache-control": "private, no-store", vary: "Authorization" } });
      }
    }
  } else {
    try {
      const owner = await ownerFromSessionCookie(request);
      const id = owner ? await sessionIdFromRequest(request) : null;
      if (owner && id) guard = { owner, id, kind: "session" };
    } catch {
      // Retain the fence even on read routes that may initialize account data.
      return Response.json({ error: "Account service unavailable." }, { status: 503, headers: { "cache-control": "private, no-store" } });
    }
  }
  return guard ? context.run(guard, run) : run();
}

// D1 batch executes transactionally. A malformed JSON expression deliberately
// fails the batch when authorization has gone away. No schema audit rows remain.
export function guardedDatabase(binding: D1BindingLike): D1BindingLike {
  const guard = context.getStore();
  if (!guard) return binding;
  type Result = { results?: Record<string, unknown>[] };
  type Statement = { bind(...args: unknown[]): Statement; run(): Promise<Result>; all(): Promise<Result>; raw(): Promise<unknown[][]>; first(column?: string): Promise<unknown> };
  type Database = { prepare(sql: string): Statement; batch(statements: Statement[]): Promise<Result[]> };
  const db = binding as unknown as Database;
  const authorization = () => db.prepare(`SELECT json(CASE WHEN
    EXISTS (SELECT 1 FROM ${guard.kind === "session" ? "sessions" : "agent_tokens"}
      WHERE id = ? AND owner = ? AND expires_at > ? ${guard.kind === "agent" ? "AND revoked_at IS NULL" : ""})
    AND NOT EXISTS (SELECT 1 FROM account_deletion_codes WHERE owner = ? AND busy = 1
      AND (claimed_at IS NULL OR claimed_at >= ?))
    THEN 'true' ELSE 'authorization expired' END)`)
    .bind(guard.id, guard.owner, new Date().toISOString(), guard.owner, deletionLockCutoff());
  const originals = new WeakMap<object, Statement>();
  function prepare(sql: string, args: unknown[] = []): Statement {
    const original = args.length ? db.prepare(sql).bind(...args) : db.prepare(sql);
    if (!/^\s*(insert|update|delete|replace)\b/i.test(sql)) return original;
    const execute = async () => (await db.batch([authorization(), original]))[1];
    const wrapped: Statement = {
      bind: (...values) => prepare(sql, values),
      run: execute,
      all: execute,
      raw: async () => (await execute()).results?.map((row) => Object.values(row)) ?? [],
      first: async (column) => { const row = (await execute()).results?.[0]; return column ? row?.[column] ?? null : row ?? null; },
    };
    originals.set(wrapped, original);
    return wrapped;
  }
  return { prepare, batch: async (statements: Statement[]) => {
    const result = await db.batch([authorization(), ...statements.map((s) => originals.get(s) ?? s)]);
    return result.slice(1);
  } } as unknown as D1BindingLike;
}

// Only release a marker after its R2 operation has finished (and, on failure,
// cleanup succeeded). Logout can revoke the upload's session in the meantime;
// requiring that dead session here would strand an otherwise finished upload.
export async function releaseUploadMarker(owner: string, id: string): Promise<void> {
  await context.exit(() => getDb().delete(documentUploads).where(and(eq(documentUploads.owner, owner), eq(documentUploads.id, id))));
}
