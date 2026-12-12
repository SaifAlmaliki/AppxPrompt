// Republishing a person's websites after their plan changes, so a plan without them takes the badge removal and the
// custom domain away from sites that are live already (P6-R14). Server only.

import { and, eq } from "drizzle-orm"

import { db, projects, sitePublishes, users, type SitePublish } from "@/db"
import { PLANS, type PlanId } from "@/lib/plans"

export type RepublishDeps = {
  /** The person's plan now, or null when they're gone. */
  ownerPlan(userId: number): Promise<PlanId | null>
  /** Their projects' site rows that are ready. */
  sites(userId: number): Promise<SitePublish[]>
  /** `SitePublisher.startSystemPublish`. */
  startSystemPublish(projectId: string): Promise<SitePublish | null>
}

/** A live site that hides the badge, or has a custom domain, when `plan` doesn't allow it. */
export function republishEligible(row: SitePublish, plan: PlanId): boolean {
  if (row.status !== "ready" || !row.liveUrl) return false
  return (!row.badge && !PLANS[plan].removeBadge) || (row.customDomain !== null && !PLANS[plan].customDomain)
}

const productionRepublishDeps = (): RepublishDeps => ({
  async ownerPlan(userId) {
    const [row] = await db.select({ plan: users.plan }).from(users).where(eq(users.id, userId))
    return row?.plan ?? null
  },
  async sites(userId) {
    const rows = await db
      .select({ site: sitePublishes })
      .from(sitePublishes)
      .innerJoin(projects, eq(projects.id, sitePublishes.projectId))
      .where(and(eq(projects.userId, userId), eq(sitePublishes.status, "ready")))
    return rows.map((row) => row.site)
  },
  async startSystemPublish(projectId) {
    const { productionSitePublisher } = await import("@/lib/publish/site/publish")
    return productionSitePublisher().startSystemPublish(projectId)
  },
})

/**
 * Republishes each of the person's live sites that their plan no longer allows as it is. Best-effort: a site that
 * fails is logged, by the error's name only, and the others go on. Returns the projects whose publish began.
 */
export async function republishForPlanChange(userId: number, deps: RepublishDeps = productionRepublishDeps()): Promise<string[]> {
  const plan = await deps.ownerPlan(userId)
  if (!plan) return []
  const begun: string[] = []
  for (const row of await deps.sites(userId)) {
    if (!republishEligible(row, plan)) continue
    try {
      if (await deps.startSystemPublish(row.projectId)) begun.push(row.projectId)
    } catch (error) {
      console.error(`Republishing the website of project ${row.projectId} after a plan change failed (${error instanceof Error ? error.name : typeof error}).`)
    }
  }
  return begun
}
