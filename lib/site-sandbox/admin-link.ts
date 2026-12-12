// Where AppxPrompt's Open admin takes a website's owner.

import { isAdminPath } from "@/lib/agent/web/page-access"
import type { SitePlan } from "@/lib/site-protocol"
import { createSiteOwnerToken, createSitePreviewToken, sitePreviewEnterUrl } from "@/lib/site-sandbox/token"

const DEFAULT_ADMIN_PATH = "/admin"

/**
 * A link into the running preview that signs its owner in to the admin: through the preview gate's `/appx-enter`,
 * then on to the site's `/api/appx/owner` with a five-minute owner link signed for the preview, never the live site.
 */
export function siteAdminUrl(input: { projectId: string; userId: number; adminPath: string; previewDomain: string; now?: number }): string {
  const { projectId, userId, adminPath, previewDomain, now = Date.now() } = input
  const owner = `/api/appx/owner?t=${createSiteOwnerToken(projectId, userId, "preview", now)}&to=${encodeURIComponent(adminPath)}`
  return sitePreviewEnterUrl(previewDomain, createSitePreviewToken(projectId, userId, now), owner)
}

/**
 * A link into the published site that signs its owner in to the admin: straight to its `/api/appx/owner`, with a
 * five-minute owner link signed for the live site. The live site has no preview gate.
 */
export function siteLiveAdminUrl(input: { projectId: string; userId: number; adminPath: string; liveUrl: string; now?: number }): string {
  const { projectId, userId, adminPath, liveUrl, now = Date.now() } = input
  return `${liveUrl}/api/appx/owner?t=${createSiteOwnerToken(projectId, userId, "live", now)}&to=${encodeURIComponent(adminPath)}`
}

/** The plan's admin page: "/admin" when it has one, else its first owner page without a `[param]`, else "/admin". */
export function adminPathFor(plan: Pick<SitePlan, "pages">): string {
  const pages = Array.isArray(plan.pages) ? plan.pages : []
  const owned = pages
    .filter((page) => page?.kind === "admin" && page.access === "owner" && typeof page.path === "string")
    .map((page) => page.path)
    .filter((path) => isAdminPath(path) && !path.includes("["))
  return owned.includes(DEFAULT_ADMIN_PATH) ? DEFAULT_ADMIN_PATH : (owned[0] ?? DEFAULT_ADMIN_PATH)
}
