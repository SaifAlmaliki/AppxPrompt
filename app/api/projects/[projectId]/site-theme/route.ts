import { NextResponse } from "next/server"
import { z } from "zod"

import { activeBuild } from "@/lib/agent/builds"
import { getRun } from "@/lib/agent/runs"
import { saveSiteTheme } from "@/lib/generated-site/theme"
import { errorResponse, type ErrorKey } from "@/lib/i18n/server"
import { publishSnapshotRunning } from "@/lib/publish/site/snapshot"
import { requireSiteOwner } from "@/lib/web-projects/guard"

// Rewriting the theme's files and syncing them into the preview's VM.
export const maxDuration = 60

type Context = { params: Promise<{ projectId: string }> }

const themeSchema = z.object({ themeId: z.string().min(1).max(100) })

/** The key goes along as `reason`, so the workspace can say what's happening in its own words. */
function error(key: ErrorKey, status: number) {
  return errorResponse(key, status, { reason: key })
}

/**
 * Switches the owner's website to another theme of its design direction, free: the plan, and the generated files
 * that hold the theme, written into the preview. Refused while the agent works on the site or builds it, as a hand
 * edit is, since the agent writes those files too. `synced: false` means the preview gets them when it next starts.
 */
export async function PUT(request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const { project } = owner

  const parsed = themeSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return error("invalidRequest", 400)
  if (project.status === "building" || getRun(project.id) || (await activeBuild(project.id))) return error("siteThemeBuilding", 409)
  // A publish checking or uploading the site ships the files as they were when it began.
  if (await publishSnapshotRunning(project)) return error("sitePublishRunning", 409)

  const saved = await saveSiteTheme(project.id, parsed.data.themeId)
  if (!saved) return error("themeNotFound", 404)
  return NextResponse.json({ ok: true, plan: saved.plan, files: saved.files, synced: saved.synced }, { headers: { "cache-control": "no-store" } })
}
