import { sql } from "drizzle-orm";
import { ensureDatabase, getDb } from "../db";
import { assistantUsage } from "../db/schema";

// Daily LLM question limits for the Q&A assistant (redesign slice 3).
// Defaults: 50 questions per user per UTC day, 500 across all users; both are
// env-tunable. Each counter is incremented atomically (upsert ... RETURNING),
// user first: a user over their own limit never consumes global budget. When
// either limit is exceeded the endpoint answers with the deterministic engine.

export const GLOBAL_USAGE_OWNER = "*global*";

export type QuotaResult = { ok: true; userCount: number; globalCount: number } | { ok: false; reason: "user_limit" | "global_limit" };

async function increment(owner: string, day: string): Promise<number> {
  const now = new Date().toISOString();
  const [row] = await getDb()
    .insert(assistantUsage)
    .values({ owner, day, count: 1, updatedAt: now })
    .onConflictDoUpdate({
      target: [assistantUsage.owner, assistantUsage.day],
      set: { count: sql`${assistantUsage.count} + 1`, updatedAt: now },
    })
    .returning({ count: assistantUsage.count });
  return row?.count ?? Number.POSITIVE_INFINITY;
}

export function usageDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export async function reserveAssistantQuota(
  owner: string,
  limits: { userDailyLimit: number; globalDailyLimit: number },
  day = usageDay(),
): Promise<QuotaResult> {
  await ensureDatabase();
  const userCount = await increment(owner, day);
  if (userCount > limits.userDailyLimit) return { ok: false, reason: "user_limit" };
  const globalCount = await increment(GLOBAL_USAGE_OWNER, day);
  if (globalCount > limits.globalDailyLimit) return { ok: false, reason: "global_limit" };
  return { ok: true, userCount, globalCount };
}
