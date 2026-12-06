// One step of a website's build per CloudHike Jobs delivery: the foundation, the shell, each of the site's own
// components, each page (written, opened in the site's VM, design-reviewed), one quality gate command, a gate fix, and
// the summary. What's done is kept, so a step can run again after an interruption. Server only. It never charges: the
// build was paid for when it was confirmed, and only a refund happens here.

import { eq } from "drizzle-orm"

import { db, messages, projects, type Project } from "@/db"
import { statusEvent } from "@/lib/agent-protocol"
import { stepTime } from "@/lib/agent/builder"
import { BuildLostError, type BuildLog } from "@/lib/agent/builds"
import { configureAgents } from "@/lib/agent/config"
import { getSiteBuild, updateSiteBuild } from "@/lib/agent/web/build-state"
import { siteComponentPrompt, sitePagePrompt } from "@/lib/agent/web/instructions"
import { checkPage, pageRelevantFiles } from "@/lib/agent/web/page-check"
import {
  failWaitingSitePages,
  listSitePages,
  saveSitePage,
  type SitePageRow,
  setSitePage,
  toProjectPage,
} from "@/lib/agent/web/pages-store"
import { agentWrittenPaths, filesInOutput, nextGateStep, runGateStep } from "@/lib/agent/web/quality-gate"
import { mergeSitePlan } from "@/lib/agent/web/site-plan"
import { siteBuildSummary } from "@/lib/agent/web/summary"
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
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { staleSitePaths, unbuiltPagePaths } from "@/lib/generated-site/stale"
import { deleteSiteFiles, listSiteFiles, putSiteFiles } from "@/lib/generated-site/store"
import { chatLocale } from "@/lib/i18n/server"
import { fillGeneratedImages, hasGeneratedImages } from "@/lib/imagekit"
import type { ProjectStatus } from "@/lib/projects"
import { getSiteRunner, SiteNotRunningError, type SiteRunner } from "@/lib/site-sandbox/runner"
import {
  type GateFailure,
  type GateStep,
  isSitePlan,
  pageFilePath,
  type PlannedPage,
  type SiteChatMessage,
  siteComponentPath,
  siteComponentStreamId,
  type SitePlan,
  type SiteWritingFile,
} from "@/lib/site-protocol"

export const MAX_PAGE_FIX_ROUNDS = 2
export const MAX_GATE_FIX_ROUNDS = 2
export const MAX_VM_WAITS = 5
export const VM_WAIT_MS = 60_000
export const VM_POLL_MS = 3_000

/** The most files one gate fix rewrites. */
const MAX_GATE_FIX_FILES = 3
/** A model write isn't started with less of the step left than this, so it isn't cut off halfway. */
const MIN_WRITE_MS = 90_000
const RM_TIMEOUT_MS = 10_000

export type SiteBuildSnapshot = {
  plan: SitePlan
  pages: Pick<SitePageRow, "pageId" | "position" | "status" | "stage" | "fixRounds">[]
  filePaths: ReadonlySet<string>
  build: { gateRounds: number; gatePassed: boolean; gateFailure: GateFailure | null; vmUnavailable: boolean; gateStep: GateStep | null }
}

export type SiteStep =
  | { kind: "foundation" }
  | { kind: "shell" }
  | { kind: "component"; name: string }
  | { kind: "page"; pageId: string; stage: "write" | "check" | "review" }
  | { kind: "gate" }
  | { kind: "gate-fix" }
  | { kind: "finish" }

const isWaiting = (page: Pick<SitePageRow, "status">) => page.status === "pending" || page.status === "generating"

/** What the build does next, from what's stored. */
export function nextSiteStep({ plan, pages, filePaths, build }: SiteBuildSnapshot): SiteStep {
  if (!plan.buildSteps?.foundation) return { kind: "foundation" }
  if (!plan.buildSteps.shell) return { kind: "shell" }
  const component = plan.components.find((candidate) => !filePaths.has(siteComponentPath(candidate)))
  if (component) return { kind: "component", name: component.name }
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
  build: { get: typeof getSiteBuild; update: typeof updateSiteBuild }
  mergePlan: typeof mergeSitePlan
  setProjectStatus(projectId: string, status: ProjectStatus): Promise<void>
  saveMessage(projectId: string, content: string, markHandled: boolean): Promise<SiteChatMessage>
  runner: Pick<SiteRunner, "openForBuild" | "sync" | "exec">
  checkPage: typeof checkPage
  runGateStep: typeof runGateStep
  writers: { foundation: typeof generateSiteFoundation; write: typeof writeSiteFile; fix: typeof fixSiteFile; review: typeof reviewSitePage }
  fillImages: typeof fillGeneratedImages
  refund: typeof refundUnfinishedBuild
  sleep(ms: number): Promise<void>
  now(): number
}

export function productionSiteBuildDeps(): SiteBuildDeps {
  return {
    pages: { list: listSitePages, set: setSitePage, failWaiting: failWaitingSitePages, save: saveSitePage },
    files: { list: listSiteFiles, put: putSiteFiles, remove: deleteSiteFiles },
    build: { get: getSiteBuild, update: updateSiteBuild },
    mergePlan: mergeSitePlan,
    async setProjectStatus(projectId, status) {
      await db.update(projects).set({ status }).where(eq(projects.id, projectId))
    },
    saveMessage(projectId, content, markHandled) {
      return db.transaction(async (tx) => {
        // Everything asked for so far is done. This message says what was, so later requests can still refer to it.
        if (markHandled) await tx.update(messages).set({ handled: true }).where(eq(messages.projectId, projectId))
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

async function componentStep(c: Step, name: string) {
  const component = c.plan.components.find((candidate) => candidate.name === name)!
  const path = siteComponentPath(component)
  c.log.emit(statusEvent("writingSiteComponent", { name }))
  const earlier = componentFiles(c).filter((file) => file.path !== path)
  const stream = streamFile(c, { path, streamId: siteComponentStreamId(name), name, kind: "component" })
  let result: Awaited<ReturnType<typeof writeSiteFile>>
  try {
    result = await c.deps.writers.write("component", {
      ...writing(c, path, c.files, name),
      prompt: siteComponentPrompt({ plan: c.plan, component, earlier }),
      onDelta: stream.onDelta,
      onRewrite: stream.onRewrite,
    })
  } catch (error) {
    throwIfLost(c, error)
    console.error(`Writing the site component ${name} failed`, error)
    result = { failed: [] }
  } finally {
    stream.end()
  }

  await c.log.flush()
  if ("code" in result) {
    const file = { path, content: result.code }
    await c.deps.files.put(c.project.id, [file])
    c.log.emit({ type: "site-files", put: [file], removed: [] })
    await c.deps.runner.sync(c.project.id, [file])
  } else {
    // Its pages then draw it themselves, as a mobile screen does without its component.
    const plan = await c.deps.mergePlan(c.project.id, { components: c.plan.components.filter((other) => other.name !== name) })
    c.log.emit({ type: "site-plan", plan })
  }
  return true
}

// ---- Pages ----

/** Fails a page: its file goes from the store and the VM, so the site never serves half a page. */
async function failPage(c: Step, row: SitePageRow, path: string) {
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
        styleReference: trimStyleReference(styleReferenceOf(c, row.pageId)),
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

/** The page's own prompt without its closing line, the current code, then the fixes asked for as a rewrite. */
function polishPrompt(pagePrompt: string, code: string, fixes: string[]) {
  const intro = pagePrompt.replace(/\s*Write the complete file now\.\s*$/, "")
  const file = code.endsWith("\n") ? code : `${code}\n`
  return `${intro}

# The current file
${file}
${rewriteRequest(fixes, code.includes("data:image/svg+xml"))}`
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
  const done = await c.deps.pages.save(
    c.project.id,
    row.pageId,
    { status: "done", stage: "done", reviewNotes: applied.length > 0 ? applied.join("\n") : null },
    { put },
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

async function finishStep(c: Step) {
  const { deps, project, plan, build } = c
  const failedNow: SitePageRow[] = []
  const removed: string[] = []
  const stored = new Set(c.files.map((file) => file.path))

  if (build.vmUnavailable) {
    await c.log.flush()
    const waiting = await deps.pages.failWaiting(project.id)
    const paths = waiting.map((row) => pageFilePath(row)).filter((path) => stored.has(path))
    await deps.files.remove(project.id, paths)
    failedNow.push(...waiting)
    removed.push(...paths)
  }

  // The gate still failed after its fixes: each finished page that the output names, by its file or one it imports,
  // failed. Which pages those are is saved before any is failed, so a finish run again after an interruption, when
  // those pages and their files are gone, makes the same choice.
  const gateFailure = build.gatePassed ? null : build.gateFailure
  let blamed = gateFailure?.blamedPageIds ?? []
  if (gateFailure && !gateFailure.blamedPageIds) {
    const named = filesInOutput(gateFailure.output, agentWrittenPaths(c.files, plan))
    blamed = c.pages
      .filter((row) => row.status === "done" && pageRelevantFiles(pageFilePath(row), c.files).some((file) => named.includes(file)))
      .map((row) => row.pageId)
    await c.log.flush()
    await deps.build.update(c.log.buildId, { gateFailure: { ...gateFailure, blamedPageIds: blamed } })
  }
  if (gateFailure) {
    for (const row of c.pages) {
      if (row.status !== "done" || !blamed.includes(row.pageId)) continue
      const path = pageFilePath(row)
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

  const pages = c.pages
    .map((row) => failedNow.find((failed) => failed.pageId === row.pageId) ?? row)
    .sort((a, b) => a.position - b.position)
  const done = pages.filter((row) => row.status === "done")
  const notDone = pages.filter((row) => row.status !== "done")
  const status: ProjectStatus = notDone.length === 0 && (build.gatePassed || done.length === 0) ? "ready" : "failed"
  const gateUnblamed = gateFailure !== null && blamed.length === 0

  await c.log.flush()
  await deps.setProjectStatus(project.id, status)
  // One refund per build: a partial one that paid out would stop a later full one.
  const refunded = gateUnblamed ? await deps.refund(c.log.buildId, { all: true }) : status === "failed" ? await deps.refund(c.log.buildId) : 0

  const content = siteBuildSummary(
    {
      siteName: plan.siteName,
      done: done.map((row) => row.name),
      failed: notDone.map((row) => row.name),
      gateFailed: gateFailure !== null,
      unavailable: status === "failed" && build.vmUnavailable,
      refunded,
    },
    chatLocale(project),
  )
  const message = await deps.saveMessage(project.id, content, status === "ready")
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
    const [pages, files] = await Promise.all([deps.pages.list(project.id), deps.files.list(project.id)])
    const c: Step = { deps, log, project, plan: project.plan, build, pages, files, time: stepTime(log) }

    const next = nextSiteStep({ plan: c.plan, pages, filePaths: new Set(files.map((file) => file.path)), build })
    switch (next.kind) {
      case "foundation":
        return foundationStep(c)
      case "shell":
        return shellStep(c)
      case "component":
        return componentStep(c, next.name)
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
