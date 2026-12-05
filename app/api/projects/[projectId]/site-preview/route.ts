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

/** Starts or keeps alive the owner's website preview. The workspace calls it to start, to poll, and as its keep-alive ping. */
export async function POST(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getCurrentUser().catch(() => null)
  if (!user) return errorResponse("signInRequired", 401)
  if (!webProjectsEnabled() || !sandboxAllowedFor(user.id)) return errorResponse("projectNotFound", 404)

  const access = await getProjectAccess(projectId, user.id)
  if (access?.role !== "owner" || !isWebPlatform(access.project.platform)) return errorResponse("projectNotFound", 404)

  const status = await getSiteRunner().open({ projectId, userId: user.id, plan: user.plan })
  return NextResponse.json(status, { headers: { "cache-control": "no-store" } })
}
