// A website preview's lib/site-hosts.json, from AppxPrompt's settings and the project's saved plan. Server only.

import { eq } from "drizzle-orm"

import { db, projects } from "@/db"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { isSitePlan } from "@/lib/site-protocol"

/** What the VM's lib/site-hosts.json holds now: the browser may reach CloudHike Auth once the site has a backend. */
export async function projectSiteHosts(projectId: string): Promise<string> {
  const [project] = await db.select({ plan: projects.plan }).from(projects).where(eq(projects.id, projectId))
  return siteHostsFile(isSitePlan(project?.plan) ? project.plan.backend : null)
}
