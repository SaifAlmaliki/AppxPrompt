// Which stored site files the build's shell step deletes: what the plan no longer has, and planned pages not built yet.
// Pure: no database and no I/O.

import type { SitePageRow } from "@/lib/agent/web/pages-store"
import { isTemplateOwned, type SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { SITE_SERVER_HELPER_FILE, SITE_SYSTEM_SERVER_FILES } from "@/lib/site-server/paths"
import { pageFilePath, type SitePlan, siteComponentPath } from "@/lib/site-protocol"

/**
 * Stored paths the plan no longer has: not a file `generatedSiteFiles(plan)` produces (a generated path such as a
 * dropped collection's schema is stale once the plan stops producing it), not a planned page's, component's or
 * server route's file, not a server helper (helpers outlive the routes that wrote them), not under `public/` and not
 * template-owned. Each path once, sorted.
 */
export function staleSitePaths(files: SiteFile[], plan: SitePlan): string[] {
  const kept = new Set([
    ...generatedSiteFiles(plan).map((file) => file.path),
    ...plan.pages.map(pageFilePath),
    ...plan.components.map(siteComponentPath),
    ...(plan.serverRoutes ?? []).map((route) => route.path),
  ])
  const isHelper = (path: string) => SITE_SERVER_HELPER_FILE.test(path) && !(SITE_SYSTEM_SERVER_FILES as readonly string[]).includes(path)
  const stale = new Set(
    files
      .map((file) => file.path)
      .filter((path) => !kept.has(path) && !isHelper(path) && !path.startsWith("public/") && !isTemplateOwned(path)),
  )
  return [...stale].sort()
}

/** The file of every planned page whose row isn't done, or that has no row yet. Sorted. */
export function unbuiltPagePaths(plan: SitePlan, pages: Pick<SitePageRow, "pageId" | "status">[]): string[] {
  const done = new Set(pages.filter((page) => page.status === "done").map((page) => page.pageId))
  return [...new Set(plan.pages.filter((page) => !done.has(page.id)).map(pageFilePath))].sort()
}
