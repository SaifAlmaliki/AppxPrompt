// A published site's domains on its Vercel project: exactly its own host and, on a plan that has them, its custom
// domain with its companion (P8-R5), and a pending replacement with its own (D4). Called once a deployment is READY,
// never for a suspended site, whose project has none. Server only.

import type { SitePublish } from "@/db"
import { siteHost, type SitesConfig } from "@/lib/publish/site/config"
import { customDomainPair, removalOrder, siteCustomDomains } from "@/lib/publish/site/domains"
import type { OwnershipAnswer } from "@/lib/publish/site/ownership"
import { DomainInUseError, type VercelSites } from "@/lib/publish/site/vercel"
import { PLANS, type PlanId } from "@/lib/plans"

/**
 * The statuses, when given, leave out a claim that's still "verifying-ownership": no one proved it's the site's, so
 * it's neither added nor kept.
 */
export type ReconcileRow = Pick<SitePublish, "customDomain" | "pendingDomain"> &
  Partial<Pick<SitePublish, "customDomainStatus" | "pendingDomainStatus">> & { vercelProjectId: string; name: string }

/** The custom domain columns a reconcile reads from the site's row. */
export function domainColumnsOf(row: Pick<SitePublish, "customDomain" | "customDomainStatus" | "pendingDomain" | "pendingDomainStatus">) {
  return { customDomain: row.customDomain, customDomainStatus: row.customDomainStatus, pendingDomain: row.pendingDomain, pendingDomainStatus: row.pendingDomainStatus }
}

const UNPROVEN = "verifying-ownership"

/** `row` without the claims its statuses say aren't proven yet. */
function provenClaims(row: ReconcileRow): ReconcileRow {
  const unproven = (status: string | null | undefined) => status === null || status === UNPROVEN
  return {
    ...row,
    customDomain: unproven(row.customDomainStatus) ? null : row.customDomain,
    pendingDomain: unproven(row.pendingDomainStatus) ? null : row.pendingDomain,
  }
}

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
  for (const domain of siteCustomDomains(provenClaims(row))) {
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

/** Whether a custom domain's ownership record proves it's the site's: the site's `DomainOwnershipCheck`, bound to it. */
export type OwnsDomain = (primary: string) => Promise<OwnershipAnswer>

/**
 * Adds each wanted domain the project is missing and fixes a wanted domain's redirect, then removes every other one:
 * the automatic `<project>.vercel.app`, a former name's host, or a custom domain and its companion after a downgrade,
 * each redirect before its target (`removalOrder`). Adding first means a renamed site is never without an address.
 * "in-use" when another project still holds the site's host, in which case nothing is removed. Another project
 * holding a custom domain doesn't keep the site from going live: it's logged, and its companion, which would redirect
 * to it, isn't added. Safe to repeat.
 *
 * A custom domain, or its companion, that isn't on the project yet is added only when `owns` answers "match" for its
 * pair (P8-R2), asked once per pair; without `owns`, or when DNS can't be asked, none is added. One already attached
 * is kept either way, as wanted.
 */
export async function reconcileSiteDomains(
  vercel: VercelSites,
  config: SitesConfig,
  row: ReconcileRow,
  plan: PlanId,
  owns?: OwnsDomain,
): Promise<"done" | "in-use"> {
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
  const answers = new Map<string, Promise<OwnershipAnswer>>()
  const proven = (primary: string) => {
    if (!answers.has(primary)) answers.set(primary, ownershipOf(owns, primary))
    return answers.get(primary)!
  }
  let skipped: string | null = null
  let unproven = false
  for (const domain of custom) {
    // The companion of a custom domain another project holds, or not proven yet, would redirect to a domain this one doesn't have.
    if (domain.redirectTo && domain.redirectTo === skipped) continue
    if (!has.has(domain.name) && (await proven(domain.redirectTo ?? domain.name)) !== "match") {
      unproven = true
      if (!domain.redirectTo) skipped = domain.name
      continue
    }
    try {
      await ensureDomain(vercel, row.vercelProjectId, domain, has.get(domain.name))
    } catch (error) {
      if (!(error instanceof DomainInUseError)) throw error
      console.error(`Publishing a website on Vercel project ${row.vercelProjectId}: another project holds one of its custom domains, which it goes live without.`)
      skipped = domain.name
    }
  }
  if (unproven) {
    console.error(`Publishing a website on Vercel project ${row.vercelProjectId}: a custom domain waits for its ownership record before it's added.`)
  }
  const wanted = new Set([host, ...custom].map((domain) => domain.name))
  for (const domain of removalOrder(listed.filter((entry) => !wanted.has(entry.name.toLowerCase())))) {
    await vercel.removeDomain(row.vercelProjectId, domain.name)
  }
  return "done"
}

/** `owns`' answer, "unknown" without it or when it throws, which is logged by the error's name only. */
async function ownershipOf(owns: OwnsDomain | undefined, primary: string): Promise<OwnershipAnswer> {
  if (!owns) return "unknown"
  try {
    return await owns(primary)
  } catch (error) {
    console.error(`Checking a custom domain's ownership record failed (${error instanceof Error ? error.name : "unknown error"}).`)
    return "unknown"
  }
}

/**
 * Takes every domain off the site's project, each redirect before its target, so it has no public address at all.
 * Answers the names it took off, lowercase. Safe to repeat.
 */
export async function removeSiteDomains(vercel: VercelSites, vercelProjectId: string): Promise<string[]> {
  const removed: string[] = []
  for (const domain of removalOrder(await vercel.listDomains(vercelProjectId))) {
    await vercel.removeDomain(vercelProjectId, domain.name)
    removed.push(domain.name.toLowerCase())
  }
  return removed
}
