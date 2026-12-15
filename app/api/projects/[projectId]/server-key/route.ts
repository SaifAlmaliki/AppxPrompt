import { NextResponse } from "next/server"

import { errorResponse } from "@/lib/i18n/server"
import { getProjectAccess } from "@/lib/project-access"
import { isWebPlatform } from "@/lib/projects"
import { integrationsEnabled } from "@/lib/services/flags"
import { rotateServerKey } from "@/lib/services/server-key"
import { getCurrentUser } from "@/lib/session"
import { afterSiteCredentialsChanged } from "@/lib/site-server/credentials-changed"

/** Gives the app's server functions a new key for reaching its data. Only the owner can. */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getCurrentUser().catch(() => null)
  if (!user) return errorResponse("signInRequired", 401)
  if (!integrationsEnabled()) return errorResponse("projectNotFound", 404)

  const access = await getProjectAccess(projectId, user.id)
  if (access?.role !== "owner") return errorResponse("projectNotFound", 404)

  const body = (await request.json().catch(() => null)) as { action?: unknown } | null
  if (body?.action !== "rotate") return errorResponse("invalidRequest", 400)

  try {
    await rotateServerKey(access.project.id)
  } catch (cause) {
    console.error("Resetting the server key failed", cause)
    return errorResponse("serverKeyResetFailed", 500)
  }
  // A website's preview and live site hold the old key until they get the new one.
  if (isWebPlatform(access.project.platform)) afterSiteCredentialsChanged(access.project.id)
  return NextResponse.json({ ok: true }, { headers: { "cache-control": "no-store" } })
}
