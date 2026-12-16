// Suspending a published website takes it offline and keeps it from publishing; unsuspending puts it back. Only
// AppxPrompt's admins do either (`isSiteAdmin`). Server only.
//
// A suspended site's project has no domain at all: its `*.SITES_DOMAIN` name falls through to the holding project's
// wildcard, which shows "This site is unavailable", and its custom domain and that domain's companion are parked on
// the holding project, so no one else can take them and they show the same. Standard Protection already hides the
// deployment URLs.

import type { SitePublish } from "@/db"
import { customDomainNames, siteCustomDomains, unparkOrder } from "@/lib/publish/site/domains"
import { ownsDomainFor, type OwnershipAnswer } from "@/lib/publish/site/ownership"
import type { SitePublishDeps, SiteSites } from "@/lib/publish/site/publish"
import { reconcileSiteDomains, removeSiteDomains } from "@/lib/publish/site/reconcile"
import { DomainInUseError } from "@/lib/publish/site/vercel"

export type SuspendDeps = Pick<SitePublishDeps, "store" | "sites" | "ownerPlan" | "now">

/** This server has no sites team (`sitesConfig()`), so Vercel can't be asked. */
export class SitesUnavailableError extends Error {
  constructor() {
    super("The sites team isn't configured.")
    this.name = "SitesUnavailableError"
  }
}

function sitesOf(deps: SuspendDeps): SiteSites {
  const sites = deps.sites()
  if (!sites) throw new SitesUnavailableError()
  return sites
}

/**
 * Suspends the site: the row first, so publishing refuses straight away and a running publish's next guarded write
 * fails (going live is one of them, so its domains never come back). Then every domain comes off the site's project,
 * and its custom domain and companion go to the holding project: a pair only when it was on the site's project or
 * its ownership record matches (P8-R2). Works for a project never published too: its row is made
 * suspended. A Vercel error is thrown with the row left suspended; calling again finishes the job.
 */
export async function suspendSite(deps: SuspendDeps, projectId: string, input: { by: number; reason: string | null }): Promise<SitePublish> {
  const row = await deps.store.suspend(projectId, { ...input, at: new Date(deps.now()) })
  const sites = sitesOf(deps)
  const { vercel, config } = sites
  const attached = new Set(row.vercelProjectId ? await removeSiteDomains(vercel, row.vercelProjectId) : [])
  const parked = new Set<string>()
  for (const primary of siteCustomDomains(row)) {
    const names = customDomainNames(primary)
    // Holding a pair is an add too (P8-R2): only one the site's project had, which was proved when it was added, or
    // one whose ownership record matches now. A domain the owner typed but never proved isn't the site's to hold.
    if (!names.some((name) => attached.has(name)) && (await ownershipOf(sites, projectId, primary)) !== "match") {
      console.error(`Suspending the website of project ${projectId}: a custom domain it never proved is left unparked.`)
      continue
    }
    // Parked plainly, each companion too: the holding page answers them all, so nothing on it redirects.
    for (const domain of names) {
      if (parked.has(domain)) continue
      parked.add(domain)
      try {
        await vercel.addDomain(config.holdingProject, domain)
      } catch (error) {
        // Another project has it, so there's nothing to hold it against.
        if (!(error instanceof DomainInUseError)) throw error
        console.error(`Suspending the website of project ${projectId}: another Vercel project holds one of its custom domains.`)
      }
    }
  }
  return row
}

async function ownershipOf(sites: SiteSites, projectId: string, primary: string): Promise<OwnershipAnswer> {
  return (await ownsDomainFor(sites, projectId)?.(primary)) ?? "unknown"
}

/**
 * Puts a suspended site back: its custom domain and companion leave the holding project, the row goes back to ready
 * when it was live (else idle), and a live one gets its domains back, as the owner's plan allows. Null when the
 * project has no row. A row that's ready already has its domains set again, so a call that failed half way can be
 * repeated.
 */
export async function unsuspendSite(deps: SuspendDeps, projectId: string): Promise<SitePublish | null> {
  const sites = sitesOf(deps)
  const { vercel, config } = sites
  const before = await deps.store.get(projectId)
  if (!before) return null
  if (before.status === "suspended") {
    for (const domain of unparkOrder(before)) await vercel.removeDomain(config.holdingProject, domain)
  }
  const row = (await deps.store.unsuspend(projectId)) ?? (await deps.store.get(projectId))
  if (row?.status !== "ready" || !row.vercelProjectId || !row.name) return row
  const plan = (await deps.ownerPlan(projectId)) ?? "free"
  // Every custom domain comes back only once its ownership record matches again (P8-R2).
  const outcome = await reconcileSiteDomains(
    vercel,
    config,
    { vercelProjectId: row.vercelProjectId, name: row.name, customDomain: row.customDomain, pendingDomain: row.pendingDomain },
    plan,
    ownsDomainFor(sites, projectId),
  )
  if (outcome === "in-use") console.error(`Restoring the website of project ${projectId}: another project holds one of its domains.`)
  return row
}
