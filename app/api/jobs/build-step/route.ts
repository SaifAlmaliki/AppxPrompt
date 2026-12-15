import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"

import { db, projects } from "@/db"
import { runBuildStep } from "@/lib/agent/builder"
import { BuildLostError, claimBuildStep, failBuild, finishBuild, queueNextStep } from "@/lib/agent/builds"
import { runSiteBuildStep } from "@/lib/agent/web/build-step"
import { verifyJobSignature } from "@/lib/jobs"
import { isWebPlatform } from "@/lib/projects"
import { isSitePlan } from "@/lib/site-protocol"
import { stopSitePreviewIfStale } from "@/lib/site-server/credentials-changed"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

// Jobs decides when a step has run too long; this only has to outlast its longest timeout on the plan in use.
// Hobby allows at most 300 seconds.
export const maxDuration = 300

/**
 * Runs one step of a build. Called by CloudHike Jobs, not the browser. An error
 * answer makes Jobs retry the step, and any other answer ends the run.
 */
export async function POST(request: Request) {
  const raw = await request.text()
  if (!verifyJobSignature(raw, request.headers.get("x-cloudhike-signature"))) {
    return new NextResponse("Bad signature.", { status: 401 })
  }

  const { buildId, step } = JSON.parse(raw) as { buildId: string; step: number }
  const claimed = await claimBuildStep(buildId, step, request.headers.get("x-cloudhike-run-id"))
  if (!claimed) return NextResponse.json({ skipped: true })
  const { build, log } = claimed

  try {
    const [project] = await db.select().from(projects).where(eq(projects.id, build.projectId))
    const web = isWebPlatform(project.platform)
    // A website this server can't build fails now, as a retry would only refuse it again.
    if (web && (!webProjectsEnabled() || !isSitePlan(project.plan))) {
      await failBuild(buildId)
      return NextResponse.json({ refused: true })
    }
    const more = web ? await runSiteBuildStep(log, project) : await runBuildStep(log, project)
    await log.flush()
    if (more) await queueNextStep(buildId, step)
    else {
      await finishBuild(buildId, log)
      // Credentials that changed while the build used the preview are applied now. Never throws.
      if (web) await stopSitePreviewIfStale(project.id)
    }
    return NextResponse.json({ more })
  } catch (error) {
    if (log.signal.aborted || error instanceof BuildLostError) return NextResponse.json({ superseded: true })
    console.error(`Build ${buildId} step ${step} failed`, error)
    return NextResponse.json({ error: "The build step failed." }, { status: 500 })
  }
}
