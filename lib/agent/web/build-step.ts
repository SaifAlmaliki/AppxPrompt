// One step of a website's build per CloudHike Jobs delivery: the foundation, the shell, each of the site's own
// components, each server route (written, checked and tried in the site's VM), each page (written, opened in the
// site's VM, design-reviewed), one quality gate command, a gate fix, and the summary. What's done is kept, so a step
// can run again after an interruption. A round of chat changes runs the same steps for only what it changed, and a
// page, component or server route it changes keeps its old code until the new code passes. Server only. It never charges: the
// build was paid for when it was confirmed, and only a refund happens here.

import { eq } from "drizzle-orm"

import { db, messages, projects, type Project, type ServerRoute } from "@/db"
import { componentLabel, statusEvent, toProjectServerRoute } from "@/lib/agent-protocol"
import { stepTime } from "@/lib/agent/builder"
import { BuildLostError, type BuildLog } from "@/lib/agent/builds"
import { configureAgents } from "@/lib/agent/config"
import { nextServerRoute, serviceContext } from "@/lib/agent/server-builder"
import { buildSiteServerRoute, type SiteServerRouteContext } from "@/lib/agent/web/server-builder"
import { getSiteBuild, updateSiteBuild } from "@/lib/agent/web/build-state"
import { type SiteFileEdit, siteComponentPrompt, sitePagePrompt } from "@/lib/agent/web/instructions"
import { checkPage, pageRelevantFiles } from "@/lib/agent/web/page-check"
import {
  endSiteChanges,
  failWaitingSitePages,
  listSitePages,
  saveSiteComponent,
  saveSitePage,
  type SitePageRow,
  type SitePendingUpdate,
  setSitePage,
  toProjectPage,
} from "@/lib/agent/web/pages-store"
import { agentWrittenPaths, filesInOutput, nextGateStep, runGateStep } from "@/lib/agent/web/quality-gate"
import { mergeSitePlan } from "@/lib/agent/web/site-plan"
import { type SiteBackendNote, siteBuildSummary, siteChangesSummary } from "@/lib/agent/web/summary"
import { siteFileKind } from "@/lib/agent/web/validate-site-file"
import {
  fixSiteFile,
  generateSiteFoundation,
  reviewSitePage,
  rewriteRequest,
  SITE_IMAGE_PLACEHOLDER,
  trimStyleReference,
  type WriteInput,
  writeSiteFile,
} from "@/lib/agent/web/writers"
import { refundUnfinishedBuild } from "@/lib/billing/credits"
import { getBackendStatus, isBackendLinked, setUpBackend } from "@/lib/cloudhike/backend"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { staleSitePaths, unbuiltPagePaths } from "@/lib/generated-site/stale"
import { deleteSiteFiles, listSiteFiles, putSiteFiles } from "@/lib/generated-site/store"
import { chatLocale, translatorFor } from "@/lib/i18n/server"
import { fillGeneratedImages, hasGeneratedImages } from "@/lib/imagekit"
import type { ProjectStatus } from "@/lib/projects"
import { ifIntegrations } from "@/lib/server-routes/gate"
import { SELF_TEST_BUDGET_MS } from "@/lib/server-routes/self-test"
import { listServerRoutes, setServerRouteStatus, startServerRouteEdit } from "@/lib/server-routes/store"
import { listServiceDefinitions, listServiceSummaries } from "@/lib/services/store"
import { getSiteRunner, SiteNotRunningError, type SiteRunner } from "@/lib/site-sandbox/runner"
import { credentialNamesOf, siteServiceHosts } from "@/lib/site-server/credentials"
import { SITE_API_ROUTE_FILE } from "@/lib/site-server/paths"
import {
  failSiteServerFiles,
  finishSiteServerRoute,
  type RestoredServerFile,
  saveSiteServerHelper,
  selfTestOf,
  type SiteServerBlame,
  siteChangeServerBlame,
  siteServerBlame,
} from "@/lib/site-server/routes-store"
import { trySiteRoute } from "@/lib/site-server/self-test"
import {
  type GateFailure,
  type GateStep,
  isSitePlan,
  pageFilePath,
  type PlannedPage,
  type SiteChatMessage,
  type SiteComponent,
  type SiteComponentRewrite,
  siteComponentPath,
  siteComponentStreamId,
  type SitePendingChanges,
  type SitePendingComponent,
  type SitePlan,
  type SiteServerBuilt,
  type SiteServerRoute,
  type SiteWritingFile,
} from "@/lib/site-protocol"

export const MAX_PAGE_FIX_ROUNDS = 2
export const MAX_GATE_FIX_ROUNDS = 2
/** The gate's rounds once it has run again after a failure only in server code: see finishStep. */
export const GATE_RERUN_ROUNDS = MAX_GATE_FIX_ROUNDS + 1
export const MAX_VM_WAITS = 5
export const VM_WAIT_MS = 60_000
export const VM_POLL_MS = 3_000

/** The most built pages one step renders to check a changed component. More are checked in the steps after. */
export const MAX_COMPONENT_CHECKS = 3

/** The most files one gate fix rewrites. */
const MAX_GATE_FIX_FILES = 3
/** A model write isn't started with less of the step left than this, so it isn't cut off halfway. */
const MIN_WRITE_MS = 90_000
/** Nor is a page render to check a changed component. */
const MIN_CHECK_MS = 30_000
const RM_TIMEOUT_MS = 10_000

export type SiteBuildSnapshot = {
  plan: SitePlan
  pages: Pick<SitePageRow, "pageId" | "position" | "status" | "stage" | "fixRounds">[]
  filePaths: ReadonlySet<string>
  /** The site's server routes and helpers. None with the integrations off. */
  serverRows: Pick<ServerRoute, "path" | "status">[]
  build: {
    /** The build this is, so a component change that failed in it isn't tried again until the next. */
    buildId?: string
    gateRounds: number
    gatePassed: boolean
    gateFailure: GateFailure | null
    vmUnavailable: boolean
    gateStep: GateStep | null
  }
}

export type SiteStep =
  | { kind: "foundation" }
  | { kind: "shell" }
  | { kind: "component"; name: string }
  | { kind: "component-edit"; name: string; stage: "write" | "check" }
  | { kind: "server-route"; path: string }
  | { kind: "page"; pageId: string; stage: "write" | "check" | "review" }
  | { kind: "gate" }
  | { kind: "gate-fix" }
  | { kind: "finish" }

const isWaiting = (page: Pick<SitePageRow, "status">) => page.status === "pending" || page.status === "generating"

/**
 * What the build does next, from what's stored. A round of changes goes the same way: its new components, then each
 * component it changes (written, then checked against the built pages that import it), then its waiting server
 * routes, then its edited and new pages, which are pending, then the gate.
 */
export function nextSiteStep({ plan, pages, filePaths, serverRows, build }: SiteBuildSnapshot): SiteStep {
  if (!plan.buildSteps?.foundation) return { kind: "foundation" }
  if (!plan.buildSteps.shell) return { kind: "shell" }
  const component = plan.components.find((candidate) => !filePaths.has(siteComponentPath(candidate)))
  if (component) return { kind: "component", name: component.name }
  const change = Object.entries(plan.pendingChanges?.components ?? {}).find(
    ([, entry]) => entry.failedBuild === undefined || entry.failedBuild !== build.buildId,
  )
  if (change) return { kind: "component-edit", name: change[0], stage: change[1].rewrite ? "check" : "write" }
  // Before the pages, which call them. Writing one doesn't need the VM: without it, its try is skipped.
  const route = nextServerRoute(plan.serverRoutes ?? [], serverRows)
  if (route) return { kind: "server-route", path: route.path }
  // Checking a page and the gate both need the VM, so without one the build ends. A page already checked still
  // finishes first, without the polish that would need the VM to try it.
  const ordered = [...pages].sort((a, b) => a.position - b.position)
  if (build.vmUnavailable) {
    const reviewing = ordered.find((page) => isWaiting(page) && page.stage === "review")
    return reviewing ? { kind: "page", pageId: reviewing.pageId, stage: "review" } : { kind: "finish" }
  }

  const waiting = ordered.find(isWaiting)
  if (waiting) return { kind: "page", pageId: waiting.pageId, stage: waiting.stage === "done" ? "review" : waiting.stage }

  if (ordered.some((page) => page.status === "done") && !build.gatePassed) {
    if (!build.gateFailure) return { kind: "gate" }
    if (build.gateRounds < MAX_GATE_FIX_ROUNDS) return { kind: "gate-fix" }
  }
  return { kind: "finish" }
}

export type SiteBuildDeps = {
  pages: {
    list(projectId: string): Promise<SitePageRow[]>
    set: typeof setSitePage
    failWaiting: typeof failWaitingSitePages
    /** A page's row with its files, in one transaction. */
    save: typeof saveSitePage
  }
  files: { list: typeof listSiteFiles; put: typeof putSiteFiles; remove: typeof deleteSiteFiles }
  /** A component's file with the plan's components and round of changes, in one transaction. */
  saveComponent: typeof saveSiteComponent
  /** The site's server routes and helpers. Each save of code also saves it in the site's files, in one transaction. */
  serverRoutes: {
    list(projectId: string): Promise<ServerRoute[]>
    setStatus: typeof setServerRouteStatus
    /** A route with code being written again, keeping its code and self-test: see startServerRouteEdit. */
    startEdit: typeof startServerRouteEdit
    finish: typeof finishSiteServerRoute
    saveHelper: typeof saveSiteServerHelper
    /** What the quality gate blamed: see failSiteServerFiles. */
    fail: typeof failSiteServerFiles
  }
  buildServerRoute: typeof buildSiteServerRoute
  trySiteRoute: typeof trySiteRoute
  services: { definitions: typeof listServiceDefinitions; summaries: typeof listServiceSummaries }
  build: { get: typeof getSiteBuild; update: typeof updateSiteBuild }
  mergePlan: typeof mergeSitePlan
  setProjectStatus(projectId: string, status: ProjectStatus): Promise<void>
  /** With `pending`, a round of changes ends in the same transaction: see endSiteChanges. */
  saveMessage(projectId: string, content: string, markHandled: boolean, pending?: SitePendingChanges | null): Promise<SiteChatMessage>
  runner: Pick<SiteRunner, "openForBuild" | "sync" | "exec">
  checkPage: typeof checkPage
  runGateStep: typeof runGateStep
  writers: { foundation: typeof generateSiteFoundation; write: typeof writeSiteFile; fix: typeof fixSiteFile; review: typeof reviewSitePage }
  fillImages: typeof fillGeneratedImages
  refund: typeof refundUnfinishedBuild
  backend: { isLinked: typeof isBackendLinked; setUp: typeof setUpBackend; status: typeof getBackendStatus }
  sleep(ms: number): Promise<void>
  now(): number
}

export function productionSiteBuildDeps(): SiteBuildDeps {
  return {
    pages: { list: listSitePages, set: setSitePage, failWaiting: failWaitingSitePages, save: saveSitePage },
    files: { list: listSiteFiles, put: putSiteFiles, remove: deleteSiteFiles },
    saveComponent: saveSiteComponent,
    serverRoutes: {
      list: (projectId) => listServerRoutes(projectId),
      setStatus: setServerRouteStatus,
      startEdit: startServerRouteEdit,
      finish: finishSiteServerRoute,
      saveHelper: saveSiteServerHelper,
      fail: failSiteServerFiles,
    },
    buildServerRoute: buildSiteServerRoute,
    trySiteRoute,
    services: { definitions: listServiceDefinitions, summaries: listServiceSummaries },
    build: { get: getSiteBuild, update: updateSiteBuild },
    mergePlan: mergeSitePlan,
    async setProjectStatus(projectId, status) {
      await db.update(projects).set({ status }).where(eq(projects.id, projectId))
    },
    saveMessage(projectId, content, markHandled, pending) {
      return db.transaction(async (tx) => {
        // Everything asked for so far is done. This message says what was, so later requests can still refer to it.
        if (markHandled) await tx.update(messages).set({ handled: true }).where(eq(messages.projectId, projectId))
        if (pending !== undefined) await endSiteChanges(projectId, pending, tx)
        const [message] = await tx
          .insert(messages)
          .values({ projectId, role: "assistant", content })
          .returning({ id: messages.id, role: messages.role, content: messages.content, plan: messages.sitePlan })
        return message
      })
    },
    runner: getSiteRunner(),
    checkPage,
    runGateStep,
    writers: { foundation: generateSiteFoundation, write: writeSiteFile, fix: fixSiteFile, review: reviewSitePage },
    fillImages: fillGeneratedImages,
    refund: refundUnfinishedBuild,
    backend: { isLinked: isBackendLinked, setUp: setUpBackend, status: getBackendStatus },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  }
}

type BuildState = NonNullable<Awaited<ReturnType<typeof getSiteBuild>>>

/** What one delivery works from: read once at its start. */
type Step = {
  deps: SiteBuildDeps
  log: BuildLog
  project: Project
  plan: SitePlan
  build: BuildState
  pages: SitePageRow[]
  files: SiteFile[]
  serverRows: ServerRoute[]
  time: ReturnType<typeof stepTime>
}

/** A superseded execution stops; any other error is the file's own failure. */
function throwIfLost(c: Step, error: unknown) {
  if (c.log.signal.aborted || error instanceof BuildLostError) throw error
}

/** Starts a file's live code, and returns what streams it and ends it. A rewrite starts the file again. */
function streamFile(c: Step, file: SiteWritingFile, onRewrite?: () => void) {
  const start = () => c.log.emit({ type: "site-writing", file })
  start()
  return {
    onDelta: (delta: string) => c.log.emit({ type: "code-delta", screenId: file.streamId, delta }),
    onRewrite: () => {
      onRewrite?.()
      start()
    },
    end: () => c.log.emit({ type: "site-writing", file: null }),
  }
}

/** The parts of WriteInput every model write of a step shares. */
function writing(c: Step, path: string, files: SiteFile[], imagesOf: string) {
  return {
    projectId: c.project.id,
    path,
    ctx: { plan: c.plan, existing: files },
    signal: c.time.signal,
    timeLeftMs: c.time.timeLeftMs,
    onImages: () => c.log.emit(statusEvent("generatingScreenImages", { name: imagesOf })),
  } satisfies Partial<WriteInput>
}

/** Removes files from the running VM. Without one there's nothing to remove: a VM that starts later gets the stored files. */
async function removeInVm(c: Step, paths: string[]) {
  if (paths.length === 0) return
  try {
    await c.deps.runner.exec(c.project.id, "rm", ["-f", ...paths], RM_TIMEOUT_MS)
  } catch (error) {
    if (error instanceof SiteNotRunningError) return
    if (error instanceof TypeError) throw error
    console.error(`Removing ${paths.join(", ")} from the site's VM failed`, error)
  }
}

/** One more delivery spent waiting for the VM. After MAX_VM_WAITS the build stops waiting. Never a page fix round. */
async function waitForVm(c: Step): Promise<true> {
  const waits = c.build.vmWaits + 1
  await c.log.flush()
  await c.deps.build.update(c.log.buildId, { vmWaits: waits, ...(waits >= MAX_VM_WAITS ? { vmUnavailable: true } : {}) })
  return true
}

/** A page check ran in the VM, so the waits count from zero again. Called after the check's result is saved. */
async function vmAnswered(c: Step) {
  if (c.build.vmWaits > 0) await c.deps.build.update(c.log.buildId, { vmWaits: 0 })
}

/** Whether the VM is running, polling a start for up to VM_WAIT_MS. When it isn't, the wait is recorded. */
async function vmRunning(c: Step): Promise<boolean> {
  const open = () => c.deps.runner.openForBuild({ projectId: c.project.id, userId: c.project.userId })
  let state = await open()
  if (state === "starting") {
    c.log.emit(statusEvent("startingSiteForBuild"))
    const until = c.deps.now() + VM_WAIT_MS
    while (state === "starting" && c.deps.now() < until) {
      await c.deps.sleep(VM_POLL_MS)
      if (c.log.signal.aborted) throw new BuildLostError()
      state = await open()
    }
  }
  if (state === "running") return true
  if (state === "unavailable") {
    await c.log.flush()
    await c.deps.build.update(c.log.buildId, { vmUnavailable: true })
  } else {
    await waitForVm(c)
  }
  return false
}

const componentFiles = (c: Step, files: SiteFile[] = c.files) =>
  files.filter((file) => c.plan.components.some((component) => siteComponentPath(component) === file.path))

/** The code of the first finished page other than `pageId`, for its look. */
function styleReferenceOf(c: Step, pageId: string): string | null {
  const done = c.pages.filter((row) => row.status === "done" && row.pageId !== pageId).sort((a, b) => a.position - b.position)
  for (const row of done) {
    const file = c.files.find((candidate) => candidate.path === pageFilePath(row))
    if (file) return file.content
  }
  return null
}

// ---- A round of changes ----

/** `record[key]` when it's the record's own, so a page id such as "constructor" never reads a prototype's. */
function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined
}

function without<T>(record: Record<string, T> | undefined, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record ?? {}
  return rest
}

/** A page finished: its edit leaves the queue for `built`, where a failed quality gate can still hand it back. */
const pageBuilt =
  (pageId: string): SitePendingUpdate =>
  (pending) =>
    pending && { ...pending, edits: without(pending.edits, pageId), built: { ...pending.built, [pageId]: own(pending.edits, pageId) ?? "" } }

/** A page the quality gate blamed has its old code back: its edit goes back in the queue, so a retry makes it again. */
const pageHandedBack =
  (pageId: string): SitePendingUpdate =>
  (pending) => {
    if (!pending) return pending
    const request = own(pending.built, pageId) || own(pending.edits, pageId)
    return { ...pending, built: without(pending.built, pageId), edits: request ? { ...pending.edits, [pageId]: request } : pending.edits }
  }

const componentRewritten =
  (name: string, rewrite: SiteComponentRewrite): SitePendingUpdate =>
  (pending) => {
    const entry = own(pending?.components, name)
    if (!pending || !entry) return pending
    // The verified code now lives in `rewrite`.
    const { previousCode: _previousCode, ...rest } = entry
    return { ...pending, components: { ...pending.components, [name]: { ...rest, rewrite } } }
  }

const componentDone =
  (name: string): SitePendingUpdate =>
  (pending) =>
    pending && {
      ...pending,
      components: without(pending.components, name),
      ...(pending.failed ? { failed: pending.failed.filter((label) => label !== componentLabel(name)) } : {}),
    }

/**
 * A component couldn't be written or changed. With `buildId`, its change stays queued, marked as failed in that
 * build, so the next build tries it again; without, it leaves the queue.
 */
const componentFailed =
  (name: string, buildId: string | null): SitePendingUpdate =>
  (pending) => {
    if (!pending) return pending
    const label = componentLabel(name)
    const entry = own(pending.components, name)
    const components = without(pending.components, name)
    if (entry && buildId !== null) {
      // The failure put the verified code back in the store, so the entry no longer needs it.
      const { rewrite: _rewrite, previousCode: _previousCode, ...rest } = entry
      components[name] = { ...rest, failedBuild: buildId }
    }
    return { ...pending, components, failed: [...(pending.failed ?? []).filter((other) => other !== label), label] }
  }

/**
 * The page's code and what to change, when the round of changes edits it. The code is the last verified version
 * (`previousCode`), so an edit that resumes never builds on an attempt that didn't pass; the stored file otherwise.
 */
function pageEditOf(c: Step, row: SitePageRow, path: string): SiteFileEdit | null {
  const request = own(c.plan.pendingChanges?.edits, row.pageId)
  const code = row.previousCode ?? c.files.find((file) => file.path === path)?.content
  return request && code ? { code, request } : null
}

// ---- Whole-site steps ----

async function foundationStep(c: Step) {
  c.log.emit(statusEvent("designingSiteFoundation"))
  const foundation = await c.deps.writers.foundation(c.plan, { signal: c.time.signal })
  if (hasGeneratedImages(foundation.collections)) c.log.emit(statusEvent("generatingScreenImages", { name: c.plan.siteName }))
  const collections = await c.deps.fillImages(c.project.id, foundation.collections, c.time.timeLeftMs(), {
    placeholder: () => SITE_IMAGE_PLACEHOLDER,
  })
  await c.log.flush()
  const plan = await c.deps.mergePlan(c.project.id, {
    collections,
    components: foundation.components,
    buildSteps: { foundation: true, shell: false },
  })
  c.log.emit({ type: "site-plan", plan })
  return true
}

/** The generated files, written from the plan with no model call, and what the plan no longer has or hasn't built yet removed. */
async function shellStep(c: Step) {
  c.log.emit(statusEvent("writingSiteShell"))
  const put = generatedSiteFiles(c.plan)
  const stored = new Set(c.files.map((file) => file.path))
  const unbuilt = unbuiltPagePaths(c.plan, c.pages).filter((path) => stored.has(path))
  const removed = [...new Set([...staleSitePaths(c.files, c.plan), ...unbuilt])].sort()
  await c.log.flush()
  await c.deps.files.put(c.project.id, put)
  await c.deps.files.remove(c.project.id, removed)
  c.log.emit({ type: "site-files", put, removed })
  if (await c.deps.runner.sync(c.project.id, put)) await removeInVm(c, removed)
  const plan = await c.deps.mergePlan(c.project.id, { buildSteps: { foundation: true, shell: true } })
  c.log.emit({ type: "site-plan", plan })
  return true
}

/** One model write of a component, streamed under its stream id. A failure that isn't a lost build is `{ failed }`. */
async function writeComponent(c: Step, component: SiteComponent, prompt: string): Promise<Awaited<ReturnType<typeof writeSiteFile>>> {
  const path = siteComponentPath(component)
  const stream = streamFile(c, { path, streamId: siteComponentStreamId(component.name), name: component.name, kind: "component" })
  try {
    return await c.deps.writers.write("component", {
      ...writing(c, path, c.files, component.name),
      prompt,
      onDelta: stream.onDelta,
      onRewrite: stream.onRewrite,
    })
  } catch (error) {
    throwIfLost(c, error)
    console.error(`Writing the site component ${component.name} failed`, error)
    return { failed: [] }
  } finally {
    stream.end()
  }
}

async function componentStep(c: Step, name: string) {
  const component = c.plan.components.find((candidate) => candidate.name === name)!
  const path = siteComponentPath(component)
  // A component a round of changes adds is written with what the owner asked of it, and leaves the queue with its file.
  const queued = own(c.plan.pendingChanges?.components, name)
  c.log.emit(statusEvent("writingSiteComponent", { name }))
  const earlier = componentFiles(c).filter((file) => file.path !== path)
  const result = await writeComponent(c, component, siteComponentPrompt({ plan: c.plan, component, earlier, request: queued?.request ?? null }))

  await c.log.flush()
  if ("code" in result) {
    const file = { path, content: result.code }
    if (queued) {
      const plan = await c.deps.saveComponent(c.project.id, { put: [file], pending: componentDone(name) })
      c.log.emit({ type: "site-files", put: [file], removed: [] })
      c.log.emit({ type: "site-plan", plan })
    } else {
      await c.deps.files.put(c.project.id, [file])
      c.log.emit({ type: "site-files", put: [file], removed: [] })
    }
    await c.deps.runner.sync(c.project.id, [file])
  } else {
    // Its pages then draw it themselves, as a mobile screen does without its component.
    const components = c.plan.components.filter((other) => other.name !== name)
    const plan = queued
      ? await c.deps.saveComponent(c.project.id, { components, pending: componentFailed(name, null) })
      : await c.deps.mergePlan(c.project.id, { components })
    c.log.emit({ type: "site-plan", plan })
  }
  return true
}

/**
 * A component change that failed: the component keeps its old file, in the store and the VM, and its change stays
 * queued for the next build. `restore` is the old file, when the store or the Code tab may have another.
 */
async function failComponentEdit(c: Step, name: string, restore: SiteFile | null, keep = true) {
  await c.log.flush()
  const plan = await c.deps.saveComponent(c.project.id, {
    ...(restore ? { put: [restore] } : {}),
    pending: componentFailed(name, keep ? c.build.buildId : null),
  })
  if (restore) {
    c.log.emit({ type: "site-files", put: [restore], removed: [] })
    await syncQuietly(c, [restore])
  }
  c.log.emit({ type: "site-plan", plan })
  return true
}

async function componentEditStep(c: Step, name: string, stage: "write" | "check") {
  const entry = own(c.plan.pendingChanges?.components, name)!
  const component = c.plan.components.find((candidate) => candidate.name === name)
  const current = component && c.files.find((file) => file.path === siteComponentPath(component))
  // A change to a component the site doesn't have can't be made, and trying again wouldn't change that.
  if (!component || !current) return failComponentEdit(c, name, null, false)
  if (stage === "write" || !entry.rewrite) return writeComponentEdit(c, component, entry, current)
  return checkComponentEdit(c, component, entry.rewrite, current)
}

/** Writes the change from the component's current file. The old file is kept in the queue until the change passes. */
async function writeComponentEdit(c: Step, component: SiteComponent, entry: SitePendingComponent, current: SiteFile) {
  // A change queued again over one being checked keeps the last verified code: the stored file may be an attempt.
  const verified = { path: current.path, content: entry.previousCode ?? current.content }
  const stale = verified.content !== current.content ? verified : null
  // The change couldn't be checked, so it isn't made.
  if (c.build.vmUnavailable) return failComponentEdit(c, component.name, stale)
  c.log.emit(statusEvent("updatingComponent", { name: component.name }))
  const earlier = componentFiles(c).filter((file) => file.path !== current.path)
  const edit = { code: verified.content, request: entry.request }
  const result = await writeComponent(c, component, siteComponentPrompt({ plan: c.plan, component, earlier, edit }))
  // The Code tab streamed the attempt, so it's told what's stored again.
  if ("failed" in result) return failComponentEdit(c, component.name, verified)

  const file = { path: current.path, content: result.code }
  await c.log.flush()
  const plan = await c.deps.saveComponent(c.project.id, {
    put: [file],
    pending: componentRewritten(component.name, { previousCode: verified.content, checked: [], fixRounds: 0 }),
  })
  c.log.emit({ type: "site-files", put: [file], removed: [] })
  c.log.emit({ type: "site-plan", plan })
  await c.deps.runner.sync(c.project.id, [file])
  return true
}

/**
 * Renders the built pages that import the changed component, up to MAX_COMPONENT_CHECKS per step, carrying on from
 * the ones already passed. Pages still waiting in this round are checked in their own stages, with the new component.
 * A page that fails gets the component fixed, up to MAX_PAGE_FIX_ROUNDS, and the pages are checked again from the first.
 */
async function checkComponentEdit(c: Step, component: SiteComponent, rewrite: SiteComponentRewrite, current: SiteFile) {
  const name = component.name
  const restore = { path: current.path, content: rewrite.previousCode }
  const importers = c.pages
    .filter((row) => row.status === "done" && !rewrite.checked.includes(row.pageId))
    .sort((a, b) => a.position - b.position)
    .map((row) => ({ row, relevant: pageRelevantFiles(pageFilePath(row), c.files) }))
    .filter(({ relevant }) => relevant.includes(current.path))

  const saveRewrite = async (next: SiteComponentRewrite) => {
    await c.log.flush()
    const plan = await c.deps.saveComponent(c.project.id, { pending: componentRewritten(name, next) })
    c.log.emit({ type: "site-plan", plan })
  }
  if (importers.length === 0) {
    await c.log.flush()
    const plan = await c.deps.saveComponent(c.project.id, { pending: componentDone(name) })
    c.log.emit({ type: "site-plan", plan })
    return true
  }
  if (c.build.vmUnavailable) return failComponentEdit(c, name, restore)
  if (!(await vmRunning(c))) return true

  const batch = importers.slice(0, MAX_COMPONENT_CHECKS)
  const checked = [...rewrite.checked]
  const progress = () => (checked.length > rewrite.checked.length ? saveRewrite({ ...rewrite, checked }) : Promise.resolve())
  let failure: { row: SitePageRow; problem: string } | null = null
  try {
    const paths = new Set(batch.flatMap(({ relevant }) => relevant))
    if (!(await c.deps.runner.sync(c.project.id, c.files.filter((file) => paths.has(file.path))))) return waitForVm(c)
    for (const { row, relevant } of batch) {
      // Too little of the step left for another render: the next delivery carries on from the pages passed. Without
      // one passed, that counts as a wait, so it can't repeat for ever.
      if (c.time.timeLeftMs() < MIN_CHECK_MS) {
        if (checked.length === rewrite.checked.length) return waitForVm(c)
        await progress()
        await vmAnswered(c)
        return true
      }
      c.log.emit(statusEvent("checkingPage", { name: row.name }))
      const check = await c.deps.checkPage(c.project.id, row.path, relevant)
      if (!check.ok && check.retry) {
        await progress()
        return waitForVm(c)
      }
      if (!check.ok) {
        failure = { row, problem: check.problem }
        break
      }
      checked.push(row.pageId)
    }
  } catch (error) {
    if (!(error instanceof SiteNotRunningError)) throw error
    await progress()
    return waitForVm(c)
  }

  if (!failure) {
    if (checked.length - rewrite.checked.length < importers.length) {
      await saveRewrite({ ...rewrite, checked })
    } else {
      await c.log.flush()
      const plan = await c.deps.saveComponent(c.project.id, { pending: componentDone(name) })
      c.log.emit({ type: "site-plan", plan })
    }
    await vmAnswered(c)
    return true
  }

  if (rewrite.fixRounds >= MAX_PAGE_FIX_ROUNDS) {
    await failComponentEdit(c, name, restore)
    await vmAnswered(c)
    return true
  }
  // As with a page: the next delivery checks again and fixes from the start of its time, counted as a wait.
  if (c.time.timeLeftMs() < MIN_WRITE_MS) {
    await progress()
    return waitForVm(c)
  }

  c.log.emit(statusEvent("fixingPage", { name }))
  const stream = streamFile(c, { path: current.path, streamId: siteComponentStreamId(name), name, kind: "component" })
  let fixed: string | null
  try {
    fixed = await c.deps.writers.fix({
      ...writing(c, current.path, c.files, name),
      onDelta: stream.onDelta,
      onRewrite: stream.onRewrite,
      code: current.content,
      problem: `The ${failure.row.name} page (${failure.row.path}) imports this component, and it broke after the component changed:\n${failure.problem}`,
    })
  } catch (error) {
    throwIfLost(c, error)
    console.error(`Fixing the site component ${name} failed`, error)
    fixed = null
  } finally {
    stream.end()
  }
  if (fixed === null) {
    await failComponentEdit(c, name, restore)
    await vmAnswered(c)
    return true
  }

  const file = { path: current.path, content: fixed }
  await c.log.flush()
  const plan = await c.deps.saveComponent(c.project.id, {
    put: [file],
    pending: componentRewritten(name, { previousCode: rewrite.previousCode, checked: [], fixRounds: rewrite.fixRounds + 1 }),
  })
  await vmAnswered(c)
  c.log.emit({ type: "site-files", put: [file], removed: [] })
  c.log.emit({ type: "site-plan", plan })
  await c.deps.runner.sync(c.project.id, [file])
  return true
}

// ---- Server routes ----

/**
 * The context a route is written and checked with, as the VM runs it: the credential names credentialNamesOf gives
 * (siteCredentialNames), and the hosts siteServiceHosts gives. A service the route uses that isn't connected yet
 * still names its own hosts, which the VM allows once it is; until then the route answers not_connected first.
 */
async function serverRouteContext(
  c: Step,
  route: SiteServerRoute,
  edit: { current: string | null; request: string | null },
): Promise<{ ctx: SiteServerRouteContext; connected: string[] }> {
  const [definitions, summaries] = await Promise.all([c.deps.services.definitions(c.project.id), c.deps.services.summaries(c.project.id)])
  const names = new Set(credentialNamesOf(definitions).map((credential) => credential.name))
  const stored = new Map(c.files.map((file) => [file.path, file.content]))
  const ctx: SiteServerRouteContext = {
    plan: c.plan,
    route,
    ...edit,
    services: definitions
      .filter((definition) => route.services.includes(definition.slug))
      .map((definition) => {
        const service = serviceContext(definition)
        return {
          ...service,
          credentialNames: service.credentialNames.filter((name) => names.has(name)),
          allowedHosts: siteServiceHosts([{ status: "connected", allowedHosts: definition.allowedHosts }], null),
        }
      }),
    // As stored with the site's files, which the gate's formatter may have changed since the helper was saved.
    helpers: c.serverRows
      .filter((row) => row.kind === "helper" && (stored.has(row.path) || row.code !== null))
      .map((row) => ({ path: row.path, code: stored.get(row.path) ?? row.code! })),
    allowedHosts: siteServiceHosts(summaries, c.plan),
  }
  return { ctx, connected: summaries.filter((service) => service.status === "connected").map((service) => service.slug) }
}

/** A route or helper a round of changes saved, with its code before: the first save of a round keeps its entry. */
const serverBuilt =
  (path: string, entry: SiteServerBuilt): SitePendingUpdate =>
  (pending) =>
    pending && (own(pending.serverBuilt, path) ? pending : { ...pending, serverBuilt: { ...pending.serverBuilt, [path]: entry } })

/**
 * Writes one server route and the helpers it needs, checks it and tries it once in the VM, as a mobile build's
 * buildServerRouteStep does. A route that passes is saved with the site's files and written to the VM; one that
 * can't be written is failed, and the build carries on to the pages. In a round of changes, a route that had code
 * is changed from it when it has a request (`pendingChanges.serverRoutes`), and one whose change can't be written or
 * fails its try keeps that code: it stays done, its change still queued, as an edited page keeps its old version.
 * Each save notes the code it replaced (`pendingChanges.serverBuilt`), so a failed quality gate can put it back.
 */
async function serverRouteStep(c: Step, path: string) {
  const { deps, log, project } = c
  const route = (c.plan.serverRoutes ?? []).find((candidate) => candidate.path === path)!
  const changes = c.plan.pendingChanges
  const storedCode = (file: string) => c.files.find((candidate) => candidate.path === file)?.content ?? null
  const queued = own(changes?.serverRoutes, path)
  const row = c.serverRows.find((candidate) => candidate.path === path)
  const previous = changes ? (storedCode(path) ?? row?.code ?? null) : null
  const request = queued?.trim() || null
  /** The round's note of a save, as the store's last argument, or none outside a round of changes. */
  const noted = (file: string, before: string | null, text = "", selfTest: SiteServerBuilt["previousSelfTest"] = null): [SitePendingUpdate] | [] =>
    changes ? [serverBuilt(file, { request: text, previousCode: before, ...(selfTest ? { previousSelfTest: selfTest } : {}) })] : []
  // The row keeps the self-test of the code it had while the route is written again (startEdit).
  const previousSelfTest = previous !== null ? selfTestOf(row) : null

  // A route with code keeps its self-test on its row while it's written again, so it keeps it if the change doesn't work.
  const writing = previous !== null ? await deps.serverRoutes.startEdit(project.id, path) : await deps.serverRoutes.setStatus(project.id, path, "generating")
  log.emit({ type: "server-route", route: toProjectServerRoute({ ...writing, code: null, selfTest: null, selfTestDetail: null }) })
  log.emit(statusEvent("writingServerFunction", { name: route.purpose }))

  /** The code a route whose change didn't work keeps, or null when it had none and fails. */
  let kept = null as string | null
  const unchanged = () => {
    kept = previous
    return deps.serverRoutes.setStatus(project.id, path, previous !== null ? "done" : "failed")
  }
  let saved: ServerRoute
  try {
    const edit = { current: request && previous !== null ? previous : null, request }
    const [{ ctx, connected }, backend] = await Promise.all([serverRouteContext(c, route, edit), deps.backend.status(project.id, project.userId)])
    /** Calls the route once in the VM as a dry run, after the tests of the helpers it imports. Free. */
    const tryRoute = (code: string, testBody: Record<string, unknown>) => {
      log.emit(statusEvent("tryingServerFunction"))
      return deps.trySiteRoute({
        projectId: project.id,
        userId: project.userId,
        route,
        code,
        testBody,
        helpers: ctx.helpers,
        connectedServices: connected,
        backendConnected: backend.state === "ready",
        budgetMs: Math.min(SELF_TEST_BUDGET_MS, c.time.timeLeftMs()),
      })
    }
    const result = await deps.buildServerRoute(ctx, {
      signal: c.time.signal,
      saveHelper: async (helperPath, purpose, code) => {
        const file = { path: helperPath, content: code }
        await log.flush()
        await deps.serverRoutes.saveHelper(project.id, helperPath, purpose, code, ...noted(helperPath, storedCode(helperPath)))
        log.emit({ type: "site-files", put: [file], removed: [] })
        await syncQuietly(c, [file])
      },
      onChecking: () => log.emit(statusEvent("checkingServerFunction")),
      selfTest: { run: tryRoute, timeLeftMs: c.time.timeLeftMs },
    })
    await log.flush()

    // A first build keeps a route that failed its try, as mobile does; a change to working code doesn't replace it.
    if ("code" in result && !(previous !== null && result.selfTest?.status === "failed")) {
      saved = await deps.serverRoutes.finish(project.id, path, result.code, result.selfTest ?? null, ...noted(path, previous, queued ?? "", previousSelfTest))
    } else {
      console.error(`Writing the site's server route ${path} failed`, "code" in result ? result.selfTest : result.problems)
      saved = await unchanged()
    }
  } catch (error) {
    throwIfLost(c, error)
    console.error(`Writing the site's server route ${path} failed`, error)
    saved = await unchanged()
  }
  // After the try, so a sync that throws can't fail a route whose save committed.
  if (kept !== null) {
    // Its try left the attempt in the VM, so the code it keeps goes back there.
    await syncQuietly(c, [{ path, content: kept }])
  } else if (saved.status === "done" && saved.code !== null) {
    const file = { path, content: saved.code }
    log.emit({ type: "site-files", put: [file], removed: [] })
    await syncQuietly(c, [file])
  } else {
    // Its try may have left an attempt in the VM, which the stored files don't have.
    await removeInVm(c, [path])
  }
  log.emit({ type: "server-route", route: toProjectServerRoute(saved) })
  return true
}

/** The purposes of the planned routes that aren't built, after `failed` (rows the gate just failed or put back). */
function unbuiltRoutes(c: Step, failed: ServerRoute[] = []): string[] {
  const rows = c.serverRows.map((row) => failed.find((other) => other.path === row.path) ?? row)
  return (c.plan.serverRoutes ?? [])
    .filter((route) => rows.some((row) => row.path === route.path && row.status !== "done"))
    .map((route) => route.purpose)
}

/** The purposes of the routes that kept their old code in this round: built, with their change still queued. */
function keptServerRoutes(c: Step, pending: SitePendingChanges, changed: ServerRoute[]): string[] {
  const rows = c.serverRows.map((row) => changed.find((other) => other.path === row.path) ?? row)
  return (c.plan.serverRoutes ?? [])
    .filter((route) => own(pending.serverRoutes, route.path) !== undefined && rows.some((row) => row.path === route.path && row.status === "done"))
    .map((route) => route.purpose)
}

/**
 * The round's server files that the quality gate blamed leave `serverBuilt`, and each route among them has its change
 * queued again, so a retry makes it again, as a page handed back does.
 */
const serverHandedBack =
  (paths: string[]): SitePendingUpdate =>
  (pending) => {
    if (!pending) return pending
    let serverBuiltLeft = pending.serverBuilt
    const serverRoutes = { ...pending.serverRoutes }
    for (const path of paths) {
      const entry = own(pending.serverBuilt, path)
      serverBuiltLeft = without(serverBuiltLeft, path)
      if (entry && SITE_API_ROUTE_FILE.test(path)) serverRoutes[path] = entry.request
    }
    return { ...pending, serverBuilt: serverBuiltLeft, ...(Object.keys(serverRoutes).length > 0 ? { serverRoutes } : {}) }
  }

/**
 * Fails what the quality gate blamed among the server code: each route waits to be written again, and each helper
 * goes, with their files, from the store and the VM. In a round of changes, a route or helper that had code before
 * the round gets that code back instead, in the store and the VM, a route as done with its change queued again; one
 * the round made goes. What a finish run before has handed back already is left alone. Returns the routes' rows and
 * what the round of changes now is.
 */
async function failBlamedServer(c: Step, blamed: SiteServerBlame): Promise<{ rows: ServerRoute[]; handBack: SitePendingUpdate }> {
  await c.log.flush()
  const changes = c.plan.pendingChanges
  const entry = (path: string) => own(changes?.serverBuilt, path)
  const handled = changes ? [...blamed.routes, ...blamed.helpers].filter((path) => entry(path) !== undefined) : []
  const restore: RestoredServerFile[] = handled.flatMap((path) => {
    const { previousCode, previousSelfTest } = entry(path)!
    return previousCode === null ? [] : [{ path, content: previousCode, ...(previousSelfTest ? { selfTest: previousSelfTest } : {}) }]
  })
  const restored = new Set(restore.map((file) => file.path))
  const toFail = (paths: string[]) => paths.filter((path) => handled.includes(path) && !restored.has(path))
  const fail: SiteServerBlame = changes ? { routes: toFail(blamed.routes), helpers: toFail(blamed.helpers) } : blamed
  if (changes && handled.length === 0) return { rows: [], handBack: (pending) => pending }

  const handBack = serverHandedBack(handled)
  const rows = changes
    ? await c.deps.serverRoutes.fail(c.project.id, fail, { files: restore, pending: handBack })
    : await c.deps.serverRoutes.fail(c.project.id, fail)
  const stored = new Set(c.files.map((file) => file.path))
  const gone = [...fail.routes, ...fail.helpers]
  const removed = gone.filter((path) => stored.has(path))
  const put = restore.map(({ path, content }) => ({ path, content }))
  if (removed.length > 0 || put.length > 0) c.log.emit({ type: "site-files", put, removed })
  await removeInVm(c, gone)
  if (put.length > 0) await syncQuietly(c, put)
  for (const row of rows) c.log.emit({ type: "server-route", route: toProjectServerRoute(row) })
  return { rows, handBack: changes ? handBack : (pending) => pending }
}

// ---- Pages ----

/**
 * Puts back the code an edited page had before this round, in the store, the VM and the Code tab. The page reads as
 * built, with its old version, and its edit stays queued, so a retry makes it again. `pending` changes the round in
 * the same save.
 */
async function restorePage(c: Step, row: SitePageRow, path: string, pending?: SitePendingUpdate): Promise<SitePageRow> {
  const file = { path, content: row.previousCode! }
  await c.log.flush()
  const kept = await c.deps.pages.save(
    c.project.id,
    row.pageId,
    { status: "done", stage: "done", reviewNotes: null },
    { put: [file], ...(pending ? { pending } : {}) },
  )
  c.log.emit({ type: "site-files", put: [file], removed: [] })
  await syncQuietly(c, [file])
  c.log.emit({ type: "page", page: toProjectPage(kept, file.content) })
  return kept
}

/**
 * Fails a page: its file goes from the store and the VM, so the site never serves half a page. A page being rebuilt
 * for an edit gets its old code back instead.
 */
async function failPage(c: Step, row: SitePageRow, path: string) {
  if (row.previousCode !== null) {
    await restorePage(c, row, path)
    return true
  }
  const removed = c.files.some((file) => file.path === path) ? [path] : []
  await c.log.flush()
  const failed = await c.deps.pages.save(c.project.id, row.pageId, { status: "failed" }, { remove: removed })
  if (removed.length > 0) {
    c.log.emit({ type: "site-files", put: [], removed })
    await removeInVm(c, removed)
  }
  c.log.emit({ type: "page", page: toProjectPage(failed, null) })
  return true
}

async function writePage(c: Step, row: SitePageRow, page: PlannedPage) {
  const path = pageFilePath(page)
  const generating = await c.deps.pages.set(c.project.id, row.pageId, { status: "generating" })
  c.log.emit({ type: "page", page: toProjectPage(generating, null) })
  c.log.emit(statusEvent("designingPage", { name: page.name, position: row.position + 1, total: c.plan.pages.length }))

  const stream = streamFile(c, { path, streamId: page.id, name: page.name, kind: "page" }, () =>
    c.log.emit(statusEvent("polishingPage", { name: page.name })),
  )
  // An edited page is changed from its current code, which is also the look to keep, so it needs no style reference.
  const edit = pageEditOf(c, row, path)
  // Designing shows until the code starts, as on mobile.
  let started = false
  let result: Awaited<ReturnType<typeof writeSiteFile>>
  try {
    result = await c.deps.writers.write("page", {
      ...writing(c, path, c.files, page.name),
      prompt: sitePagePrompt({
        plan: c.plan,
        page,
        components: componentFiles(c),
        styleReference: edit ? null : trimStyleReference(styleReferenceOf(c, row.pageId)),
        edit,
      }),
      onDelta: (delta) => {
        if (!started) c.log.emit(statusEvent("writingPage", { name: page.name }))
        started = true
        stream.onDelta(delta)
      },
      onRewrite: stream.onRewrite,
    })
  } catch (error) {
    throwIfLost(c, error)
    console.error(`Writing the page "${page.name}" failed`, error)
    result = { failed: [] }
  } finally {
    stream.end()
  }
  if ("failed" in result) return failPage(c, generating, path)

  const file = { path, content: result.code }
  // Style problems left after the rewrite go to the design review.
  const reviewNotes = result.style.length > 0 ? result.style.join("\n") : null
  await c.log.flush()
  await c.deps.pages.save(c.project.id, row.pageId, { stage: "check", reviewNotes }, { put: [file] })
  c.log.emit({ type: "site-files", put: [file], removed: [] })
  await c.deps.runner.sync(c.project.id, [file])
  return true
}

/** Opens the page in the running site. A page that fails gets a fix, up to MAX_PAGE_FIX_ROUNDS. */
async function checkPageStep(c: Step, row: SitePageRow, page: PlannedPage) {
  const path = pageFilePath(page)
  const current = c.files.find((file) => file.path === path)
  if (!current) return failPage(c, row, path)
  if (!(await vmRunning(c))) return true

  c.log.emit(statusEvent("checkingPage", { name: page.name }))
  const relevant = pageRelevantFiles(path, c.files)
  let problem: string
  try {
    if (!(await c.deps.runner.sync(c.project.id, c.files.filter((file) => relevant.includes(file.path))))) return waitForVm(c)
    const check = await c.deps.checkPage(c.project.id, page.path, relevant)
    if (!check.ok && check.retry) return waitForVm(c)
    if (check.ok) {
      await c.log.flush()
      await c.deps.pages.set(c.project.id, row.pageId, { stage: "review" })
      await vmAnswered(c)
      return true
    }
    problem = check.problem
  } catch (error) {
    if (error instanceof SiteNotRunningError) return waitForVm(c)
    throw error
  }

  if (row.fixRounds >= MAX_PAGE_FIX_ROUNDS) {
    await failPage(c, row, path)
    await vmAnswered(c)
    return true
  }
  // Not enough of the step is left for the fix: the next delivery checks again and fixes from the start of its time.
  // This counts as a wait, so it can't repeat for ever.
  if (c.time.timeLeftMs() < MIN_WRITE_MS) return waitForVm(c)

  c.log.emit(statusEvent("fixingPage", { name: page.name }))
  const stream = streamFile(c, { path, streamId: page.id, name: page.name, kind: "page" })
  let fixed: string | null
  try {
    fixed = await c.deps.writers.fix({
      ...writing(c, path, c.files, page.name),
      onDelta: stream.onDelta,
      onRewrite: stream.onRewrite,
      code: current.content,
      problem,
    })
  } catch (error) {
    throwIfLost(c, error)
    console.error(`Fixing the page "${page.name}" failed`, error)
    fixed = null
  } finally {
    stream.end()
  }
  if (fixed === null) {
    await failPage(c, row, path)
    await vmAnswered(c)
    return true
  }

  const file = { path, content: fixed }
  await c.log.flush()
  await c.deps.pages.save(c.project.id, row.pageId, { stage: "check", fixRounds: row.fixRounds + 1 }, { put: [file] })
  await vmAnswered(c)
  c.log.emit({ type: "site-files", put: [file], removed: [] })
  await c.deps.runner.sync(c.project.id, [file])
  return true
}

/** Said in the design review's rewrite of a page changed at the owner's request, whose words are theirs to change. */
const KEEP_EDITED_WORDS = "This page was just changed at the owner's request: keep its words exactly as they are, and apply only the fixes to its layout and style."

/**
 * The page's own prompt without its closing line, the current code, then the fixes asked for as a rewrite. `edited`:
 * the page was just changed for the owner, so its words stay.
 */
function polishPrompt(pagePrompt: string, code: string, fixes: string[], edited = false) {
  const intro = pagePrompt.replace(/\s*Write the complete file now\.\s*$/, "")
  const file = code.endsWith("\n") ? code : `${code}\n`
  return `${intro}

# The current file
${file}
${edited ? `${KEEP_EDITED_WORDS}\n` : ""}${rewriteRequest(fixes, code.includes("data:image/svg+xml"))}`
}

/**
 * The design review, and one rewrite with its fixes. The rewrite is kept only when it renders in the running site;
 * otherwise the checked code stays. Either way the page is done.
 */
async function reviewPageStep(c: Step, row: SitePageRow, page: PlannedPage) {
  const path = pageFilePath(page)
  const current = c.files.find((file) => file.path === path)
  if (!current) return failPage(c, row, path)

  const styleReference = styleReferenceOf(c, row.pageId)
  // Without the VM a rewrite couldn't be tried, so it would only be thrown away: the checked page finishes as it is.
  let fixes: string[] = []
  if (!c.build.vmUnavailable) {
    c.log.emit(statusEvent("reviewingPage", { name: page.name }))
    fixes = await c.deps.writers.review({
      plan: c.plan,
      page,
      code: current.content,
      styleReference,
      problems: (row.reviewNotes ?? "").split("\n").filter((line) => line.trim() !== ""),
      signal: c.time.signal,
    })
    if (c.log.signal.aborted) throw new BuildLostError()
  }

  let kept = current.content
  let applied: string[] = []
  let put: SiteFile[] = []
  let checked = false
  if (fixes.length > 0 && c.time.timeLeftMs() >= MIN_WRITE_MS) {
    c.log.emit(statusEvent("polishingPage", { name: page.name }))
    const stream = streamFile(c, { path, streamId: page.id, name: page.name, kind: "page" })
    let polished: string | null = null
    try {
      const result = await c.deps.writers.write("page", {
        ...writing(c, path, c.files, page.name),
        prompt: polishPrompt(
          sitePagePrompt({ plan: c.plan, page, components: componentFiles(c), styleReference: trimStyleReference(styleReference) }),
          current.content,
          fixes,
          own(c.plan.pendingChanges?.edits, row.pageId) !== undefined,
        ),
        onDelta: stream.onDelta,
        onRewrite: stream.onRewrite,
      })
      if ("code" in result) polished = result.code
    } catch (error) {
      throwIfLost(c, error)
      console.error(`Polishing the page "${page.name}" failed`, error)
    } finally {
      stream.end()
    }

    const tried = polished === null ? "no-vm" : await rendersInVm(c, page, { path, content: polished })
    checked = tried !== "no-vm"
    if (polished !== null && tried === "renders") {
      kept = polished
      applied = fixes
    } else {
      await syncQuietly(c, [current])
    }
    // The Code tab streamed the rewrite, so it's told what's stored either way.
    put = [{ path, content: kept }]
  }

  await c.log.flush()
  // In a round of changes, the page's edit leaves the queue in the same save. Its old code stays on the row until the
  // round ends, so a failed quality gate can still put it back.
  const done = await c.deps.pages.save(
    c.project.id,
    row.pageId,
    { status: "done", stage: "done", reviewNotes: applied.length > 0 ? applied.join("\n") : null },
    { put, ...(c.plan.pendingChanges ? { pending: pageBuilt(row.pageId) } : {}) },
  )
  if (checked) await vmAnswered(c)
  if (put.length > 0) c.log.emit({ type: "site-files", put, removed: [] })
  c.log.emit({ type: "page", page: toProjectPage(done, kept) })
  return true
}

/** Whether `file` renders in the running site, or "no-vm" when there was no VM to try it in. */
async function rendersInVm(c: Step, page: PlannedPage, file: SiteFile): Promise<"renders" | "fails" | "no-vm"> {
  try {
    if (!(await c.deps.runner.sync(c.project.id, [file]))) return "no-vm"
    const files = [...c.files.filter((other) => other.path !== file.path), file]
    const check = await c.deps.checkPage(c.project.id, page.path, pageRelevantFiles(file.path, files))
    if (check.ok) return "renders"
    return check.retry ? "no-vm" : "fails"
  } catch (error) {
    if (error instanceof SiteNotRunningError) return "no-vm"
    throw error
  }
}

async function syncQuietly(c: Step, files: SiteFile[]) {
  try {
    await c.deps.runner.sync(c.project.id, files)
  } catch (error) {
    if (!(error instanceof SiteNotRunningError)) throw error
  }
}

async function pageStep(c: Step, pageId: string, stage: "write" | "check" | "review") {
  const row = c.pages.find((candidate) => candidate.pageId === pageId)!
  const page = c.plan.pages.find((candidate) => candidate.id === pageId)
  if (!page) throw new Error(`Page ${JSON.stringify(pageId)} isn't in the plan.`)
  if (stage === "write") return writePage(c, row, page)
  if (stage === "check") return checkPageStep(c, row, page)
  return reviewPageStep(c, row, page)
}

// ---- The quality gate ----

/** One gate command per delivery, from where the gate is. */
async function gateStep(c: Step) {
  if (!(await vmRunning(c))) return true
  const step = nextGateStep(c.build.gateStep, { build: false })
  if (step === null) {
    await c.log.flush()
    await c.deps.build.update(c.log.buildId, { gatePassed: true })
    return true
  }

  c.log.emit(statusEvent("checkingSiteQuality"))
  let result: Awaited<ReturnType<typeof runGateStep>>
  try {
    result = await c.deps.runGateStep(c.project.id, step, { build: false, plan: c.plan })
  } catch (error) {
    if (error instanceof SiteNotRunningError) return waitForVm(c)
    throw error
  }
  if (!result.ok && result.retry) return waitForVm(c)

  if (result.ok && step === "format") {
    // The formatter saves the files it changed.
    const before = new Map(c.files.map((file) => [file.path, file.content]))
    const changed = (await c.deps.files.list(c.project.id)).filter((file) => before.get(file.path) !== file.content)
    if (changed.length > 0) c.log.emit({ type: "site-files", put: changed, removed: [] })
  }
  await c.log.flush()
  // The command ran, so the VM answered: its waits count from zero again, in the same update.
  if (result.ok) {
    await c.deps.build.update(c.log.buildId, {
      gateStep: step,
      ...(nextGateStep(step, { build: false }) === null ? { gatePassed: true } : {}),
      vmWaits: 0,
    })
  } else {
    await c.deps.build.update(c.log.buildId, { gateFailure: { step: result.step, output: result.output }, vmWaits: 0 })
  }
  return true
}

/** Where a gate fix's file streams: its page, or its component. */
function writingFileOf(c: Step, path: string): SiteWritingFile | null {
  const kind = siteFileKind(path, c.plan)
  if (kind === "page") {
    const page = c.plan.pages.find((candidate) => pageFilePath(candidate) === path)!
    return { path, streamId: page.id, name: page.name, kind }
  }
  if (kind === "component") {
    const component = c.plan.components.find((candidate) => siteComponentPath(candidate) === path)!
    return { path, streamId: siteComponentStreamId(component.name), name: component.name, kind }
  }
  return null
}

/** Fixes the agent's files the gate's output names, then runs the gate again from its first command. */
async function gateFixStep(c: Step) {
  const failure = c.build.gateFailure!
  c.log.emit(statusEvent("fixingSiteQuality"))
  const targets = filesInOutput(failure.output, agentWrittenPaths(c.files, c.plan))
    .map((path) => writingFileOf(c, path))
    .filter((file): file is SiteWritingFile => file !== null)
    .slice(0, MAX_GATE_FIX_FILES)

  if (targets.length === 0) {
    // Nothing of the agent's to fix, so another round wouldn't change anything: the build finishes.
    await c.log.flush()
    await c.deps.build.update(c.log.buildId, { gateRounds: MAX_GATE_FIX_ROUNDS })
    return true
  }

  let files = c.files
  for (const target of targets) {
    if (c.time.timeLeftMs() < MIN_WRITE_MS) break
    const current = files.find((file) => file.path === target.path)!
    const stream = streamFile(c, target)
    let fixed: string | null
    try {
      fixed = await c.deps.writers.fix({
        ...writing(c, target.path, files, target.name),
        onDelta: stream.onDelta,
        onRewrite: stream.onRewrite,
        code: current.content,
        problem: `The site's ${failure.step} check failed:\n${failure.output}`,
      })
    } catch (error) {
      throwIfLost(c, error)
      console.error(`Fixing ${target.path} for the quality gate failed`, error)
      fixed = null
    } finally {
      stream.end()
    }
    if (fixed === null) continue
    const file = { path: target.path, content: fixed }
    await c.log.flush()
    await c.deps.files.put(c.project.id, [file])
    c.log.emit({ type: "site-files", put: [file], removed: [] })
    await syncQuietly(c, [file])
    files = files.map((other) => (other.path === file.path ? file : other))
  }

  await c.log.flush()
  await c.deps.build.update(c.log.buildId, { gateRounds: c.build.gateRounds + 1, gateFailure: null, gateStep: null })
  return true
}

// ---- The end ----

/**
 * Brings the CloudHike backend of a build where nothing failed up to date, as a mobile build does. Deploying can take
 * minutes, so it gets a step of its own: the first finish says so, notes it in the plan and asks for another step
 * ("next-step"), and the finish after sets it up, which is safe to repeat. A setup that fails never fails the build.
 * Otherwise, what the summary says of the site's data.
 */
async function finishBackend(c: Step, clean: boolean): Promise<SiteBackendNote | "next-step" | null> {
  if (!clean) return null
  if (!(await c.deps.backend.isLinked(c.project))) return c.plan.backend ? "cloud" : "local"
  c.log.emit(statusEvent("settingUpBackend"))
  if (c.plan.buildSteps?.backendBuild !== c.log.buildId) {
    await c.log.flush()
    const plan = await c.deps.mergePlan(c.project.id, {
      buildSteps: { foundation: true, shell: true, ...c.plan.buildSteps, backendBuild: c.log.buildId },
    })
    c.log.emit({ type: "site-plan", plan })
    return "next-step"
  }
  let result: Awaited<ReturnType<typeof setUpBackend>>
  try {
    result = await c.deps.backend.setUp(c.project, { emit: (event) => c.log.emit(event) })
  } catch (error) {
    throwIfLost(c, error)
    console.error(`Setting up the backend of ${c.project.id} at the end of its build failed`, error)
    result = { ok: false, message: translatorFor(chatLocale(c.project), "errors")("backendSetupFailed") }
  }
  await c.log.flush()
  if (!result.ok) return { ok: false, message: result.message }
  return result.skippedUnique?.length ? { ok: true, skippedUnique: result.skippedUnique } : { ok: true }
}

/** The backend sentence a summary says: none for a site with no data, such as a brochure site. */
const backendSaid = (c: Step, note: SiteBackendNote | null) => (c.plan.collections.length > 0 ? note : null)

async function finishStep(c: Step) {
  const { deps, project, plan, build } = c
  /** A round of changes, as it stands once finish has handed back what failed. */
  const changes = plan.pendingChanges
  let pending = changes
  const failedNow: SitePageRow[] = []
  const restored: SitePageRow[] = []
  const removed: string[] = []
  const stored = new Set(c.files.map((file) => file.path))

  if (build.vmUnavailable) {
    // An edited page still waiting keeps the version it had.
    for (const row of c.pages.filter((row) => isWaiting(row) && row.previousCode !== null)) {
      restored.push(await restorePage(c, row, pageFilePath(row)))
    }
    await c.log.flush()
    const waiting = await deps.pages.failWaiting(project.id)
    const paths = waiting.map((row) => pageFilePath(row)).filter((path) => stored.has(path))
    await deps.files.remove(project.id, paths)
    failedNow.push(...waiting)
    removed.push(...paths)
  }

  // The gate still failed after its fixes: each finished page that the output names, by its file or one it imports,
  // failed, and so did each server route or helper it names (siteServerBlame). Pages never import server code, so a
  // failure only in server code fails its routes and blames no page. Which pages and routes those are is saved before
  // any is failed, so a finish run again after an interruption, when their files are gone, makes the same choice.
  const gateFailure = build.gatePassed ? null : build.gateFailure
  let blamed = gateFailure?.blamedPageIds ?? []
  let blamedServer: SiteServerBlame = gateFailure?.blamedServer ?? { routes: [], helpers: [] }
  if (gateFailure && !gateFailure.blamedPageIds) {
    const named = filesInOutput(gateFailure.output, agentWrittenPaths(c.files, plan))
    // In a round of changes only what it built can be to blame: a page, route or helper it didn't touch passed before.
    const builtNow = (row: SitePageRow) => !changes || own(changes.built, row.pageId) !== undefined
    blamed = c.pages
      .filter((row) => row.status === "done" && builtNow(row) && pageRelevantFiles(pageFilePath(row), c.files).some((file) => named.includes(file)))
      .map((row) => row.pageId)
    blamedServer = changes ? siteChangeServerBlame(named, c.files, new Set(Object.keys(changes.serverBuilt ?? {}))) : siteServerBlame(named, c.files)
    const anyServer = blamedServer.routes.length + blamedServer.helpers.length > 0
    await c.log.flush()
    await deps.build.update(c.log.buildId, { gateFailure: { ...gateFailure, blamedPageIds: blamed, ...(anyServer ? { blamedServer } : {}) } })
  }
  const serverBlamed = blamedServer.routes.length + blamedServer.helpers.length > 0
  const gateServer = serverBlamed ? await failBlamedServer(c, blamedServer) : null
  const gateFailedRoutes = gateServer?.rows ?? []
  if (gateServer) pending = gateServer.handBack(pending)
  // Only server code was to blame, and it's gone now: the gate runs once more, so a page error the output's length
  // cut off is still found and blamed. Its rounds go past the fixes' maximum, so no fix starts and this never repeats.
  if (serverBlamed && blamed.length === 0 && !build.vmUnavailable && build.gateRounds <= MAX_GATE_FIX_ROUNDS) {
    await c.log.flush()
    await deps.build.update(c.log.buildId, { gateStep: null, gateFailure: null, gateRounds: GATE_RERUN_ROUNDS })
    return true
  }
  if (gateFailure) {
    for (const row of c.pages) {
      if (row.status !== "done" || !blamed.includes(row.pageId)) continue
      const path = pageFilePath(row)
      // An edited page goes back to the code it had, with its edit queued again; a new page goes, as in a first build.
      if (row.previousCode !== null) {
        const handBack = pageHandedBack(row.pageId)
        restored.push(await restorePage(c, row, path, handBack))
        pending = handBack(pending)
        continue
      }
      await c.log.flush()
      failedNow.push(await deps.pages.save(project.id, row.pageId, { status: "failed" }, { remove: [path] }))
      removed.push(path)
    }
  }
  if (removed.length > 0) {
    c.log.emit({ type: "site-files", put: [], removed })
    await removeInVm(c, removed)
  }
  for (const row of failedNow) c.log.emit({ type: "page", page: toProjectPage(row, null) })

  const changed = [...failedNow, ...restored]
  const pages = c.pages
    .map((row) => changed.find((other) => other.pageId === row.pageId) ?? row)
    .sort((a, b) => a.position - b.position)
  const done = pages.filter((row) => row.status === "done")
  const notDone = pages.filter((row) => row.status !== "done")
  // A server function that couldn't be built fails the build as a page does, as on mobile, and its credits go back.
  const failedRoutes = unbuiltRoutes(c, gateFailedRoutes)
  const gateUnblamed = gateFailure !== null && blamed.length === 0 && !serverBlamed
  if (pending) {
    const keptRoutes = keptServerRoutes(c, pending, gateFailedRoutes)
    return finishChanges(c, pending, { done, notDone, failedRoutes, keptRoutes, gateUnblamed, gateFailed: gateFailure !== null })
  }
  const status: ProjectStatus = notDone.length === 0 && failedRoutes.length === 0 && (build.gatePassed || done.length === 0) ? "ready" : "failed"
  const backend = await finishBackend(c, status === "ready")
  if (backend === "next-step") return true

  await c.log.flush()
  await deps.setProjectStatus(project.id, status)
  // One refund per build: a partial one that paid out would stop a later full one.
  const refunded = gateUnblamed ? await deps.refund(c.log.buildId, { all: true }) : status === "failed" ? await deps.refund(c.log.buildId) : 0

  const content = siteBuildSummary(
    {
      siteName: plan.siteName,
      done: done.map((row) => row.name),
      failed: notDone.map((row) => row.name),
      failedRoutes,
      gateFailed: gateFailure !== null,
      unavailable: status === "failed" && build.vmUnavailable,
      refunded,
      backend: backendSaid(c, backend),
    },
    chatLocale(project),
  )
  const message = await deps.saveMessage(project.id, content, status === "ready")
  c.log.emit({ type: "status", label: null })
  c.log.emit({ type: "project-status", status })
  c.log.emit({ type: "site-message", message })
  return false
}

/**
 * The end of a round of changes. It's ready when every page is built with its change, every component change passed
 * and the gate passed. Otherwise it fails, with Phase 3's refund, and only what failed stays queued for a retry:
 * the edits of pages that kept their old version, the component changes that didn't pass, and the new pages that
 * weren't built. A new component that couldn't be written is named, but isn't queued: its pages draw it themselves,
 * as in a first build. The summary names what changed, what was added, what kept its old version and what was removed.
 */
async function finishChanges(
  c: Step,
  pending: SitePendingChanges,
  {
    done,
    notDone,
    failedRoutes,
    keptRoutes,
    gateUnblamed,
    gateFailed,
  }: { done: SitePageRow[]; notDone: SitePageRow[]; failedRoutes: string[]; keptRoutes: string[]; gateUnblamed: boolean; gateFailed: boolean },
) {
  const { deps, project, build } = c
  const kept = done.filter((row) => own(pending.edits, row.pageId) !== undefined)
  const failedEdits = Object.keys(pending.components ?? {}).map(componentLabel)
  // A component that failed and left the queue: one this round added couldn't be added; any other couldn't be
  // changed (the site doesn't have it), which no retry would change.
  const leftQueue = (pending.failed ?? []).filter((label) => !failedEdits.includes(label))
  const notAddedComponents = leftQueue.filter((label) => pending.added.includes(label))
  const unchangedComponents = leftQueue.filter((label) => !pending.added.includes(label))
  const ok =
    notDone.length === 0 &&
    kept.length === 0 &&
    failedEdits.length === 0 &&
    unchangedComponents.length === 0 &&
    failedRoutes.length === 0 &&
    keptRoutes.length === 0
  const status: ProjectStatus = ok && (build.gatePassed || done.length === 0) ? "ready" : "failed"
  const backend = await finishBackend(c, status === "ready")
  if (backend === "next-step") return true

  await c.log.flush()
  await deps.setProjectStatus(project.id, status)
  // Refunded before the round ends, so the ledger still counts its edit.
  const refunded = gateUnblamed ? await deps.refund(c.log.buildId, { all: true }) : status === "failed" ? await deps.refund(c.log.buildId) : 0

  const names = (rows: SitePageRow[]) => rows.map((row) => row.name)
  const left: SitePendingChanges = {
    edits: pending.edits,
    components: Object.fromEntries(
      Object.entries(pending.components ?? {}).map(([name, { rewrite: _rewrite, failedBuild: _failedBuild, ...entry }]) => [name, entry]),
    ),
    // The routes that kept their old code, and those that couldn't be written, with what they were asked.
    ...(Object.keys(pending.serverRoutes ?? {}).length > 0 ? { serverRoutes: pending.serverRoutes } : {}),
    failed: failedEdits,
    added: names(notDone),
    updated: [...names(kept), ...failedEdits, ...keptRoutes],
    removed: [],
  }
  const queued = Object.keys(left.edits).length + Object.keys(left.components!).length + Object.keys(left.serverRoutes ?? {}).length + left.added.length > 0
  const failedNames = new Set([...names(notDone), ...names(kept), ...failedEdits, ...leftQueue, ...keptRoutes, ...failedRoutes])
  const content = siteChangesSummary(
    {
      added: pending.added.filter((name) => !failedNames.has(name)),
      updated: pending.updated.filter((name) => !failedNames.has(name)),
      removed: pending.removed,
      kept: [...names(kept), ...failedEdits, ...unchangedComponents, ...keptRoutes],
      notAdded: [...names(notDone), ...notAddedComponents, ...failedRoutes],
      gateFailed: gateFailed && gateUnblamed,
      unavailable: status === "failed" && build.vmUnavailable,
      refunded,
      // As on mobile, a round of changes only mentions the backend it just set up.
      backend: backend === "local" || backend === "cloud" ? null : backendSaid(c, backend),
    },
    chatLocale(project),
  )
  const message = await deps.saveMessage(project.id, content, status === "ready", status === "ready" || !queued ? null : left)
  c.log.emit({ type: "status", label: null })
  c.log.emit({ type: "project-status", status })
  c.log.emit({ type: "site-message", message })
  return false
}

/** Runs one step of a website's build with `deps`. Returns whether another step is needed. */
export function createSiteBuildStep(deps: SiteBuildDeps): (log: BuildLog, project: Project) => Promise<boolean> {
  return async (log, project) => {
    if (!isSitePlan(project.plan)) throw new Error(`Project ${project.id} has no site plan to build.`)
    const build = await deps.build.get(log.buildId)
    if (!build) throw new Error(`Build ${log.buildId} has no site build state.`)
    const [pages, files, serverRows] = await Promise.all([
      deps.pages.list(project.id),
      deps.files.list(project.id),
      ifIntegrations(() => deps.serverRoutes.list(project.id)),
    ])
    const c: Step = { deps, log, project, plan: project.plan, build, pages, files, serverRows, time: stepTime(log) }

    const next = nextSiteStep({ plan: c.plan, pages, filePaths: new Set(files.map((file) => file.path)), serverRows, build })
    switch (next.kind) {
      case "foundation":
        return foundationStep(c)
      case "shell":
        return shellStep(c)
      case "component":
        return componentStep(c, next.name)
      case "component-edit":
        return componentEditStep(c, next.name, next.stage)
      case "server-route":
        return serverRouteStep(c, next.path)
      case "page":
        return pageStep(c, next.pageId, next.stage)
      case "gate":
        return gateStep(c)
      case "gate-fix":
        return gateFixStep(c)
      case "finish":
        return finishStep(c)
    }
  }
}

/** Runs one step of a website's build. Returns whether another step is needed. */
export const runSiteBuildStep = (log: BuildLog, project: Project): Promise<boolean> => {
  configureAgents()
  return createSiteBuildStep(productionSiteBuildDeps())(log, project)
}
