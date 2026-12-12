import { NextResponse } from "next/server"
import { and, eq } from "drizzle-orm"

import { db, projects } from "@/db"
import { activeBuild } from "@/lib/agent/builds"
import { disconnectProject, getBackendStatus, linkProject } from "@/lib/cloudhike/backend"
import { siteBackendChanged } from "@/lib/generated-site/refresh"
import { errorResponse, serverT, type ErrorKey } from "@/lib/i18n/server"
import { isWebPlatform, type ProjectPlatform } from "@/lib/projects"
import { publishSnapshotRunning } from "@/lib/publish/site/snapshot"
import { getCurrentUser } from "@/lib/session"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function error(key: ErrorKey, status: number) {
  return errorResponse(key, status)
}

async function ownedProject(projectId: string) {
  const user = await getCurrentUser().catch(() => null)
  if (!user) return { failure: await error("signInRequired", 401) }
  if (!UUID_PATTERN.test(projectId)) return { failure: await error("projectNotFound", 404) }
  const [project] = await db
    .select({ id: projects.id, platform: projects.platform, status: projects.status })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
  if (!project) return { failure: await error("projectNotFound", 404) }
  return { project, user }
}

/**
 * Why a website's backend can't change right now, or null. A build writes the files a backend change rewrites, and a
 * publish checking or uploading the site ships them (and its server key) as they were when it began.
 */
async function siteRefusal(project: { id: string; platform: ProjectPlatform; status: string }) {
  if (!isWebPlatform(project.platform)) return null
  if (!webProjectsEnabled()) return error("webNotYet", 409)
  if (project.status === "building" || (await activeBuild(project.id))) return error("agentBusy", 409)
  if (await publishSnapshotRunning(project)) return error("sitePublishRunning", 409)
  return null
}

export async function GET(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { failure, project, user } = await ownedProject((await params).projectId)
  if (failure) return failure
  return NextResponse.json(await getBackendStatus(project.id, user.id, await serverT("errors")))
}

/** Connects this app to the CloudHike account the person already connected for another app. */
export async function POST(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { failure, project, user } = await ownedProject((await params).projectId)
  if (failure) return failure
  const refused = await siteRefusal(project)
  if (refused) return refused
  const t = await serverT("errors")
  const status = await getBackendStatus(project.id, user.id, t)
  if (!status.accountConnected) return error("connectCloudHikeFirst", 409)
  await linkProject(project.id)
  return NextResponse.json(await getBackendStatus(project.id, user.id, t))
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { failure, project, user } = await ownedProject((await params).projectId)
  if (failure) return failure
  const refused = await siteRefusal(project)
  if (refused) return refused
  const t = await serverT("errors")
  const status = await getBackendStatus(project.id, user.id, t)
  if (status.state === "provisioning") return error("backendBusy", 409)
  await disconnectProject(project.id, user.id)
  // The website's preview holds the server key the disconnect replaced, and its generated files the old backend.
  // The workspace is sent the files rewritten for that, so its Code tab shows them.
  if (isWebPlatform(project.platform)) {
    const files = await siteBackendChanged(project.id, "disconnected")
    return NextResponse.json({ ...(await getBackendStatus(project.id, user.id, t)), files })
  }
  return NextResponse.json(await getBackendStatus(project.id, user.id, t))
}
