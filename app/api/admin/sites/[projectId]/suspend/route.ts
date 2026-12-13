import { eq } from "drizzle-orm"
import { NextResponse } from "next/server"
import { z } from "zod"

import { db, projects } from "@/db"
import { errorResponse } from "@/lib/i18n/server"
import { isWebPlatform } from "@/lib/projects"
import { isSiteAdmin } from "@/lib/publish/site/admins"
import { productionSiteDeps } from "@/lib/publish/site/publish"
import { suspendSite, unsuspendSite } from "@/lib/publish/site/suspend"
import { getCurrentUser, type SessionUser } from "@/lib/session"
import { UUID_PATTERN } from "@/lib/uuid"

type Context = { params: Promise<{ projectId: string }> }

const REASON_MAX = 500

const suspendSchema = z.strictObject({
  suspended: z.boolean(),
  reason: z.string().trim().max(REASON_MAX).optional(),
})

/** An error's name and status, never its message, which may quote a value. */
function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error
  const status = error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : null
  return status === null ? name : `${name} ${status}`
}

/**
 * Suspends a project's website, or restores it: AppxPrompt's admins only (SITE_ADMIN_USERS). Anyone else gets 404,
 * so the route isn't revealed, and so does a project that isn't a website. Works for a website never published:
 * suspending makes its row, which blocks publishing. The reason is kept on the row and never logged.
 */
export async function POST(request: Request, { params }: Context) {
  const { projectId } = await params
  let user: SessionUser | null
  try {
    user = await getCurrentUser()
  } catch (cause) {
    console.error(`Looking up the session failed (${describeError(cause)}).`)
    return errorResponse("sessionLookupFailed", 500)
  }
  if (!user) return errorResponse("signInRequired", 401)
  if (!isSiteAdmin(user.id) || !UUID_PATTERN.test(projectId)) return errorResponse("projectNotFound", 404)

  const parsed = suspendSchema.safeParse(await request.json().catch(() => undefined))
  if (!parsed.success) return errorResponse("invalidRequest", 400)

  const [project] = await db.select({ id: projects.id, platform: projects.platform }).from(projects).where(eq(projects.id, projectId))
  // Only a website has a site to suspend: any other project answers as a missing one does.
  if (!project || !isWebPlatform(project.platform)) return errorResponse("projectNotFound", 404)

  const deps = productionSiteDeps()
  try {
    const row = parsed.data.suspended
      ? await suspendSite(deps, projectId, { by: user.id, reason: parsed.data.reason || null })
      : await unsuspendSite(deps, projectId)
    return NextResponse.json({ site: { status: row?.status ?? "idle" } }, { headers: { "cache-control": "no-store" } })
  } catch (cause) {
    console.error(`${parsed.data.suspended ? "Suspending" : "Restoring"} the website of project ${projectId} failed (${describeError(cause)}).`)
    return errorResponse("siteCheckFailed", 502)
  }
}
