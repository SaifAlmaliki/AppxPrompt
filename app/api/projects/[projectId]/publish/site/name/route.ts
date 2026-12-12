import { NextResponse } from "next/server"
import { z } from "zod"

import { errorResponse, serverT } from "@/lib/i18n/server"
import { PublishBlockedError } from "@/lib/publish/builds"
import { sitesConfig } from "@/lib/publish/site/config"
import { renameSite, toSiteSummary } from "@/lib/publish/site/publish"
import { requireSiteOwner } from "@/lib/web-projects/guard"

type Context = { params: Promise<{ projectId: string }> }

const nameSchema = z.strictObject({ name: z.string() })

/**
 * Gives the owner's website a new address. The name goes to renameSite as typed, which normalizes and checks it. A
 * live site republishes, and moves to it once that's live.
 */
export async function PUT(request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const { project, user } = owner

  const parsed = nameSchema.safeParse(await request.json().catch(() => undefined))
  if (!parsed.success) return errorResponse("invalidRequest", 400)

  const t = await serverT("errors")
  try {
    const row = await renameSite(project, user, parsed.data.name)
    return NextResponse.json({ site: toSiteSummary(row, user.plan, sitesConfig(), t) }, { headers: { "cache-control": "no-store" } })
  } catch (cause) {
    if (cause instanceof PublishBlockedError) return NextResponse.json({ error: cause.translate(t), code: cause.code }, { status: cause.status })
    console.error("Changing the website's address failed", cause)
    return errorResponse("saveEditFailed", 500)
  }
}
