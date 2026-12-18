import { NextResponse } from "next/server"
import { z } from "zod"

import { verifyJobSignature } from "@/lib/jobs"
import { productionSitePublisher } from "@/lib/publish/site/publish"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

// SITE_PUBLISH_MAX_DURATION_S, as a literal so Next can read it (a test keeps the two equal). Hobby allows at most
// 300 seconds, and a stage's claim (STAGE_LEASE_MS) outlasts it.
export const maxDuration = 300

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const deliverySchema = z.strictObject({
  projectId: z.string().regex(UUID),
  attemptId: z.string().regex(UUID),
  /** A delayed look queued when the stage was claimed. It calls refresh, and does not run the stage. */
  look: z.literal(true).optional(),
})

/**
 * Runs the next stage of a website's publish, or, when the body says `look`, only looks. Called by CloudHike Jobs,
 * not the browser. Each stage is claimed before it runs, so a duplicate delivery does nothing. A look calls refresh:
 * a healthy stage has moved on or still holds a fresh claim, and a claim older than the lease is queued again. An
 * error answer makes Jobs retry; a 400 or any 2xx ends the run.
 */
export async function POST(request: Request) {
  const raw = await request.text()
  if (!verifyJobSignature(raw, request.headers.get("x-cloudhike-signature"))) {
    return new NextResponse("Bad signature.", { status: 401 })
  }

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: "Bad body." }, { status: 400 })
  }
  const parsed = deliverySchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: "Bad body." }, { status: 400 })
  // The publish waits: a later look queues its stage again once websites are back on.
  if (!webProjectsEnabled()) return NextResponse.json({ refused: true })

  const { projectId, attemptId, look } = parsed.data
  try {
    if (look) await productionSitePublisher().refresh(projectId)
    else await productionSitePublisher().advance(projectId, attemptId)
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error(`A publish stage of project ${projectId} failed (${error instanceof Error ? error.name : typeof error}).`)
    return NextResponse.json({ error: "The publish stage failed." }, { status: 500 })
  }
}
