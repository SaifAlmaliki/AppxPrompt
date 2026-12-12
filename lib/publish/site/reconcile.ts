// A published site's domains on its Vercel project: exactly its own host, and its custom domain on a plan that has
// them. Called once a deployment is READY, never for a suspended site, whose project has none. Server only.

import type { SitePublish } from "@/db"
import { siteHost, type SitesConfig } from "@/lib/publish/site/config"
import { VercelError, type VercelSites } from "@/lib/publish/site/vercel"
import { PLANS, type PlanId } from "@/lib/plans"

export type ReconcileRow = Pick<SitePublish, "customDomain"> & { vercelProjectId: string; name: string }

/** The domains the site's project should have. */
export function wantedSiteDomains(config: SitesConfig, row: ReconcileRow, plan: PlanId): string[] {
  const wanted = [siteHost(row.name, config)]
  if (row.customDomain && PLANS[plan].customDomain) wanted.push(row.customDomain.toLowerCase())
  return wanted
}

/**
 * Adds each wanted domain the project is missing, then removes every other one: the automatic `<project>.vercel.app`,
 * a former name's host, or a custom domain after a downgrade. Adding first means a renamed site is never without an
 * address. "in-use" when another project still holds a wanted domain, in which case nothing is removed. Safe to repeat.
 */
export async function reconcileSiteDomains(vercel: VercelSites, config: SitesConfig, row: ReconcileRow, plan: PlanId): Promise<"done" | "in-use"> {
  const wanted = wantedSiteDomains(config, row, plan)
  const listed = await vercel.listDomains(row.vercelProjectId)
  const has = new Set(listed.map((domain) => domain.toLowerCase()))
  for (const domain of wanted) {
    if (has.has(domain)) continue
    try {
      await vercel.addDomain(row.vercelProjectId, domain)
    } catch (error) {
      if (error instanceof VercelError && error.status === 409) return "in-use"
      throw error
    }
  }
  for (const domain of listed) {
    if (!wanted.includes(domain.toLowerCase())) await vercel.removeDomain(row.vercelProjectId, domain)
  }
  return "done"
}

/** Takes every domain off the site's project, so it has no public address at all. Safe to repeat. */
export async function removeSiteDomains(vercel: VercelSites, vercelProjectId: string): Promise<void> {
  for (const domain of await vercel.listDomains(vercelProjectId)) await vercel.removeDomain(vercelProjectId, domain)
}
