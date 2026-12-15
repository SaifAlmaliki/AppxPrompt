// The only module that reads or writes the `site_sandboxes` and `site_preview_usage` tables.

import { and, count, eq, gt, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm"

import { db, sitePreviewUsage, siteSandboxes } from "@/db"

export type SiteSandboxState = {
  /** Who started the VM or holds the start claim: refunds of its unused time go back to them. */
  userId: number
  sandboxId: string | null
  domain: string | null
  startingUntil: Date | null
  sessionStartedAt: Date | null
  deadlineAt: Date | null
  usageDay: string | null
  usageMs: number
  /** Starts that failed in a row since the last one that worked. */
  failureCount: number
  lastFailedAt: Date | null
  /** The UTC day `buildUsageMs` counts. Absent reads as none. */
  buildUsageDay?: string | null
  /** How long builds have kept the project's VM running on `buildUsageDay`. Absent reads as 0. */
  buildUsageMs?: number
  /** Which allowance paid for the current session, so its unused time goes back there. Absent reads as "preview". */
  chargedTo?: SiteSessionCharge
  /** siteCredentialsFingerprint of what the running VM was started with. Absent or null reads as unknown. */
  credentialsFingerprint?: string | null
}

export type SiteSessionCharge = "preview" | "build"

export interface SiteSandboxStore {
  get(projectId: string): Promise<SiteSandboxState | null>
  /** A conditional upsert: only wins if nobody holds a start claim, or the claim has run out. */
  claimStart(projectId: string, userId: number, until: Date): Promise<boolean>
  /** Clears `startingUntil` only while it is still `claim`, the exact Date the claim was made with. */
  releaseClaim(projectId: string, claim: Date): Promise<void>
  /**
   * Saves the VM, clears `startingUntil` and resets the failure streak, only while the claim is still `claim`.
   * Returns whether a row changed.
   */
  saveStarted(
    projectId: string,
    claim: Date,
    s: {
      sandboxId: string
      domain: string
      sessionStartedAt: Date
      deadlineAt: Date
      chargedTo: SiteSessionCharge
      credentialsFingerprint: string
    },
  ): Promise<boolean>
  /** Ends the claim `claim` as a failed start: clears it, counts one more failure and stamps `at`. Only while it is still `claim`. */
  failStart(projectId: string, claim: Date, at: Date): Promise<boolean>
  /** Forgets the failure streak, when the owner asks to try again. */
  clearFailures(projectId: string): Promise<void>
  saveDeadline(projectId: string, deadlineAt: Date): Promise<void>
  /** Moves the deadline from `from` to `to`, only while the VM is `sandboxId` and the deadline is still `from`. */
  extendDeadline(projectId: string, sandboxId: string, from: Date, to: Date): Promise<boolean>
  /** Clears the VM fields (not a start claim) only while sandboxId is still the given one. Returns whether a row changed. */
  clearIfCurrent(projectId: string, sandboxId: string): Promise<boolean>
  /**
   * Resets when the day changes, never goes below zero, and needs the row a start claim makes. A refund (`ms < 0`)
   * for another day than the counted one changes nothing. Returns the counted total.
   */
  addProjectUsage(projectId: string, ms: number, day: string): Promise<number>
  /** The same as `addProjectUsage`, for the project's share of build usage. */
  addBuildUsage(projectId: string, ms: number, day: string): Promise<number>
  /** The person's build total across all their projects for `day`, never below zero, which the allowance is checked on. */
  addUserBuildUsage(userId: number, ms: number, day: string): Promise<number>
  /** The person's total across all their projects for `day`, never below zero. Returns it. */
  addUserUsage(userId: number, ms: number, day: string): Promise<number>
  /** Projects other than `exceptProjectId` with a VM whose session hasn't ended at `now`, or a start in flight. */
  countRunning(now: Date, exceptProjectId?: string): Promise<number>
}

export const dbSiteSandboxStore: SiteSandboxStore = {
  async get(projectId) {
    const [row] = await db.select().from(siteSandboxes).where(eq(siteSandboxes.projectId, projectId))
    if (!row) return null
    const { projectId: _projectId, updatedAt: _updatedAt, ...state } = row
    return state
  },

  async claimStart(projectId, userId, until) {
    const rows = await db
      .insert(siteSandboxes)
      .values({ projectId, userId, startingUntil: until })
      .onConflictDoUpdate({
        target: siteSandboxes.projectId,
        set: { userId, startingUntil: until },
        setWhere: or(isNull(siteSandboxes.startingUntil), lt(siteSandboxes.startingUntil, new Date())),
      })
      .returning({ projectId: siteSandboxes.projectId })
    return rows.length > 0
  },

  async releaseClaim(projectId, claim) {
    await db
      .update(siteSandboxes)
      .set({ startingUntil: null })
      .where(and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.startingUntil, claim)))
  },

  async saveStarted(projectId, claim, s) {
    const rows = await db
      .update(siteSandboxes)
      .set({ ...s, startingUntil: null, failureCount: 0, lastFailedAt: null })
      .where(and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.startingUntil, claim)))
      .returning({ projectId: siteSandboxes.projectId })
    return rows.length > 0
  },

  async failStart(projectId, claim, at) {
    const rows = await db
      .update(siteSandboxes)
      .set({ startingUntil: null, failureCount: sql`${siteSandboxes.failureCount} + 1`, lastFailedAt: at })
      .where(and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.startingUntil, claim)))
      .returning({ projectId: siteSandboxes.projectId })
    return rows.length > 0
  },

  async clearFailures(projectId) {
    await db.update(siteSandboxes).set({ failureCount: 0, lastFailedAt: null }).where(eq(siteSandboxes.projectId, projectId))
  },

  async saveDeadline(projectId, deadlineAt) {
    await db.update(siteSandboxes).set({ deadlineAt }).where(eq(siteSandboxes.projectId, projectId))
  },

  async extendDeadline(projectId, sandboxId, from, to) {
    const rows = await db
      .update(siteSandboxes)
      .set({ deadlineAt: to })
      .where(
        and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.sandboxId, sandboxId), eq(siteSandboxes.deadlineAt, from)),
      )
      .returning({ projectId: siteSandboxes.projectId })
    return rows.length > 0
  },

  async clearIfCurrent(projectId, sandboxId) {
    const rows = await db
      .update(siteSandboxes)
      .set({ sandboxId: null, domain: null, sessionStartedAt: null, deadlineAt: null, credentialsFingerprint: null })
      .where(and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.sandboxId, sandboxId)))
      .returning({ projectId: siteSandboxes.projectId })
    return rows.length > 0
  },

  async addProjectUsage(projectId, ms, day) {
    if (ms < 0) {
      const [refunded] = await db
        .update(siteSandboxes)
        .set({ usageMs: sql`greatest(0, ${siteSandboxes.usageMs} + ${ms})` })
        .where(and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.usageDay, day)))
        .returning({ usageMs: siteSandboxes.usageMs })
      if (refunded) return refunded.usageMs
      const [row] = await db.select({ usageMs: siteSandboxes.usageMs }).from(siteSandboxes).where(eq(siteSandboxes.projectId, projectId))
      if (!row) throw new Error("The project has no site_sandboxes row to count usage on.")
      return row.usageMs
    }
    const [row] = await db
      .update(siteSandboxes)
      .set({
        usageMs: sql`greatest(0, case when ${siteSandboxes.usageDay} = ${day} then ${siteSandboxes.usageMs} + ${ms} else ${ms} end)`,
        usageDay: day,
      })
      .where(eq(siteSandboxes.projectId, projectId))
      .returning({ usageMs: siteSandboxes.usageMs })
    if (!row) throw new Error("The project has no site_sandboxes row to count usage on.")
    return row.usageMs
  },

  async addBuildUsage(projectId, ms, day) {
    if (ms < 0) {
      const [refunded] = await db
        .update(siteSandboxes)
        .set({ buildUsageMs: sql`greatest(0, ${siteSandboxes.buildUsageMs} + ${ms})` })
        .where(and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.buildUsageDay, day)))
        .returning({ buildUsageMs: siteSandboxes.buildUsageMs })
      if (refunded) return refunded.buildUsageMs
      const [row] = await db
        .select({ buildUsageMs: siteSandboxes.buildUsageMs })
        .from(siteSandboxes)
        .where(eq(siteSandboxes.projectId, projectId))
      if (!row) throw new Error("The project has no site_sandboxes row to count build usage on.")
      return row.buildUsageMs
    }
    const [row] = await db
      .update(siteSandboxes)
      .set({
        buildUsageMs: sql`greatest(0, case when ${siteSandboxes.buildUsageDay} = ${day} then ${siteSandboxes.buildUsageMs} + ${ms} else ${ms} end)`,
        buildUsageDay: day,
      })
      .where(eq(siteSandboxes.projectId, projectId))
      .returning({ buildUsageMs: siteSandboxes.buildUsageMs })
    if (!row) throw new Error("The project has no site_sandboxes row to count build usage on.")
    return row.buildUsageMs
  },

  async addUserUsage(userId, ms, day) {
    const [row] = await db
      .insert(sitePreviewUsage)
      .values({ userId, day, usageMs: Math.max(0, ms) })
      .onConflictDoUpdate({
        target: [sitePreviewUsage.userId, sitePreviewUsage.day],
        set: { usageMs: sql`greatest(0, ${sitePreviewUsage.usageMs} + ${ms})` },
      })
      .returning({ usageMs: sitePreviewUsage.usageMs })
    return row.usageMs
  },

  async addUserBuildUsage(userId, ms, day) {
    const [row] = await db
      .insert(sitePreviewUsage)
      .values({ userId, day, usageMs: 0, buildUsageMs: Math.max(0, ms) })
      .onConflictDoUpdate({
        target: [sitePreviewUsage.userId, sitePreviewUsage.day],
        set: { buildUsageMs: sql`greatest(0, ${sitePreviewUsage.buildUsageMs} + ${ms})` },
      })
      .returning({ buildUsageMs: sitePreviewUsage.buildUsageMs })
    return row.buildUsageMs
  },

  async countRunning(now, exceptProjectId) {
    const live = or(and(isNotNull(siteSandboxes.sandboxId), gt(siteSandboxes.deadlineAt, now)), gt(siteSandboxes.startingUntil, now))
    const [row] = await db
      .select({ value: count() })
      .from(siteSandboxes)
      .where(exceptProjectId ? and(live, ne(siteSandboxes.projectId, exceptProjectId)) : live)
    return row?.value ?? 0
  },
}
