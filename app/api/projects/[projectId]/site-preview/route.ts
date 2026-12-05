import { NextResponse } from "next/server"

import { errorResponse } from "@/lib/i18n/server"
import { getProjectAccess } from "@/lib/project-access"
import { isWebPlatform } from "@/lib/projects"
import { sandboxAllowedFor } from "@/lib/sandbox/allowed"
import { getSiteRunner } from "@/lib/site-sandbox/runner"
import { getCurrentUser } from "@/lib/session"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

// The runner starts a VM after the answer is sent, and that only runs within this limit. Hobby allows at most 300 seconds.
export const maxDuration = 300

/** Whether the body is `{ "retry": true }`. An empty or unreadable body is a plain open. */
async function asksToRetry(request: Request) {
  const body: unknown = await request.json().catch(() => null)
  return typeof body === "object" && body !== null && !Array.isArray(body) && (body as { retry?: unknown }).retry === true
}

/**
 * Starts or keeps alive the owner's website preview. The workspace calls it to start, to poll, and as its keep-alive
 * ping, and with `{ "retry": true }` when the owner asks to try again after failed starts.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getCurrentUser().catch(() => null)
  if (!user) return errorResponse("signInRequired", 401)
  if (!webProjectsEnabled() || !sandboxAllowedFor(user.id)) return errorResponse("projectNotFound", 404)

  const access = await getProjectAccess(projectId, user.id)
  if (access?.role !== "owner" || !isWebPlatform(access.project.platform)) return errorResponse("projectNotFound", 404)

  const retry = await asksToRetry(request)
  const status = await getSiteRunner().open({ projectId, userId: user.id, plan: user.plan, ...(retry ? { retry } : {}) })
  return NextResponse.json(status, { headers: { "cache-control": "no-store" } })
}
