// Server files a website export merges onto its stored files.
// A later list wins by path. Credential values are never written here.

import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteServerFiles } from "@/lib/generated-site/server-files"
import { ifIntegrations } from "@/lib/server-routes/gate"
import { listServerRoutes } from "@/lib/server-routes/store"
import type { SitePlan } from "@/lib/site-protocol"

const byPath = (a: SiteFile, b: SiteFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/** Combines file lists. A path in a later list replaces the same path from an earlier one. */
export function mergeSiteFiles(...lists: SiteFile[][]): SiteFile[] {
  const merged = new Map<string, string>()
  for (const list of lists) {
    for (const file of list) merged.set(file.path, file.content)
  }
  return [...merged].map(([path, content]) => ({ path, content })).sort(byPath)
}

/**
 * Generated server plumbing for `plan`, plus every server route that already has code. Routes are read only while
 * integrations are on. Names of credentials are not added here; an export passes those names on their own, never values.
 */
export async function projectSiteServerFiles(projectId: string, plan: SitePlan): Promise<SiteFile[]> {
  const routes = await ifIntegrations(() => listServerRoutes(projectId))
  const written = routes.flatMap((row) => (row.code ? [{ path: row.path, content: row.code }] : []))
  return mergeSiteFiles(generatedSiteServerFiles(plan), written)
}
