import { NextResponse } from "next/server"

import { errorResponse } from "@/lib/i18n/server"
import { dbSitePublishStore } from "@/lib/publish/site/store"
import { sandboxAllowedFor } from "@/lib/sandbox/allowed"
import type { SitePlan } from "@/lib/site-protocol"
import { adminPathFor, siteAdminUrl, siteLiveAdminUrl } from "@/lib/site-sandbox/admin-link"
import { dbSiteSandboxStore } from "@/lib/site-sandbox/state"
import { requireSiteOwner } from "@/lib/web-projects/guard"

type Target = "preview" | "live"

/**
 * The body's `target`, "preview" when it names none. A body that isn't sent as JSON, or is empty, unreadable or not a
 * JSON object, is a plain open of the preview. A target that is neither is null.
 */
async function targetOf(request: Request): Promise<Target | null> {
  const json = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json"
  const body: unknown = json ? await request.json().catch(() => null) : null
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "preview"
  const target = (body as { target?: unknown }).target
  if (target === undefined) return "preview"
  return target === "preview" || target === "live" ? target : null
}

/**
 * A link that signs the owner in to their website's admin, for the workspace's Open admin: in the preview, which has
 * to be running already (it never starts a VM), or on the published site. The answer holds tokens, so it is never
 * cached.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const { project, user } = owner
  if (!sandboxAllowedFor(user.id)) return errorResponse("projectNotFound", 404)

  const target = await targetOf(request)
  if (!target) return errorResponse("invalidRequest", 400)
  const now = Date.now()
  const adminPath = adminPathFor((project.plan ?? {}) as Pick<SitePlan, "pages">)
  // Each 409 names its reason, as the site's other routes do, so the workspace can say which.
  if (target === "live") {
    // A publish running over a live site leaves the last one online, so only a site never live, or taken down, has none.
    const site = await dbSitePublishStore.get(project.id)
    if (!site?.liveUrl || site.status === "suspended") return errorResponse("siteNotPublished", 409, { reason: "siteNotPublished" })
    const url = siteLiveAdminUrl({ projectId: project.id, userId: user.id, adminPath, liveUrl: site.liveUrl, now })
    return NextResponse.json({ url }, { headers: { "cache-control": "no-store" } })
  }

  const sandbox = await dbSiteSandboxStore.get(project.id)
  if (!sandbox?.domain || !sandbox.deadlineAt || sandbox.deadlineAt.getTime() <= now) {
    return errorResponse("sitePreviewNotRunning", 409, { reason: "sitePreviewNotRunning" })
  }

  const url = siteAdminUrl({ projectId: project.id, userId: user.id, adminPath, previewDomain: sandbox.domain, now })
  return NextResponse.json({ url }, { headers: { "cache-control": "no-store" } })
}
