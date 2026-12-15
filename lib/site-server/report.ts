// What a website's server reports about a call it answered, for the owner's Activity tab. The site's kit
// (site-template/lib/appx-server/runtime.ts) posts it to /api/apps/[projectId]/site-report with the server key. It
// is read as untrusted input: only the known fields of the known shape are kept, its path must be one of the site's
// functions, and what it threw is scrubbed again here. A live report never keeps the thrown message. Server only.

import { eq } from "drizzle-orm"

import { db, projects } from "@/db"
import { MAX_THROWN_MESSAGE_LENGTH, MAX_THROWN_NAME_LENGTH, sanitizeDiagnostic, type CallDiagnostic } from "@/lib/sandbox/diagnostic"
import { SERVER_CALL_ERROR_CODES } from "@/lib/server-routes/activity-protocol"
import { listServerRoutes } from "@/lib/server-routes/store"
import { redactKeys } from "@/lib/services/key-patterns"
import { SITE_API_ROUTE_FILE, siteApiRouteUrl } from "@/lib/site-server/paths"
import { createScrubber } from "@/site-template/lib/appx-server/scrub"

export const SITE_REPORT_MAX_BYTES = 16_384
export const SITE_REPORTS_PER_MINUTE = 60

export type SiteReport = {
  path: string
  method: string
  status: number
  errorCode: string | null
  service: string | null
  durationMs: number
  diagnostic: CallDiagnostic | null
  source: "preview" | "live"
}

const METHOD = /^[A-Z]{1,10}$/i
const SERVICE = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const MAX_DURATION_MS = 2_147_483_647

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** The report, holding only its known fields, or null when its shape is off or its path isn't one of `routeUrls`. */
export function readSiteReport(body: unknown, routeUrls: string[]): SiteReport | null {
  if (!isRecord(body)) return null
  const { path, method, status, errorCode, service, durationMs, diagnostic, source } = body
  if (typeof path !== "string" || !routeUrls.includes(path)) return null
  if (typeof method !== "string" || !METHOD.test(method)) return null
  if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) return null
  if (errorCode !== null && typeof errorCode !== "string") return null
  if (service !== null && typeof service !== "string") return null
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return null
  if (source !== "preview" && source !== "live") return null
  return {
    path,
    method: method.toUpperCase(),
    status,
    errorCode: errorCode !== null && (SERVER_CALL_ERROR_CODES as readonly string[]).includes(errorCode) ? errorCode : null,
    service: service !== null && SERVICE.test(service) ? service : null,
    durationMs: Math.min(Math.trunc(durationMs), MAX_DURATION_MS),
    diagnostic: sanitizeDiagnostic(diagnostic),
    source,
  }
}

/** The report with no thrown message: a live one's, or one whose secrets couldn't be loaded to scrub it. */
export function withoutThrownMessage(report: SiteReport): SiteReport {
  const thrown = report.diagnostic?.thrown
  if (!report.diagnostic || !thrown) return report
  return { ...report, diagnostic: { ...report.diagnostic, thrown: { name: thrown.name, message: "" } } }
}

/**
 * The report with every form of `secrets`, and anything shaped like a key, hidden from what it threw, and any host
 * carrying one shown as "redacted". A live report keeps the thrown name but never the message.
 */
export function scrubReport(report: SiteReport, secrets: string[]): SiteReport {
  const base = report.source === "live" ? withoutThrownMessage(report) : report
  const diagnostic = base.diagnostic
  if (!diagnostic) return base
  const scrubber = createScrubber(secrets)
  const clean = (text: string, max: number) => redactKeys(scrubber.scrubText(text)).text.slice(0, max)
  const thrown = diagnostic.thrown
  return {
    ...base,
    diagnostic: {
      ms: diagnostic.ms,
      fetches: diagnostic.fetches.map((fetch) => ({ ...fetch, host: scrubber.safeHost(fetch.host, []) })),
      ...(thrown
        ? { thrown: { name: clean(thrown.name, MAX_THROWN_NAME_LENGTH), message: clean(thrown.message, MAX_THROWN_MESSAGE_LENGTH) } }
        : {}),
    },
  }
}

const REPORT_WINDOW_MS = 60_000
const MAX_TRACKED_PROJECTS = 10_000
const slots = new Map<string, number[]>()

/** Whether the project may report once more: at most 60 in any rolling minute, counted in this process. */
export function takeReportSlot(projectId: string, now: number = Date.now()): boolean {
  const recent = (slots.get(projectId) ?? []).filter((at) => at > now - REPORT_WINDOW_MS)
  if (recent.length >= SITE_REPORTS_PER_MINUTE) {
    slots.set(projectId, recent)
    return false
  }
  if (!slots.has(projectId) && slots.size >= MAX_TRACKED_PROJECTS) slots.clear()
  recent.push(now)
  slots.set(projectId, recent)
  return true
}

/** The URLs of a website's server functions, or null when the project isn't a website. */
export async function siteReportRouteUrls(projectId: string): Promise<string[] | null> {
  const [project] = await db.select({ platform: projects.platform }).from(projects).where(eq(projects.id, projectId))
  if (project?.platform !== "web") return null
  const routes = await listServerRoutes(projectId)
  return routes.filter((route) => route.kind === "function" && SITE_API_ROUTE_FILE.test(route.path)).map((route) => siteApiRouteUrl(route.path))
}
