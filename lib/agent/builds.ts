import { randomUUID } from "node:crypto"
import { and, asc, eq, gt, sql, type SQL } from "drizzle-orm"

import { buildEvents, builds, db, projects, screens, type Project } from "@/db"
import { statusEvent, toProjectScreen, toProjectServerRoute, type AgentEvent, type AppPlan } from "@/lib/agent-protocol"
import { prepareScreens } from "@/lib/agent/builder"
import { ensureSiteBuild } from "@/lib/agent/web/build-state"
import { failWaitingSitePages, prepareSitePages, restoreStoppedSiteChanges, toProjectPage, type SitePageRow } from "@/lib/agent/web/pages-store"
import { refundCharge, refundUnfinishedBuild, type BuildCharge } from "@/lib/billing/credits"
import type { SiteFile } from "@/lib/generated-site/files"
import { listSiteFiles } from "@/lib/generated-site/store"
import { chatLocale, translatorFor } from "@/lib/i18n/server"
import { getJobRun, startJobRun } from "@/lib/jobs"
import { isWebPlatform } from "@/lib/projects"
import { ifIntegrations } from "@/lib/server-routes/gate"
import { failWaitingServerRoutes, prepareServerRoutes } from "@/lib/server-routes/store"
import { getSiteRunner, SiteNotRunningError } from "@/lib/site-sandbox/runner"
import { prepareSiteServerRoutes, restoreStoppedSiteServerRoutes } from "@/lib/site-server/routes-store"
import { isSitePlan, pageFilePath, type ProjectPage, type SitePlan } from "@/lib/site-protocol"

export const BUILD_WORKER_PATH = "/api/jobs/build-step"

// How often writers save events and readers look for them, so about the delay a browser sees.
const FLUSH_MS = 200
const POLL_MS = 300
// How often a reader checks the build's Jobs run while no events arrive.
const RECONCILE_MS = 10_000
// A step that succeeded queues the next one right after, so a longer gap means it never did.
const STALLED_MS = 60_000

// A failed step is safe to run again: finished screens are kept.
const JOB_RETRIES = 2
const PREVIEW_RM_MS = 10_000

export class BuildLostError extends Error {
  constructor() {
    super("Another execution took over this build.")
  }
}

/**
 * Saves a build's events for browsers to read. Events are batched, so streamed
 * code doesn't cost a write per token. If another execution takes over the
 * build, `signal` aborts and flushing throws `BuildLostError`.
 */
export class BuildLog {
  private pending: AgentEvent[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private flushing: Promise<void> = Promise.resolve()
  private controller = new AbortController()

  constructor(
    readonly buildId: string,
    private lease: string
  ) {}

  get signal() {
    return this.controller.signal
  }

  emit(event: AgentEvent) {
    const last = this.pending.at(-1)
    if (event.type === "code-delta" && last?.type === "code-delta" && last.screenId === event.screenId) {
      this.pending[this.pending.length - 1] = { ...last, delta: last.delta + event.delta }
    } else {
      this.pending.push(event)
    }
    this.timer ??= setTimeout(() => {
      this.flush().catch((error) => {
        if (!(error instanceof BuildLostError)) console.error("Saving build events failed", error)
      })
    }, FLUSH_MS)
  }

  flush() {
    const next = this.flushing.catch(() => {}).then(() => this.write())
    this.flushing = next
    return next
  }

  private async write() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.signal.aborted) throw new BuildLostError()
    if (this.pending.length === 0) return

    const batch = this.pending
    this.pending = []
    try {
      // The row lock keeps batches in order, so a reader never sees a gap it would skip.
      const saved = await db.transaction(async (tx) => {
        const [build] = await tx
          .update(builds)
          .set({ lastSeq: sql`${builds.lastSeq} + ${batch.length}` })
          .where(and(eq(builds.id, this.buildId), eq(builds.lease, this.lease), eq(builds.status, "active")))
          .returning({ lastSeq: builds.lastSeq })
        if (!build) return false
        const first = build.lastSeq - batch.length + 1
        await tx.insert(buildEvents).values(batch.map((event, i) => ({ buildId: this.buildId, seq: first + i, event })))
        return true
      })
      if (saved) return
    } catch (error) {
      this.pending = [...batch, ...this.pending]
      throw error
    }
    this.controller.abort(new BuildLostError())
    throw new BuildLostError()
  }
}

async function takeLease(buildId: string, where?: SQL, changes?: Partial<typeof builds.$inferInsert>) {
  const lease = randomUUID()
  const [build] = await db
    .update(builds)
    .set({ ...changes, lease })
    .where(and(eq(builds.id, buildId), eq(builds.status, "active"), where))
    .returning()
  return build ? { build, log: new BuildLog(buildId, lease) } : null
}

export async function activeBuild(projectId: string) {
  const [build] = await db
    .select()
    .from(builds)
    .where(and(eq(builds.projectId, projectId), eq(builds.status, "active")))
  return build ?? null
}

/**
 * Queues a build of `plan`, or returns the one already running. `firstEvents` open its stream.
 * `charge` is what was already paid for it. Picking up an interrupted build has none, as that was paid for when it began.
 */
export async function startBuild(project: Project, plan: AppPlan | SitePlan, firstEvents: AgentEvent[] = [], charge?: BuildCharge) {
  // Earlier builds' events are only useful while someone can still be reading them.
  await db.delete(builds).where(and(eq(builds.projectId, project.id), eq(builds.status, "finished")))
  const lease = randomUUID()
  const [build] = await db
    .insert(builds)
    .values({ id: charge?.id, projectId: project.id, lease, creditsCharged: charge?.credits ?? 0 })
    .onConflictDoNothing()
    .returning()
  if (!build) {
    if (charge) await refundCharge(project, charge)
    return (await activeBuild(project.id))!
  }

  const log = new BuildLog(build.id, lease)
  for (const event of firstEvents) log.emit(event)
  try {
    if (isSitePlan(plan)) {
      await prepareSiteBuild(project, plan, build.id, log)
    } else {
      log.emit(plan.pendingChanges ? statusEvent("preparingChanges") : statusEvent("preparingBuild", { count: plan.screens.length }))
      const rows = await prepareScreens(project.id, plan)
      const serverRows = await ifIntegrations(() => prepareServerRoutes(project.id, plan))
      await db.update(projects).set({ status: "building" }).where(eq(projects.id, project.id))
      log.emit({ type: "project-status", status: "building" })
      log.emit({ type: "screens", screens: rows.map(toProjectScreen) })
      log.emit({ type: "server-routes", routes: serverRows.map(toProjectServerRoute) })
    }
    await log.flush()

    const jobId = await startJobRun({ path: BUILD_WORKER_PATH, body: { buildId: build.id, step: 1 }, retries: JOB_RETRIES })
    // The worker may have claimed the step already, and it records the same run.
    await db.update(builds).set({ jobId }).where(eq(builds.id, build.id))
  } catch (error) {
    console.error("Starting the build failed", error)
    await failBuild(build.id, "buildStartFailed")
  }
  return build
}

/** A website's pages as the workspace shows them, each with its file's code among `files`, or null when it has none. */
function sitePagesWithCode(rows: SitePageRow[], files: SiteFile[]): ProjectPage[] {
  const contentByPath = new Map(files.map((file) => [file.path, file.content]))
  return rows.map((row) => toProjectPage(row, contentByPath.get(pageFilePath(row)) ?? null))
}

/**
 * A website's part of starting a build: its pages, its server routes (with the integrations on) and its build state.
 * A route the plan dropped goes with its file, from the store and the running preview. Screens are left alone.
 */
async function prepareSiteBuild(project: Project, plan: SitePlan, buildId: string, log: BuildLog) {
  log.emit(statusEvent("preparingSite", { count: plan.pages.length }))
  const rows = await prepareSitePages(project.id, plan)
  const [prepared] = await ifIntegrations(async () => [await prepareSiteServerRoutes(project.id, plan)])
  await ensureSiteBuild(buildId)
  await db.update(projects).set({ status: "building" }).where(eq(projects.id, project.id))
  log.emit({ type: "project-status", status: "building" })
  log.emit({ type: "pages", pages: sitePagesWithCode(rows, await listSiteFiles(project.id)) })
  log.emit({ type: "server-routes", routes: (prepared?.rows ?? []).map(toProjectServerRoute) })
  const removed = prepared?.removed ?? []
  if (removed.length > 0) log.emit({ type: "site-files", put: [], removed })
  await removeFromSitePreview(project.id, removed)
}

/** Removes files from a website's running preview. Never throws: without a VM there's nothing to remove. */
async function removeFromSitePreview(projectId: string, paths: string[]) {
  if (paths.length === 0) return
  await getSiteRunner()
    .exec(projectId, "rm", ["-f", ...paths], PREVIEW_RM_MS)
    .catch((error) => {
      // A VM that starts later gets the stored files only.
      if (!(error instanceof SiteNotRunningError)) console.error(`Removing ${paths.join(", ")} from the site's VM failed`, error)
    })
}

/**
 * Takes the build for a delivery of `step`, or returns null if it's a duplicate
 * of an earlier step. A retried step takes over, stopping any older execution.
 */
export async function claimBuildStep(buildId: string, step: number, jobId: string | null) {
  return takeLease(buildId, sql`${builds.step} <= ${step}`, { step, ...(jobId ? { jobId } : {}) })
}

/** Queues the step after `step`. */
export async function queueNextStep(buildId: string, step: number) {
  const next = step + 1
  const jobId = await startJobRun({ path: BUILD_WORKER_PATH, body: { buildId, step: next }, retries: JOB_RETRIES })
  await db
    .update(builds)
    .set({ jobId, step: next })
    .where(and(eq(builds.id, buildId), eq(builds.step, step)))
}

/** Ends the stream of a build whose work is complete. */
export async function finishBuild(buildId: string, log: BuildLog) {
  log.emit({ type: "done" })
  await log.flush()
  await db.update(builds).set({ status: "finished", lease: null }).where(eq(builds.id, buildId))
}

/**
 * Ends a build that can't continue, stopping any execution still working on it. The error says
 * the build `reason`, in the chat language of the project, since this can run without a request.
 */
export async function failBuild(buildId: string, reason: "buildStopped" | "buildStartFailed" = "buildStopped", onlyIfJobId?: string) {
  const claimed = await takeLease(buildId, onlyIfJobId ? eq(builds.jobId, onlyIfJobId) : undefined)
  if (!claimed) return
  const { build, log } = claimed
  const [owner] = await db
    .select({ chatLanguage: projects.chatLanguage, platform: projects.platform })
    .from(projects)
    .where(eq(projects.id, build.projectId))
  const message = translatorFor(chatLocale(owner ?? { chatLanguage: null }), "agentMessages")(reason)

  if (isWebPlatform(owner?.platform)) {
    // A round of changes stopped mid-way: what it was rebuilding gets its last verified code back first, so it isn't
    // failed below. The refund is the same either way: a page put back counts as built, as its previousCode did.
    const restored = await restoreStoppedSiteChanges(build.projectId, buildId).catch((error) => {
      console.error(`Restoring the code of build ${buildId}'s changes failed`, error)
      return { pages: [], files: [] }
    })
    // An edited route still waiting is done again with the code and self-test it kept, so only the other waiting
    // routes fail. A route is saved with its file only once it's done, so a failed one has none to remove from the
    // store, only its try's attempt from the preview.
    const [routes] = await ifIntegrations(async () => {
      const kept = await restoreStoppedSiteServerRoutes(build.projectId).catch((error) => {
        console.error(`Restoring the server routes of build ${buildId}'s changes failed`, error)
        return { rows: [], files: [] }
      })
      return [{ kept, stuck: await failWaitingServerRoutes(build.projectId) }]
    })
    const keptRoutes = routes?.kept ?? { rows: [], files: [] }
    const stuckRoutes = routes?.stuck ?? []
    if (restored.files.length > 0) log.emit({ type: "site-files", put: restored.files, removed: [] })
    // The preview may hold a kept route's attempt from its try, so the code it kept goes back there too.
    const toSync = [...restored.files, ...keptRoutes.files]
    if (toSync.length > 0) {
      await getSiteRunner()
        .sync(build.projectId, toSync)
        .catch((error) => console.error(`Writing build ${buildId}'s restored files into its preview failed`, error))
    }
    const stuckPages = await failWaitingSitePages(build.projectId)
    await removeFromSitePreview(
      build.projectId,
      stuckRoutes.filter((row) => row.kind !== "helper").map((row) => row.path),
    )
    await db.update(projects).set({ status: "failed" }).where(eq(projects.id, build.projectId))
    await refundUnfinishedBuild(buildId).catch((error) => console.error(`Refunding build ${buildId} failed`, error))

    // The build ends either way, so a page whose code can't be read is sent without it.
    const files = await listSiteFiles(build.projectId).catch(() => [])
    const pages = [...restored.pages, ...stuckPages].sort((a, b) => a.position - b.position)
    for (const page of sitePagesWithCode(pages, files)) log.emit({ type: "page", page })
    for (const row of [...keptRoutes.rows, ...stuckRoutes]) log.emit({ type: "server-route", route: toProjectServerRoute(row) })
    log.emit({ type: "status", label: null })
    log.emit({ type: "project-status", status: "failed" })
    log.emit({ type: "error", message })
    await finishBuild(buildId, log)
    // Credentials that changed while the build used the preview are applied now. Never throws.
    const { stopSitePreviewIfStale } = await import("@/lib/site-server/credentials-changed")
    await stopSitePreviewIfStale(build.projectId)
    return
  }

  const stuck = await db
    .update(screens)
    .set({ status: "failed" })
    .where(and(eq(screens.projectId, build.projectId), sql`${screens.status} in ('pending', 'generating')`))
    .returning()
  const stuckRoutes = await ifIntegrations(() => failWaitingServerRoutes(build.projectId))
  await db.update(projects).set({ status: "failed" }).where(eq(projects.id, build.projectId))
  await refundUnfinishedBuild(buildId).catch((error) => console.error(`Refunding build ${buildId} failed`, error))

  stuck.sort((a, b) => a.position - b.position)
  for (const row of stuck) log.emit({ type: "screen", screen: toProjectScreen(row) })
  for (const row of stuckRoutes) log.emit({ type: "server-route", route: toProjectServerRoute(row) })
  log.emit({ type: "status", label: null })
  log.emit({ type: "project-status", status: "failed" })
  log.emit({ type: "error", message })
  await finishBuild(buildId, log)
}

/** Fails the build if its Jobs run ended without finishing it. Returns whether the build is still active. */
async function reconcileBuild(buildId: string) {
  const [build] = await db.select().from(builds).where(eq(builds.id, buildId))
  if (build?.status !== "active") return false
  if (!build.jobId) return true

  const job = await getJobRun(build.jobId).catch((error) => {
    console.error("Reading the build's job failed", error)
    return null
  })
  const stalled = job?.status === "succeeded" && Date.now() - build.updatedAt.getTime() > STALLED_MS
  if (job?.status === "failed" || job?.status === "cancelled" || stalled) {
    console.error(`Build ${buildId}: job ${job.id} ended as ${job.status}`, job.error)
    // Every reader of the build reconciles, so another may fail it first. That one saves the events this reader goes on to follow.
    await failBuild(buildId, "buildStopped", build.jobId).catch((error) => {
      if (!(error instanceof BuildLostError)) throw error
    })
  }
  return true
}

/**
 * A build's events from the beginning, following new ones until it's done. The
 * client rebuilds its state from them, so a browser can attach at any time.
 */
export async function* followBuild(buildId: string, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
  let seq = 0
  let checkedAt = Date.now()
  let active = true

  while (!signal?.aborted) {
    const rows = await db
      .select({ seq: buildEvents.seq, event: buildEvents.event })
      .from(buildEvents)
      .where(and(eq(buildEvents.buildId, buildId), gt(buildEvents.seq, seq)))
      .orderBy(asc(buildEvents.seq))
      .limit(500)

    for (const row of rows) {
      seq = row.seq
      yield row.event
      if (row.event.type === "done") return
    }
    if (rows.length > 0) continue
    if (!active) {
      yield { type: "done" }
      return
    }

    if (Date.now() - checkedAt > RECONCILE_MS) {
      checkedAt = Date.now()
      active = await reconcileBuild(buildId)
      if (!active) continue
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}
