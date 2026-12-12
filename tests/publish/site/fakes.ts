// An in-memory SitePublishStore with the same guards as the database one.

import type { ReleasedSiteName, SitePublish } from "@/db/schema"
import { nameIsHeld, outcomeValues, type SitePublishStore } from "@/lib/publish/site/store"

export function blankSitePublish(projectId: string, now = new Date()): SitePublish {
  return {
    projectId,
    vercelProjectId: null,
    name: null,
    status: "idle",
    step: null,
    gateStep: null,
    attemptId: null,
    deploymentId: null,
    liveUrl: null,
    error: null,
    errorOutput: null,
    badge: true,
    customDomain: null,
    customDomainStatus: null,
    startedAt: null,
    checkedAt: null,
    publishedAt: null,
    suspendedAt: null,
    suspendedBy: null,
    suspendedReason: null,
    createdAt: now,
    updatedAt: now,
  }
}

export function memorySitePublishStore(): SitePublishStore & {
  rows: Map<string, SitePublish>
  released: Map<string, ReleasedSiteName>
  /** Publish counts by `${userId}:${day}`. */
  usage: Map<string, number>
} {
  const rows = new Map<string, SitePublish>()
  const released = new Map<string, ReleasedSiteName>()
  const usage = new Map<string, number>()
  const busy = (row: SitePublish | undefined) => row?.status === "deploying" || row?.status === "suspended"
  const copy = (row: SitePublish) => ({ ...row })
  const upsert = (projectId: string, values: Partial<SitePublish>) => {
    const row = { ...(rows.get(projectId) ?? blankSitePublish(projectId)), ...values, updatedAt: new Date() }
    rows.set(projectId, row)
    return copy(row)
  }
  const attempt = (projectId: string, attemptId: string) => {
    const row = rows.get(projectId)
    return row && row.attemptId === attemptId && row.status === "deploying" ? row : null
  }

  return {
    rows,
    released,
    usage,
    async get(projectId) {
      const row = rows.get(projectId)
      return row ? copy(row) : null
    },
    async beginAttempt(projectId, { attemptId, startedAt }) {
      if (busy(rows.get(projectId))) return null
      return upsert(projectId, {
        status: "deploying",
        step: "checking",
        gateStep: null,
        attemptId,
        startedAt,
        deploymentId: null,
        error: null,
        errorOutput: null,
      })
    },
    async updateAttempt(projectId, attemptId, patch) {
      if (!attempt(projectId, attemptId)) return null
      return upsert(projectId, patch)
    },
    async finishAttempt(projectId, attemptId, outcome) {
      if (!attempt(projectId, attemptId)) return null
      return upsert(projectId, outcomeValues(outcome))
    },
    async markChecked(projectId, at) {
      const row = rows.get(projectId)
      if (row) rows.set(projectId, { ...row, checkedAt: at })
    },
    async claimName(projectId, name, userId, at) {
      const hold = released.get(name)
      if (nameIsHeld(hold, userId, at)) return false
      if (busy(rows.get(projectId))) return false
      for (const row of rows.values()) if (row.projectId !== projectId && row.name === name) return false
      upsert(projectId, { name })
      if (hold) released.delete(name)
      return true
    },
    async releaseName(name, userId, at) {
      released.set(name, { name, userId, releasedAt: at })
    },
    async setBadge(projectId, show) {
      return upsert(projectId, { badge: show })
    },
    async suspend(projectId, { by, reason, at }) {
      return upsert(projectId, {
        status: "suspended",
        attemptId: null,
        step: null,
        gateStep: null,
        suspendedAt: at,
        suspendedBy: by,
        suspendedReason: reason,
      })
    },
    async unsuspend(projectId) {
      const row = rows.get(projectId)
      if (row?.status !== "suspended") return null
      return upsert(projectId, { status: row.liveUrl ? "ready" : "idle", suspendedAt: null, suspendedBy: null, suspendedReason: null })
    },
    async setVercelProject(projectId, vercelProjectId) {
      const row = rows.get(projectId)
      if (row) rows.set(projectId, { ...row, vercelProjectId })
    },
    async countPublish(userId, day) {
      const key = `${userId}:${day}`
      const count = (usage.get(key) ?? 0) + 1
      usage.set(key, count)
      return count
    },
    async uncountPublish(userId, day) {
      const key = `${userId}:${day}`
      const count = usage.get(key)
      if (count !== undefined) usage.set(key, Math.max(0, count - 1))
    },
  }
}
