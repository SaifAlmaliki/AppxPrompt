// Rewrites a website's generated files after something outside its plan's own changes, such as its backend,
// changed them. Server only.

import { eq } from "drizzle-orm"

import { db, projects } from "@/db"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { putSiteFiles, readSiteFiles } from "@/lib/generated-site/store"
import { isWebPlatform } from "@/lib/projects"
import { getSiteRunner } from "@/lib/site-sandbox/runner"
import { isSitePlan, type SitePlan } from "@/lib/site-protocol"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

const SITE_HOSTS_PATH = "lib/site-hosts.json"

const errorName = (cause: unknown) => (cause instanceof Error ? cause.name : "Error")

/**
 * The generated files whose stored content isn't what `plan` gives. None before the build has written the shell,
 * which writes them first. Comparing against what's stored, rather than against an earlier plan, means a write that
 * failed is repaired by the next one.
 */
export async function changedGeneratedSiteFiles(projectId: string, plan: SitePlan, tx?: Transaction): Promise<SiteFile[]> {
  if (!plan.buildSteps?.shell) return []
  const next = generatedSiteFiles(plan)
  const stored = new Map((await readSiteFiles(projectId, next.map((file) => file.path), tx)).map((file) => [file.path, file.content]))
  return next.filter((file) => stored.get(file.path) !== file.content)
}

/**
 * Writes each generated file whose stored content isn't what the saved site plan gives, and those into the
 * preview's VM, and returns them. A VM that isn't running gets the stored files when it next starts. None for
 * anything but a website.
 */
export async function refreshGeneratedSiteFiles(projectId: string): Promise<SiteFile[]> {
  const [project] = await db.select({ platform: projects.platform, plan: projects.plan }).from(projects).where(eq(projects.id, projectId))
  if (!project || !isWebPlatform(project.platform) || !isSitePlan(project.plan)) return []
  // Not one transaction: a plan saved between this read and the write below can leave a file from the older plan.
  // The next save that compares against the stored files, such as a theme switch or a change, repairs it.
  const files = await changedGeneratedSiteFiles(projectId, project.plan)
  if (files.length === 0) return []
  await putSiteFiles(projectId, files)
  await getSiteRunner()
    .sync(projectId, files)
    .catch((cause) => console.error(`Writing a website's generated files into its preview failed (${errorName(cause)}).`))
  return files
}

/** Whether `files` rewrote the hosts the site's next.config.ts reads once, when next dev starts. */
const changesSiteHosts = (files: readonly { path: string }[]) => files.some((file) => file.path === SITE_HOSTS_PATH)

/**
 * Brings a website up to date after its backend was set up or disconnected, and returns the generated files it
 * rewrote. A disconnect also stops the VM: `disconnectProject` rotated the server key the running VM holds, and the
 * next start gets the new one. A set-up that rewrote lib/site-hosts.json stops it too: next.config.ts reads those
 * hosts once, so the running VM's security headers would keep blocking CloudHike Auth. Never fails the caller: the
 * backend change is already saved.
 */
export async function siteBackendChanged(projectId: string, change: "set-up" | "disconnected"): Promise<SiteFile[]> {
  if (change === "disconnected") {
    await getSiteRunner()
      .stop(projectId)
      .catch((cause) => console.error(`Stopping a website's preview after its backend was disconnected failed (${errorName(cause)}).`))
  }
  let files: SiteFile[]
  try {
    files = await refreshGeneratedSiteFiles(projectId)
  } catch (cause) {
    console.error(`Refreshing a website's generated files after its backend changed failed (${errorName(cause)}).`)
    return []
  }
  if (change === "set-up" && changesSiteHosts(files)) {
    await getSiteRunner()
      .stop(projectId)
      .catch((cause) => console.error(`Stopping a website's preview after its backend was set up failed (${errorName(cause)}).`))
  }
  return files
}
