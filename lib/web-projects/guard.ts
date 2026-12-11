import { and, eq } from "drizzle-orm"

import { db, projects, type Project } from "@/db"
import { errorResponse } from "@/lib/i18n/server"
import { isWebPlatform, type ProjectPlatform } from "@/lib/projects"
import { getCurrentUser, type SessionUser } from "@/lib/session"
import { UUID_PATTERN } from "@/lib/uuid"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

/** For routes that only work on mobile apps: an answer refusing a website, or null to go on. */
export async function mobileOnly(project: { platform: ProjectPlatform }): Promise<Response | null> {
  return project.platform === "web" ? errorResponse("webNotYet", 409) : null
}

/**
 * For routes only a website's owner may use: the project and its owner, or the answer refusing the request. 401 when
 * signed out, 500 when the session couldn't be looked up, 409 `webNotYet` while websites are off (as the agent route
 * answers), and 404 for anything but the caller's own website, so a viewer learns no more than a stranger.
 */
export async function requireSiteOwner(projectId: string): Promise<{ project: Project; user: SessionUser } | Response> {
  let user: SessionUser | null
  try {
    user = await getCurrentUser()
  } catch (cause) {
    console.error("Looking up the session failed", cause)
    return errorResponse("sessionLookupFailed", 500)
  }
  if (!user) return errorResponse("signInRequired", 401)
  if (!webProjectsEnabled()) return errorResponse("webNotYet", 409)
  if (!UUID_PATTERN.test(projectId)) return errorResponse("projectNotFound", 404)
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
  if (!project || !isWebPlatform(project.platform)) return errorResponse("projectNotFound", 404)
  return { project, user }
}
