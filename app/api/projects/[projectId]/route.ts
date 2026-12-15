import { NextResponse } from "next/server"
import { and, eq, isNotNull, sql } from "drizzle-orm"

import { db, projectAssets, projects, screens } from "@/db"
import { activeBuild } from "@/lib/agent/builds"
import { getRun } from "@/lib/agent/runs"
import { getProjectAccess } from "@/lib/project-access"
import { errorResponse, type ErrorKey, type ErrorValues } from "@/lib/i18n/server"
import { isWebPlatform, MAX_PROJECT_NAME_LENGTH } from "@/lib/projects"
import { getCurrentUser } from "@/lib/session"
import { deleteObjects } from "@/lib/storage"

type Context = { params: Promise<{ projectId: string }> }

function error(key: ErrorKey, status: number, values?: ErrorValues) {
  return errorResponse(key, status, {}, values)
}

/** Only the owner renames, publishes, or deletes a project. */
async function ownedProject({ params }: Context) {
  const { projectId } = await params
  const user = await getCurrentUser().catch(() => null)
  if (!user) return { failure: await error("signInRequired", 401) }
  const access = await getProjectAccess(projectId, user.id)
  if (access?.role !== "owner") return { failure: await error("projectNotFound", 404) }
  return { project: access.project, user }
}

async function isAgentWorking(project: { id: string; status: string }) {
  return project.status === "building" || Boolean(getRun(project.id)) || Boolean(await activeBuild(project.id))
}

/** Renames the project, or changes whether it's public. */
export async function PATCH(request: Request, context: Context) {
  const owned = await ownedProject(context)
  if (owned.failure) return owned.failure
  const { project } = owned

  const body = (await request.json().catch(() => null)) as { name?: unknown; isPublic?: unknown } | null
  if (typeof body?.isPublic === "boolean") {
    if (body.isPublic) {
      const [built] = await db
        .select({ id: screens.id })
        .from(screens)
        .where(and(eq(screens.projectId, project.id), isNotNull(screens.code)))
        .limit(1)
      if (!built) return error("buildBeforePublic", 409)
    }
    // Who can see it isn't an edit, so the card's "Edited" time and place in the list stay put.
    await db
      .update(projects)
      .set({ isPublic: body.isPublic, updatedAt: project.updatedAt })
      .where(eq(projects.id, project.id))
    return NextResponse.json({ isPublic: body.isPublic })
  }

  if (typeof body?.name !== "string") return error("invalidRequest", 400)
  const name = body.name.trim().replace(/\s+/g, " ")
  if (!name) return error("nameRequired", 400)
  if (name.length > MAX_PROJECT_NAME_LENGTH) return error("nameTooLong", 400, { max: MAX_PROJECT_NAME_LENGTH })
  // A build saves the whole plan when it finishes, which would undo the new name.
  if (await isAgentWorking(project)) return error("agentBusyRename", 409)

  if (isWebPlatform(project.platform)) {
    // The site's own name is site content in its plan, so only the project's name changes, and plans stop renaming it.
    await db
      .update(projects)
      .set({ title: name, titleByOwner: true })
      .where(and(eq(projects.id, project.id), eq(projects.platform, "web")))
    return NextResponse.json({ name })
  }

  await db
    .update(projects)
    .set({
      title: name,
      // The plan's name is the one apps are exported under.
      ...(project.plan ? { plan: sql`jsonb_set(${projects.plan}, '{appName}', to_jsonb(${name}::text))` } : {}),
    })
    .where(eq(projects.id, project.id))
  return NextResponse.json({ name })
}

/**
 * Deletes the project and its uploaded files. A website's hosted site goes offline first. What a project published
 * elsewhere (an app's web export, GitHub, CloudHike) stays there.
 */
export async function DELETE(_request: Request, context: Context) {
  const owned = await ownedProject(context)
  if (owned.failure) return owned.failure
  const { project, user } = owned

  if (await isAgentWorking(project)) return error("agentBusyDelete", 409)

  if (isWebPlatform(project.platform)) {
    // Loaded here, so deleting a mobile project never loads the publisher.
    const { deleteSiteHosting, mayCreateSiteProject, refreshSitePublish } = await import("@/lib/publish/site/publish")
    // A publish that may still make the site's Vercel project would make it again after the teardown deleted it.
    // Refreshed first, so a publish that died doesn't block the delete.
    const site = await refreshSitePublish(project.id)
    if (site && mayCreateSiteProject(site)) return error("sitePublishRunning", 409)
    try {
      await deleteSiteHosting(project.id, user.id)
    } catch (cause) {
      // The project stays, so AppxPrompt never loses track of a site it still hosts. The error's name only, since its
      // message may quote a value.
      console.error(`Taking the website of project ${project.id} offline failed (${cause instanceof Error ? cause.name : typeof cause}).`)
      return error("siteDeleteFailed", 502)
    }
  }

  const assets = await db
    .select({ storageKey: projectAssets.storageKey })
    .from(projectAssets)
    .where(eq(projectAssets.projectId, project.id))
  await db.delete(projects).where(eq(projects.id, project.id))
  await deleteObjects(assets.map((asset) => asset.storageKey)).catch((cause) => {
    console.error("Deleting a project's files failed", cause)
  })
  return NextResponse.json({ ok: true })
}
