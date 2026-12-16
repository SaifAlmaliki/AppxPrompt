// Suspending a published website takes it offline and keeps it from publishing; unsuspending puts it back. Only
// AppxPrompt's admins do either (`isSiteAdmin`). Server only.
//
// A suspended site's project has no domain at all: its `*.SITES_DOMAIN` name falls through to the holding project's
// wildcard, which shows "This site is unavailable", and its custom domain and that domain's companion are parked on
// the holding project, so no one else can take them and they show the same. Standard Protection already hides the
// deployment URLs.

import type { SitePublish } from "@/db"
import { customDomainNames } from "@/lib/publish/site/domains"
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
 * and its custom domain and companion go to the holding project. Works for a project never published too: its row is made
 * suspended. A Vercel error is thrown with the row left suspended; calling again finishes the job.
 */
export async function suspendSite(deps: SuspendDeps, projectId: string, input: { by: number; reason: string | null }): Promise<SitePublish> {
  const row = await deps.store.suspend(projectId, { ...input, at: new Date(deps.now()) })
  const { vercel, config } = sitesOf(deps)
  if (row.vercelProjectId) await removeSiteDomains(vercel, row.vercelProjectId)
  if (row.customDomain) {
    // Parked plainly, the companion too: the holding page answers both, so nothing on it redirects.
    for (const domain of customDomainNames(row.customDomain)) {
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

/**
 * Puts a suspended site back: its custom domain and companion leave the holding project, the row goes back to ready
 * when it was live (else idle), and a live one gets its domains back, as the owner's plan allows. Null when the
 * project has no row. A row that's ready already has its domains set again, so a call that failed half way can be
 * repeated.
 */
export async function unsuspendSite(deps: SuspendDeps, projectId: string): Promise<SitePublish | null> {
  const { vercel, config } = sitesOf(deps)
  const before = await deps.store.get(projectId)
  if (!before) return null
  if (before.status === "suspended" && before.customDomain) {
    for (const domain of customDomainNames(before.customDomain)) await vercel.removeDomain(config.holdingProject, domain)
  }
  const row = (await deps.store.unsuspend(projectId)) ?? (await deps.store.get(projectId))
  if (row?.status !== "ready" || !row.vercelProjectId || !row.name) return row
  const plan = (await deps.ownerPlan(projectId)) ?? "free"
  const outcome = await reconcileSiteDomains(vercel, config, { vercelProjectId: row.vercelProjectId, name: row.name, customDomain: row.customDomain }, plan)
  if (outcome === "in-use") console.error(`Restoring the website of project ${projectId}: another project holds one of its domains.`)
  return row
}
