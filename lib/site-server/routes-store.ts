// A website's server routes and helpers as its build saves them: each one's code lives in `site_files` at its path,
// beside the site's pages, so the preview, the quality gate, publishing, the Code tab and export all see it as it is.
// `server_routes` keeps the status, the self-test and the purpose, and the same code, which pricing reads. Every
// save writes both in one transaction. Server only.

import { db, type ServerRoute } from "@/db"
import { importSources, scanCode } from "@/lib/agent/code-scan"
import { serverImportTarget } from "@/lib/agent/validate-server-route"
import type { SiteFile } from "@/lib/generated-site/files"
import { deleteSiteFiles, putSiteFiles } from "@/lib/generated-site/store"
import {
  finishServerRoute,
  listServerRoutes,
  prepareServerRoutes,
  removeServerRoutes,
  saveServerHelper,
  type SelfTestRecord,
  unbuildServerRoutes,
} from "@/lib/server-routes/store"
import { SITE_API_ROUTE_FILE, SITE_SERVER_HELPER_FILE, SITE_SYSTEM_SERVER_FILES } from "@/lib/site-server/paths"
import type { SitePlan } from "@/lib/site-protocol"

/** finishServerRoute, with the route's code saved at its path in the site's files in the same transaction. */
export function finishSiteServerRoute(projectId: string, path: string, code: string, selfTest: SelfTestRecord | null = null): Promise<ServerRoute> {
  return db.transaction(async (tx) => {
    await putSiteFiles(projectId, [{ path, content: code }], tx)
    return finishServerRoute(projectId, path, code, selfTest, tx)
  })
}

/** saveServerHelper, with the helper (or its test) saved at its path in the site's files in the same transaction. */
export function saveSiteServerHelper(projectId: string, path: string, purpose: string, code: string): Promise<ServerRoute> {
  return db.transaction(async (tx) => {
    const row = await saveServerHelper(projectId, path, purpose, code, tx)
    await putSiteFiles(projectId, [{ path, content: code }], tx)
    return row
  })
}

/**
 * prepareServerRoutes for a website, which also deletes the files of the routes the plan dropped, in the same
 * transaction. `removed` is those files' paths, for the preview and the Code tab.
 */
export function prepareSiteServerRoutes(projectId: string, plan: Pick<SitePlan, "serverRoutes">): Promise<{ rows: ServerRoute[]; removed: string[] }> {
  const planned = new Set((plan.serverRoutes ?? []).map((route) => route.path))
  return db.transaction(async (tx) => {
    const existing = await listServerRoutes(projectId, tx)
    const removed = existing.filter((row) => row.kind !== "helper" && !planned.has(row.path)).map((row) => row.path)
    await deleteSiteFiles(projectId, removed, tx)
    return { rows: await prepareServerRoutes(projectId, plan, tx), removed }
  })
}

/**
 * The routes and helpers the quality gate failed: each route is waiting again with no code, each helper (and its
 * test) is gone, and all their files go from the site's files, in one transaction. Returns the routes' rows.
 */
export function failSiteServerFiles(projectId: string, blamed: SiteServerBlame): Promise<ServerRoute[]> {
  return db.transaction(async (tx) => {
    const rows = await unbuildServerRoutes(tx, projectId, blamed.routes)
    await removeServerRoutes(tx, projectId, blamed.helpers)
    await deleteSiteFiles(projectId, [...blamed.routes, ...blamed.helpers], tx)
    return rows
  })
}

/** Whether a path is server code the agent writes: a route, or a helper or its test. */
export function isAgentServerFile(path: string): boolean {
  return SITE_API_ROUTE_FILE.test(path) || (SITE_SERVER_HELPER_FILE.test(path) && !(SITE_SYSTEM_SERVER_FILES as readonly string[]).includes(path))
}

export type SiteServerBlame = { routes: string[]; helpers: string[] }

/**
 * The server files a failing quality gate's output names, as what to fail: each named route, each named helper with
 * its test (a named test fails its helper), every helper that imports one of those, and every route that imports any
 * of them. Pages and components never import server code, so none of them is to blame for these. Sorted.
 */
export function siteServerBlame(named: readonly string[], files: readonly SiteFile[]): SiteServerBlame {
  const stored = new Map(files.map((file) => [file.path, file.content]))
  const imports = (path: string) => {
    const code = stored.get(path)
    if (code === undefined) return []
    return importSources(scanCode(code))
      .map((specifier) => serverImportTarget(path, specifier))
      .filter((target): target is string => target !== null)
  }
  const isHelper = (path: string) => isAgentServerFile(path) && !SITE_API_ROUTE_FILE.test(path)
  const helperOf = (path: string) => path.replace(/\.test\.ts$/, ".ts")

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
  const withTests = [...helpers].flatMap((path) => [path, path.replace(/\.ts$/, ".test.ts")]).filter((path) => helpers.has(path) || stored.has(path))
  return { routes: [...routes].sort(), helpers: [...new Set(withTests)].sort() }
}
