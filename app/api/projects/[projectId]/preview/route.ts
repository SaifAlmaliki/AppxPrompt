import { NextResponse } from "next/server"
import { asc, eq } from "drizzle-orm"

import { db, projects, screens } from "@/db"
import { toProjectScreen } from "@/lib/agent-protocol"
import { previewProject } from "@/lib/generated-app/project-files"
import { errorResponse } from "@/lib/i18n/server"
import { UUID_PATTERN, getProjectAccess } from "@/lib/project-access"
import { mobilePlanOf } from "@/lib/projects"
import { getCurrentUser } from "@/lib/session"
import { activeTheme } from "@/lib/themes"
import { mobileOnly } from "@/lib/web-projects/guard"

/**
 * The app as a card or a visitor's preview runs it. Always on the local provider,
 * so a home page full of previews, or a stranger trying a public app, stays on
 * sample data in their own browser and never reaches the owner's real backend.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const notFound = () => errorResponse("projectNotFound", 404)
  if (!UUID_PATTERN.test(projectId)) return notFound()

  const [project] = await db
    .select({ id: projects.id, title: projects.title, platform: projects.platform, plan: projects.plan, isPublic: projects.isPublic })
    .from(projects)
    .where(eq(projects.id, projectId))
  if (!project) return notFound()

  if (!project.isPublic) {
    const user = await getCurrentUser().catch(() => null)
    if (!user || !(await getProjectAccess(project.id, user.id))) return notFound()
  }
  const refused = await mobileOnly(project)
  if (refused) return refused

  const rows = await db.select().from(screens).where(eq(screens.projectId, project.id)).orderBy(asc(screens.position))
  const appPlan = mobilePlanOf(project)
  const plan = appPlan && { ...appPlan, backend: null }

  return NextResponse.json(
    {
      project: previewProject(plan, rows.map(toProjectScreen), { kind: "sandbox", projectId: project.id, token: null }),
      theme: activeTheme(plan?.themePackage),
    },
    { headers: { "Cache-Control": "no-store" } }
  )
}
