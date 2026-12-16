// Loads the Next.js project a website downloads or pushes. Server only.
// The role filter runs inside exportedSiteFiles, after publishFiles, so generated server files cannot slip back in.

import type { Project } from "@/db"
import { projectSlug } from "@/lib/generated-app/export-project"
import type { SiteFile } from "@/lib/generated-site/files"
import { exportedSiteFiles } from "@/lib/generated-site/export"
import { mergeSiteFiles, projectSiteServerFiles } from "@/lib/site-server/files"
import { ExportUnavailableError, type LoadedExport, type ProjectRole } from "@/lib/project-access"
import { isSitePlan, pageFilePath, type PlannedPage, type SitePlan } from "@/lib/site-protocol"

export type SiteExportPage = Pick<PlannedPage, "name" | "path" | "kind">

export type SiteExportDeps = {
  listFiles: (projectId: string) => Promise<SiteFile[]>
  serverFiles: (projectId: string, plan: SitePlan) => Promise<SiteFile[]>
  listPages: (projectId: string) => Promise<SiteExportPage[]>
  /** The publish agent-busy check: an active build, or a recent unanswered message. */
  isBusy: (projectId: string) => Promise<boolean>
  /** Credential names only. Never values. */
  credentialNames: (projectId: string) => Promise<readonly string[]>
}

/** The agent's busy check used before a site publish. Not the project's status word alone. */
async function defaultBusy(projectId: string): Promise<boolean> {
  const [{ activeBuild }, { PLANNER_PENDING_MS }, { db, messages }, { and, desc, eq }] = await Promise.all([
    import("@/lib/agent/builds"),
    import("@/lib/publish/site/publish"),
    import("@/db"),
    import("drizzle-orm"),
  ])
  if (await activeBuild(projectId)) return true
  const [last] = await db
    .select({ role: messages.role, createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.projectId, projectId), eq(messages.archived, false)))
    .orderBy(desc(messages.createdAt))
    .limit(1)
  return last?.role === "user" && Date.now() - last.createdAt.getTime() < PLANNER_PENDING_MS
}

async function defaultCredentialNames(projectId: string): Promise<readonly string[]> {
  const { siteCredentialNames } = await import("@/lib/site-server/credentials")
  return (await siteCredentialNames(projectId)).map((item) => item.name)
}

async function withDefaults(deps?: Partial<SiteExportDeps>): Promise<SiteExportDeps> {
  const [listFiles, listPages] = await Promise.all([
    deps?.listFiles ? Promise.resolve(deps.listFiles) : import("@/lib/generated-site/store").then((mod) => mod.listSiteFiles),
    deps?.listPages ? Promise.resolve(deps.listPages) : import("@/lib/agent/web/pages-store").then((mod) => mod.listSitePages),
  ])
  return {
    listFiles,
    serverFiles: deps?.serverFiles ?? projectSiteServerFiles,
    listPages,
    isBusy: deps?.isBusy ?? defaultBusy,
    credentialNames: deps?.credentialNames ?? defaultCredentialNames,
  }
}

function pageHasCode(pages: SiteExportPage[], stored: SiteFile[]): boolean {
  const content = new Map(stored.map((file) => [file.path, file.content]))
  return pages.some((page) => (content.get(pageFilePath(page)) ?? "").trim().length > 0)
}

/**
 * The website's export. `includeServer` is the owner's copy. Anyone else gets the site without its server code.
 * Throws when the agent is still working, or when no page has code yet.
 */
export async function loadSiteExport(
  project: Project,
  options: { includeServer: boolean },
  deps?: Partial<SiteExportDeps>,
): Promise<LoadedExport> {
  const resolved = await withDefaults(deps)
  if (await resolved.isBusy(project.id)) throw new ExportUnavailableError("exportBusySite")
  if (!isSitePlan(project.plan)) throw new ExportUnavailableError("exportEmptySite")
  const plan = project.plan

  const [listed, server, pages] = await Promise.all([
    resolved.listFiles(project.id),
    resolved.serverFiles(project.id, plan),
    resolved.listPages(project.id),
  ])
  // Stored files win. The quality gate formats a route into site_files; server_routes.code must not replace that copy.
  // Generated plumbing still fills a path listSiteFiles does not have.
  const stored = mergeSiteFiles(server, listed)
  if (!pageHasCode(pages, stored)) throw new ExportUnavailableError("exportEmptySite")

  const role: ProjectRole = options.includeServer ? "owner" : "viewer"
  // No id means a unit test with nowhere to look names up. Production projects always have one.
  const credentialNames = project.id ? await resolved.credentialNames(project.id) : []
  const name = plan.siteName || project.title
  return {
    name,
    slug: projectSlug(name),
    files: exportedSiteFiles(plan, stored, role, credentialNames),
    screenNames: Object.fromEntries(pages.map((page) => [pageFilePath(page), page.name])),
  }
}
