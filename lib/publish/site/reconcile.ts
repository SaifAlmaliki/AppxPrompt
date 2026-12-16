// A published site's domains on its Vercel project: exactly its own host and, on a plan that has them, its custom
// domain with its companion (P8-R5). Called once a deployment is READY, never for a suspended site, whose project has
// none. Server only.

import type { SitePublish } from "@/db"
import { siteHost, type SitesConfig } from "@/lib/publish/site/config"
import { customDomainPair } from "@/lib/publish/site/domains"
import { DomainInUseError, type VercelSites } from "@/lib/publish/site/vercel"
import { PLANS, type PlanId } from "@/lib/plans"

export type ReconcileRow = Pick<SitePublish, "customDomain"> & { vercelProjectId: string; name: string }

/** A domain the site's project should have, and the one it redirects to (with a 308) when it's a companion. */
export type WantedDomain = { name: string; redirectTo?: string }

/** The domains the site's project should have: its host first, then the custom domain, then its companion. */
export function wantedSiteDomains(config: SitesConfig, row: ReconcileRow, plan: PlanId): WantedDomain[] {
  const wanted: WantedDomain[] = [{ name: siteHost(row.name, config) }]
  if (!row.customDomain || !PLANS[plan].customDomain) return wanted
  const { primary, companion } = customDomainPair(row.customDomain)
  wanted.push({ name: primary })
  if (companion) wanted.push({ name: companion.name, redirectTo: companion.redirectTo })
  return wanted
}

/**
 * Adds each wanted domain the project is missing, then removes every other one: the automatic `<project>.vercel.app`,
 * a former name's host, or a custom domain and its companion after a downgrade. Adding first means a renamed site is
 * never without an address. "in-use" when another project still holds the site's host, in which case nothing is
 * removed. Another project holding the custom domain doesn't keep the site from going live: it's logged, and its
 * companion, which would redirect to it, isn't added. Safe to repeat.
 */
export async function reconcileSiteDomains(vercel: VercelSites, config: SitesConfig, row: ReconcileRow, plan: PlanId): Promise<"done" | "in-use"> {
  const [host, ...custom] = wantedSiteDomains(config, row, plan)
  const listed = await vercel.listDomains(row.vercelProjectId)
  const has = new Set(listed.map((domain) => domain.toLowerCase()))
  if (!has.has(host.name)) {
    try {
      await vercel.addDomain(row.vercelProjectId, host.name)
    } catch (error) {
      if (error instanceof DomainInUseError) return "in-use"
      throw error
    }
  }
  for (const domain of custom) {
    if (has.has(domain.name)) continue
    try {
      await vercel.addDomain(row.vercelProjectId, domain.name, domain.redirectTo ? { to: domain.redirectTo, statusCode: 308 } : undefined)
    } catch (error) {
      if (!(error instanceof DomainInUseError)) throw error
      console.error(`Publishing a website on Vercel project ${row.vercelProjectId}: another project holds its custom domain, which it goes live without.`)
      break
    }
  }
  const wanted = new Set([host, ...custom].map((domain) => domain.name))
  for (const domain of listed) {
    if (!wanted.has(domain.toLowerCase())) await vercel.removeDomain(row.vercelProjectId, domain)
  }
  return "done"
}

/** Takes every domain off the site's project, so it has no public address at all. Safe to repeat. */
export async function removeSiteDomains(vercel: VercelSites, vercelProjectId: string): Promise<void> {
  for (const domain of await vercel.listDomains(vercelProjectId)) await vercel.removeDomain(vercelProjectId, domain)
}
