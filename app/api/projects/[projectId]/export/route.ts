import { NextResponse } from "next/server"
import { strToU8, zipSync } from "fflate"

import { loadSiteExport } from "@/lib/generated-site/load-export"
import { ExportUnavailableError, getProjectAccess, loadProjectExport, type LoadedExport } from "@/lib/project-access"
import { errorResponse, serverT, type ErrorKey } from "@/lib/i18n/server"
import { isWebPlatform } from "@/lib/projects"
import { getCurrentUser } from "@/lib/session"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

function error(key: ErrorKey, status: number) {
  return errorResponse(key, status)
}

/** Downloads the project as a ZIP. A website is its Next.js project; a mobile app stays the Expo project. Everyone it is shared with can do this. */
export async function GET(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getCurrentUser().catch(() => null)
  if (!user) return error("signInRequired", 401)

  try {
    const access = await getProjectAccess(projectId, user.id)
    if (!access) return error("projectNotFound", 404)

    const includeServer = { includeServer: access.role === "owner" }
    let loaded: LoadedExport
    if (isWebPlatform(access.project.platform)) {
      if (!webProjectsEnabled()) return error("webNotYet", 409)
      loaded = await loadSiteExport(access.project, includeServer)
    } else {
      loaded = await loadProjectExport(access.project, includeServer)
    }

    const { slug, files } = loaded
    const archive = zipSync(Object.fromEntries(files.map((file) => [`${slug}/${file.path}`, strToU8(file.content)])))
    return new NextResponse(Buffer.from(archive), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${slug}.zip"`,
        "Cache-Control": "no-store",
      },
    })
  } catch (cause) {
    if (cause instanceof ExportUnavailableError) return NextResponse.json({ error: cause.translate(await serverT("errors")) }, { status: 409 })
    console.error("Exporting a project failed", cause)
    return error("exportFailed", 500)
  }
}
