// What a change to a project's service credentials does to its website preview: the VM holds the old values and
// network policy until it starts again, so it's stopped when they differ (its saved fingerprint no longer matches),
// and the next open starts one with the new ones. A VM a build or a publish snapshot is using is left running, and
// stopped when that ends if what it holds is stale. The live site is redeployed with them too, when its variables
// would change. Server only. A mobile project returns before any site or publish module loads.

import { eq } from "drizzle-orm"
import { after } from "next/server"

import { db, projects } from "@/db"
import { isWebPlatform } from "@/lib/projects"

const errorName = (cause: unknown) => (cause instanceof Error ? cause.name : "Error")

/** The project, when it's a website. */
async function webProject(projectId: string): Promise<{ id: string; platform: unknown } | null> {
  const [row] = await db.select({ platform: projects.platform }).from(projects).where(eq(projects.id, projectId))
  return row && isWebPlatform(row.platform) ? { id: projectId, platform: row.platform } : null
}

/** Whether a build is running or a publish is checking or uploading, either of which uses the VM. */
async function vmInUse(project: { id: string; platform: unknown }): Promise<boolean> {
  const [{ activeBuild }, { publishSnapshotRunning }] = await Promise.all([
    import("@/lib/agent/builds"),
    import("@/lib/publish/site/snapshot"),
  ])
  if (await activeBuild(project.id)) return true
  return publishSnapshotRunning(project)
}

/**
 * Whether the project's preview VM holds credentials other than the project's now: its saved fingerprint differs
 * from siteRuntimeSecrets' for the preview, or it has none. A start in flight counts, since what it read can't be
 * told; no VM doesn't.
 */
async function previewStale(projectId: string): Promise<boolean> {
  const [{ dbSiteSandboxStore }, { siteCredentialsFingerprint, siteRuntimeSecrets }] = await Promise.all([
    import("@/lib/site-sandbox/state"),
    import("@/lib/site-sandbox/secrets"),
  ])
  const state = await dbSiteSandboxStore.get(projectId)
  if (!state) return false
  if (state.startingUntil && !state.sandboxId) return true
  if (!state.sandboxId) return false
  if (!state.credentialsFingerprint) return true
  return state.credentialsFingerprint !== siteCredentialsFingerprint(await siteRuntimeSecrets(projectId, "preview"))
}

/**
 * After a website's service credentials may have changed: stops its preview VM when what it holds is stale, unless
 * a build or a publish snapshot is using it (then stopSitePreviewIfStale stops it when that ends), and, apart from
 * that, redeploys its live site when its variables would change (liveSiteEnvChanged, then queueSiteRedeploy). So a
 * change that changes nothing restarts and redeploys nothing. Nothing for a mobile project. Never throws: failures
 * are logged by name only.
 */
export async function onSiteCredentialsChanged(projectId: string): Promise<void> {
  let project: Awaited<ReturnType<typeof webProject>>
  try {
    project = await webProject(projectId)
  } catch (cause) {
    console.error(`Restarting a website's preview after its credentials changed failed (${errorName(cause)}).`)
    return
  }
  if (!project) return
  try {
    // When that can't be told, it's stopped, as any change once was.
    if (!(await vmInUse(project)) && (await previewStale(projectId).catch(() => true))) {
      const { getSiteRunner } = await import("@/lib/site-sandbox/runner")
      await getSiteRunner().stop(projectId)
    }
  } catch (cause) {
    console.error(`Restarting a website's preview after its credentials changed failed (${errorName(cause)}).`)
  }
  try {
    const { liveSiteEnvChanged, queueSiteRedeploy } = await import("@/lib/publish/site/publish")
    if (await liveSiteEnvChanged(projectId)) await queueSiteRedeploy(projectId)
  } catch (cause) {
    console.error(`Redeploying a website after its credentials changed failed (${errorName(cause)}).`)
  }
}

/**
 * Runs onSiteCredentialsChanged after the response, for a route that changed the project's credentials. Never fails
 * the request: outside one, there's nothing to run it after.
 */
export function afterSiteCredentialsChanged(projectId: string): void {
  try {
    after(() => onSiteCredentialsChanged(projectId))
  } catch {
    console.error("Scheduling a website preview's restart after its credentials changed failed.")
  }
}

/**
 * At the end of a website's build or publish snapshot: stops its preview VM when the credentials it was started with
 * (its saved fingerprint) aren't the project's now, unless a build or snapshot still uses it. A VM with no
 * fingerprint, started before they were saved, counts as stale. Never throws: failures are logged by name only.
 */
export async function stopSitePreviewIfStale(projectId: string): Promise<void> {
  try {
    const project = await webProject(projectId)
    if (!project || (await vmInUse(project))) return
    const [{ dbSiteSandboxStore }, { siteCredentialsFingerprint, siteRuntimeSecrets }, { getSiteRunner }] = await Promise.all([
      import("@/lib/site-sandbox/state"),
      import("@/lib/site-sandbox/secrets"),
      import("@/lib/site-sandbox/runner"),
    ])
    const state = await dbSiteSandboxStore.get(projectId)
    if (!state?.sandboxId) return
    const current = siteCredentialsFingerprint(await siteRuntimeSecrets(projectId, "preview"))
    if (state.credentialsFingerprint === current) return
    await getSiteRunner().stop(projectId)
  } catch (cause) {
    console.error(`Stopping a website's stale preview failed (${errorName(cause)}).`)
  }
}
