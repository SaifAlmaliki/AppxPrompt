// The website publisher. `start` begins a publish, and each Jobs delivery then runs one stage of it (`advance`): open
// the VM, run `next build` in it, then upload to the site's Vercel project and create the production deployment.
// Jobs delivers at least once and drops a delivery that times out, so each stage is claimed by compare-and-set before
// it runs, and later looks (`refresh`) queue a stage again whose delivery died. Those looks also follow the deployment
// and, once it's READY, move the domains and the live address. Every dependency is injected; productionSiteDeps, at
// the end, wires this server's. Server only.

import { randomUUID } from "node:crypto"
import { and, count, desc, eq } from "drizzle-orm"

import { db, messages, projects, sitePages, users, type Project, type SitePublish } from "@/db"
import type { GateResult } from "@/lib/agent/web/quality-gate"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { siteTemplateFiles } from "@/lib/generated-site/template-files"
import type { ErrorKey, ErrorValues, Translator } from "@/lib/i18n/server"
import { jobTimeoutSeconds, startJobRun } from "@/lib/jobs"
import { isWebPlatform } from "@/lib/projects"
import { PublishBlockedError } from "@/lib/publish/builds"
import { applicationFailure, failureText, storeFailure } from "@/lib/publish/errors"
import { BADGE_PATH, isPublishedPath, PublishBundleError, publishedBinaryFiles, publishFiles, siteFilesFingerprint } from "@/lib/publish/site/bundle"
import { siteHost, siteProjectName, sitePublishOpen, sitesConfig, type SitesConfig } from "@/lib/publish/site/config"
import { unparkOrder } from "@/lib/publish/site/domains"
import {
  EnvFileError,
  envRequirements,
  publishedSiteServices,
  scrubSecrets,
  SITE_ENV_MAX_BYTES,
  SITE_ENV_SOURCES,
  siteEnvBytes,
  siteEnvFingerprint,
  siteEnvVars,
  syncSiteEnv,
  type EnvRequirement,
  type PublishedSiteServices,
  type SiteEnvContext,
} from "@/lib/publish/site/env"
import { normalizeSiteName, randomSuffix, siteNameFor, siteNameProblem } from "@/lib/publish/site/names"
import { createOwnershipCheck, dnsResolveTxt, ownsDomainFor, type DomainOwnershipCheck } from "@/lib/publish/site/ownership"
import { domainColumnsOf, reconcileSiteDomains, removeSiteDomains } from "@/lib/publish/site/reconcile"
import {
  type AttemptStage,
  checkIsDue,
  dbSitePublishStore,
  PUBLISH_STALE_MS,
  publishDay,
  type SitePublishAttemptPatch,
  type SitePublishOutcome,
  type SitePublishStore,
  type StageExpectation,
} from "@/lib/publish/site/store"
import {
  createVercelSites,
  fileRef,
  VercelMissingFilesError,
  type SiteDeploymentFile,
  type SiteEnvVar,
  type VercelSites,
} from "@/lib/publish/site/vercel"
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
/**
 * How long a delivery's claim on a stage holds: Jobs' 300 s timeout and some slack. After it, the delivery is taken
 * to have died, and the stage may be claimed again.
 */
export const STAGE_LEASE_MS = 6 * 60_000
/** How often a later look queues a stage again whose delivery died or never came, before the publish fails. */
export const MAX_WATCHDOG_KICKS = 3
/** Looks in a row on which moving the domains failed for a reason other than Vercel's side, before the publish fails. */
export const MAX_LIVE_FAILURES = 3
/** The most redeploys with new credentials a site gets in a UTC day. Past them, the next publish carries the change. */
export const REDEPLOY_DAILY_LIMIT = 10
/** How often `redeploy` decides again when a publish began or ended under it. */
const REDEPLOY_TRIES = 3
const UPLOAD_CONCURRENCY = 8
const NAME_TRIES = 5
const ENV_PATH = "lib/env.ts"

/**
 * `ownership`: AppxPrompt's own ownership check for a custom domain (P8-R2), which every add of one waits for.
 * Without it, no custom domain is added; those already attached stay.
 */
export type SiteSites = { vercel: VercelSites; config: SitesConfig; ownership?: DomainOwnershipCheck }

/** The gate's answer, or `vmLost` when the stored files couldn't be written into the VM: the VM is opened again. */
export type SiteGateResult = GateResult | { ok: false; vmLost: true }

export type SitePublishDeps = {
  store: SitePublishStore
  /** The sites team, or null when this server has none (`sitesConfig()`). */
  sites(): SiteSites | null
  /** `sitePublishOpen()`: `sitePublishingAvailable() && appOriginReady()`. */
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
  /**
   * The stored files written into the running VM, then any safe site path the VM still has that isn't stored and isn't
   * in the template removed, then the gate's `build` step. `sync` itself only writes.
   */
  gate(projectId: string, plan: SitePlan): Promise<SiteGateResult>
  /** `siteRuntimeSecrets(projectId, "live")`. */
  runtimeSecrets(projectId: string): Promise<Record<string, string>>
  /** `publishedSiteServices`: the credentials, and the hosts and secret names from that same list. */
  services(projectId: string): Promise<PublishedSiteServices>
  ownerPlan(projectId: string): Promise<PlanId | null>
  /** A build is active, or a planner turn is pending or running. */
  agentBusy(projectId: string): Promise<boolean>
  /**
   * Has `advance(projectId, attemptId)` called by a Jobs delivery, after `delayMs`. When `look` is true, that delivery
   * calls `refresh` instead, and does not run the stage. A failure should carry the HTTP `status` it got, so a 429 or
   * 5xx counts as passing.
   */
  enqueue(projectId: string, attemptId: string, delayMs?: number, look?: boolean): Promise<void>
  /**
   * Runs after each stage a delivery ran, which may have ended the snapshot: `stopSitePreviewIfStale`, which stops a
   * preview VM left running with stale credentials once nothing uses it. Its failures are its own.
   */
  stageRan?(projectId: string): Promise<void>
  now(): number
  randomSuffix(): string
}

// ── The stage token ──
//
// Where a running publish is within its step lives in `gate_step`, the one place this grammar is written and read:
//
//   token  := stage ":" tries ":" kicks mark at
//   stage  := "open" | "build" | "upload" | "redeploy" | "live"
//   mark   := "~"   queued: waiting for a delivery since <at>
//           | "@"   claimed: a delivery has been running the stage since <at>
//   tries, kicks, at := decimal integers; <at> is milliseconds since the epoch
//
// - While checking, "open" waits for the VM and "build" runs `next build`. While uploading, the stage is "upload",
//   or "redeploy" for a redeploy with new credentials (`redeploy`), which begins there: it syncs the env and deploys
//   the live files again, with no check. While building, a redeploy's deployment keeps a "redeploy" token, so its
//   failure is told as a redeploy's; nothing runs it there.
//   Null, what beginAttempt writes, is "open:0:0~<startedAt>", and so is anything unreadable while checking.
// - `tries`: how often the stage ran again after the gate couldn't check or Vercel was down (MAX_STAGE_RETRIES).
//   For "live", set while building or going live: the looks in a row on which moving the domains failed
//   (MAX_LIVE_FAILURES).
// - `kicks`: how often a later look queued the stage again after its delivery died (MAX_WATCHDOG_KICKS).
// - A delivery runs a stage only once it has moved the token from what it read to "@<now>" by compare-and-set, and
//   every write it then makes expects that claimed token. A claim older than STAGE_LEASE_MS may be taken over.

export type StageName = "open" | "build" | "upload" | "redeploy" | "live"
export type StageToken = { stage: StageName; tries: number; kicks: number; claimed: boolean; at: number }

const TOKEN_PATTERN = /^(open|build|upload|redeploy|live):(\d+):(\d+)([~@])(\d+)$/

export function parseStageToken(text: string | null): StageToken | null {
  const match = text ? TOKEN_PATTERN.exec(text) : null
  if (!match) return null
  return { stage: match[1] as StageName, tries: Number(match[2]), kicks: Number(match[3]), claimed: match[4] === "@", at: Number(match[5]) }
}

export function stageTokenText(token: StageToken): string {
  return `${token.stage}:${token.tries}:${token.kicks}${token.claimed ? "@" : "~"}${token.at}`
}

const queued = (stage: StageName, at: number, tries = 0, kicks = 0) => stageTokenText({ stage, tries, kicks, claimed: false, at })

/**
 * When the running publish began: `startedAt`, which beginAttempt always writes, else the row's creation. Not
 * `updatedAt`, which every write and look moves on, so a bound measured from it might never be reached.
 */
export function publishStartedAt(row: Pick<SitePublish, "startedAt" | "createdAt">): number {
  return (row.startedAt ?? row.createdAt).getTime()
}

/** The stage `advance` runs for the row, or null when none does (building, going live). */
export function readStage(row: Pick<SitePublish, "step" | "gateStep" | "startedAt" | "createdAt">): StageToken | null {
  const token = parseStageToken(row.gateStep)
  const fromStart = (stage: StageName): StageToken => ({ stage, tries: 0, kicks: 0, claimed: false, at: publishStartedAt(row) })
  if (row.step === "checking") return token && (token.stage === "open" || token.stage === "build") ? token : fromStart("open")
  if (row.step === "uploading") return token && (token.stage === "upload" || token.stage === "redeploy") ? token : fromStart("upload")
  return null
}

const STAGE_STEP = { open: "checking", build: "checking", upload: "uploading", redeploy: "uploading", live: "going-live" } as const

/** A redeploy's deployment, from its token: `redeployStage` leaves one on it while building. */
const isRedeploy = (row: Pick<SitePublish, "gateStep">) => parseStageToken(row.gateStep)?.stage === "redeploy"

/**
 * Whether the row's publish is taking its snapshot of the stored files (P6-R8): checking or uploading them. Not a
 * redeploy's stage, which ships the live files again; one that fell back to a full publish checks, so it is.
 */
export function takesSnapshot(row: Pick<SitePublish, "status" | "step" | "gateStep">): boolean {
  if (row.status !== "deploying") return false
  return row.step === "checking" || (row.step === "uploading" && !isRedeploy(row))
}

/**
 * Whether the row's publish may still call `ensureProject`, so deleting the site now could leave a Vercel project
 * behind: its upload stage, and the checking stages before it. A redeploy's stage never makes the project (it deploys
 * to the saved one); one that falls back goes through checking first, so it counts from then on. While building or
 * going live, teardown stops it before any project call. The same rows as `takesSnapshot` today, kept apart since the
 * two guard different things.
 */
export function mayCreateSiteProject(row: Pick<SitePublish, "status" | "step" | "gateStep">): boolean {
  if (row.status !== "deploying") return false
  return row.step === "checking" || (row.step === "uploading" && !isRedeploy(row))
}

/** A site that saves data, or has pages only a signed-in visitor or the owner may see, can't go live without a backend. */
export function siteNeedsBackend(plan: SitePlan): boolean {
  if (plan.backend) return false
  return plan.collections.length > 0 || plan.pages.some((page) => page.access !== "public")
}

const statusOf = (error: unknown): number | null =>
  error && typeof error === "object" && typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : null

/** Worth running again: Vercel or Jobs failing on their side or asking to slow down, or the network. */
function isTransient(error: unknown): boolean {
  const status = statusOf(error)
  if (status !== null) return status >= 500 || status === 429
  if (!(error instanceof Error)) return false
  return error.name === "TimeoutError" || error.name === "AbortError" || (error instanceof TypeError && error.message === "fetch failed")
}

/** An error's name and status, never its message, which may quote a value. */
function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error
  const status = statusOf(error)
  return status === null ? name : `${name} ${status}`
}

function logFailure(projectId: string, what: string, error: unknown) {
  console.error(`Publishing the website of project ${projectId} failed at ${what} (${describeError(error)}).`)
}

const siteUrl = (name: string, config: SitesConfig) => `https://${siteHost(name, config)}`

/** Sends each of `data` to the team, UPLOAD_CONCURRENCY at once. */
async function uploadAll(vercel: VercelSites, data: Buffer[]): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < data.length) await vercel.uploadFile(data[next++])
  }
  await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, data.length) }, worker))
}

/** A stage this delivery has claimed. `claimed` is the token every write of it expects. */
type Run = {
  projectId: string
  attemptId: string
  token: StageToken
  claimed: string
  row: SitePublish & { name: string }
  project: Project
  plan: SitePlan
  sites: SiteSites
}

/** What a stage leaves to do once its transition is saved: queue the next delivery after this delay, or nothing. */
type Next = number | null

const stopAfter = async (write: Promise<unknown>): Promise<Next> => {
  await write
  return null
}

export function createSitePublisher(deps: SitePublishDeps) {
  /**
   * Ends the attempt (`finishAttempt`). When the site's credentials changed after the env it synced, or it ended
   * before syncing any, the live site is redeployed with them now (`env_stale`), unless `followUp` is false.
   */
  async function finish(projectId: string, attemptId: string, outcome: SitePublishOutcome, expect?: StageExpectation, followUp = true) {
    const row = await deps.store.finishAttempt(projectId, attemptId, outcome, expect)
    if (row?.envStale && followUp) {
      await redeployNow(projectId).catch((error) => logFailure(projectId, "redeploying it with the credentials that changed while it published", error))
    }
    return row
  }

  const fail = (
    projectId: string,
    attemptId: string,
    key: ErrorKey,
    opts: { values?: ErrorValues; errorOutput?: string | null; expect?: StageExpectation; followUp?: boolean } = {},
  ) =>
    finish(
      projectId,
      attemptId,
      { status: "failed", error: storeFailure(applicationFailure(key, opts.values)), errorOutput: opts.errorOutput ?? null },
      opts.expect,
      opts.followUp,
    )

  /** A write of the claimed stage, which applies only while the claim is still this delivery's. */
  const move = (run: Run, patch: SitePublishAttemptPatch) => deps.store.updateAttempt(run.projectId, run.attemptId, patch, { gateStep: run.claimed })
  const failRun = (run: Run, key: ErrorKey, opts: { values?: ErrorValues; errorOutput?: string | null } = {}) =>
    fail(run.projectId, run.attemptId, key, { ...opts, expect: { gateStep: run.claimed } })

  async function envContext(projectId: string, name: string, config: SitesConfig): Promise<SiteEnvContext> {
    const [runtimeSecrets, services] = await Promise.all([deps.runtimeSecrets(projectId), deps.services(projectId)])
    const { credentials, allowedHosts, secretNames } = services
    return { projectId, siteUrl: siteUrl(name, config), runtimeSecrets, credentials, allowedHosts, secretNames }
  }

  /**
   * The value of every secret a publish sends, and every runtime secret and credential, to hide from build output.
   * Not the plain ones (SITE_URL, APPX_PROJECT_ID), which the owner may read. Null when they can't be loaded.
   */
  async function secretValues(projectId: string, name: string, config: SitesConfig): Promise<string[] | null> {
    let ctx: SiteEnvContext
    try {
      ctx = await envContext(projectId, name, config)
    } catch (error) {
      logFailure(projectId, "loading the values to hide", error)
      return null
    }
    let sent: string[] = []
    try {
      sent = siteEnvVars([], ctx).vars.flatMap((v) => (v.secret ? [v.value] : []))
    } catch {
      // A credential with a name that can't be sent is still hidden, below.
    }
    // The runtime's host and secret names aren't hidden: SITE_ENV_SOURCES sends them as plain values.
    const runtime = Object.entries(ctx.runtimeSecrets).flatMap(([key, value]) =>
      Object.hasOwn(SITE_ENV_SOURCES, key) && !SITE_ENV_SOURCES[key].secret ? [] : [value],
    )
    return [...new Set([...sent, ...runtime, ...Object.values(ctx.credentials)])]
  }

  /** Output with every secret hidden, or nothing when those values couldn't be loaded. */
  async function scrubbed(projectId: string, name: string, config: SitesConfig, output: string): Promise<string | null> {
    const secrets = await secretValues(projectId, name, config)
    return secrets ? scrubSecrets(output, secrets) : null
  }

  // ── The stages, one per Jobs delivery ──

  async function openStage(run: Run): Promise<Next> {
    await deps.refreshGenerated(run.projectId)
    const vm = await deps.openVm(run.projectId, run.project.userId)
    if (vm === "unavailable") return stopAfter(failRun(run, "sitePublishCheckUnavailable"))
    const now = deps.now()
    if (vm === "starting") {
      if (now - publishStartedAt(run.row) > VM_WAIT_MS) return stopAfter(failRun(run, "sitePublishCheckUnavailable"))
      return (await move(run, { gateStep: queued("open", now, run.token.tries, run.token.kicks) })) ? VM_POLL_MS : null
    }
    // The tries go along, so a VM that keeps being lost between opening and building (below) fails in the end.
    return (await move(run, { gateStep: queued("build", now, run.token.tries) })) ? 0 : null
  }

  async function buildStage(run: Run): Promise<Next> {
    const result = await deps.gate(run.projectId, run.plan)
    const now = deps.now()
    if (result.ok) return (await move(run, { step: "uploading", gateStep: queued("upload", now) })) ? 0 : null
    if ("vmLost" in result) {
      // The VM stopped after it opened: the open stage starts it again (openForBuild), and building follows.
      if (run.token.tries >= MAX_STAGE_RETRIES) return stopAfter(failRun(run, "sitePublishCheckUnavailable"))
      const tries = run.token.tries + 1
      return (await move(run, { gateStep: queued("open", now, tries, run.token.kicks) })) ? VM_POLL_MS : null
    }
    if (result.retry) {
      if (run.token.tries >= MAX_STAGE_RETRIES) return stopAfter(failRun(run, "sitePublishCheckUnavailable"))
      const tries = run.token.tries + 1
      return (await move(run, { gateStep: queued("build", now, tries, run.token.kicks) })) ? RETRY_DELAY_MS * tries : null
    }
    const errorOutput = await scrubbed(run.projectId, run.row.name, run.sites.config, result.output)
    await failRun(run, "sitePublishBuildFailed", { errorOutput })
    return null
  }

  /**
   * The live site's variables as the project has them now, for the env sync that follows. `env_stale` is cleared
   * first, by a write that holds the claim, so a credential change after this read marks it again, and the publish's
   * end redeploys (`finish`). Null when the claim was lost, or the publish failed for its variables.
   */
  async function deployEnv(run: Run, required: EnvRequirement[]): Promise<SiteEnvVar[] | null> {
    if (!(await deps.store.clearEnvStale(run.projectId, run.attemptId, { gateStep: run.claimed }))) return null
    const { vars, missing } = siteEnvVars(required, await envContext(run.projectId, run.row.name, run.sites.config))
    if (missing.length > 0) {
      await failRun(run, "sitePublishMissingEnv", { values: { names: missing.join(", ") } })
      return null
    }
    if (siteEnvBytes(vars) > SITE_ENV_MAX_BYTES) {
      await failRun(run, "sitePublishEnvTooLarge")
      return null
    }
    return vars
  }

  /**
   * The site's Vercel project, made when it's missing, while the claim holds. Null when it was lost. If `ensureProject`
   * finishes after teardown has already deleted the project and dropped the claim, the id it returns is a new one, and
   * that project is deleted by name. A project this row already owns is kept: suspend and a return to ready leave it
   * in place so it can come back. A newer attempt that is still deploying keeps it too, because `ensureProject` is
   * safe to repeat.
   */
  async function claimSiteProject(run: Run): Promise<{ name: string; vercelProjectId: string } | null> {
    // A publish that was stopped or taken over makes no Vercel call at all.
    if (!(await move(run, {}))) return null
    const name = siteProjectName(run.projectId)
    const { id: vercelProjectId } = await run.sites.vercel.ensureProject(name)
    if (!(await move(run, { vercelProjectId }))) {
      const current = await deps.store.get(run.projectId)
      const owned = current?.vercelProjectId === vercelProjectId
      if (current?.status !== "deploying" && !owned) await run.sites.vercel.deleteProject(name)
      return null
    }
    return { name, vercelProjectId }
  }

  async function uploadStage(run: Run): Promise<Next> {
    const { projectId, attemptId, row, plan } = run
    const { vercel } = run.sites
    // Read after the gate, which may have rewritten files.
    const [files, ownerPlan] = await Promise.all([deps.siteFiles(projectId), deps.ownerPlan(projectId)])
    const template = deps.template()
    const badge = row.badge || !PLANS[ownerPlan ?? "free"].removeBadge
    let bundled: SiteFile[]
    let required: EnvRequirement[]
    try {
      bundled = publishFiles(plan, files, { badge, template: template.text })
      required = envRequirements(bundled.find((file) => file.path === ENV_PATH)?.content ?? "")
    } catch (error) {
      // The site's own files are why: the message names the file and the reason, never a value, so the owner sees
      // it, and Fix it can send it to the agent.
      if (error instanceof PublishBundleError || error instanceof EnvFileError) return stopAfter(failRun(run, "sitePublishBuildFailed", { errorOutput: error.message }))
      throw error
    }
    const vars = await deployEnv(run, required)
    if (!vars) return null
    const site = await claimSiteProject(run)
    if (!site) return null
    const { name, vercelProjectId } = site
    // By name, which the env calls take only when it's a site's: a variable the site no longer has goes.
    await syncSiteEnv(vercel, name, vars)
    if (!(await deps.store.recordEnvFingerprint(projectId, attemptId, siteEnvFingerprint(vars), { gateStep: run.claimed }))) return null
    // What a redeploy that would publish in full compares the stored files with (`draftsChanged`).
    if (!(await deps.store.recordFilesFingerprint(projectId, attemptId, siteFilesFingerprint(files), { gateStep: run.claimed }))) return null

    // A delivery that died after creating the deployment left it behind: it's adopted, never made twice.
    let deploymentId = await vercel.findDeploymentByMeta(vercelProjectId, "appxAttempt", attemptId)
    if (!deploymentId) {
      const byPath = new Map<string, Buffer>()
      for (const file of template.binary) if (isPublishedPath(file.path)) byPath.set(file.path, file.data)
      for (const file of bundled) byPath.set(file.path, Buffer.from(file.content, "utf8"))
      const deployed = await deployMissing(run, vercelProjectId, name, byPath)
      if (deployed === null) return null
      deploymentId = deployed
    }
    await move(run, { deploymentId, step: "building", gateStep: null })
    return null
  }

  /**
   * Creates the production deployment from sha references alone, and uploads only the files Vercel says the team
   * lacks, then asks once more. The sites team shares its files, so the template's are sent once, not per publish,
   * which keeps within Vercel's daily upload limit. Null when the claim was lost, or the publish failed.
   */
  async function deployMissing(run: Run, vercelProjectId: string, name: string, byPath: Map<string, Buffer>): Promise<string | null> {
    const { vercel } = run.sites
    const bySha = new Map<string, Buffer>()
    const files: SiteDeploymentFile[] = []
    for (const [path, data] of byPath) {
      const { sha, size } = fileRef(data)
      bySha.set(sha, data)
      files.push({ file: path, sha, size })
    }
    const meta = { appxAttempt: run.attemptId, appxProject: run.projectId }
    const create = async () => (await vercel.createDeployment({ projectId: vercelProjectId, name, files, meta })).id

    // Saved before any deployment of this attempt exists, so the one that goes live, adopted or not, has its files
    // recorded: going live makes them `live_files`.
    if (!(await deps.store.recordUploadFiles(run.projectId, run.attemptId, files, { gateStep: run.claimed }))) return null
    try {
      return await create()
    } catch (error) {
      if (!(error instanceof VercelMissingFilesError)) throw error
      const missing = [...new Set(error.missing)].map((sha) => bySha.get(sha)).filter((data): data is Buffer => data !== undefined)
      await uploadAll(vercel, missing)
    }
    if (!(await move(run, {}))) return null
    try {
      return await create()
    } catch (error) {
      if (!(error instanceof VercelMissingFilesError)) throw error
      logFailure(run.projectId, "creating its deployment after uploading the missing files", error)
      await failRun(run, "sitePublishStartFailed")
      return null
    }
  }

  /**
   * A redeploy with new credentials: the env synced as the upload syncs it, then a production deployment of the live
   * files again, by their sha references (`live_files`), with no check, since they're the files that went live.
   * They're saved as the attempt's `upload_files` first, so going live keeps them live. When there's no record of
   * them, they lack the badge the owner's plan shows (P8-R7), or Vercel no longer has them, the attempt goes on as a
   * full publish instead (`publishInstead`).
   */
  async function redeployStage(run: Run): Promise<Next> {
    const { projectId, attemptId } = run
    const { vercel } = run.sites
    const files = run.row.liveFiles
    if (!files || files.length === 0) return publishInstead(run, "there's no record of its live files")
    // The live site's project, never `ensureProject`: a redeploy makes no project, so a teardown that lands between
    // its claim and a Vercel call can't leave one behind. A live site always has it saved.
    const vercelProjectId = run.row.vercelProjectId
    if (!vercelProjectId) return publishInstead(run, "it has no Vercel project saved")
    const ownerPlan = (await deps.ownerPlan(projectId)) ?? "free"
    if (!PLANS[ownerPlan].removeBadge && !files.some((file) => file.file === BADGE_PATH)) {
      return publishInstead(run, "its live files lack the badge its owner's plan shows")
    }
    // The live files' lib/env.ts required nothing the publisher doesn't send when they went live.
    const vars = await deployEnv(run, [])
    if (!vars) return null
    // A redeploy that was stopped or taken over makes no Vercel call at all.
    if (!(await move(run, {}))) return null
    const name = siteProjectName(projectId)
    await syncSiteEnv(vercel, name, vars)
    if (!(await deps.store.recordEnvFingerprint(projectId, attemptId, siteEnvFingerprint(vars), { gateStep: run.claimed }))) return null

    if (!(await deps.store.recordUploadFiles(projectId, attemptId, files, { gateStep: run.claimed }))) return null
    // A delivery that died after creating the deployment left it behind: it's adopted, never made twice.
    let deploymentId = await vercel.findDeploymentByMeta(vercelProjectId, "appxAttempt", attemptId)
    if (!deploymentId) {
      const meta = { appxAttempt: attemptId, appxProject: projectId, appxReason: "credentials" }
      try {
        // To the saved project, by id, as the upload's deployment goes.
        deploymentId = (await vercel.createDeployment({ projectId: vercelProjectId, name, files, meta })).id
      } catch (error) {
        if (!(error instanceof VercelMissingFilesError)) throw error
        return publishInstead(run, "Vercel no longer has its live files")
      }
    }
    await move(run, { deploymentId, step: "building", gateStep: queued("redeploy", deps.now()) })
    return null
  }

  /**
   * Whether the stored files differ from the ones the live site was published from (`files_fingerprint`). True when
   * that can't be told: no fingerprint, since the publish that recorded it failed or stopped, or none ever did.
   */
  async function draftsChanged(run: Run): Promise<boolean> {
    if (!run.row.filesFingerprint) return true
    return siteFilesFingerprint(await deps.siteFiles(run.projectId)) !== run.row.filesFingerprint
  }

  /**
   * The redeploy goes on, in the same attempt, as a full publish from the check: the stored files, built again. Not
   * while the agent is building, whose half-done files would go live, and not when the owner changed the stored files
   * since the live publish, which would publish their drafts (Ruling DRAFTS): the redeploy fails, the change is kept
   * (`env_stale`), and the owner's next publish carries it.
   */
  async function publishInstead(run: Run, why: string): Promise<Next> {
    const busy = await deps.agentBusy(run.projectId)
    if (busy || (await draftsChanged(run))) {
      const because = busy ? "the agent is working on it" : "its stored files changed since it went live"
      console.error(`The website of project ${run.projectId} wasn't redeployed with its new credentials: ${why}, and ${because}.`)
      await deps.store.markEnvStale(run.projectId, { whileDeploying: false })
      return stopAfter(fail(run.projectId, run.attemptId, "sitePublishRedeployFailed", { expect: { gateStep: run.claimed }, followUp: false }))
    }
    console.error(`Redeploying the website of project ${run.projectId} publishes it in full, since ${why}.`)
    if (siteNeedsBackend(run.plan)) return stopAfter(failRun(run, "sitePublishNeedsBackend"))
    return (await move(run, { step: "checking", gateStep: queued("open", deps.now()) })) ? 0 : null
  }

  const STAGES: Record<Exclude<StageName, "live">, (run: Run) => Promise<Next>> = {
    open: openStage,
    build: buildStage,
    upload: uploadStage,
    redeploy: redeployStage,
  }

  /**
   * Claims the publish's current stage and runs it, when `attemptId` is still the one running and no other delivery
   * holds the stage. A delivery that loses the claim, or finds a fresh one, does nothing.
   */
  async function advance(projectId: string, attemptId: string): Promise<void> {
    const row = await deps.store.get(projectId)
    if (!row || row.status !== "deploying" || row.attemptId !== attemptId) return
    const token = readStage(row)
    if (!token || token.stage === "live") return
    const now = deps.now()
    if (token.claimed && now - token.at < STAGE_LEASE_MS) return
    const claimed = stageTokenText({ ...token, claimed: true, at: now })
    if (!(await deps.store.updateAttempt(projectId, attemptId, { gateStep: claimed }, { gateStep: row.gateStep }))) return
    // A died delivery never reaches its own next enqueue. This look calls refresh once the lease is over: a healthy
    // stage has moved on or still holds a fresh claim, so it does nothing, and a claim older than the lease is queued
    // again by the watchdog. It does not run the stage.
    try {
      await deps.enqueue(projectId, attemptId, STAGE_LEASE_MS, true)
    } catch (error) {
      logFailure(projectId, "queueing a later look", error)
    }

    const sites = deps.sites()
    const project = await deps.loadProject(projectId)
    if (!sites || row.name === null || !project || !isSitePlan(project.plan)) {
      await fail(projectId, attemptId, "sitePublishStartFailed", { expect: { gateStep: claimed } })
      return
    }
    const run: Run = { projectId, attemptId, token, claimed, row: { ...row, name: row.name }, project, plan: project.plan, sites }
    let next: Next = null
    try {
      next = await STAGES[token.stage](run)
    } catch (error) {
      logFailure(projectId, `its ${token.stage} stage`, error)
      if (isTransient(error) && token.tries < MAX_STAGE_RETRIES) {
        const tries = token.tries + 1
        const again = queued(token.stage, deps.now(), tries, token.kicks)
        if (await move(run, { step: STAGE_STEP[token.stage], gateStep: again })) next = RETRY_DELAY_MS * tries
      } else {
        await failRun(run, token.stage === "redeploy" ? "sitePublishRedeployFailed" : "sitePublishStartFailed")
      }
    }
    // The transition is saved. If this fails, a later look queues the stage again.
    if (next !== null) {
      try {
        await deps.enqueue(projectId, attemptId, next)
      } catch (error) {
        logFailure(projectId, "queueing its next stage", error)
      }
    }
    await deps.stageRan?.(projectId).catch((error) => logFailure(projectId, "checking its preview's credentials", error))
  }

  // ── Following the publish ──

  /** A stage whose publish has run too long, or whose deliveries kept dying: an upload's or redeploy's deployment is adopted. */
  async function giveUp(row: SitePublish, token: StageToken, vercel: VercelSites, now: number): Promise<SitePublish | null> {
    const attemptId = row.attemptId!
    const expect = { gateStep: row.gateStep }
    if (token.stage !== "upload" && token.stage !== "redeploy") {
      return (await fail(row.projectId, attemptId, "sitePublishCheckUnavailable", { expect })) ?? deps.store.get(row.projectId)
    }
    if (!(await deps.store.markChecked(row.projectId, new Date(now)))) return row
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
      ? await deps.store.updateAttempt(
          row.projectId,
          attemptId,
          { deploymentId: found, step: "building", gateStep: token.stage === "redeploy" ? queued("redeploy", now) : null },
          expect,
        )
      : await fail(row.projectId, attemptId, token.stage === "redeploy" ? "sitePublishRedeployFailed" : "sitePublishNeverReached", { expect })
    return next ?? deps.store.get(row.projectId)
  }

  /**
   * The watchdog for a publish with no deployment yet. A stage claimed longer than STAGE_LEASE_MS ago, or queued that
   * long with no delivery, is queued again, up to MAX_WATCHDOG_KICKS times. Past those, or once the publish is older
   * than PUBLISH_STALE_MS, it fails.
   */
  async function watch(row: SitePublish, sites: SiteSites, now: number): Promise<SitePublish | null> {
    const token = readStage(row)
    if (!token) return row
    const stale = now - publishStartedAt(row) > PUBLISH_STALE_MS
    if (!stale && now - token.at < STAGE_LEASE_MS) return row
    if (stale || token.kicks >= MAX_WATCHDOG_KICKS) return giveUp(row, token, sites.vercel, now)
    const kicked = stageTokenText({ ...token, kicks: token.kicks + 1, claimed: false, at: now })
    const moved = await deps.store.updateAttempt(row.projectId, row.attemptId!, { gateStep: kicked }, { gateStep: row.gateStep })
    if (!moved) return deps.store.get(row.projectId)
    try {
      await deps.enqueue(row.projectId, row.attemptId!)
    } catch (error) {
      logFailure(row.projectId, "queueing a stage again", error)
    }
    return moved
  }

  async function goLive(row: SitePublish, sites: SiteSites, now: number): Promise<SitePublish | null> {
    const attemptId = row.attemptId!
    const previous = parseStageToken(row.gateStep)
    const failures = previous?.stage === "live" ? previous.tries : 0
    const going = await deps.store.updateAttempt(row.projectId, attemptId, { step: "going-live" })
    if (!going) return deps.store.get(row.projectId)
    if (!going.vercelProjectId || !going.name) return (await fail(row.projectId, attemptId, "sitePublishStartFailed")) ?? deps.store.get(row.projectId)
    const plan = (await deps.ownerPlan(row.projectId)) ?? "free"
    let outcome: "done" | "in-use"
    try {
      outcome = await reconcileSiteDomains(
        sites.vercel,
        sites.config,
        { ...domainColumnsOf(going), vercelProjectId: going.vercelProjectId, name: going.name },
        plan,
        ownsDomainFor(sites, row.projectId),
      )
    } catch (error) {
      logFailure(row.projectId, "its domains", error)
      // Vercel's side is tried again on every look, until the publish has run for PUBLISH_STALE_MS; anything else
      // only a few times.
      if (isTransient(error)) {
        if (now - publishStartedAt(going) <= PUBLISH_STALE_MS) return going
        return (await fail(row.projectId, attemptId, "sitePublishNeverReached")) ?? deps.store.get(row.projectId)
      }
      if (failures + 1 >= MAX_LIVE_FAILURES) return (await fail(row.projectId, attemptId, "sitePublishNeverReached")) ?? deps.store.get(row.projectId)
      return (await deps.store.updateAttempt(row.projectId, attemptId, { gateStep: queued("live", now, failures + 1) })) ?? deps.store.get(row.projectId)
    }
    // On a plan with no custom domain, reconciling has just taken it and its companion off: the row forgets it in the
    // same guarded write that makes the site live (P8-R1).
    const live = { status: "ready" as const, liveUrl: siteUrl(going.name, sites.config), publishedAt: new Date(now), dropCustomDomain: !PLANS[plan].customDomain }
    const finished = outcome === "in-use" ? await fail(row.projectId, attemptId, "siteNameStillInUse") : await finish(row.projectId, attemptId, live)
    if (finished) return finished
    const current = await deps.store.get(row.projectId)
    // Suspended while the domains were moving: they come off again, as suspending took them off.
    if (current?.status === "suspended") {
      try {
        await removeSiteDomains(sites.vercel, going.vercelProjectId)
      } catch (error) {
        logFailure(row.projectId, "taking the domains of a suspended site off again", error)
      }
    }
    return current
  }

  /**
   * The site's row, after looking after a running publish: the watchdog before there's a deployment, then, at most
   * every CHECK_EVERY_MS (whichever look wins `markChecked`), Vercel's word on the deployment. Only a READY
   * deployment changes the live address.
   */
  async function refresh(projectId: string): Promise<SitePublish | null> {
    const row = await deps.store.get(projectId)
    if (!row || row.status !== "deploying" || !row.attemptId) return row
    const sites = deps.sites()
    if (!sites) return row
    const now = deps.now()
    if (!row.deploymentId) return watch(row, sites, now)
    if (!checkIsDue(row.checkedAt, new Date(now))) return row
    if (!(await deps.store.markChecked(projectId, new Date(now)))) return row

    let deployment: Awaited<ReturnType<VercelSites["getDeployment"]>>
    try {
      deployment = await sites.vercel.getDeployment(row.deploymentId)
    } catch (error) {
      logFailure(projectId, "checking its deployment", error)
      return row
    }
    if (deployment.state === "building") return row
    if (deployment.state === "ready") return goLive(row, sites, now)
    if (deployment.state === "canceled") return (await fail(projectId, row.attemptId, "sitePublishCancelled")) ?? deps.store.get(projectId)
    // The files are the live ones, which built before, so there's no build output for Fix it to send the agent.
    if (isRedeploy(row)) {
      console.error(`The redeploy of the website of project ${projectId} with new credentials didn't build.`)
      return (await fail(projectId, row.attemptId, "sitePublishRedeployFailed")) ?? deps.store.get(projectId)
    }

    let tail = ""
    try {
      tail = await sites.vercel.buildLogTail(row.deploymentId)
    } catch (error) {
      logFailure(projectId, "reading its build log", error)
    }
    const errorOutput = row.name ? await scrubbed(projectId, row.name, sites.config, `${deployment.errorMessage ?? ""}\n${tail}`.trim()) : null
    return (await fail(projectId, row.attemptId, "sitePublishBuildFailed", { errorOutput })) ?? deps.store.get(projectId)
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

  /**
   * Counts a publish for today and runs `work`, which answers the begun row or null. The count is taken back unless
   * `work` begins an attempt: past the daily limit, when it refuses or throws, and when another start won.
   */
  async function counted<T>(user: SessionUser, work: (day: string) => Promise<{ begun: SitePublish | null; result: T }>): Promise<T> {
    const day = publishDay(new Date(deps.now()))
    const count = await deps.store.countPublish(user.id, day)
    let keep = false
    try {
      if (count > PLANS[user.plan].sitePublishDailyLimit) throw new PublishBlockedError("sitePublishLimit", undefined, 429)
      const { begun, result } = await work(day)
      keep = begun !== null
      return result
    } finally {
      if (!keep) {
        try {
          await deps.store.uncountPublish(user.id, day)
        } catch (error) {
          // The name only: a failed query's message can carry its parameters, and this must not replace the error
          // from the publish itself.
          console.error(error instanceof Error ? error.name : typeof error)
        }
      }
    }
  }

  /**
   * Begins an attempt and queues its first stage. Null when another publish is running. A Jobs failure on its side
   * keeps the attempt, which the watchdog queues; any other fails it.
   */
  async function begin(projectId: string, stage?: AttemptStage): Promise<SitePublish | null> {
    const attemptId = randomUUID()
    const row = await deps.store.beginAttempt(projectId, { attemptId, startedAt: new Date(deps.now()), stage })
    if (!row) return null
    try {
      await deps.enqueue(projectId, attemptId)
    } catch (error) {
      logFailure(projectId, "queueing its first stage", error)
      if (isTransient(error)) return row
      // No redeploy follows this one: it would fail to queue the same way.
      await fail(projectId, attemptId, stage && isRedeploy(stage) ? "sitePublishRedeployFailed" : "sitePublishStartFailed", { followUp: false })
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
    return counted(user, async () => {
      const begun = await begin(project.id)
      if (!begun) throw new PublishBlockedError("sitePublishRunning", undefined, 409)
      return { begun, result: begun }
    })
  }

  /**
   * Publishes a live site again on AppxPrompt's behalf, after its owner's plan changed (`republishForPlanChange`), so
   * the next deployment has the badge and going live drops a custom domain the plan no longer has. Unlike `start`, it
   * isn't counted toward the daily limit and doesn't wait for the agent or check for built pages, since the site is
   * live already. It still does nothing while publishing is off, for a suspended site, a site with no name, or one
   * that now needs a backend it doesn't have. Null whenever it didn't begin.
   *
   * When a publish is running already, it does nothing: that publish's upload reads the owner's plan, so it adds the
   * badge if it hasn't uploaded yet, and its going live reads the plan too, so the custom domain goes either way. One
   * that had already uploaded keeps its deployment without the badge until the next publish.
   */
  async function startSystemPublish(projectId: string): Promise<SitePublish | null> {
    if (!deps.publishingAvailable() || !deps.sites()) return null
    const row = await deps.store.get(projectId)
    if (!row?.name || row.status === "suspended") return null
    const project = await deps.loadProject(projectId)
    if (!project || !isSitePlan(project.plan) || siteNeedsBackend(project.plan)) return null
    // A publish whose request died finishes or fails here, so it doesn't block this one.
    await refresh(projectId)
    return begin(projectId)
  }

  /**
   * Redeploys a live site after its service credentials changed (P7-R6): an attempt that begins at the redeploy stage,
   * which syncs the env and deploys the live files again, then goes live as any publish does. Null whenever none
   * began:
   * - nothing for a site never published, suspended, or never live;
   * - while a publish runs, a redeploy included, it marks `env_stale` instead: that publish syncs the env if it hasn't
   *   yet, and when it has, its end redeploys (`finish`). So changes in a row make one redeploy;
   * - past REDEPLOY_DAILY_LIMIT today, or while publishing is unavailable, it marks `env_stale` alone: the next
   *   publish carries the change.
   *
   * Not counted toward the owner's daily publish limit.
   */
  async function redeploy(projectId: string): Promise<SitePublish | null> {
    // A publish whose request died finishes or fails here, so it doesn't hold the change back.
    await refresh(projectId)
    return redeployNow(projectId)
  }

  /**
   * Whether the live site's variables, as the project has them now, differ from what its last env sync sent
   * (`env_fingerprint`): only then does a credential change need a redeploy. True whenever that can't be told: no
   * sync recorded, the publish that made it failed or stopped, no sites team, or the values can't be read.
   */
  async function envChanged(projectId: string): Promise<boolean> {
    const row = await deps.store.get(projectId)
    const sites = deps.sites()
    if (!row?.envFingerprint || !row.name || !sites) return true
    try {
      const { vars } = siteEnvVars([], await envContext(projectId, row.name, sites.config))
      return siteEnvFingerprint(vars) !== row.envFingerprint
    } catch (error) {
      logFailure(projectId, "comparing its variables with the live ones", error)
      return true
    }
  }

  async function redeployNow(projectId: string): Promise<SitePublish | null> {
    for (let tries = 0; tries < REDEPLOY_TRIES; tries++) {
      const row = await deps.store.get(projectId)
      if (!row?.name || row.status === "suspended") return null
      if (row.status === "deploying") {
        if (await deps.store.markEnvStale(projectId, { whileDeploying: true })) return null
        // It ended in between, before it could see the mark: decide again.
        continue
      }
      if (!row.liveUrl) return null
      if (!deps.publishingAvailable() || !deps.sites()) {
        await deps.store.markEnvStale(projectId, { whileDeploying: false })
        return null
      }
      const now = deps.now()
      const day = publishDay(new Date(now))
      if (!(await deps.store.countRedeploy(projectId, day, REDEPLOY_DAILY_LIMIT))) {
        await deps.store.markEnvStale(projectId, { whileDeploying: false })
        console.error(`The website of project ${projectId} wasn't redeployed with its new credentials: it had ${REDEPLOY_DAILY_LIMIT} redeploys today.`)
        return null
      }
      const begun = await begin(projectId, { step: "uploading", gateStep: queued("redeploy", now) })
      if (begun) return begun
      // Another publish began first: it's marked instead, next time round.
      await deps.store.uncountRedeploy(projectId, day)
    }
    return null
  }

  // ── Owner settings ──

  /** Why a name the store refused couldn't be taken: the row changed under the rename, or another site has it. */
  async function nameRefusal(projectId: string): Promise<PublishBlockedError> {
    const row = await deps.store.get(projectId)
    if (row?.status === "deploying") return new PublishBlockedError("siteNameBusy", undefined, 409)
    if (row?.status === "suspended") return new PublishBlockedError("siteSuspended", undefined, 403)
    return new PublishBlockedError("siteNameTaken", undefined, 409)
  }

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

    if (!row?.name || !row.liveUrl) {
      const claimed = row?.name ? await deps.store.renameSite(project.id, name, user.id, at) : await deps.store.claimName(project.id, name, user.id, at)
      if (!claimed) throw await nameRefusal(project.id)
      return (await deps.store.get(project.id))!
    }

    await refuseToPublish(project)
    return counted(user, async () => {
      if (!(await deps.store.renameSite(project.id, name, user.id, at))) throw await nameRefusal(project.id)
      const begun = await begin(project.id)
      // Another start won: its publish has the new name, and moves the site to it.
      return { begun, result: begun ?? (await deps.store.get(project.id))! }
    })
  }

  /** The owner's badge preference, for the next publish. Hiding it is Pro's. */
  async function setBadge(project: Project, user: SessionUser, show: boolean): Promise<SitePublish> {
    const plan = (await deps.ownerPlan(project.id)) ?? user.plan
    if (!show && !PLANS[plan].removeBadge) throw new PublishBlockedError("siteBadgeLocked", "remove-badge", 403)
    return deps.store.setBadge(project.id, show)
  }

  /**
   * Takes the site offline: stops a running publish, so its next guarded write fails and it can't make the project
   * again, then frees a suspended site's custom domains and companions from the holding project and deletes its
   * Vercel project, by name so a project whose id was never saved goes too. Deleting the row is the caller's
   * (`releaseAndForget`).
   */
  async function teardown(projectId: string): Promise<void> {
    const row = await deps.store.get(projectId)
    const sites = deps.sites()
    if (!sites) {
      if (!row?.vercelProjectId) return
      throw new Error("The sites team isn't configured, so the website's Vercel project can't be deleted.")
    }
    await deps.store.stopAttempt(projectId)
    if (row?.status === "suspended") {
      for (const domain of unparkOrder(row)) await sites.vercel.removeDomain(sites.config.holdingProject, domain)
    }
    await sites.vercel.deleteProject(siteProjectName(projectId))
  }

  return { start, startSystemPublish, redeploy, envChanged, advance, refresh, rename, setBadge, teardown }
}

export type SitePublisher = ReturnType<typeof createSitePublisher>

// ── Production ──

/** The Jobs route that runs a publish's stages. Task 6's outputFileTracingIncludes keys on it. */
export const SITE_PUBLISH_PATH = "/api/jobs/site-publish"
/**
 * The site-publish route's maxDuration, which the route has as a literal for Next to read, and the longest a Jobs run
 * of it may take. Within STAGE_LEASE_MS, so a claim outlives the delivery that holds it.
 */
export const SITE_PUBLISH_MAX_DURATION_S = 300
/** A stage is claimed before it runs, so a retried delivery of it is harmless. */
const SITE_PUBLISH_RETRIES = 2

/**
 * How long a person's chat message left unanswered counts as a planner turn pending or running. Well past the
 * planner's hard stop (PLANNER_HARD_STOP_MS, 4.5 min), so a running turn always counts, and short enough that a
 * message whose turn died doesn't keep the site from publishing for long.
 */
export const PLANNER_PENDING_MS = 10 * 60_000

/** The publisher's dependencies on this server. The heavy ones load on first use, as createProductionSiteRunner's do. */
export function productionSiteDeps(): SitePublishDeps {
  let sites: { key: string; value: SiteSites } | null = null
  return {
    store: dbSitePublishStore,
    sites() {
      const config = sitesConfig()
      if (!config) return null
      const key = [config.token, config.teamId, config.domain, config.holdingProject, [...config.protectedProjects].join(",")].join("\n")
      if (sites?.key !== key) sites = { key, value: { config, vercel: createVercelSites(config), ownership: createOwnershipCheck(dnsResolveTxt) } }
      return sites.value
    },
    publishingAvailable: () => sitePublishOpen(),
    async loadProject(projectId) {
      const [project] = await db.select().from(projects).where(eq(projects.id, projectId))
      return project && isWebPlatform(project.platform) ? project : null
    },
    async siteFiles(projectId) {
      const { listSiteFiles } = await import("@/lib/generated-site/store")
      return listSiteFiles(projectId)
    },
    async builtPages(projectId) {
      const [row] = await db
        .select({ count: count() })
        .from(sitePages)
        .where(and(eq(sitePages.projectId, projectId), eq(sitePages.status, "done")))
      return Number(row?.count ?? 0)
    },
    template: () => ({ text: siteTemplateFiles(), binary: publishedBinaryFiles() }),
    async refreshGenerated(projectId) {
      const { refreshGeneratedSiteFiles } = await import("@/lib/generated-site/refresh")
      return refreshGeneratedSiteFiles(projectId)
    },
    async openVm(projectId, userId) {
      const { getSiteRunner } = await import("@/lib/site-sandbox/runner")
      return getSiteRunner().openForBuild({ projectId, userId })
    },
    async gate(projectId, plan) {
      const [{ getSiteRunner }, { listSiteFiles }, { runGateStep }] = await Promise.all([
        import("@/lib/site-sandbox/runner"),
        import("@/lib/generated-site/store"),
        import("@/lib/agent/web/quality-gate"),
      ])
      // The gate's build step builds whatever the VM has, so it gets the stored files first, and a file deleted from
      // the store (and not part of the template) is removed. sync only writes; this is the only caller that deletes.
      // When the VM can't take the files, or can't be listed, it isn't running, and the publish opens it again.
      const runner = getSiteRunner()
      const stored = await listSiteFiles(projectId)
      const synced = await runner.sync(projectId, stored).catch(() => false)
      if (!synced) return { ok: false, vmLost: true }
      const onVm = await runner.list(projectId).catch(() => null)
      if (!onVm) return { ok: false, vmLost: true }
      const keep = new Set([...stored.map((file) => file.path), ...siteTemplateFiles().map((file) => file.path)])
      const extra = onVm.filter((path) => isSafeSitePath(path) && !keep.has(path))
      if (extra.length > 0 && !(await runner.remove(projectId, extra).catch(() => false))) return { ok: false, vmLost: true }
      return runGateStep(projectId, "build", { build: true, plan })
    },
    async runtimeSecrets(projectId) {
      const { siteRuntimeSecrets } = await import("@/lib/site-sandbox/secrets")
      return siteRuntimeSecrets(projectId, "live")
    },
    services: publishedSiteServices,
    async ownerPlan(projectId) {
      const [row] = await db.select({ plan: users.plan }).from(projects).innerJoin(users, eq(users.id, projects.userId)).where(eq(projects.id, projectId))
      return row?.plan ?? null
    },
    async agentBusy(projectId) {
      const { activeBuild } = await import("@/lib/agent/builds")
      if (await activeBuild(projectId)) return true
      // Read from the database, so it holds across instances: the chat's latest message being the person's means a
      // planner turn is pending or running, as the agent route's "start" reads it, until PLANNER_PENDING_MS.
      const [last] = await db
        .select({ role: messages.role, createdAt: messages.createdAt })
        .from(messages)
        .where(and(eq(messages.projectId, projectId), eq(messages.archived, false)))
        .orderBy(desc(messages.createdAt))
        .limit(1)
      return last?.role === "user" && Date.now() - last.createdAt.getTime() < PLANNER_PENDING_MS
    },
    async enqueue(projectId, attemptId, delayMs = 0, look = false) {
      // A JobsError carries the status Jobs answered, so a 429 or 5xx counts as passing.
      await startJobRun({
        path: SITE_PUBLISH_PATH,
        body: look ? { projectId, attemptId, look: true } : { projectId, attemptId },
        retries: SITE_PUBLISH_RETRIES,
        delaySeconds: Math.ceil(Math.max(0, delayMs) / 1000),
        timeoutSeconds: Math.min(jobTimeoutSeconds(), SITE_PUBLISH_MAX_DURATION_S),
      })
    },
    async stageRan(projectId) {
      const { stopSitePreviewIfStale } = await import("@/lib/site-server/credentials-changed")
      await stopSitePreviewIfStale(projectId)
    },
    now: () => Date.now(),
    randomSuffix,
  }
}

let production: { deps: SitePublishDeps; publisher: SitePublisher } | null = null

function productionSite() {
  if (!production) {
    const deps = productionSiteDeps()
    production = { deps, publisher: createSitePublisher(deps) }
  }
  return production
}

/** `createSitePublisher(productionSiteDeps())`, made once per process. */
export function productionSitePublisher(): SitePublisher {
  return productionSite().publisher
}

export const startSitePublish = (project: Project, user: SessionUser) => productionSitePublisher().start(project, user)
export const refreshSitePublish = (projectId: string) => productionSitePublisher().refresh(projectId)
export const renameSite = (project: Project, user: SessionUser, raw: string) => productionSitePublisher().rename(project, user, raw)
export const setSiteBadge = (project: Project, user: SessionUser, show: boolean) => productionSitePublisher().setBadge(project, user, show)

/**
 * Redeploys the project's live website with its credentials now (`redeploy`), after they changed. Never throws:
 * failures are logged by the error's name only.
 */
export async function queueSiteRedeploy(projectId: string): Promise<void> {
  try {
    await productionSitePublisher().redeploy(projectId)
  } catch (error) {
    logFailure(projectId, "redeploying it with its new credentials", error)
  }
}

/**
 * Whether a credential change changed the live website's variables (`envChanged`), so it needs a redeploy. True when
 * that can't be told. Never throws.
 */
export async function liveSiteEnvChanged(projectId: string): Promise<boolean> {
  try {
    return await productionSitePublisher().envChanged(projectId)
  } catch (error) {
    logFailure(projectId, "comparing its variables with the live ones", error)
    return true
  }
}

/**
 * Takes the project's website offline and forgets it, before the project or its owner is deleted: the Vercel
 * project goes, then the name is held for `userId` (the owner), or for no one when the site is suspended, and the
 * row deleted. A failed teardown keeps the row, so deleting can be tried again.
 */
export async function deleteSiteHosting(projectId: string, userId: number | null): Promise<void> {
  const { deps, publisher } = productionSite()
  await publisher.teardown(projectId)
  await deps.store.releaseAndForget(projectId, userId, new Date(deps.now()))
}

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
    badgeSaved: row.badge,
    canRemoveBadge: PLANS[plan].removeBadge,
    moving: siteIsMoving(row, config),
  }
}

/** The live address isn't the name's: the site was renamed, and moves at its next READY deployment. */
function siteIsMoving(row: SitePublish, config: SitesConfig | null): boolean {
  if (!row.liveUrl || !row.name || !config) return false
  let host: string
  try {
    host = new URL(row.liveUrl).host
  } catch {
    return false
  }
  return host !== siteHost(row.name, config)
}
