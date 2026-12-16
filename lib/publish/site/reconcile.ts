// A published site's domains on its Vercel project: exactly its own host and, on a plan that has them, its custom
// domain with its companion (P8-R5), and a pending replacement with its own (D4). Called once a deployment is READY,
// never for a suspended site, whose project has none. Server only.

import type { SitePublish } from "@/db"
import { siteHost, type SitesConfig } from "@/lib/publish/site/config"
import { customDomainPair, removalOrder, siteCustomDomains } from "@/lib/publish/site/domains"
import { DomainInUseError, type VercelSites } from "@/lib/publish/site/vercel"
import { PLANS, type PlanId } from "@/lib/plans"

export type ReconcileRow = Pick<SitePublish, "customDomain" | "pendingDomain"> & { vercelProjectId: string; name: string }

/** A domain the site's project should have, and the one it redirects to (with a 308) when it's a companion. */
export type WantedDomain = { name: string; redirectTo?: string }

/**
 * The domains the site's project should have: its host, then on Pro each custom domain (the connected one, then a
 * pending replacement) followed by its companion. A name comes once, as the first of them has it: a pending www
 * replacing its own apex keeps the connected pair's redirect until it's connected.
 */
export function wantedSiteDomains(config: SitesConfig, row: ReconcileRow, plan: PlanId): WantedDomain[] {
  const wanted: WantedDomain[] = [{ name: siteHost(row.name, config) }]
  if (!PLANS[plan].customDomain) return wanted
  const add = (domain: WantedDomain) => {
    if (!wanted.some((entry) => entry.name === domain.name)) wanted.push(domain)
  }
  for (const domain of siteCustomDomains(row)) {
    const { primary, companion } = customDomainPair(domain)
    add({ name: primary })
    if (companion) add({ name: companion.name, redirectTo: companion.redirectTo })
  }
  return wanted
}

/**
 * Makes `domain` as wanted on the project: added when it's missing, and its redirect set again when it's on the
 * project with a missing or wrong one (or has one it shouldn't).
 */
async function ensureDomain(vercel: VercelSites, projectId: string, domain: WantedDomain, current: string | null | undefined) {
  const redirect = domain.redirectTo ? { to: domain.redirectTo, statusCode: 308 as const } : null
  if (current === undefined) {
    await vercel.addDomain(projectId, domain.name, redirect ?? undefined)
    return
  }
  if ((current?.toLowerCase() ?? null) !== (domain.redirectTo ?? null)) await vercel.updateDomainRedirect(projectId, domain.name, redirect)
}

/**
 * Adds each wanted domain the project is missing and fixes a wanted domain's redirect, then removes every other one:
 * the automatic `<project>.vercel.app`, a former name's host, or a custom domain and its companion after a downgrade,
 * each redirect before its target (`removalOrder`). Adding first means a renamed site is never without an address.
 * "in-use" when another project still holds the site's host, in which case nothing is removed. Another project
 * holding a custom domain doesn't keep the site from going live: it's logged, and its companion, which would redirect
 * to it, isn't added. Safe to repeat.
 */
export async function reconcileSiteDomains(vercel: VercelSites, config: SitesConfig, row: ReconcileRow, plan: PlanId): Promise<"done" | "in-use"> {
  const [host, ...custom] = wantedSiteDomains(config, row, plan)
  const listed = await vercel.listDomains(row.vercelProjectId)
  /** Each listed domain's redirect target, or null, by lowercase name. */
  const has = new Map(listed.map((domain) => [domain.name.toLowerCase(), domain.redirect]))
  try {
    await ensureDomain(vercel, row.vercelProjectId, host, has.get(host.name))
  } catch (error) {
    if (error instanceof DomainInUseError) return "in-use"
    throw error
  }
  let skipped: string | null = null
  for (const domain of custom) {
    // The companion of a custom domain another project holds would redirect to a domain this one doesn't have.
    if (domain.redirectTo && domain.redirectTo === skipped) continue
    try {
      await ensureDomain(vercel, row.vercelProjectId, domain, has.get(domain.name))
    } catch (error) {
      if (!(error instanceof DomainInUseError)) throw error
      console.error(`Publishing a website on Vercel project ${row.vercelProjectId}: another project holds one of its custom domains, which it goes live without.`)
      skipped = domain.name
    }
  }
  const wanted = new Set([host, ...custom].map((domain) => domain.name))
  for (const domain of removalOrder(listed.filter((entry) => !wanted.has(entry.name.toLowerCase())))) {
    await vercel.removeDomain(row.vercelProjectId, domain.name)
  }
  return "done"
}

/** Takes every domain off the site's project, each redirect before its target, so it has no public address at all. Safe to repeat. */
export async function removeSiteDomains(vercel: VercelSites, vercelProjectId: string): Promise<void> {
  for (const domain of removalOrder(await vercel.listDomains(vercelProjectId))) await vercel.removeDomain(vercelProjectId, domain.name)
}
