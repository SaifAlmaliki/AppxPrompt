// What the owner sees of their app's server function calls. Server only. A row holds
// the function's path, method, status, error code, service and duration, plus a checked
// diagnostic (hostnames it called and the scrubbed first line of an error), and nothing
// else: no body, header, query string, address or token ever reaches this file's table.

import { desc, eq, isNull, notInArray, and, sql } from "drizzle-orm"

import { db, serverRouteCalls } from "@/db"
import { sanitizeDiagnostic } from "@/lib/sandbox/diagnostic"
import { APP_CALL_ERROR_CODES, SERVER_CALL_ERROR_CODES, type ServerCallEntry } from "@/lib/server-routes/activity-protocol"

export const MAX_STORED_CALLS = 200
/** A live site's visitors can make calls fail, so its rows never take more than half the list. */
export const MAX_LIVE_CALLS = 100
const MAX_PATH_LENGTH = 300
const MAX_METHOD_LENGTH = 10
const MAX_SERVICE_LENGTH = 64

export type ServerCallSource = "preview" | "live"

export type ServerCallInput = {
  projectId: string
  path: string
  method: string
  status: number
  errorCode: string | null
  service: string | null
  durationMs: number
  diagnostic?: unknown
  /** A website's call, from its preview or its live site. Left out for an app's call. */
  source?: ServerCallSource
}

/** Stored only when it says something the other columns don't: an outgoing call or an error. */
function toDetail(diagnostic: unknown) {
  const detail = sanitizeDiagnostic(diagnostic)
  return detail && (detail.fetches.length > 0 || detail.thrown) ? detail : null
}

/** The row to store: the query string is cut off and every field is held to a safe shape. */
export function toCallRow(call: ServerCallInput) {
  const source = call.source === "preview" || call.source === "live" ? call.source : null
  const codes: readonly string[] = source ? SERVER_CALL_ERROR_CODES : APP_CALL_ERROR_CODES
  const code = codes.includes(call.errorCode ?? "") ? call.errorCode : null
  const service = call.service && /^[a-z0-9][a-z0-9_-]*$/i.test(call.service) ? call.service.slice(0, MAX_SERVICE_LENGTH) : null
  return {
    projectId: call.projectId,
    path: call.path.split(/[?#]/)[0].slice(0, MAX_PATH_LENGTH),
    method: call.method.toUpperCase().slice(0, MAX_METHOD_LENGTH),
    status: Math.trunc(call.status),
    errorCode: code as ServerCallEntry["errorCode"],
    service,
    durationMs: Math.max(0, Math.trunc(call.durationMs)),
    detail: toDetail(call.diagnostic),
    ...(source ? { source } : {}),
  }
}

/**
 * Whether a live row with the same path, status, error code and thrown name was stored in the last minute, so a
 * visitor repeating one failure fills the list only once. False when it can't tell.
 */
export async function hasRecentLiveCall(call: ServerCallInput): Promise<boolean> {
  try {
    const row = toCallRow(call)
    const name = row.detail?.thrown?.name ?? null
    const thrownName = sql`${serverRouteCalls.detail}->'thrown'->>'name'`
    const [found] = await db
      .select({ id: serverRouteCalls.id })
      .from(serverRouteCalls)
      .where(
        and(
          eq(serverRouteCalls.projectId, row.projectId),
          eq(serverRouteCalls.source, "live"),
          eq(serverRouteCalls.path, row.path),
          eq(serverRouteCalls.status, row.status),
          row.errorCode === null ? isNull(serverRouteCalls.errorCode) : eq(serverRouteCalls.errorCode, row.errorCode),
          name === null ? sql`${thrownName} is null` : sql`${thrownName} = ${name}`,
          sql`${serverRouteCalls.createdAt} > now() - interval '60 seconds'`,
        ),
      )
      .limit(1)
    return Boolean(found)
  } catch (error) {
    console.error("Looking for a repeated live call failed", error instanceof Error ? error.name : "unknown")
    return false
  }
}

/** Never throws: a failure to record must not break the call it describes. */
export async function recordServerCall(call: ServerCallInput): Promise<void> {
  try {
    const row = toCallRow(call)
    await db.insert(serverRouteCalls).values(row)
    if (row.source === "live") {
      const live = and(eq(serverRouteCalls.projectId, row.projectId), eq(serverRouteCalls.source, "live"))
      const newestLive = db
        .select({ id: serverRouteCalls.id })
        .from(serverRouteCalls)
        .where(live)
        .orderBy(desc(serverRouteCalls.id))
        .limit(MAX_LIVE_CALLS)
      await db.delete(serverRouteCalls).where(and(live, notInArray(serverRouteCalls.id, newestLive)))
    }
    const newest = db
      .select({ id: serverRouteCalls.id })
      .from(serverRouteCalls)
      .where(eq(serverRouteCalls.projectId, row.projectId))
      .orderBy(desc(serverRouteCalls.id))
      .limit(MAX_STORED_CALLS)
    await db.delete(serverRouteCalls).where(and(eq(serverRouteCalls.projectId, row.projectId), notInArray(serverRouteCalls.id, newest)))
  } catch (error) {
    console.error("Recording a server call failed", error instanceof Error ? error.name : "unknown")
  }
}

/** The project's calls, newest first. */
export async function listServerCalls(projectId: string, limit = 100): Promise<ServerCallEntry[]> {
  const rows = await db
    .select()
    .from(serverRouteCalls)
    .where(eq(serverRouteCalls.projectId, projectId))
    .orderBy(desc(serverRouteCalls.id))
    .limit(Math.min(Math.max(1, Math.trunc(limit)), MAX_STORED_CALLS))
  return rows.map((row) => ({
    id: row.id,
    path: row.path,
    method: row.method,
    status: row.status,
    errorCode: row.errorCode,
    service: row.service,
    durationMs: row.durationMs,
    detail: toDetail(row.detail),
    createdAt: row.createdAt.toISOString(),
    ...(row.source === "live" ? { source: "live" as const } : {}),
  }))
}
