import { NextResponse, after, type NextRequest } from "next/server"

import { isRateLimited } from "@/lib/cloudhike/gateway"
import { SERVER_KEY_HEADER } from "@/lib/cloudhike/gateway-owner"
import { verifyServerKey } from "@/lib/services/server-key"
import { pruneSiteLimits, readLimitRequest, takeSiteLimit } from "@/lib/site-server/rate-limit"

// A published site's server asks here whether a visitor may send a form again. It's called server to server with the
// project's server key and no cookies, so it sends no CORS headers and skips the origin check (/api/apps/ is exempt).
// Nothing here logs the request's subject or body.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_BODY_BYTES = 2 * 1024
const HEADERS = { "cache-control": "no-store" }

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { ...HEADERS, ...headers } })
}

/** The body as text, or null once it's over `MAX_BODY_BYTES`. */
async function readCapped(request: NextRequest): Promise<string | null> {
  if (!request.body) return ""
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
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

export async function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  if (!UUID_PATTERN.test(projectId)) return json({ message: "Not found." }, 404)

  const serverKey = request.headers.get(SERVER_KEY_HEADER)
  if (!serverKey || !(await verifyServerKey(projectId, serverKey))) return json({ message: "This server key isn't valid." }, 401)

  // The site's server shares the gateway's per-key allowance. This 429 is the whole site's, not this visitor's form
  // limit: `busy` is what the kit shows as the form being busy, rather than the visitor having tried too many times.
  if (isRateLimited(projectId, "server")) return json({ busy: true }, 429, { "retry-after": "60" })

  const text = await readCapped(request)
  const limitRequest = text === null ? null : readLimitRequest(parse(text))
  if (!limitRequest) return json({ message: "Send a bucket, subject, limit and windowSeconds." }, 400)

  let decision: { allowed: boolean; retryAfterSeconds: number }
  try {
    decision = await takeSiteLimit(projectId, limitRequest)
  } catch (error) {
    // The error's name only: a failed query's message carries its parameters, the subject among them.
    console.error("Taking a site's form limit failed", error instanceof Error ? error.name : "unknown")
    return json({ message: "The limit isn't available right now." }, 503)
  }

  after(async () => {
    try {
      await pruneSiteLimits(projectId)
    } catch (error) {
      console.error("Pruning a site's form limits failed", error instanceof Error ? error.name : "unknown")
    }
  })

  return json({ allowed: decision.allowed, retryAfterSeconds: decision.retryAfterSeconds })
}
