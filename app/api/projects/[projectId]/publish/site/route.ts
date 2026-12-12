import { NextResponse } from "next/server"

import { errorResponse, serverT } from "@/lib/i18n/server"
import { PublishBlockedError } from "@/lib/publish/builds"
import { sitePublishOpen, sitesConfig } from "@/lib/publish/site/config"
import { refreshSitePublish, startSitePublish, toSiteSummary } from "@/lib/publish/site/publish"
import type { SitePublishState } from "@/lib/site-publish-protocol"
import { requireSiteOwner } from "@/lib/web-projects/guard"

type Context = { params: Promise<{ projectId: string }> }

const NO_STORE = { "cache-control": "no-store" }

/** Where the owner's website stands, after looking after a running publish. `site` is null before the first. */
export async function GET(_request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const { project, user } = owner

  const config = sitesConfig()
  if (!config) return NextResponse.json({ available: false, site: null } satisfies SitePublishState, { headers: NO_STORE })
  try {
    const t = await serverT("errors")
    const state: SitePublishState = { available: sitePublishOpen(), site: toSiteSummary(await refreshSitePublish(project.id), user.plan, config, t) }
    return NextResponse.json(state, { headers: NO_STORE })
  } catch (cause) {
    console.error("Checking on the website's publish failed", cause)
    return errorResponse("siteCheckFailed", 500)
  }
}

/** Starts publishing the owner's website, on any plan. The publish itself runs through Jobs. */
export async function POST(_request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const { project, user } = owner

  const t = await serverT("errors")
  try {
    const row = await startSitePublish(project, user)
    return NextResponse.json({ site: toSiteSummary(row, user.plan, sitesConfig(), t) }, { headers: NO_STORE })
  } catch (cause) {
    if (cause instanceof PublishBlockedError) return NextResponse.json({ error: cause.translate(t), code: cause.code }, { status: cause.status })
    console.error("Starting the website's publish failed", cause)
    return errorResponse("sitePublishStartFailed", 500)
  }
}
