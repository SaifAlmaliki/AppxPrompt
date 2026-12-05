// The only module that reads or writes the `site_sandboxes` and `site_preview_usage` tables.

import { and, count, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm"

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
}

export interface SiteSandboxStore {
  get(projectId: string): Promise<SiteSandboxState | null>
  /** A conditional upsert: only wins if nobody holds a start claim, or the claim has run out. */
  claimStart(projectId: string, userId: number, until: Date): Promise<boolean>
  /** Clears `startingUntil`. */
  releaseClaim(projectId: string): Promise<void>
  /** Clears `startingUntil`. */
  saveStarted(projectId: string, s: { sandboxId: string; domain: string; sessionStartedAt: Date; deadlineAt: Date }): Promise<void>
  saveDeadline(projectId: string, deadlineAt: Date): Promise<void>
  /** Clears the VM fields (not a start claim) only while sandboxId is still the given one. Returns whether a row changed. */
  clearIfCurrent(projectId: string, sandboxId: string): Promise<boolean>
  /** Resets when the day changes, never goes below zero, and needs the row a start claim makes. Returns the day's total. */
  addProjectUsage(projectId: string, ms: number, day: string): Promise<number>
  /** The person's total across all their projects for `day`, never below zero. Returns it. */
  addUserUsage(userId: number, ms: number, day: string): Promise<number>
  /** VMs with a session that hasn't ended at `now`. */
  countRunning(now: Date): Promise<number>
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

  async releaseClaim(projectId) {
    await db.update(siteSandboxes).set({ startingUntil: null }).where(eq(siteSandboxes.projectId, projectId))
  },

  async saveStarted(projectId, s) {
    await db
      .update(siteSandboxes)
      .set({ ...s, startingUntil: null })
      .where(eq(siteSandboxes.projectId, projectId))
  },

  async saveDeadline(projectId, deadlineAt) {
    await db.update(siteSandboxes).set({ deadlineAt }).where(eq(siteSandboxes.projectId, projectId))
  },

  async clearIfCurrent(projectId, sandboxId) {
    const rows = await db
      .update(siteSandboxes)
      .set({ sandboxId: null, domain: null, sessionStartedAt: null, deadlineAt: null })
      .where(and(eq(siteSandboxes.projectId, projectId), eq(siteSandboxes.sandboxId, sandboxId)))
      .returning({ projectId: siteSandboxes.projectId })
    return rows.length > 0
  },

  async addProjectUsage(projectId, ms, day) {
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

  async countRunning(now) {
    const [row] = await db
      .select({ value: count() })
      .from(siteSandboxes)
      .where(and(isNotNull(siteSandboxes.sandboxId), gt(siteSandboxes.deadlineAt, now)))
    return row?.value ?? 0
  },
}
