// The server functions, agents and helpers of a project's app. Server only, and the only
// module that reads or writes the `server_routes` table.

import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm"

import { db, projects, serverRoutes, type ServerRoute } from "@/db"
import type { ScreenStatus } from "@/lib/agent-protocol"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Runs `work` in `tx` when one is given, and in a transaction of its own otherwise. */
const inTransaction = <T>(tx: Transaction | undefined, work: (tx: Transaction) => Promise<T>): Promise<T> =>
  tx ? work(tx) : db.transaction(work)

export function listServerRoutes(projectId: string, tx?: Transaction): Promise<ServerRoute[]> {
  return (tx ?? db).select().from(serverRoutes).where(eq(serverRoutes.projectId, projectId)).orderBy(asc(serverRoutes.path))
}

/**
 * Makes the table match the plan before a build: every planned route has a row, those that
 * aren't built are waiting again, and routes the plan dropped are gone. Helpers stay.
 */
export async function prepareServerRoutes(
  projectId: string,
  plan: { serverRoutes?: { path: string; kind: "function" | "agent"; purpose: string }[] },
  tx?: Transaction,
): Promise<ServerRoute[]> {
  const planned = plan.serverRoutes ?? []
  const paths = planned.map((route) => route.path)
  await inTransaction(tx, async (tx) => {
    const existing = await tx.select().from(serverRoutes).where(eq(serverRoutes.projectId, projectId))
    const byPath = new Map(existing.map((row) => [row.path, row]))

    const added = planned.filter((route) => !byPath.has(route.path))
    if (added.length > 0) {
      await tx
        .insert(serverRoutes)
        .values(added.map((route) => ({ projectId, path: route.path, kind: route.kind, purpose: route.purpose })))
        .onConflictDoNothing()
    }

    for (const route of planned) {
      const row = byPath.get(route.path)
      if (!row || row.status === "done") continue
      await tx
        .update(serverRoutes)
        .set({ status: "pending", kind: route.kind, purpose: route.purpose })
        .where(and(eq(serverRoutes.projectId, projectId), eq(serverRoutes.path, route.path)))
    }

    const routeRows = and(eq(serverRoutes.projectId, projectId), inArray(serverRoutes.kind, ["function", "agent"]))
    await tx.delete(serverRoutes).where(paths.length > 0 ? and(routeRows, notInArray(serverRoutes.path, paths)) : routeRows)
  })
  return listServerRoutes(projectId, tx)
}

export async function setServerRouteStatus(
  projectId: string,
  path: string,
  status: ScreenStatus,
  code?: string,
): Promise<ServerRoute> {
  const [row] = await db
    .update(serverRoutes)
    .set({ status, ...(code === undefined ? {} : { code }), ...(status === "generating" ? { selfTest: null, selfTestDetail: null } : {}) })
    .where(and(eq(serverRoutes.projectId, projectId), eq(serverRoutes.path, path)))
    .returning()
  if (!row) throw new Error(`The server route ${path} doesn't exist.`)
  return row
}

/**
 * Marks a built route as being written again, keeping its code and the self-test of that code: a website's edit keeps
 * both until its new code is saved, so a change that doesn't work, or a build that stops, can leave the route as it was.
 */
export async function startServerRouteEdit(projectId: string, path: string): Promise<ServerRoute> {
  const [row] = await db
    .update(serverRoutes)
    .set({ status: "generating" })
    .where(and(eq(serverRoutes.projectId, projectId), eq(serverRoutes.path, path)))
    .returning()
  if (!row) throw new Error(`The server route ${path} doesn't exist.`)
  return row
}

/** How the one try of a built route went, as kept with it. */
export type SelfTestRecord = { status: "passed" | "failed" | "skipped"; detail: string | null }

/** Saves a finished route, and in the same transaction drops its queued change, if it had one, from the plan. */
export async function finishServerRoute(
  projectId: string,
  path: string,
  code: string,
  selfTest: SelfTestRecord | null = null,
  tx?: Transaction,
): Promise<ServerRoute> {
  return inTransaction(tx, async (tx) => {
    await tx
      .update(projects)
      .set({ plan: sql`${projects.plan} #- ${`{pendingChanges,serverRoutes,"${path}"}`}::text[]` })
      .where(eq(projects.id, projectId))
    const [row] = await tx
      .update(serverRoutes)
      .set({ status: "done", code, selfTest: selfTest?.status ?? null, selfTestDetail: selfTest?.detail ?? null })
      .where(and(eq(serverRoutes.projectId, projectId), eq(serverRoutes.path, path)))
      .returning()
    if (!row) throw new Error(`The server route ${path} doesn't exist.`)
    return row
  })
}

export async function saveServerHelper(projectId: string, path: string, purpose: string, code: string, tx?: Transaction): Promise<ServerRoute> {
  const [row] = await (tx ?? db)
    .insert(serverRoutes)
    .values({ projectId, path, kind: "helper", purpose, code, status: "done" })
    .onConflictDoUpdate({
      target: [serverRoutes.projectId, serverRoutes.path],
      set: { purpose, code, status: "done", updatedAt: new Date() },
      // Only a helper is replaced: a function or agent at this path keeps its own row.
      setWhere: eq(serverRoutes.kind, "helper"),
    })
    .returning()
  if (!row) throw new Error(`${path} is a server route, not a helper.`)
  return row
}

/** A build that stopped leaves its waiting routes failed, so they can be tried again. */
export function failWaitingServerRoutes(projectId: string): Promise<ServerRoute[]> {
  return db
    .update(serverRoutes)
    .set({ status: "failed" })
    .where(and(eq(serverRoutes.projectId, projectId), inArray(serverRoutes.status, ["pending", "generating"])))
    .returning()
}

/**
 * Fails built routes again, without their code, so they're priced as not built and the next build writes them anew.
 * A website's quality gate does this to the routes it blames.
 */
export function unbuildServerRoutes(tx: Transaction, projectId: string, paths: string[]): Promise<ServerRoute[]> {
  if (paths.length === 0) return Promise.resolve([])
  return tx
    .update(serverRoutes)
    .set({ status: "failed", code: null, selfTest: null, selfTestDetail: null })
    .where(and(eq(serverRoutes.projectId, projectId), inArray(serverRoutes.path, paths), inArray(serverRoutes.kind, ["function", "agent"])))
    .returning()
}

/** Sets routes waiting again with the code they have, so the build rewrites them from it. A website's queued edits do this. */
export async function requeueServerRoutes(tx: Transaction, projectId: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return
  await tx
    .update(serverRoutes)
    .set({ status: "pending" })
    .where(and(eq(serverRoutes.projectId, projectId), inArray(serverRoutes.path, paths), inArray(serverRoutes.kind, ["function", "agent"])))
}

export async function removeServerRoutes(tx: Transaction, projectId: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return
  await tx.delete(serverRoutes).where(and(eq(serverRoutes.projectId, projectId), inArray(serverRoutes.path, paths)))
}

/** Copies every route and helper as it is. Nothing is charged: a copied route with code counts as built. */
export async function copyServerRoutes(tx: Transaction, fromProjectId: string, toProjectId: string): Promise<void> {
  const rows = await tx.select().from(serverRoutes).where(eq(serverRoutes.projectId, fromProjectId))
  if (rows.length === 0) return
  await tx.insert(serverRoutes).values(
    rows.map((row) => ({
      projectId: toProjectId,
      path: row.path,
      kind: row.kind,
      purpose: row.purpose,
      code: row.code,
      status: row.status,
      selfTest: row.selfTest,
      selfTestDetail: row.selfTestDetail,
    })),
  )
}
