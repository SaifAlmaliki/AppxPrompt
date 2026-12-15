// A website project's planned pages and where each one's build is. Server only, and the only
// module that reads or writes the `site_pages` table.

import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm"

import { db, projects, sitePages } from "@/db"
import { componentLabel } from "@/lib/agent-protocol"
import type { SiteFile } from "@/lib/generated-site/files"
import { deleteSiteFiles, putSiteFiles, readSiteFiles } from "@/lib/generated-site/store"
import {
  isSitePlan,
  pageFilePath,
  type PlannedPage,
  type ProjectPage,
  type SiteComponent,
  siteComponentPath,
  type SitePendingChanges,
  type SitePlan,
} from "@/lib/site-protocol"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** What a build step does to the plan's round of changes. Returning undefined ends the round. */
export type SitePendingUpdate = (pending: SitePendingChanges | undefined) => SitePendingChanges | undefined

/**
 * Changes the saved plan's round of changes with `update`, and sets `extra` top-level values, in `tx`. The plan is
 * read and locked first, so one entry changes without losing another written meanwhile. Here rather than beside
 * mergeSitePlan, so the credits ledger, which reads the pages, doesn't load the plan's rules.
 */
export async function updateSitePendingChanges(projectId: string, update: SitePendingUpdate, tx: Transaction, extra: Partial<SitePlan> = {}): Promise<SitePlan> {
  const [project] = await tx
    .select({ plan: projects.plan })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.platform, "web")))
    .for("update")
  if (!project || !isSitePlan(project.plan)) throw new Error("Only a website's plan can be merged as a site plan.")
  const { pendingChanges, ...rest } = project.plan
  const next = update(pendingChanges ?? undefined)
  const plan: SitePlan = { ...rest, ...extra, ...(next ? { pendingChanges: next } : {}) }
  await tx.update(projects).set({ plan }).where(eq(projects.id, projectId))
  return plan
}

export type SitePageRow = typeof sitePages.$inferSelect
type NewSitePageRow = typeof sitePages.$inferInsert

/** A new row for each planned page, waiting to be written. `position` is its index in the plan. */
export function pageRowsFor(projectId: string, plan: SitePlan): NewSitePageRow[] {
  return plan.pages.map((page, position) => ({
    projectId,
    pageId: page.id,
    name: page.name,
    path: page.path,
    position,
    kind: page.kind,
    access: page.access,
    status: "pending",
    stage: "write",
    fixRounds: 0,
    reviewNotes: null,
  }))
}

function samePage(row: Pick<SitePageRow, "pageId" | "name" | "path" | "kind" | "access">, page: PlannedPage) {
  return row.pageId === page.id && row.name === page.name && row.path === page.path && row.kind === page.kind && row.access === page.access
}

/** Whether the rows are the plan's pages: the same ids, names, paths, kinds and access, in order. */
export function pagesMatchPlan(rows: SitePageRow[], plan: SitePlan): boolean {
  const ordered = [...rows].sort((a, b) => a.position - b.position)
  return ordered.length === plan.pages.length && ordered.every((row, i) => samePage(row, plan.pages[i]))
}

const isEdited = (plan: SitePlan, pageId: string) => Object.hasOwn(plan.pendingChanges?.edits ?? {}, pageId)

/**
 * The rows the plan's pages should have before a build runs. A done page keeps its row, even when its name, path,
 * position or kind changed, since its file moved with it when the changes were saved; a done page the round of
 * changes edits, and every other page, starts again from writing. `code` is each page's stored code by page id: an
 * edited done page keeps it in `previousCode`, so a failed rebuild can put it back. A page whose rebuild didn't
 * finish keeps the code it had before that rebuild.
 */
export function preparedPageRows(
  projectId: string,
  rows: SitePageRow[],
  plan: SitePlan,
  code: ReadonlyMap<string, string> = new Map(),
): NewSitePageRow[] {
  const byId = new Map(rows.map((row) => [row.pageId, row]))
  return pageRowsFor(projectId, plan).map((fresh) => {
    const kept = byId.get(fresh.pageId)
    if (!kept) return fresh
    if (kept.status === "done" && isEdited(plan, fresh.pageId)) return { ...fresh, previousCode: code.get(fresh.pageId) ?? kept.previousCode }
    if (kept.status !== "done") return { ...fresh, previousCode: kept.previousCode }
    return { ...fresh, status: kept.status, stage: kept.stage, fixRounds: kept.fixRounds, reviewNotes: kept.reviewNotes, previousCode: kept.previousCode }
  })
}

function rowsOf(projectId: string, tx: Transaction | typeof db = db) {
  return tx.select().from(sitePages).where(eq(sitePages.projectId, projectId)).orderBy(asc(sitePages.position))
}

export async function listSitePages(projectId: string): Promise<SitePageRow[]> {
  return rowsOf(projectId)
}

/**
 * Makes the stored pages the plan's, ready for a build: see `preparedPageRows`. The rows of pages the plan no longer
 * has go. The only place rows are prepared, so saving chat changes leaves them to the build that follows.
 */
export async function prepareSitePages(projectId: string, plan: SitePlan): Promise<SitePageRow[]> {
  return db.transaction(async (tx) => {
    const rows = await rowsOf(projectId, tx)
    const pageById = new Map(plan.pages.map((page) => [page.id, page]))
    const edited = rows.filter((row) => row.status === "done" && pageById.has(row.pageId) && isEdited(plan, row.pageId))
    if (pagesMatchPlan(rows, plan) && edited.length === 0) {
      await tx
        .update(sitePages)
        .set({ status: "pending", stage: "write", fixRounds: 0 })
        .where(and(eq(sitePages.projectId, projectId), ne(sitePages.status, "done")))
    } else {
      const fileOf = new Map(edited.map((row) => [row.pageId, pageFilePath(pageById.get(row.pageId)!)]))
      const stored = new Map((await readSiteFiles(projectId, [...fileOf.values()], tx)).map((file) => [file.path, file.content]))
      const code = new Map(
        [...fileOf].flatMap(([pageId, path]) => (stored.has(path) ? [[pageId, stored.get(path)!] as const] : [])),
      )
      await tx.delete(sitePages).where(eq(sitePages.projectId, projectId))
      const next = preparedPageRows(projectId, rows, plan, code)
      if (next.length > 0) await tx.insert(sitePages).values(next)
    }
    return rowsOf(projectId, tx)
  })
}

/** The rows whose kept code `rewrite` changes, with the code it gives. */
export function previousCodeRewrites(
  rows: Pick<SitePageRow, "pageId" | "previousCode">[],
  rewrite: (code: string) => string,
): { pageId: string; previousCode: string }[] {
  return rows.flatMap(({ pageId, previousCode }) => {
    if (previousCode === null) return []
    const next = rewrite(previousCode)
    return next === previousCode ? [] : [{ pageId, previousCode: next }]
  })
}

/**
 * Rewrites the code each page keeps to restore after a failed rebuild, so saving chat changes can point its links
 * at moved paths. Only `previous_code` changes: status, stage and position are `prepareSitePages`' alone.
 */
export async function rewritePreviousCode(projectId: string, rewrite: (code: string) => string, tx: Transaction): Promise<void> {
  const rows = await tx
    .select({ pageId: sitePages.pageId, previousCode: sitePages.previousCode })
    .from(sitePages)
    .where(and(eq(sitePages.projectId, projectId), isNotNull(sitePages.previousCode)))
  for (const { pageId, previousCode } of previousCodeRewrites(rows, rewrite)) {
    await tx
      .update(sitePages)
      .set({ previousCode })
      .where(and(eq(sitePages.projectId, projectId), eq(sitePages.pageId, pageId)))
  }
}

type SitePageChanges = Partial<Pick<SitePageRow, "status" | "stage" | "fixRounds" | "reviewNotes" | "previousCode">>

export async function setSitePage(
  projectId: string,
  pageId: string,
  changes: SitePageChanges,
  tx?: Transaction,
): Promise<SitePageRow> {
  const [row] = await (tx ?? db)
    .update(sitePages)
    .set({ ...changes, updatedAt: new Date() })
    .where(and(eq(sitePages.projectId, projectId), eq(sitePages.pageId, pageId)))
    .returning()
  if (!row) throw new Error(`No page ${JSON.stringify(pageId)} in project ${projectId}`)
  return row
}

/**
 * Changes a page's row and stores or deletes its files in one transaction, so its code and its stage never disagree.
 * `pending` changes the plan's round of changes in the same transaction, so a finished edit leaves the queue with it.
 */
export async function saveSitePage(
  projectId: string,
  pageId: string,
  changes: SitePageChanges,
  files: { put?: SiteFile[]; remove?: string[]; pending?: SitePendingUpdate } = {},
): Promise<SitePageRow> {
  return db.transaction(async (tx) => {
    if (files.put?.length) await putSiteFiles(projectId, files.put, tx)
    if (files.remove?.length) await deleteSiteFiles(projectId, files.remove, tx)
    if (files.pending) await updateSitePendingChanges(projectId, files.pending, tx)
    return setSitePage(projectId, pageId, changes, tx)
  })
}

/** Stores a component's file and changes the plan's components and round of changes, in one transaction. */
export async function saveSiteComponent(
  projectId: string,
  work: { put?: SiteFile[]; components?: SiteComponent[]; pending?: SitePendingUpdate },
): Promise<SitePlan> {
  return db.transaction(async (tx) => {
    if (work.put?.length) await putSiteFiles(projectId, work.put, tx)
    return updateSitePendingChanges(projectId, work.pending ?? ((pending) => pending), tx, work.components ? { components: work.components } : {})
  })
}

/**
 * Ends a round of changes in `tx`: the plan keeps `pending` (what failed, for a retry) or, when null, no round at all,
 * and no page keeps code to restore any more.
 */
export async function endSiteChanges(projectId: string, pending: SitePendingChanges | null, tx: Transaction): Promise<void> {
  await updateSitePendingChanges(projectId, () => pending ?? undefined, tx)
  await tx.update(sitePages).set({ previousCode: null }).where(and(eq(sitePages.projectId, projectId), isNotNull(sitePages.previousCode)))
}

/**
 * What a round of changes that stops mid-way puts back, so nothing it was still checking stays half-made. A page it
 * was rebuilding for an edit (not done, with `previousCode`) gets that code back and reads as built, its edit still
 * queued. A component change being checked gets its old file back and is marked failed in this build, its change
 * still queued. Nothing for a first build, which has no code to put back.
 */
export function stoppedSiteChanges(
  rows: SitePageRow[],
  plan: SitePlan | null,
  buildId: string,
): { pages: SitePageRow[]; files: SiteFile[]; pending: SitePendingChanges | undefined } {
  const pages = rows
    .filter((row) => row.status !== "done" && row.previousCode !== null)
    .map((row) => ({ ...row, status: "done" as const, stage: "done" as const, reviewNotes: null }))
  const files: SiteFile[] = pages.map((row) => ({ path: pageFilePath(row), content: row.previousCode! }))
  let pending = plan?.pendingChanges
  for (const [name, entry] of Object.entries(pending?.components ?? {})) {
    if (!entry.rewrite || !pending) continue
    const component = plan!.components.find((candidate) => candidate.name === name)
    if (component) files.push({ path: siteComponentPath(component), content: entry.rewrite.previousCode })
    const { rewrite: _rewrite, previousCode: _previousCode, ...rest } = entry
    const label = componentLabel(name)
    pending = {
      ...pending,
      components: { ...pending.components, [name]: { ...rest, failedBuild: buildId } },
      failed: [...(pending.failed ?? []).filter((other) => other !== label), label],
    }
  }
  return { pages, files, pending }
}

/** stoppedSiteChanges, saved in one transaction. Returns the pages put back and every file written. */
export async function restoreStoppedSiteChanges(projectId: string, buildId: string): Promise<{ pages: SitePageRow[]; files: SiteFile[] }> {
  return db.transaction(async (tx) => {
    const rows = await rowsOf(projectId, tx)
    const [project] = await tx.select({ plan: projects.plan }).from(projects).where(eq(projects.id, projectId)).for("update")
    const plan = project && isSitePlan(project.plan) ? project.plan : null
    const stopped = stoppedSiteChanges(rows, plan, buildId)
    if (stopped.files.length === 0 && stopped.pages.length === 0) return { pages: [], files: [] }
    await putSiteFiles(projectId, stopped.files, tx)
    if (stopped.pages.length > 0) {
      await tx
        .update(sitePages)
        .set({ status: "done", stage: "done", reviewNotes: null, updatedAt: new Date() })
        .where(and(eq(sitePages.projectId, projectId), inArray(sitePages.pageId, stopped.pages.map((row) => row.pageId))))
    }
    if (plan && stopped.pending !== plan.pendingChanges) {
      const { pendingChanges: _pendingChanges, ...rest } = plan
      await tx
        .update(projects)
        .set({ plan: { ...rest, ...(stopped.pending ? { pendingChanges: stopped.pending } : {}) } })
        .where(eq(projects.id, projectId))
    }
    return { pages: stopped.pages, files: stopped.files }
  })
}

/** Fails every page still waiting to be written or being written, as a build ends early. */
export async function failWaitingSitePages(projectId: string): Promise<SitePageRow[]> {
  const rows = await db
    .update(sitePages)
    .set({ status: "failed", updatedAt: new Date() })
    .where(and(eq(sitePages.projectId, projectId), inArray(sitePages.status, ["pending", "generating"])))
    .returning()
  return rows.sort((a, b) => a.position - b.position)
}

export function toProjectPage(row: SitePageRow, code: string | null): ProjectPage {
  return {
    id: row.pageId,
    name: row.name,
    path: row.path,
    position: row.position,
    kind: row.kind,
    access: row.access,
    status: row.status,
    filePath: pageFilePath(row),
    code,
  }
}

/**
 * Each page for the credits ledger: its code once it's done, so an unfinished page counts as not built. A page
 * being rebuilt for an edit counts as built by the code it had, so it costs the edit, not a new page, and a failed
 * one refunds only that. `contentByPath` holds the done pages' files.
 */
export function sitePageCosts(
  rows: Pick<SitePageRow, "pageId" | "path" | "kind" | "status" | "previousCode">[],
  contentByPath: ReadonlyMap<string, string>,
): { slug: string; code: string | null }[] {
  return rows.map((row) => ({
    slug: row.pageId,
    code: row.status === "done" ? (contentByPath.get(pageFilePath(row)) ?? null) : (row.previousCode ?? null),
  }))
}

export async function sitePageCostRows(projectId: string): Promise<{ slug: string; code: string | null }[]> {
  const rows = await listSitePages(projectId)
  const done = rows.filter((row) => row.status === "done")
  const files = await readSiteFiles(projectId, done.map((row) => pageFilePath(row)))
  return sitePageCosts(rows, new Map(files.map((file) => [file.path, file.content])))
}
