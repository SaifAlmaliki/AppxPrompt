// A website's server routes and helpers as its build saves them: each one's code lives in `site_files` at its path,
// beside the site's pages, so the preview, the quality gate, publishing, the Code tab and export all see it as it is.
// `server_routes` keeps the status, the self-test and the purpose, and the same code, which pricing reads. Every
// save writes both in one transaction. Server only.

import { eq } from "drizzle-orm"

import { db, projects, type ServerRoute } from "@/db"
import { importSources, scanCode } from "@/lib/agent/code-scan"
import { serverImportTarget } from "@/lib/agent/validate-server-route"
import { type SitePendingUpdate, updateSitePendingChanges } from "@/lib/agent/web/pages-store"
import type { SiteFile } from "@/lib/generated-site/files"
import { deleteSiteFiles, putSiteFiles, readSiteFiles } from "@/lib/generated-site/store"
import {
  finishServerRoute,
  listServerRoutes,
  prepareServerRoutes,
  removeServerRoutes,
  requeueServerRoutes,
  saveServerHelper,
  type SelfTestRecord,
  unbuildServerRoutes,
} from "@/lib/server-routes/store"
import { SITE_API_ROUTE_FILE, SITE_SERVER_HELPER_FILE, SITE_SYSTEM_SERVER_FILES } from "@/lib/site-server/paths"
import { isSitePlan, type SitePlan } from "@/lib/site-protocol"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * finishServerRoute, with the route's code saved at its path in the site's files in the same transaction. `pending`
 * changes the plan's round of changes in it too, after the route's queued change has left it.
 */
export function finishSiteServerRoute(
  projectId: string,
  path: string,
  code: string,
  selfTest: SelfTestRecord | null = null,
  pending?: SitePendingUpdate,
): Promise<ServerRoute> {
  return db.transaction(async (tx) => {
    await putSiteFiles(projectId, [{ path, content: code }], tx)
    const row = await finishServerRoute(projectId, path, code, selfTest, tx)
    if (pending) await updateSitePendingChanges(projectId, pending, tx)
    return row
  })
}

/**
 * saveServerHelper, with the helper (or its test) saved at its path in the site's files in the same transaction, and
 * `pending` changing the plan's round of changes in it too.
 */
export function saveSiteServerHelper(projectId: string, path: string, purpose: string, code: string, pending?: SitePendingUpdate): Promise<ServerRoute> {
  return db.transaction(async (tx) => {
    const row = await saveServerHelper(projectId, path, purpose, code, tx)
    await putSiteFiles(projectId, [{ path, content: code }], tx)
    if (pending) await updateSitePendingChanges(projectId, pending, tx)
    return row
  })
}

/**
 * prepareServerRoutes for a website, which also deletes the files of the routes the plan dropped, in the same
 * transaction. A built route whose change is queued (`pendingChanges.serverRoutes`) waits again with its code, so the
 * build changes it, as an edited page is rebuilt. `removed` is the dropped files' paths, for the preview and the Code tab.
 */
export function prepareSiteServerRoutes(
  projectId: string,
  plan: Pick<SitePlan, "serverRoutes" | "pendingChanges">,
): Promise<{ rows: ServerRoute[]; removed: string[] }> {
  const planned = new Set((plan.serverRoutes ?? []).map((route) => route.path))
  const queued = Object.keys(plan.pendingChanges?.serverRoutes ?? {}).filter((path) => planned.has(path))
  return db.transaction(async (tx) => {
    const existing = await listServerRoutes(projectId, tx)
    const removed = existing.filter((row) => row.kind !== "helper" && !planned.has(row.path)).map((row) => row.path)
    await deleteSiteFiles(projectId, removed, tx)
    const rows = await prepareServerRoutes(projectId, plan, tx)
    if (queued.length === 0) return { rows, removed }
    await requeueServerRoutes(tx, projectId, queued)
    return { rows: await listServerRoutes(projectId, tx), removed }
  })
}

/**
 * Saving chat changes, in `tx`: the routes the plan dropped go, rows and files, and the routes whose access changed
 * lose their code and files, so the build writes them anew and never puts their old code back.
 */
export async function dropSiteServerRoutes(projectId: string, routes: { removed: string[]; unbuilt: string[] }, tx: Transaction): Promise<void> {
  await removeServerRoutes(tx, projectId, routes.removed)
  await unbuildServerRoutes(tx, projectId, routes.unbuilt)
  await deleteSiteFiles(projectId, [...routes.removed, ...routes.unbuilt], tx)
}

/**
 * The routes and helpers the quality gate failed: each route is waiting again with no code, each helper (and its
 * test) is gone, and all their files go from the site's files, in one transaction. In a round of changes, `restore`
 * holds the files that had code before the round: each gets it back, a route as done, and `pending` changes the round
 * in the same transaction. A route restored with a `selfTest` gets that self-test back too. Returns the routes' rows,
 * failed and restored.
 */
export function failSiteServerFiles(
  projectId: string,
  blamed: SiteServerBlame,
  restore?: { files: RestoredServerFile[]; pending?: SitePendingUpdate },
): Promise<ServerRoute[]> {
  return db.transaction(async (tx) => {
    const rows = await unbuildServerRoutes(tx, projectId, blamed.routes)
    await removeServerRoutes(tx, projectId, blamed.helpers)
    await deleteSiteFiles(projectId, [...blamed.routes, ...blamed.helpers], tx)
    if (!restore) return rows

    const files = restore.files
    const purposes = new Map((await listServerRoutes(projectId, tx)).map((row) => [row.path, row.purpose]))
    await putSiteFiles(projectId, files.map(({ path, content }) => ({ path, content })), tx)
    for (const file of files) {
      if (SITE_API_ROUTE_FILE.test(file.path)) rows.push(await finishServerRoute(projectId, file.path, file.content, file.selfTest ?? null, tx))
      else await saveServerHelper(projectId, file.path, purposes.get(file.path) ?? "", file.content, tx)
    }
    if (restore.pending) await updateSitePendingChanges(projectId, restore.pending, tx)
    return rows
  })
}

/** A server file put back with the code it had, and for a route the self-test of that code. */
export type RestoredServerFile = SiteFile & { selfTest?: SelfTestRecord | null }

/** A row's self-test as finishServerRoute takes it, or null when it has none. */
export function selfTestOf(row: Pick<ServerRoute, "selfTest" | "selfTestDetail"> | undefined): SelfTestRecord | null {
  if (!row) return null
  const status = (["passed", "failed", "skipped"] as const).find((value) => value === row.selfTest)
  return status ? { status, detail: row.selfTestDetail } : null
}

/**
 * What a round of changes that stops mid-way puts back of its server routes, as restoreStoppedSiteChanges does for
 * its pages: each edited route still waiting (it has code, kept while its change was written, and a queued change)
 * is done again with that code and its self-test, in the store, and its change stays queued for a retry. Every other
 * waiting route is left to fail, as before. Returns the restored rows and their files, for the preview.
 */
export async function restoreStoppedSiteServerRoutes(projectId: string): Promise<{ rows: ServerRoute[]; files: SiteFile[] }> {
  const [project] = await db.select({ plan: projects.plan }).from(projects).where(eq(projects.id, projectId))
  const queued = project && isSitePlan(project.plan) ? (project.plan.pendingChanges?.serverRoutes ?? {}) : {}
  const edited = (await listServerRoutes(projectId)).filter(
    (row) => row.kind !== "helper" && (row.status === "pending" || row.status === "generating") && row.code !== null && Object.hasOwn(queued, row.path),
  )
  if (edited.length === 0) return { rows: [], files: [] }
  // As stored with the site's files, which the gate's formatter may have changed since the row's code was saved.
  const stored = new Map((await readSiteFiles(projectId, edited.map((row) => row.path))).map((file) => [file.path, file.content]))
  const files = edited.map((row) => ({ path: row.path, content: stored.get(row.path) ?? row.code!, selfTest: selfTestOf(row) }))
  const requests = Object.fromEntries(edited.map((row) => [row.path, queued[row.path]]))
  // finishServerRoute takes each one's change out of the queue, so it goes back in, in the same transaction.
  const requeue: SitePendingUpdate = (pending) => pending && { ...pending, serverRoutes: { ...pending.serverRoutes, ...requests } }
  const rows = await failSiteServerFiles(projectId, { routes: [], helpers: [] }, { files, pending: requeue })
  return { rows, files: files.map(({ path, content }) => ({ path, content })) }
}

/** Whether a path is server code the agent writes: a route, or a helper or its test. */
export function isAgentServerFile(path: string): boolean {
  return SITE_API_ROUTE_FILE.test(path) || (SITE_SERVER_HELPER_FILE.test(path) && !(SITE_SYSTEM_SERVER_FILES as readonly string[]).includes(path))
}

export type SiteServerBlame = { routes: string[]; helpers: string[] }

/** The site's own server files each server file imports, by path. */
function serverImports(files: readonly SiteFile[]) {
  const stored = new Map(files.map((file) => [file.path, file.content]))
  const imports = (path: string) => {
    const code = stored.get(path)
    if (code === undefined) return []
    return importSources(scanCode(code))
      .map((specifier) => serverImportTarget(path, specifier))
      .filter((target): target is string => target !== null)
  }
  return { stored, imports }
}

const isHelper = (path: string) => isAgentServerFile(path) && !SITE_API_ROUTE_FILE.test(path)
const helperOf = (path: string) => path.replace(/\.test\.ts$/, ".ts")
const testOf = (path: string) => path.replace(/\.ts$/, ".test.ts")

/**
 * The server files a failing quality gate's output names, as what to fail: each named route, each named helper with
 * its test (a named test fails its helper), every helper that imports one of those, and every route that imports any
 * of them. Pages and components never import server code, so none of them is to blame for these. Sorted.
 */
export function siteServerBlame(named: readonly string[], files: readonly SiteFile[]): SiteServerBlame {
  const { stored, imports } = serverImports(files)
  const helpers = new Set(named.filter(isHelper).map(helperOf))
  const storedHelpers = [...stored.keys()].filter((path) => isHelper(path) && !path.endsWith(".test.ts"))
  for (let grew = true; grew; ) {
    grew = false
    for (const path of storedHelpers) {
      if (helpers.has(path) || !imports(path).some((target) => helpers.has(target))) continue
      helpers.add(path)
      grew = true
    }
  }
  const routes = new Set(named.filter((path) => SITE_API_ROUTE_FILE.test(path)))
  for (const path of stored.keys()) {
    if (SITE_API_ROUTE_FILE.test(path) && imports(path).some((target) => helpers.has(target))) routes.add(path)
  }
  const withTests = [...helpers].flatMap((path) => [path, testOf(path)]).filter((path) => helpers.has(path) || stored.has(path))
  return { routes: [...routes].sort(), helpers: [...new Set(withTests)].sort() }
}

/**
 * siteServerBlame in a round of changes, where only what the round saved (`touched`) can be to blame: a route or
 * helper it didn't touch passed before. A named file the round didn't touch blames the round's helpers it imports,
 * which changed under it; a named file the round saved is blamed itself. Then every helper and route the round saved
 * that imports a blamed helper is blamed too, and each blamed helper's test when the round saved it. Sorted.
 */
export function siteChangeServerBlame(named: readonly string[], files: readonly SiteFile[], touched: ReadonlySet<string>): SiteServerBlame {
  const { stored, imports } = serverImports(files)
  const helpers = new Set<string>()
  const routes = new Set<string>()
  /** Tests the round wrote that fail by themselves, whose helper it didn't touch: only the test is to blame. */
  const namedTests: string[] = []
  /** The round's helpers that a file it didn't touch reaches through its imports, past other untouched helpers. */
  const touchedUnder = (path: string, seen = new Set<string>()) => {
    for (const target of imports(path)) {
      if (seen.has(target) || !isHelper(target)) continue
      seen.add(target)
      if (touched.has(target)) helpers.add(target)
      else touchedUnder(target, seen)
    }
  }
  for (const path of named.filter(isAgentServerFile)) {
    if (!touched.has(path)) touchedUnder(path)
    else if (SITE_API_ROUTE_FILE.test(path)) routes.add(path)
    else if (!path.endsWith(".test.ts") || touched.has(helperOf(path))) helpers.add(helperOf(path))
    else namedTests.push(path)
  }
  const storedHelpers = [...stored.keys()].filter((path) => isHelper(path) && !path.endsWith(".test.ts") && touched.has(path))
  for (let grew = true; grew; ) {
    grew = false
    for (const path of storedHelpers) {
      if (helpers.has(path) || !imports(path).some((target) => helpers.has(target))) continue
      helpers.add(path)
      grew = true
    }
  }
  for (const path of stored.keys()) {
    if (SITE_API_ROUTE_FILE.test(path) && touched.has(path) && imports(path).some((target) => helpers.has(target))) routes.add(path)
  }
  const withTests = [...helpers].flatMap((path) => [path, testOf(path)]).filter((path) => touched.has(path))
  return { routes: [...routes].sort(), helpers: [...new Set([...withTests, ...namedTests])].sort() }
}
