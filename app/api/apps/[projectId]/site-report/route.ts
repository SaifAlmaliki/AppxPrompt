import { type NextRequest } from "next/server"

import { siteOutputSecrets } from "@/lib/agent/web/tool-output"
import { SERVER_KEY_HEADER } from "@/lib/cloudhike/gateway-owner"
import { hasRecentLiveCall, recordServerCall } from "@/lib/server-routes/activity"
import { verifyServerKey } from "@/lib/services/server-key"
import { loadProjectEnvironment } from "@/lib/services/store"
import { siteRuntimeSecrets, siteRuntimeSecretValues } from "@/lib/site-sandbox/secrets"
import {
  readSiteReport,
  scrubReport,
  SITE_REPORT_MAX_BYTES,
  siteReportRouteUrls,
  takeReportSlot,
  withoutThrownMessage,
  type SiteReport,
} from "@/lib/site-server/report"

// A website's server reports a call it answered here, for the owner's Activity tab: every preview call, and a live
// call that failed. It's called server to server with the project's server key and no cookies, so it sends no CORS
// headers and skips the origin check (/api/apps/ is exempt). The body is never logged.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEADERS = { "cache-control": "no-store" }

function answer(status: number, headers: Record<string, string> = {}) {
  return new Response(null, { status, headers: { ...HEADERS, ...headers } })
}

/** The body as text, or null once it's over `SITE_REPORT_MAX_BYTES`. */
async function readCapped(request: NextRequest): Promise<string | null> {
  if (!request.body) return ""
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > SITE_REPORT_MAX_BYTES) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString("utf8")
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

/**
 * The values a report must not carry: the project's credentials and the secrets the site's server holds. In the
 * preview that's everything its VM holds (siteOutputSecrets: the internal and preview secrets too); live, its runtime
 * secrets. Neither hides the hosts and secret names. Null when they can't be loaded.
 */
async function secretsOf(projectId: string, report: SiteReport): Promise<string[] | null> {
  try {
    const [{ env }, held] = await Promise.all([
      loadProjectEnvironment(projectId),
      report.source === "preview" ? siteOutputSecrets(projectId) : siteRuntimeSecrets(projectId, "live").then(siteRuntimeSecretValues),
    ])
    return [...Object.values(env), ...held]
  } catch (error) {
    console.error("Loading a site's secrets for its report failed", error instanceof Error ? error.name : "unknown")
    return null
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  if (!UUID_PATTERN.test(projectId)) return answer(404)

  const serverKey = request.headers.get(SERVER_KEY_HEADER)
  if (!serverKey || !(await verifyServerKey(projectId, serverKey))) return answer(401)

  const routeUrls = await siteReportRouteUrls(projectId)
  if (!routeUrls) return answer(404)

  // Per process only; the dedupe and the live cap below hold across instances.
  if (!takeReportSlot(projectId)) return answer(429, { "retry-after": "60" })

  const text = await readCapped(request)
  const read = text === null ? null : readSiteReport(parse(text), routeUrls)
  if (!read) return answer(400)
  // Only failures are reported live, and the site's code isn't trusted to hold to that.
  if (read.source === "live" && read.status < 500) return answer(204)

  const secrets = await secretsOf(projectId, read)
  // Without the secrets, the message can't be checked, so it isn't kept.
  const report = secrets ? scrubReport(read, secrets) : scrubReport(withoutThrownMessage(read), [])

  if (report.source === "live" && (await hasRecentLiveCall({ projectId, ...report }))) return answer(204)
  await recordServerCall({ projectId, ...report })
  return answer(204)
}

function methodNotAllowed() {
  return answer(405, { allow: "POST" })
}

export const GET = methodNotAllowed
export const HEAD = methodNotAllowed
export const PUT = methodNotAllowed
export const PATCH = methodNotAllowed
export const DELETE = methodNotAllowed
export const OPTIONS = methodNotAllowed
