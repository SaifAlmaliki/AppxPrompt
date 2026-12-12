import { randomBytes } from "node:crypto"
import { NextResponse, type NextRequest } from "next/server"
import { and, eq } from "drizzle-orm"

import { db, projects } from "@/db"
import { CLOUDHIKE_STATE_COOKIE, CLOUDHIKE_STATE_MAX_AGE } from "@/lib/cloudhike/connect-state"
import { cloudhikeCallbackUrl, cloudhikeConnectUrl, isCloudHikeAvailable } from "@/lib/cloudhike/client"
import { hostCookieName, hostCookieOptions, secureCookies } from "@/lib/cookies"
import { errorResponse, serverT } from "@/lib/i18n/server"
import { isWebPlatform } from "@/lib/projects"
import { getCurrentUser } from "@/lib/session"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Sends the browser to CloudHike to allow access. It comes back at the callback route. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getCurrentUser().catch(() => null)
  if (!user) return NextResponse.redirect(new URL("/", request.url))
  if (!UUID_PATTERN.test(projectId)) return new NextResponse((await serverT("errors"))("projectNotFound"), { status: 404 })

  const [project] = await db
    .select({ id: projects.id, platform: projects.platform })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
  if (!project) return new NextResponse((await serverT("errors"))("projectNotFound"), { status: 404 })
  if (isWebPlatform(project.platform) && !webProjectsEnabled()) return errorResponse("webNotYet", 409)
  if (!isCloudHikeAvailable()) return NextResponse.redirect(new URL(`/workspace/${project.id}?backend=error`, request.url))

  // Ties the callback to this browser and project, so nobody can plant their own CloudHike account here.
  const state = randomBytes(32).toString("hex")
  const response = NextResponse.redirect(cloudhikeConnectUrl(cloudhikeCallbackUrl(request.nextUrl.origin), state))
  response.cookies.set(
    hostCookieName(CLOUDHIKE_STATE_COOKIE, secureCookies()),
    `${state}.${project.id}`,
    hostCookieOptions(CLOUDHIKE_STATE_MAX_AGE),
  )
  return response
}
