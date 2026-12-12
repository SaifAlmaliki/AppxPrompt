// The only module that reads or writes the `site_publishes`, `released_site_names` and `site_publish_usage` tables. Server only.

import { and, eq, notInArray, sql } from "drizzle-orm"

import { db, releasedSiteNames, sitePublishUsage, sitePublishes, type ReleasedSiteName, type SitePublish } from "@/db"
import type { SitePublishStatus } from "@/lib/site-publish-protocol"

/** How long a released name stays out of reach of anyone but the person who released it. */
export const RELEASED_NAME_HOLD_DAYS = 90
const RELEASED_NAME_HOLD_MS = RELEASED_NAME_HOLD_DAYS * 24 * 60 * 60 * 1000

/** The most of a failed build's output that's kept: its end, where the error is. */
export const ERROR_OUTPUT_MAX = 8000

const UNIQUE_VIOLATION = "23505"

/** A deploying row has a publish running, and a suspended one takes no publish or new name. */
const BUSY: SitePublishStatus[] = ["deploying", "suspended"]

export type SitePublishAttemptPatch = Partial<Pick<SitePublish, "step" | "gateStep" | "deploymentId" | "vercelProjectId" | "name">>

export type SitePublishOutcome =
  | { status: "ready"; liveUrl: string; publishedAt: Date }
  | { status: "failed"; error: string; errorOutput: string | null }

export interface SitePublishStore {
  get(projectId: string): Promise<SitePublish | null>
  /**
   * Starts a publish: a conditional upsert to deploying at the checking step, which keeps the name, the live address
   * and the Vercel project. Null when a publish is already running or the site is suspended.
   */
  beginAttempt(projectId: string, attempt: { attemptId: string; startedAt: Date }): Promise<SitePublish | null>
  /**
   * Applies only while `attemptId` is the running publish. Null otherwise, which tells a stale run to stop; an empty
   * patch is the check alone.
   */
  updateAttempt(projectId: string, attemptId: string, patch: SitePublishAttemptPatch): Promise<SitePublish | null>
  /** Ends the running publish `attemptId`, with the same guard. A failure leaves the live address as it was. */
  finishAttempt(projectId: string, attemptId: string, outcome: SitePublishOutcome): Promise<SitePublish | null>
  markChecked(projectId: string, at: Date): Promise<void>
  /**
   * Gives the project `name`, making an idle row when there's none. False when another project has it, when someone
   * other than `userId` released it less than 90 days before `at`, or when the row is deploying or suspended (the
   * caller checks those first). A successful claim ends any hold on the name.
   */
  claimName(projectId: string, name: string, userId: number, at: Date): Promise<boolean>
  /** Holds a name a site no longer has for `userId`, from `at`. Releasing it again restarts the hold. */
  releaseName(name: string, userId: number | null, at: Date): Promise<void>
  setBadge(projectId: string, show: boolean): Promise<SitePublish>
  /** Takes the site down, stopping any publish that's running. */
  suspend(projectId: string, suspension: { by: number; reason: string | null; at: Date }): Promise<SitePublish>
  /** Back to ready when the site was live, else idle. Null when there's no suspended row. */
  unsuspend(projectId: string): Promise<SitePublish | null>
  setVercelProject(projectId: string, vercelProjectId: string): Promise<void>
  /** Counts one more publish for the person on `day` (YYYY-MM-DD), across all their projects. Returns the new count. */
  countPublish(userId: number, day: string): Promise<number>
  /** Takes back one counted publish, never below zero, when the start it was counted for is refused. */
  uncountPublish(userId: number, day: string): Promise<void>
}

/** Whether `released` keeps `userId` from claiming the name at `at`. */
export function nameIsHeld(released: Pick<ReleasedSiteName, "userId" | "releasedAt"> | null | undefined, userId: number, at: Date): boolean {
  return !!released && released.userId !== userId && at.getTime() - released.releasedAt.getTime() < RELEASED_NAME_HOLD_MS
}

export function clipErrorOutput(output: string | null): string | null {
  return output !== null && output.length > ERROR_OUTPUT_MAX ? output.slice(-ERROR_OUTPUT_MAX) : output
}

/** The columns a finished publish sets. */
export function outcomeValues(outcome: SitePublishOutcome) {
  return outcome.status === "ready"
    ? { status: "ready" as const, step: null, gateStep: null, liveUrl: outcome.liveUrl, publishedAt: outcome.publishedAt, error: null, errorOutput: null }
    : { status: "failed" as const, step: null, gateStep: null, error: outcome.error, errorOutput: clipErrorOutput(outcome.errorOutput) }
}

function isUniqueViolation(error: unknown): boolean {
  // Drizzle wraps the driver's error, and keeps it as the cause.
  for (let current = error, depth = 0; current && typeof current === "object" && depth < 3; current = (current as { cause?: unknown }).cause, depth++) {
    if ((current as { code?: unknown }).code === UNIQUE_VIOLATION) return true
  }
  return false
}

function attemptIs(projectId: string, attemptId: string) {
  return and(eq(sitePublishes.projectId, projectId), eq(sitePublishes.attemptId, attemptId), eq(sitePublishes.status, "deploying"))
}

export const dbSitePublishStore: SitePublishStore = {
  async get(projectId) {
    const [row] = await db.select().from(sitePublishes).where(eq(sitePublishes.projectId, projectId))
    return row ?? null
  },

  async beginAttempt(projectId, { attemptId, startedAt }) {
    const values = {
      status: "deploying" as const,
      step: "checking" as const,
      gateStep: null,
      attemptId,
      startedAt,
      deploymentId: null,
      error: null,
      errorOutput: null,
      updatedAt: new Date(),
    }
    const [row] = await db
      .insert(sitePublishes)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: sitePublishes.projectId, set: values, setWhere: notInArray(sitePublishes.status, BUSY) })
      .returning()
    return row ?? null
  },

  async updateAttempt(projectId, attemptId, patch) {
    const [row] = await db
      .update(sitePublishes)
      .set({ ...patch, updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId))
      .returning()
    return row ?? null
  },

  async finishAttempt(projectId, attemptId, outcome) {
    const [row] = await db
      .update(sitePublishes)
      .set({ ...outcomeValues(outcome), updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId))
      .returning()
    return row ?? null
  },

  async markChecked(projectId, at) {
    await db.update(sitePublishes).set({ checkedAt: at }).where(eq(sitePublishes.projectId, projectId))
  },

  async claimName(projectId, name, userId, at) {
    const [released] = await db.select().from(releasedSiteNames).where(eq(releasedSiteNames.name, name))
    if (nameIsHeld(released, userId, at)) return false
    try {
      const rows = await db
        .insert(sitePublishes)
        .values({ projectId, name })
        .onConflictDoUpdate({ target: sitePublishes.projectId, set: { name, updatedAt: new Date() }, setWhere: notInArray(sitePublishes.status, BUSY) })
        .returning({ projectId: sitePublishes.projectId })
      if (rows.length === 0) return false
    } catch (cause) {
      if (isUniqueViolation(cause)) return false
      throw cause
    }
    if (released) await db.delete(releasedSiteNames).where(eq(releasedSiteNames.name, name))
    return true
  },

  async releaseName(name, userId, at) {
    await db
      .insert(releasedSiteNames)
      .values({ name, userId, releasedAt: at })
      .onConflictDoUpdate({ target: releasedSiteNames.name, set: { userId, releasedAt: at } })
  },

  async setBadge(projectId, show) {
    const [row] = await db
      .insert(sitePublishes)
      .values({ projectId, badge: show })
      .onConflictDoUpdate({ target: sitePublishes.projectId, set: { badge: show, updatedAt: new Date() } })
      .returning()
    return row
  },

  async suspend(projectId, { by, reason, at }) {
    const values = {
      status: "suspended" as const,
      attemptId: null,
      step: null,
      gateStep: null,
      suspendedAt: at,
      suspendedBy: by,
      suspendedReason: reason,
      updatedAt: new Date(),
    }
    const [row] = await db
      .insert(sitePublishes)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: sitePublishes.projectId, set: values })
      .returning()
    return row
  },

  async unsuspend(projectId) {
    const [row] = await db
      .update(sitePublishes)
      .set({
        status: sql`case when ${sitePublishes.liveUrl} is not null then 'ready'::site_publish_status else 'idle'::site_publish_status end`,
        suspendedAt: null,
        suspendedBy: null,
        suspendedReason: null,
        updatedAt: new Date(),
      })
      .where(and(eq(sitePublishes.projectId, projectId), eq(sitePublishes.status, "suspended")))
      .returning()
    return row ?? null
  },

  async setVercelProject(projectId, vercelProjectId) {
    await db.update(sitePublishes).set({ vercelProjectId }).where(eq(sitePublishes.projectId, projectId))
  },

  async countPublish(userId, day) {
    const [row] = await db
      .insert(sitePublishUsage)
      .values({ userId, day, count: 1 })
      .onConflictDoUpdate({ target: [sitePublishUsage.userId, sitePublishUsage.day], set: { count: sql`${sitePublishUsage.count} + 1` } })
      .returning({ count: sitePublishUsage.count })
    return row.count
  },

  async uncountPublish(userId, day) {
    await db
      .update(sitePublishUsage)
      .set({ count: sql`greatest(0, ${sitePublishUsage.count} - 1)` })
      .where(and(eq(sitePublishUsage.userId, userId), eq(sitePublishUsage.day, day)))
  },
}
