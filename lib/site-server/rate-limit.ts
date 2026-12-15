// Per-visitor limits for a published website's public forms. Server only, and the only module that reads or writes
// the `site_rate_limits` table. A site's server asks through /api/apps/[projectId]/site-limit with its server key,
// so the count is right across any number of its function instances. The visitor is only ever a hash of their
// address and the server key, made on the site's side.

import { and, eq, lt, sql } from "drizzle-orm"

import { db, siteRateLimits } from "@/db"

export const SITE_LIMIT_BOUNDS = { maxLimit: 100, minWindowSeconds: 10, maxWindowSeconds: 86_400 } as const

export type LimitRequest = { bucket: string; subject: string; limit: number; windowSeconds: number }

const BUCKET = /^[a-z][a-z0-9-]{0,39}$/
const SUBJECT = /^[a-f0-9]{64}$/

function boundedInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
}

export function readLimitRequest(body: unknown): LimitRequest | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null
  const { bucket, subject, limit, windowSeconds } = body as Record<string, unknown>
  if (typeof bucket !== "string" || !BUCKET.test(bucket)) return null
  if (typeof subject !== "string" || !SUBJECT.test(subject)) return null
  if (!boundedInteger(limit, 1, SITE_LIMIT_BOUNDS.maxLimit)) return null
  if (!boundedInteger(windowSeconds, SITE_LIMIT_BOUNDS.minWindowSeconds, SITE_LIMIT_BOUNDS.maxWindowSeconds)) return null
  return { bucket, subject, limit, windowSeconds }
}

/** Whole seconds until the window ends: at least 1, and never more than one window. */
export function retryAfterSeconds(windowStart: Date, windowSeconds: number, now: Date): number {
  const left = Math.ceil((windowStart.getTime() + windowSeconds * 1000 - now.getTime()) / 1000)
  if (!Number.isFinite(left)) return windowSeconds
  return Math.min(windowSeconds, Math.max(1, left))
}

export function limitDecision(
  row: { count: number; windowStart: Date; now: Date },
  req: Pick<LimitRequest, "limit" | "windowSeconds">,
): { allowed: boolean; retryAfterSeconds: number } {
  return { allowed: row.count <= req.limit, retryAfterSeconds: retryAfterSeconds(row.windowStart, req.windowSeconds, row.now) }
}

/**
 * Counts one more submission, in one statement, so two at once can't both slip under the limit. A window that's
 * over starts again at 1. The time left is measured by the database's clock, the one that set `window_start`.
 */
export async function takeSiteLimit(projectId: string, req: LimitRequest): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const expired = sql`${siteRateLimits.windowStart} <= now() - make_interval(secs => ${req.windowSeconds}::double precision)`
  const [row] = await db
    .insert(siteRateLimits)
    .values({ projectId, bucket: req.bucket, subject: req.subject, windowStart: sql`now()`, count: 1 })
    .onConflictDoUpdate({
      target: [siteRateLimits.projectId, siteRateLimits.bucket, siteRateLimits.subject],
      set: {
        count: sql`case when ${expired} then 1 else ${siteRateLimits.count} + 1 end`,
        windowStart: sql`case when ${expired} then now() else ${siteRateLimits.windowStart} end`,
      },
    })
    .returning({
      count: siteRateLimits.count,
      windowStart: siteRateLimits.windowStart,
      now: sql<Date>`now()::timestamp`.mapWith(siteRateLimits.windowStart),
    })
  if (!row) throw new Error("The site limit's upsert returned no row.")
  return limitDecision(row, req)
}

/** Deletes this project's counts older than a day: no window is longer, so none of them still counts. */
export async function pruneSiteLimits(projectId: string): Promise<void> {
  await db
    .delete(siteRateLimits)
    .where(and(eq(siteRateLimits.projectId, projectId), lt(siteRateLimits.windowStart, sql`now() - interval '1 day'`)))
}
