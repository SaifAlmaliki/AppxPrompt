// The website publisher. `start` begins a publish, and each Jobs delivery then runs one stage of it (`advance`): open
// the VM, run `next build` in it, then upload to the site's Vercel project and create the production deployment.
// Later looks (`refresh`) follow that deployment and, once it's READY, move the domains and the live address. Every
// dependency is injected. Server only.

import { randomUUID } from "node:crypto"

import type { Project, SitePublish } from "@/db"
import type { GateResult } from "@/lib/agent/web/quality-gate"
import type { SiteFile } from "@/lib/generated-site/files"
import type { ErrorKey, ErrorValues, Translator } from "@/lib/i18n/server"
import { CHECK_EVERY_MS, NEVER_STARTED_AFTER_MS, PublishBlockedError } from "@/lib/publish/builds"
import { applicationFailure, failureText, storeFailure } from "@/lib/publish/errors"
import { isPublishedPath, publishFiles } from "@/lib/publish/site/bundle"
import { siteHost, siteProjectName, type SitesConfig } from "@/lib/publish/site/config"
import { envRequirements, scrubSecrets, siteEnvVars, type SiteEnvContext } from "@/lib/publish/site/env"
import { normalizeSiteName, siteNameFor, siteNameProblem } from "@/lib/publish/site/names"
import { reconcileSiteDomains } from "@/lib/publish/site/reconcile"
import { publishDay, type SitePublishAttemptPatch, type SitePublishStore } from "@/lib/publish/site/store"
import { VercelError, type SiteDeploymentFile, type VercelSites } from "@/lib/publish/site/vercel"
import { PLANS, type PlanId } from "@/lib/plans"
import type { SessionUser } from "@/lib/session"
import type { SitePublishSummary } from "@/lib/site-publish-protocol"
import { isSitePlan, type SitePlan } from "@/lib/site-protocol"

/** How often a stage runs again after it couldn't check the site or Vercel was down, before the publish fails. */
export const MAX_STAGE_RETRIES = 3
/** The wait before a stage runs again, times the tries so far. */
export const RETRY_DELAY_MS = 15_000
/** How often a VM that's starting is asked about again. */
export const VM_POLL_MS = 5_000
/** How long after the publish began a VM may still be starting. */
export const VM_WAIT_MS = 10 * 60_000
const UPLOAD_CONCURRENCY = 8
const NAME_TRIES = 5
const ENV_PATH = "lib/env.ts"

export type SiteSites = { vercel: VercelSites; config: SitesConfig }

export type SitePublishDeps = {
  store: SitePublishStore
  /** The sites team, or null when this server has none (`sitesConfig()`). */
  sites(): SiteSites | null
  /** `sitePublishingAvailable() && appOriginReady()`. */
  publishingAvailable(): boolean
  /** The project as saved now: each stage reads its plan and owner again. */
  loadProject(projectId: string): Promise<Project | null>
  /** The project's stored site files (`listSiteFiles`). */
  siteFiles(projectId: string): Promise<SiteFile[]>
  /** How many of its site_pages rows are `done`. */
  builtPages(projectId: string): Promise<number>
  /** The site template's text files (`siteTemplateFiles`) and binary ones (`siteTemplateBinaryFiles`). */
  template(): { text: SiteFile[]; binary: { path: string; data: Buffer }[] }
  /** Rewrites the generated files the saved plan and env give differently (`refreshGeneratedSiteFiles`). */
  refreshGenerated(projectId: string): Promise<unknown>
  /** `getSiteRunner().openForBuild`. Never waits for a start. */
  openVm(projectId: string, userId: number): Promise<"running" | "starting" | "unavailable">
  /** The stored files written into the running VM, then the gate's `build` step on them. */
  gate(projectId: string, plan: SitePlan): Promise<GateResult>
  /** `siteRuntimeSecrets(projectId, "live")`. */
  runtimeSecrets(projectId: string): Promise<Record<string, string>>
  /** `publishedSiteCredentials`. */
  credentials(projectId: string): Promise<Record<string, string>>
  ownerPlan(projectId: string): Promise<PlanId | null>
  agentBusy(projectId: string): Promise<boolean>
  /** Has `advance(projectId, attemptId)` called by a Jobs delivery, after `delayMs`. */
  enqueue(projectId: string, attemptId: string, delayMs?: number): Promise<void>
  now(): number
  randomSuffix(): string
}

/**
 * Where a running publish is within its step, kept in `gate_step`, and how often that stage was tried again. While
 * checking, "open" (null, or `open:<tries>`) waits for the VM and "build" (`build` or `build:<tries>`) runs `next build`.
 * While uploading, `upload:<tries>:<since>` also keeps when the upload began.
 */
export type SitePublishStage =
  | { stage: "open"; tries: number }
  | { stage: "build"; tries: number }
  | { stage: "upload"; tries: number; since: number }

const STAGE_PATTERN = /^(open|build|upload)(?::(\d+))?(?::(\d+))?$/

export function readStage(row: Pick<SitePublish, "step" | "gateStep" | "startedAt">): SitePublishStage | null {
  const match = row.gateStep ? STAGE_PATTERN.exec(row.gateStep) : null
  const tries = match?.[2] ? Number(match[2]) : 0
  if (row.step === "checking") return match?.[1] === "build" ? { stage: "build", tries } : { stage: "open", tries: match?.[1] === "open" ? tries : 0 }
  if (row.step === "uploading") {
    if (match?.[1] === "upload" && match[3]) return { stage: "upload", tries, since: Number(match[3]) }
    return { stage: "upload", tries: 0, since: row.startedAt?.getTime() ?? 0 }
  }
  return null
}

export function stageText(stage: SitePublishStage): string | null {
  if (stage.stage === "upload") return `upload:${stage.tries}:${stage.since}`
  if (stage.tries === 0) return stage.stage === "open" ? null : "build"
  return `${stage.stage}:${stage.tries}`
}

const STAGE_STEP = { open: "checking", build: "checking", upload: "uploading" } as const

/** A site that saves data, or has pages only a signed-in visitor or the owner may see, can't go live without a backend. */
export function siteNeedsBackend(plan: SitePlan): boolean {
  if (plan.backend) return false
  return plan.collections.length > 0 || plan.pages.some((page) => page.access !== "public")
}

/** Worth running again: Vercel failing on its side, or the network. */
function isTransient(error: unknown): boolean {
  if (error instanceof VercelError) return error.status >= 500 || error.status === 429
  if (!(error instanceof Error)) return false
  return error.name === "TimeoutError" || error.name === "AbortError" || (error instanceof TypeError && error.message === "fetch failed")
}

/** An error's name and status, never its message, which may quote a value. */
function describeError(error: unknown): string {
  if (error instanceof VercelError) return `${error.name} ${error.status}`
  return error instanceof Error ? error.name : typeof error
}

function logFailure(projectId: string, what: string, error: unknown) {
  console.error(`Publishing the website of project ${projectId} failed at ${what} (${describeError(error)}).`)
}

const siteUrl = (name: string, config: SitesConfig) => `https://${siteHost(name, config)}`

async function uploadAll(vercel: VercelSites, files: { path: string; data: Buffer }[]): Promise<SiteDeploymentFile[]> {
  const out: SiteDeploymentFile[] = new Array(files.length)
  let next = 0
  const worker = async () => {
    while (next < files.length) {
      const index = next++
      const { sha, size } = await vercel.uploadFile(files[index].data)
      out[index] = { file: files[index].path, sha, size }
    }
  }
  await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, files.length) }, worker))
  return out
}

type Run = {
  projectId: string
  attemptId: string
  row: SitePublish & { name: string }
  project: Project
  plan: SitePlan
  sites: SiteSites
}

export function createSitePublisher(deps: SitePublishDeps) {
  const fail = (projectId: string, attemptId: string, key: ErrorKey, values?: ErrorValues, errorOutput: string | null = null) =>
    deps.store.finishAttempt(projectId, attemptId, { status: "failed", error: storeFailure(applicationFailure(key, values)), errorOutput })

  const update = (run: Pick<Run, "projectId" | "attemptId">, patch: SitePublishAttemptPatch) =>
    deps.store.updateAttempt(run.projectId, run.attemptId, patch)

  async function envContext(projectId: string, name: string, config: SitesConfig): Promise<SiteEnvContext> {
    const [runtimeSecrets, credentials] = await Promise.all([deps.runtimeSecrets(projectId), deps.credentials(projectId)])
    return { projectId, siteUrl: siteUrl(name, config), runtimeSecrets, credentials }
  }

  /** The value of every variable a publish sends, to hide from build output. Null when they can't be loaded. */
  async function sentValues(projectId: string, name: string, config: SitesConfig): Promise<string[] | null> {
    let ctx: SiteEnvContext
    try {
      ctx = await envContext(projectId, name, config)
    } catch (error) {
      logFailure(projectId, "loading the values to hide", error)
      return null
    }
    let sent: string[] = []
    try {
      sent = siteEnvVars([], ctx).vars.map((v) => v.value)
    } catch {
      // A credential with a name that can't be sent is still hidden, below.
    }
    return [...new Set([...sent, ...Object.values(ctx.runtimeSecrets), ...Object.values(ctx.credentials)])]
  }

  /** Output with every sent value hidden, or nothing when those values couldn't be loaded. */
  async function scrubbed(projectId: string, name: string, config: SitesConfig, output: string): Promise<string | null> {
    const secrets = await sentValues(projectId, name, config)
    return secrets ? scrubSecrets(output, secrets) : null
  }

  // ── The stages, one per Jobs delivery ──

  async function openStage(run: Run) {
    await deps.refreshGenerated(run.projectId)
    const vm = await deps.openVm(run.projectId, run.project.userId)
    if (vm === "unavailable") return void (await fail(run.projectId, run.attemptId, "sitePublishCheckUnavailable"))
    if (vm === "starting") {
      if (deps.now() - (run.row.startedAt?.getTime() ?? 0) > VM_WAIT_MS) return void (await fail(run.projectId, run.attemptId, "sitePublishCheckUnavailable"))
      if (await update(run, {})) await deps.enqueue(run.projectId, run.attemptId, VM_POLL_MS)
      return
    }
    if (await update(run, { gateStep: stageText({ stage: "build", tries: 0 }) })) await deps.enqueue(run.projectId, run.attemptId)
  }

  async function buildStage(run: Run, stage: Extract<SitePublishStage, { stage: "build" }>) {
    const result = await deps.gate(run.projectId, run.plan)
    if (result.ok) {
      const next = stageText({ stage: "upload", tries: 0, since: deps.now() })
      if (await update(run, { step: "uploading", gateStep: next })) await deps.enqueue(run.projectId, run.attemptId)
      return
    }
    if (result.retry) {
      if (stage.tries >= MAX_STAGE_RETRIES) return void (await fail(run.projectId, run.attemptId, "sitePublishCheckUnavailable"))
      const tries = stage.tries + 1
      if (await update(run, { gateStep: stageText({ stage: "build", tries }) })) await deps.enqueue(run.projectId, run.attemptId, RETRY_DELAY_MS * tries)
      return
    }
    const output = await scrubbed(run.projectId, run.row.name, run.sites.config, result.output)
    await fail(run.projectId, run.attemptId, "sitePublishBuildFailed", undefined, output)
  }

  async function uploadStage(run: Run) {
    const { projectId, attemptId, row, plan } = run
    const { vercel, config } = run.sites
    // Read after the gate, which may have rewritten files.
    const [files, ownerPlan] = await Promise.all([deps.siteFiles(projectId), deps.ownerPlan(projectId)])
    const template = deps.template()
    const badge = row.badge || !PLANS[ownerPlan ?? "free"].removeBadge
    const bundled = publishFiles(plan, files, { badge, template: template.text })
    const required = envRequirements(bundled.find((file) => file.path === ENV_PATH)?.content ?? "")
    const { vars, missing } = siteEnvVars(required, await envContext(projectId, row.name, config))
    if (missing.length > 0) return void (await fail(projectId, attemptId, "sitePublishMissingEnv", { names: missing.join(", ") }))

    // A publish that was stopped or taken over makes no Vercel call at all.
    if (!(await update(run, {}))) return
    const name = siteProjectName(projectId)
    const { id: vercelProjectId } = await vercel.ensureProject(name)
    if (!(await update(run, { vercelProjectId }))) return
    await vercel.upsertEnv(vercelProjectId, vars)

    // A delivery that died after creating the deployment left it behind: it's adopted, never made twice.
    let deploymentId = await vercel.findDeploymentByMeta(vercelProjectId, "appxAttempt", attemptId)
    if (!deploymentId) {
      const byPath = new Map<string, Buffer>()
      for (const file of template.binary) if (isPublishedPath(file.path)) byPath.set(file.path, file.data)
      for (const file of bundled) byPath.set(file.path, Buffer.from(file.content, "utf8"))
      const deployed = await uploadAll(vercel, [...byPath].map(([path, data]) => ({ path, data })))
      if (!(await update(run, {}))) return
      const meta = { appxAttempt: attemptId, appxProject: projectId }
      deploymentId = (await vercel.createDeployment({ projectId: vercelProjectId, name, files: deployed, meta })).id
    }
    await update(run, { deploymentId, step: "building", gateStep: null })
  }

  /** Runs the publish's current stage, when `attemptId` is still the one running. */
  async function advance(projectId: string, attemptId: string): Promise<void> {
    const row = await deps.store.get(projectId)
    if (!row || row.status !== "deploying" || row.attemptId !== attemptId) return
    const stage = readStage(row)
    if (!stage) return
    const sites = deps.sites()
    const project = await deps.loadProject(projectId)
    if (!sites || row.name === null || !project || !isSitePlan(project.plan)) {
      await fail(projectId, attemptId, "sitePublishStartFailed")
      return
    }
    const run: Run = { projectId, attemptId, row: { ...row, name: row.name }, project, plan: project.plan, sites }
    try {
      if (stage.stage === "open") await openStage(run)
      else if (stage.stage === "build") await buildStage(run, stage)
      else await uploadStage(run)
    } catch (error) {
      logFailure(projectId, `its ${stage.stage} stage`, error)
      if (isTransient(error) && stage.tries < MAX_STAGE_RETRIES) {
        const again = { ...stage, tries: stage.tries + 1 }
        if (await update(run, { step: STAGE_STEP[stage.stage], gateStep: stageText(again) })) {
          await deps.enqueue(projectId, attemptId, RETRY_DELAY_MS * again.tries)
        }
        return
      }
      await fail(projectId, attemptId, "sitePublishStartFailed")
    }
  }

  // ── Following the deployment ──

  /** An upload that's taken too long: its deployment, when the delivery that made it died before saving it. */
  async function adoptOrphan(row: SitePublish, vercel: VercelSites, now: number): Promise<SitePublish | null> {
    const stage = readStage(row)
    if (row.step !== "uploading" || stage?.stage !== "upload" || now - stage.since <= NEVER_STARTED_AFTER_MS) return row
    const attemptId = row.attemptId!
    await deps.store.markChecked(row.projectId, new Date(now))
    let found: string | null = null
    if (row.vercelProjectId) {
      try {
        found = await vercel.findDeploymentByMeta(row.vercelProjectId, "appxAttempt", attemptId)
      } catch (error) {
        logFailure(row.projectId, "looking for its deployment", error)
        return row
      }
    }
    const next = found
      ? await deps.store.updateAttempt(row.projectId, attemptId, { deploymentId: found, step: "building", gateStep: null })
      : await fail(row.projectId, attemptId, "sitePublishNeverReached")
    return next ?? deps.store.get(row.projectId)
  }

  async function goLive(row: SitePublish & { deploymentId: string }, sites: SiteSites, now: number): Promise<SitePublish | null> {
    const attemptId = row.attemptId!
    const going = await deps.store.updateAttempt(row.projectId, attemptId, { step: "going-live" })
    if (!going) return deps.store.get(row.projectId)
    if (!going.vercelProjectId || !going.name) return (await fail(row.projectId, attemptId, "sitePublishStartFailed")) ?? deps.store.get(row.projectId)
    const plan = (await deps.ownerPlan(row.projectId)) ?? "free"
    let outcome: "done" | "in-use"
    try {
      outcome = await reconcileSiteDomains(sites.vercel, sites.config, { vercelProjectId: going.vercelProjectId, name: going.name, customDomain: going.customDomain }, plan)
    } catch (error) {
      // Tried again on the next look.
      logFailure(row.projectId, "its domains", error)
      return going
    }
    const finished =
      outcome === "in-use"
        ? await fail(row.projectId, attemptId, "siteNameStillInUse")
        : await deps.store.finishAttempt(row.projectId, attemptId, { status: "ready", liveUrl: siteUrl(going.name, sites.config), publishedAt: new Date(now) })
    return finished ?? deps.store.get(row.projectId)
  }

  /**
   * The site's row, after asking Vercel about its deployment when one is running and it's been CHECK_EVERY_MS since
   * the last look. Only a READY deployment changes the live address.
   */
  async function refresh(projectId: string): Promise<SitePublish | null> {
    const row = await deps.store.get(projectId)
    if (!row || row.status !== "deploying" || !row.attemptId) return row
    const now = deps.now()
    if (row.checkedAt && now - row.checkedAt.getTime() < CHECK_EVERY_MS) return row
    const sites = deps.sites()
    if (!sites) return row
    if (!row.deploymentId) return adoptOrphan(row, sites.vercel, now)

    await deps.store.markChecked(projectId, new Date(now))
    let deployment: Awaited<ReturnType<VercelSites["getDeployment"]>>
    try {
      deployment = await sites.vercel.getDeployment(row.deploymentId)
    } catch (error) {
      logFailure(projectId, "checking its deployment", error)
      return row
    }
    if (deployment.state === "building") return row
    if (deployment.state === "ready") return goLive({ ...row, deploymentId: row.deploymentId }, sites, now)
    if (deployment.state === "canceled") return (await fail(projectId, row.attemptId, "sitePublishCancelled")) ?? deps.store.get(projectId)

    let tail = ""
    try {
      tail = await sites.vercel.buildLogTail(row.deploymentId)
    } catch (error) {
      logFailure(projectId, "reading its build log", error)
    }
    const output = row.name ? await scrubbed(projectId, row.name, sites.config, `${deployment.errorMessage ?? ""}\n${tail}`.trim()) : null
    return (await fail(projectId, row.attemptId, "sitePublishBuildFailed", undefined, output)) ?? deps.store.get(projectId)
  }

  // ── Starting ──

  /** Start's refusals that don't depend on a publish running: 1 to 5. Returns the site's plan. */
  async function refuseToPublish(project: Project): Promise<SitePlan> {
    if (!deps.publishingAvailable() || !deps.sites()) throw new PublishBlockedError("sitePublishUnavailable", undefined, 400)
    const row = await deps.store.get(project.id)
    if (row?.status === "suspended") throw new PublishBlockedError("siteSuspended", undefined, 403)
    if (await deps.agentBusy(project.id)) throw new PublishBlockedError("sitePublishAgentBusy", undefined, 409)
    const plan = isSitePlan(project.plan) ? project.plan : null
    if (!plan || (await deps.builtPages(project.id)) === 0) throw new PublishBlockedError("sitePublishNothingBuilt", undefined, 409)
    if (siteNeedsBackend(plan)) throw new PublishBlockedError("sitePublishNeedsBackend", undefined, 409)
    return plan
  }

  /** Counts the publish for today, or takes it back and refuses past the plan's daily limit. */
  async function countPublish(user: SessionUser, day: string) {
    const count = await deps.store.countPublish(user.id, day)
    if (count > PLANS[user.plan].sitePublishDailyLimit) {
      await deps.store.uncountPublish(user.id, day)
      throw new PublishBlockedError("sitePublishLimit", undefined, 429)
    }
  }

  /** Begins the counted publish and queues its first stage. */
  async function begin(projectId: string, user: SessionUser, day: string): Promise<SitePublish> {
    const attemptId = randomUUID()
    const row = await deps.store.beginAttempt(projectId, { attemptId, startedAt: new Date(deps.now()) })
    if (!row) {
      await deps.store.uncountPublish(user.id, day)
      throw new PublishBlockedError("sitePublishRunning", undefined, 409)
    }
    try {
      await deps.enqueue(projectId, attemptId)
    } catch (error) {
      logFailure(projectId, "queueing its first stage", error)
      await fail(projectId, attemptId, "sitePublishStartFailed")
      await deps.store.uncountPublish(user.id, day)
      throw new PublishBlockedError("sitePublishStartFailed", undefined, 503)
    }
    return row
  }

  async function ensureName(project: Project, plan: SitePlan, user: SessionUser) {
    if ((await deps.store.get(project.id))?.name) return
    const at = new Date(deps.now())
    for (let i = 0; i < NAME_TRIES; i++) {
      if (await deps.store.claimName(project.id, siteNameFor(plan.siteName, deps.randomSuffix), user.id, at)) return
    }
    const row = await deps.store.get(project.id)
    if (row?.name) return
    if (row?.status === "deploying") throw new PublishBlockedError("sitePublishRunning", undefined, 409)
    throw new PublishBlockedError("sitePublishStartFailed", undefined, 503)
  }

  async function start(project: Project, user: SessionUser): Promise<SitePublish> {
    const plan = await refuseToPublish(project)
    // A publish whose request died finishes or fails here, so it doesn't block this one.
    await refresh(project.id)
    await ensureName(project, plan, user)
    const day = publishDay(new Date(deps.now()))
    await countPublish(user, day)
    return begin(project.id, user, day)
  }

  // ── Owner settings ──

  /**
   * A site's new address. A site that isn't live just takes the name. A live one republishes, refused like a publish
   * before the name changes, and moves to the new address when that deployment is READY.
   */
  async function rename(project: Project, user: SessionUser, raw: string): Promise<SitePublish> {
    const name = normalizeSiteName(raw)
    const problem = siteNameProblem(name)
    if (problem) throw new PublishBlockedError(problem === "reserved" ? "siteNameReserved" : "siteNameInvalid", undefined, 400)
    const row = await deps.store.get(project.id)
    if (row?.status === "suspended") throw new PublishBlockedError("siteSuspended", undefined, 403)
    if (row?.status === "deploying") throw new PublishBlockedError("siteNameBusy", undefined, 409)
    if (row?.name === name) return row
    const at = new Date(deps.now())
    const taken = () => new PublishBlockedError("siteNameTaken", undefined, 409)

    if (!row?.name || !row.liveUrl) {
      const claimed = row?.name ? await deps.store.renameSite(project.id, name, user.id, at) : await deps.store.claimName(project.id, name, user.id, at)
      if (!claimed) throw taken()
      return (await deps.store.get(project.id))!
    }

    await refuseToPublish(project)
    const day = publishDay(at)
    await countPublish(user, day)
    if (!(await deps.store.renameSite(project.id, name, user.id, at))) {
      await deps.store.uncountPublish(user.id, day)
      throw taken()
    }
    return begin(project.id, user, day)
  }

  /** The owner's badge preference, for the next publish. Hiding it is Pro's. */
  async function setBadge(project: Project, user: SessionUser, show: boolean): Promise<SitePublish> {
    const plan = (await deps.ownerPlan(project.id)) ?? user.plan
    if (!show && !PLANS[plan].removeBadge) throw new PublishBlockedError("siteBadgeLocked", "remove-badge", 403)
    return deps.store.setBadge(project.id, show)
  }

  /**
   * Takes the site offline: a suspended site's custom domain off the holding project, then its Vercel project, by
   * name so a project whose id was never saved goes too. The row is the caller's (`releaseAndForget`).
   */
  async function teardown(projectId: string): Promise<void> {
    const row = await deps.store.get(projectId)
    const sites = deps.sites()
    if (!sites) {
      if (!row?.vercelProjectId) return
      throw new Error("The sites team isn't configured, so the website's Vercel project can't be deleted.")
    }
    if (row?.status === "suspended" && row.customDomain) await sites.vercel.removeDomain(sites.config.holdingProject, row.customDomain)
    await sites.vercel.deleteProject(siteProjectName(projectId))
  }

  return { start, advance, refresh, rename, setBadge, teardown }
}

export type SitePublisher = ReturnType<typeof createSitePublisher>

/** What the publish panel shows. The error and build output only when the last publish failed. */
export function toSiteSummary(row: SitePublish | null, plan: PlanId, config: SitesConfig | null, t: Translator<"errors">): SitePublishSummary | null {
  if (!row) return null
  const failed = row.status === "failed"
  return {
    status: row.status,
    step: row.status === "deploying" ? row.step : null,
    name: row.name,
    address: row.name && config ? siteUrl(row.name, config) : null,
    url: row.liveUrl,
    error: failed ? failureText(row.error, t) : null,
    buildOutput: failed ? row.errorOutput : null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    badge: row.badge || !PLANS[plan].removeBadge,
    canRemoveBadge: PLANS[plan].removeBadge,
  }
}
