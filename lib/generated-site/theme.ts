// Switches a website's design: its plan, and the generated files that hold its theme. Server only.

import { and, eq } from "drizzle-orm"

import { db, projects } from "@/db"
import { mergeSitePlan } from "@/lib/agent/web/site-plan"
import { DESIGN_DIRECTIONS, normalizeSiteDesign } from "@/lib/generated-site/directions"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { putSiteFiles } from "@/lib/generated-site/store"
import { isWebPlatform } from "@/lib/projects"
import { getSiteRunner } from "@/lib/site-sandbox/runner"
import { isSitePlan, type SiteDesign, type SitePlan } from "@/lib/site-protocol"

export type SavedSiteDesign = {
  plan: SitePlan
  /** The generated files written for it: none before the build has written the shell. */
  files: SiteFile[]
  /** Whether the preview's VM got them. One that isn't running gets them when it next starts. */
  synced: boolean
}

/**
 * The generated files `plan` gives other content than the same plan in `previous` did: the stylesheet, and the
 * share image and icon, which hold the theme's colours, plus the layout and site config when the theme's dark pair
 * or opening mode changes, and the fonts for another direction.
 */
export function siteDesignFiles(plan: SitePlan, previous: SiteDesign): SiteFile[] {
  const before = new Map(generatedSiteFiles({ ...plan, design: previous }).map((file) => [file.path, file.content]))
  return generatedSiteFiles(plan).filter((file) => before.get(file.path) !== file.content)
}

/**
 * Saves `design` into the site plan (only `design` changes) and, once the build has written the generated files,
 * rewrites the ones it changes and writes them into the preview. `current` is the plan as it was saved.
 */
export async function saveSiteDesign(projectId: string, current: SitePlan, design: Pick<SiteDesign, "direction" | "themeId">): Promise<SavedSiteDesign> {
  const plan = await mergeSitePlan(projectId, { design: normalizeSiteDesign(design) })
  if (!plan.buildSteps?.shell) return { plan, files: [], synced: false }
  const files = siteDesignFiles(plan, normalizeSiteDesign(current.design))
  if (files.length === 0) return { plan, files, synced: true }
  await putSiteFiles(projectId, files)
  // A stopped VM gets the stored files when it next starts.
  const synced = await getSiteRunner()
    .sync(projectId, files)
    .catch(() => false)
  return { plan, files, synced }
}

/**
 * Switches a website to another theme of its design direction, free. Null when the project has no site plan or
 * `themeId` isn't one of its direction's themes; another direction is only ever chosen by the agent's set_theme.
 */
export async function saveSiteTheme(projectId: string, themeId: string): Promise<SavedSiteDesign | null> {
  const [project] = await db
    .select({ platform: projects.platform, plan: projects.plan })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.platform, "web")))
  if (!project || !isWebPlatform(project.platform) || !isSitePlan(project.plan)) return null
  const { direction } = normalizeSiteDesign(project.plan.design)
  if (!DESIGN_DIRECTIONS[direction].themes.some((theme) => theme.id === themeId)) return null
  return saveSiteDesign(projectId, project.plan, { direction, themeId })
}
