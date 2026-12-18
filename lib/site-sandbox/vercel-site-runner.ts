// The Vercel Sandbox implementation of SiteRunner: one VM per website project, started from the template snapshot,
// running the site's `next dev` behind the launcher's gate. Credentials reach the VM only as one JSON line on stdin,
// never through create options, args, files or logs.

import { randomBytes } from "node:crypto"
import { Readable } from "node:stream"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { previewSiteFiles } from "@/lib/generated-site/stamp"
import { unstampText } from "@/lib/generated-site/stamp-marks"
import { PLANS, type PlanId } from "@/lib/plans"
import { sandboxAllowedFor } from "@/lib/sandbox/allowed"
import type { SitePreviewStatus } from "@/lib/site-preview-protocol"
import {
  checkSiteExec,
  checkSiteRemovePaths,
  checkSiteRequestPath,
  SITE_BUILD_LIMITS,
  SITE_FORMAT_LIMITS,
  SITE_PREVIEW_LIMITS,
  SITE_REMOVE_TIMEOUT_MS,
  type SiteExecCommand,
  type SiteExecResult,
  SiteFormatError,
  type SiteFormatRun,
  SiteNotRunningError,
  type SiteRunner,
} from "@/lib/site-sandbox/runner"
import { siteCredentialsFingerprint, siteRuntimeSecrets } from "@/lib/site-sandbox/secrets"
import type { SiteSandboxState, SiteSandboxStore, SiteSessionCharge } from "@/lib/site-sandbox/state"
import { createSitePreviewToken, siteInternalSecret, sitePreviewEnterUrl, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

const INTERNAL_HEADER = "x-appxprompt-internal"
/** The cookie site-template/appx/preview-auth.ts reads. */
const PREVIEW_COOKIE = "appx_preview"
/** Where the snapshot has the template, in `site/`. File writes and the launcher's cwd are under it. */
const SANDBOX_HOME = "/vercel/sandbox"
const SITE_PREFIX = "site/"
const SITE_DIR = `${SANDBOX_HOME}/site`
/** The folders a site's own files live in, the same roots `isSafeSitePath` allows. `appx/`, `node_modules` and `.next` are not among them. */
const SITE_SOURCE_ROOTS = ["app", "components", "lib", "server", "public", "data"] as const
/** Generated from AppxPrompt's settings at every start, over whatever copy the project has stored. */
const SITE_HOSTS_PATH = "lib/site-hosts.json"
/** The platform kills a command this long after exec's own timeout, in case the signal doesn't reach it. */
const EXEC_KILL_GRACE_MS = 5_000
/** A session ending this soon is treated as over. */
const SOON_MS = 5_000
const HEALTH_TIMEOUT_MS = 3_000
const HEALTH_POLL_MS = 1_000
const SELFCHECK_TIMEOUT_MS = 10_000
/** Room for the last health poll (a sleep and a probe) and the save after the self-check, before the start claim ends. */
const CLAIM_MARGIN_MS = 10_000

/** The launcher's run, which returns once it has started. */
export type SiteDetachedRun = { cmd: string; args: string[]; cwd?: string; detached: true; stdin: Readable }
/** A run `exec` waits for (the SDK's non-detached form). `timeoutMs` has the platform kill it. */
export type SiteWaitedRun = {
  cmd: string
  args: string[]
  cwd: string
  env?: Record<string, string>
  signal?: AbortSignal
  timeoutMs?: number
  detached?: false
}
export type SiteCommandResult = { exitCode: number; stdout(): Promise<string>; stderr(): Promise<string> }

export type SiteSandboxHandle = {
  /** Stored in site_sandboxes.sandbox_id. */
  name: string
  domain(port: number): string
  writeFiles(files: { path: string; content: Buffer }[]): Promise<void>
  readdir(path: string, options: { withFileTypes: true }): Promise<Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>>
  runCommand(params: SiteDetachedRun): Promise<unknown>
  runCommand(params: SiteWaitedRun): Promise<SiteCommandResult>
  extendTimeout(ms: number): Promise<void>
  stop(): Promise<void>
  delete(): Promise<void>
}

/** `create` takes `source: { type: "snapshot", snapshotId }`; `get` is `Sandbox.get({ name })`. */
export type SiteSandboxSdk = { create(options: object): Promise<SiteSandboxHandle>; get(name: string): Promise<SiteSandboxHandle> }

export type SiteRunnerDeps = {
  sdk: SiteSandboxSdk
  state: SiteSandboxStore
  files(projectId: string): Promise<SiteFile[]>
  /** Stores files in the project's site_files, as putSiteFiles does. */
  saveFiles(projectId: string, files: SiteFile[]): Promise<void>
  /** The content of lib/site-hosts.json from AppxPrompt's settings and the project's backend now, written at every start. */
  siteHosts(projectId: string): Promise<string>
  /** The plan whose build allowance a build start or extension is counted against. */
  userPlan(userId: number): Promise<PlanId>
  /** Sent to the VM on stdin only. */
  credentials(projectId: string): Promise<Record<string, string>>
  allowedHosts(projectId: string): Promise<string[]>
  fetch: typeof fetch
  now(): number
  snapshotId: string
  /** The platform-wide ceiling of running previews. */
  maxRunning: number
  /** Asks the platform to keep the function running until `work` settles, which a background start needs. */
  keepAlive?(work: Promise<unknown>): void
  /** Waits between health polls. Tests replace it. */
  sleep?(ms: number): Promise<void>
}

type Running = { sandboxId: string; domain: string; deadlineAt: Date; sessionStartedAt: Date | null }

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * The project's files as the VM's paths, leaving out any path a site may not have, and stamped (previewSiteFiles)
 * unless `raw`: only `format` writes them as stored, for Biome, and stamps them again after. Absolute, because a VM
 * started from the snapshot resolves relative writes against /vercel rather than SANDBOX_HOME.
 */
/** Safe site paths on the VM, sorted. A missing folder is skipped. Dot names and `node_modules` are not walked. */
async function listSafeSitePaths(handle: SiteSandboxHandle): Promise<string[]> {
  const found: string[] = []
  const walk = async (relative: string) => {
    let entries: Awaited<ReturnType<SiteSandboxHandle["readdir"]>>
    try {
      entries = await handle.readdir(`${SITE_DIR}/${relative}`, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === "" || entry.name.startsWith(".") || entry.name === "node_modules") continue
      const next = `${relative}/${entry.name}`
      if (entry.isDirectory()) await walk(next)
      else if (entry.isFile() && isSafeSitePath(next)) found.push(next)
    }
  }
  for (const root of SITE_SOURCE_ROOTS) await walk(root)
  found.sort()
  return found
}

function siteWrites(files: SiteFile[], { raw = false } = {}) {
  const safe = files.filter((file) => isSafeSitePath(file.path))
  return (raw ? safe : previewSiteFiles(safe)).map((file) => ({
    path: `${SANDBOX_HOME}/${SITE_PREFIX}${file.path}`,
    content: Buffer.from(file.content),
  }))
}

/** Paths in batches whose content stays under readBatchBytes. A larger file gets a batch of its own. */
function readBatches(files: SiteFile[]): string[][] {
  const batches: string[][] = []
  let batch: string[] = []
  let size = 0
  for (const file of files) {
    const entry = Buffer.byteLength(file.content) + file.path.length
    if (batch.length > 0 && size + entry > SITE_FORMAT_LIMITS.readBatchBytes) {
      batches.push(batch)
      batch = []
      size = 0
    }
    batch.push(file.path)
    size += entry
  }
  if (batch.length > 0) batches.push(batch)
  return batches
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((content) => typeof content === "string")
  )
}

/** `biome lint` sorts the Tailwind classes (an unsafe fix, so `check --write` doesn't), then `check` formats. */
const FORMAT_RUNS: readonly (SiteFormatRun & { args: readonly string[] })[] = [
  {
    label: "Biome's class sorting",
    args: ["lint", "--write", "--unsafe", "--only=nursery/useSortedClasses"],
    timeoutMs: SITE_FORMAT_LIMITS.sortClassesMs,
  },
  // --no-errors-on-unmatched: a path Biome's includes leave out isn't a failure.
  { label: "Biome's formatter", args: ["check", "--write", "--no-errors-on-unmatched"], timeoutMs: SITE_FORMAT_LIMITS.checkMs },
]

/** The last `max` bytes of `text`, starting on a whole character. */
function lastBytes(text: string, max: number) {
  const bytes = Buffer.from(text)
  if (bytes.length <= max) return text
  let start = bytes.length - max
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++
  return bytes.subarray(start).toString("utf8")
}

/** The first `max` bytes of a response body, ending on a whole character. Stops reading there. */
async function readCapped(response: Response, max: number) {
  if (!response.body) return ""
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < max) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
  }
  if (size >= max) await reader.cancel().catch(() => {})
  // `stream: true` holds back a character cut at the end instead of decoding it as U+FFFD.
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max), { stream: true })
}

/** An allowance a session's time is taken from and given back to. */
type Charge = { take(ms: number, day: string): Promise<boolean>; giveBack(ms: number, day: string): Promise<void> }

export function createSiteRunner(deps: SiteRunnerDeps): SiteRunner {
  const { sdk, state } = deps
  const sleep = deps.sleep ?? sleepFor
  const { sessionMs, extendByMs } = SITE_PREVIEW_LIMITS

  const day = () => new Date(deps.now()).toISOString().slice(0, 10)

  function nextUtcMidnight() {
    const today = new Date(deps.now())
    return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1)).toISOString()
  }

  function runningOf(st: SiteSandboxState | null): Running | null {
    if (!st?.sandboxId || !st.domain || !st.deadlineAt) return null
    if (st.deadlineAt.getTime() - deps.now() <= SOON_MS) return null
    return { sandboxId: st.sandboxId, domain: st.domain, deadlineAt: st.deadlineAt, sessionStartedAt: st.sessionStartedAt }
  }

  function inBackground(work: Promise<unknown>) {
    const settled = work.then(
      () => {},
      () => {},
    )
    try {
      deps.keepAlive?.(settled)
    } catch {
      // Outside a request there is nothing to extend.
    }
  }

  /**
   * Gives `ms` back to the allowance that paid, the preview or the build one, on both the project's count and the
   * person's. Best effort, and never below zero.
   */
  async function refund(projectId: string, userId: number, ms: number, onDay: string, chargedTo: SiteSessionCharge = "preview") {
    if (ms <= 0) return
    if (chargedTo === "build") {
      await state.addBuildUsage(projectId, -ms, onDay).catch(() => {})
      await state.addUserBuildUsage(userId, -ms, onDay).catch(() => {})
      return
    }
    await state.addProjectUsage(projectId, -ms, onDay).catch(() => {})
    await state.addUserUsage(userId, -ms, onDay).catch(() => {})
  }

  /** Gives back the part of a session's charge that the VM never used, on the day that allowance was counted. */
  async function refundUnused(projectId: string, st: SiteSandboxState) {
    if (!st.deadlineAt) return
    const chargedTo = st.chargedTo ?? "preview"
    const onDay = (chargedTo === "build" ? st.buildUsageDay : st.usageDay) ?? day()
    await refund(projectId, st.userId, st.deadlineAt.getTime() - deps.now(), onDay, chargedTo)
  }

  function previewCharge(projectId: string, userId: number, plan: PlanId): Charge {
    const allowance = PLANS[plan].sitePreviewDailyMs
    return {
      async take(ms, onDay) {
        if ((await state.addProjectUsage(projectId, ms, onDay)) > allowance.project) {
          await state.addProjectUsage(projectId, -ms, onDay).catch(() => {})
          return false
        }
        if ((await state.addUserUsage(userId, ms, onDay)) > allowance.user) {
          await refund(projectId, userId, ms, onDay)
          return false
        }
        return true
      },
      giveBack: (ms, onDay) => refund(projectId, userId, ms, onDay),
    }
  }

  /**
   * Counts `ms` of build time on the project and on the person, and answers whether the person's total for `onDay`
   * stays within their plan's build allowance. Over it, both counts are given back. Throws only before charging
   * anything, or with what it charged given back.
   */
  async function takeBuild(projectId: string, userId: number, ms: number, onDay: string) {
    const allowance = PLANS[await deps.userPlan(userId)].siteBuildDailyMs
    await state.addBuildUsage(projectId, ms, onDay)
    let userTotal: number
    try {
      userTotal = await state.addUserBuildUsage(userId, ms, onDay)
    } catch (error) {
      await state.addBuildUsage(projectId, -ms, onDay).catch(() => {})
      throw error
    }
    if (userTotal <= allowance) return true
    await refund(projectId, userId, ms, onDay, "build")
    return false
  }

  function buildCharge(projectId: string, userId: number): Charge {
    return {
      take: (ms, onDay) => takeBuild(projectId, userId, ms, onDay),
      giveBack: (ms, onDay) => refund(projectId, userId, ms, onDay, "build"),
    }
  }

  async function discard(name: string, handle?: SiteSandboxHandle) {
    try {
      const target = handle ?? (await sdk.get(name))
      await target.stop().catch(() => {})
      await target.delete().catch(() => {})
    } catch {
      // Best effort: the sandbox may already be gone.
    }
  }

  function probe(domain: string, route: string, projectId: string, timeoutMs: number) {
    return deps.fetch(`${domain}${route}`, {
      headers: { [INTERNAL_HEADER]: siteInternalSecret(projectId) },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    })
  }

  async function healthy(domain: string, projectId: string) {
    try {
      const response = await probe(domain, "/appx-internal/health", projectId, HEALTH_TIMEOUT_MS)
      await response.body?.cancel().catch(() => {})
      return response.status === 200
    } catch {
      return false
    }
  }

  /** A running VM gets a second probe shortly after a first that didn't answer, so one slow answer doesn't end it. */
  async function runningHealthy(domain: string, projectId: string) {
    if (await healthy(domain, projectId)) return true
    await sleep(SITE_PREVIEW_LIMITS.healthRetryMs)
    return healthy(domain, projectId)
  }

  /** Polls until `startWaitMs`, or until there's only just time left to self-check and save before `claim` runs out. */
  async function waitForHealth(domain: string, projectId: string, claim: Date) {
    const until = Math.min(
      deps.now() + SITE_PREVIEW_LIMITS.startWaitMs,
      claim.getTime() - SELFCHECK_TIMEOUT_MS - CLAIM_MARGIN_MS,
    )
    for (;;) {
      if (await healthy(domain, projectId)) return
      if (deps.now() >= until) throw new Error("The preview did not become healthy.")
      await sleep(HEALTH_POLL_MS)
    }
  }

  /** Egress must be blocked and every credential must have arrived, or the VM never serves. Returns the problem. */
  async function selfCheck(domain: string, projectId: string, credentialCount: number) {
    let result: unknown
    try {
      const response = await probe(domain, "/appx-internal/selfcheck", projectId, SELFCHECK_TIMEOUT_MS)
      if (response.status !== 200) return "the self-check did not answer"
      result = JSON.parse(await response.text())
    } catch {
      return "the self-check did not answer with JSON"
    }
    if (!isRecord(result)) return "the self-check has no result"
    if (result.egressBlocked !== true) return "egress is not blocked"
    if (result.envKeys !== credentialCount) return "credentials did not all arrive"
    return null
  }

  /**
   * Runs in the background holding the start claim `claim`, with a session already charged to `chargedTo` on
   * `chargedOn`. Never throws. If the claim is gone by the end (it ran out and another start took over, `stop` ended
   * it, or the project was deleted), the VM is discarded rather than saved.
   */
  async function start(projectId: string, userId: number, chargedOn: string, claim: Date, chargedTo: SiteSessionCharge) {
    let handle: SiteSandboxHandle | null = null
    let startedAt = 0
    /** What the start was doing, logged when it fails: a fixed phrase, never a value. */
    let stage = "loading the site"
    let claimGone = false
    try {
      const [stored, credentials, hosts, siteHosts] = await Promise.all([
        deps.files(projectId),
        deps.credentials(projectId),
        deps.allowedHosts(projectId),
        deps.siteHosts(projectId),
      ])
      // The stored copy may come from older settings, and the site's CSP and image hosts are built from it.
      const files = [...stored.filter((file) => file.path !== SITE_HOSTS_PATH), { path: SITE_HOSTS_PATH, content: siteHosts }]
      if (stored.find((file) => file.path === SITE_HOSTS_PATH)?.content !== siteHosts) {
        // The VM gets the fresh copy either way, so a failed save doesn't fail the start.
        await deps
          .saveFiles(projectId, [{ path: SITE_HOSTS_PATH, content: siteHosts }])
          .catch(() => console.warn("[site-sandbox] saving the fresh site hosts failed"))
      }
      const name = `site-${projectId.slice(0, 8)}-${deps.now().toString(36)}-${randomBytes(3).toString("hex")}`
      // The VM's timeout runs from its creation, so the session does too.
      startedAt = deps.now()
      stage = "creating the VM"
      handle = await sdk.create({
        name,
        source: { type: "snapshot", snapshotId: deps.snapshotId },
        ports: [SITE_PREVIEW_LIMITS.port],
        timeout: sessionMs,
        resources: { vcpus: SITE_PREVIEW_LIMITS.vcpus },
        persistent: false,
        networkPolicy: hosts.length > 0 ? { allow: hosts } : "deny-all",
      })
      stage = "writing the files"
      const writes = siteWrites(files)
      if (writes.length > 0) await handle.writeFiles(writes)
      stage = "launching"
      const launch = JSON.stringify({
        projectId,
        previewSecret: sitePreviewSecret(projectId),
        internalSecret: siteInternalSecret(projectId),
        port: SITE_PREVIEW_LIMITS.port,
        secrets: credentials,
      })
      await handle.runCommand({
        cmd: "node",
        args: [`${SITE_PREFIX}appx/launcher.mjs`],
        cwd: SANDBOX_HOME,
        detached: true,
        stdin: Readable.from([`${launch}\n`]),
      })

      const domain = handle.domain(SITE_PREVIEW_LIMITS.port)
      stage = "waiting for health"
      await waitForHealth(domain, projectId, claim)
      const problem = await selfCheck(domain, projectId, Object.keys(credentials).length)
      if (problem) {
        stage = `the self-check: ${problem}`
        throw new Error(problem)
      }
      stage = "saving"
      const saved = await state.saveStarted(projectId, claim, {
        sandboxId: name,
        domain,
        sessionStartedAt: new Date(startedAt),
        deadlineAt: new Date(startedAt + sessionMs),
        chargedTo,
        credentialsFingerprint: siteCredentialsFingerprint(credentials),
      })
      if (!saved) {
        // Stop ended it, the project is gone, or another start took over: not the VM's failure.
        claimGone = true
        throw new Error("The start claim is gone.")
      }
    } catch {
      // The VM ran from its creation until now, and that time is charged. The rest of the session goes back.
      const used = handle ? Math.min(sessionMs, Math.max(0, deps.now() - startedAt)) : 0
      if (handle) await discard(handle.name, handle)
      if (claimGone) {
        await state.releaseClaim(projectId, claim).catch(() => {})
      } else {
        console.warn(`[site-sandbox] a start failed: ${stage}`)
        // Counted in the same write that ends the claim, so no open between them starts another VM at once.
        if (!(await state.failStart(projectId, claim, new Date(deps.now())).catch(() => false))) {
          await state.releaseClaim(projectId, claim).catch(() => {})
        }
      }
      await refund(projectId, userId, sessionMs - used, chargedOn, chargedTo)
    }
  }

  /** Whether the last failed starts hold off another one now: always after `maxFailedStarts`, else for a backoff. */
  function backingOff(st: SiteSandboxState | null) {
    if (!st || st.failureCount <= 0) return false
    if (st.failureCount >= SITE_PREVIEW_LIMITS.maxFailedStarts) return true
    if (!st.lastFailedAt) return false
    const backoff = SITE_PREVIEW_LIMITS.failureBackoffMs * 2 ** (st.failureCount - 1)
    return deps.now() < st.lastFailedAt.getTime() + backoff
  }

  /**
   * Extends a session that is about to end, when `charge` has room and the session stays under its maximum. `open`
   * charges the preview allowances and `openForBuild` the build allowance, whichever paid for the session's start.
   */
  async function extendIfNeeded(projectId: string, running: Running, charge: Charge) {
    const now = deps.now()
    const deadline = running.deadlineAt.getTime()
    if (deadline - now >= SITE_PREVIEW_LIMITS.extendWhenMs) return
    const startedAt = running.sessionStartedAt?.getTime() ?? now
    if (deadline + extendByMs - startedAt > SITE_PREVIEW_LIMITS.maxSessionMs) return
    const today = day()
    try {
      if (!(await charge.take(extendByMs, today))) return
    } catch {
      return
    }
    const extended = new Date(deadline + extendByMs)
    // Only one of several opens near the deadline moves it, so only one extends and stays charged.
    if (!(await state.extendDeadline(projectId, running.sandboxId, running.deadlineAt, extended).catch(() => false))) {
      await charge.giveBack(extendByMs, today)
      return
    }
    try {
      await (await sdk.get(running.sandboxId)).extendTimeout(extendByMs)
    } catch {
      // The platform refused (or the VM is gone): this session ends on time, and the next open starts another.
      await state.extendDeadline(projectId, running.sandboxId, extended, running.deadlineAt).catch(() => false)
      await charge.giveBack(extendByMs, today)
    }
  }

  function runningStatus(projectId: string, userId: number, domain: string): SitePreviewStatus {
    return { state: "running", url: sitePreviewEnterUrl(domain, createSitePreviewToken(projectId, userId, deps.now())) }
  }

  /** Clears a VM that is no longer usable from the state, gives back what it didn't use, and stops it in the background. */
  async function dropStale(projectId: string, st: SiteSandboxState) {
    if (!st.sandboxId) return
    if (await state.clearIfCurrent(projectId, st.sandboxId).catch(() => false)) {
      await refundUnused(projectId, st)
      inBackground(discard(st.sandboxId))
    }
  }

  return {
    async open(input) {
      const { projectId, userId, plan } = input
      let claim: Date | null = null
      let charged: { project: boolean; user: boolean; day: string } | null = null
      try {
        const current = await state.get(projectId)
        const running = runningOf(current)
        if (current && running) {
          if (await runningHealthy(running.domain, projectId)) {
            await extendIfNeeded(projectId, running, previewCharge(projectId, userId, plan))
            return runningStatus(projectId, userId, running.domain)
          }
          await dropStale(projectId, current)
        } else if (current?.sandboxId) {
          await dropStale(projectId, current)
        }

        // Only the owner reaches open, so only they can clear the streak.
        if (input.retry && current && current.failureCount > 0) await state.clearFailures(projectId)
        else if (backingOff(current)) return { state: "unavailable" }

        const until = new Date(deps.now() + SITE_PREVIEW_LIMITS.startClaimMs)
        if (!(await state.claimStart(projectId, userId, until))) return { state: "starting" }
        claim = until
        // Another request may have finished a start between the read above and the claim.
        const fresh = runningOf(await state.get(projectId))
        if (fresh) {
          await state.releaseClaim(projectId, claim)
          return runningStatus(projectId, userId, fresh.domain)
        }

        // Starts in flight count too, or a burst of opens would all read the same total and all start.
        if ((await state.countRunning(new Date(deps.now()), projectId)) >= deps.maxRunning) {
          await state.releaseClaim(projectId, claim)
          return { state: "busy" }
        }

        const allowance = PLANS[plan].sitePreviewDailyMs
        const today = day()
        charged = { project: false, user: false, day: today }
        const projectTotal = await state.addProjectUsage(projectId, sessionMs, today)
        charged.project = true
        if (projectTotal <= allowance.project) {
          const userTotal = await state.addUserUsage(userId, sessionMs, today)
          charged.user = true
          if (userTotal <= allowance.user) {
            inBackground(start(projectId, userId, today, claim, "preview"))
            return { state: "starting" }
          }
        }
        const reason = charged.user ? "user" : "project"
        await state.addProjectUsage(projectId, -sessionMs, today).catch(() => {})
        if (charged.user) await state.addUserUsage(userId, -sessionMs, today).catch(() => {})
        charged = null
        await state.releaseClaim(projectId, claim)
        return { state: "paused", reason, resumesAt: nextUtcMidnight() }
      } catch {
        console.warn("[site-sandbox] opening a preview failed")
        if (charged?.project) await state.addProjectUsage(projectId, -sessionMs, charged.day).catch(() => {})
        if (charged?.user) await state.addUserUsage(userId, -sessionMs, charged.day).catch(() => {})
        if (claim) await state.releaseClaim(projectId, claim).catch(() => {})
        return { state: "unavailable" }
      }
    },

    async sync(projectId, files) {
      try {
        const running = runningOf(await state.get(projectId))
        if (!running) return false
        const writes = siteWrites(files)
        if (writes.length > 0) await (await sdk.get(running.sandboxId)).writeFiles(writes)
        return true
      } catch {
        return false
      }
    },

    async list(projectId) {
      const running = runningOf(await state.get(projectId).catch(() => null))
      if (!running) return null
      try {
        return await listSafeSitePaths(await sdk.get(running.sandboxId))
      } catch {
        return null
      }
    },

    async remove(projectId, paths) {
      checkSiteRemovePaths(paths)
      if (!runningOf(await state.get(projectId).catch(() => null))) return false
      if (paths.length === 0) return true
      try {
        const result = await exec(projectId, "rm", ["-f", "--", ...paths], SITE_REMOVE_TIMEOUT_MS)
        return result.exitCode === 0
      } catch (error) {
        if (error instanceof TypeError) throw error
        return false
      }
    },

    async stop(projectId) {
      const st = await state.get(projectId)
      if (!st) return
      // A start in flight then can't save: it discards its VM and refunds.
      if (st.startingUntil) await state.releaseClaim(projectId, st.startingUntil)
      if (!st.sandboxId) return
      if (await state.clearIfCurrent(projectId, st.sandboxId).catch(() => false)) await refundUnused(projectId, st)
      await discard(st.sandboxId)
    },

    async openForBuild({ projectId, userId }) {
      // The same cost control as the preview route: someone off the list gets no VM for a build either.
      if (!webProjectsEnabled() || !sandboxAllowedFor(userId)) return "unavailable"
      let claim: Date | null = null
      let chargedOn: string | null = null
      try {
        const current = await state.get(projectId)
        const running = runningOf(current)
        if (current && running) {
          if (await runningHealthy(running.domain, projectId)) {
            await extendIfNeeded(projectId, running, buildCharge(projectId, userId))
            return "running"
          }
          await dropStale(projectId, current)
        } else if (current?.sandboxId) {
          await dropStale(projectId, current)
        }

        // Only the owner's retry clears a streak. A backoff ends by itself, so the build waits it out.
        if (current && current.failureCount >= SITE_PREVIEW_LIMITS.maxFailedStarts) return "unavailable"
        if (backingOff(current)) return "starting"

        const until = new Date(deps.now() + SITE_PREVIEW_LIMITS.startClaimMs)
        if (!(await state.claimStart(projectId, userId, until))) return "starting"
        claim = until
        if (runningOf(await state.get(projectId))) {
          await state.releaseClaim(projectId, claim)
          return "running"
        }
        if ((await state.countRunning(new Date(deps.now()), projectId)) >= deps.maxRunning) {
          await state.releaseClaim(projectId, claim)
          return "starting"
        }

        const today = day()
        // Over the person's allowance, takeBuild has already given both counts back.
        if (!(await takeBuild(projectId, userId, sessionMs, today))) {
          await state.releaseClaim(projectId, claim)
          return "unavailable"
        }
        chargedOn = today
        inBackground(start(projectId, userId, today, claim, "build"))
        return "starting"
      } catch {
        console.warn("[site-sandbox] opening the VM for a build failed")
        if (chargedOn) await refund(projectId, userId, sessionMs, chargedOn, "build")
        if (claim) await state.releaseClaim(projectId, claim).catch(() => {})
        return "unavailable"
      }
    },

    async request(projectId, path, init = {}) {
      checkSiteRequestPath(path)
      const st = await state.get(projectId)
      const running = runningOf(st)
      if (!st || !running) throw new SiteNotRunningError()
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(init.headers ?? {})) {
        const lower = name.toLowerCase()
        if (lower !== INTERNAL_HEADER && lower !== "cookie") headers[lower] = value
      }
      headers[INTERNAL_HEADER] = siteInternalSecret(projectId)
      // As the owner, so owner-only pages render as they do for them.
      headers.cookie = `${PREVIEW_COOKIE}=${createSitePreviewToken(projectId, st.userId, deps.now())}`
      const response = await deps.fetch(`${running.domain}${path}`, {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: init.body }),
        redirect: "manual",
        signal: AbortSignal.timeout(SITE_BUILD_LIMITS.requestTimeoutMs),
      })
      const body = await readCapped(response, SITE_BUILD_LIMITS.maxBodyBytes)
      const answered: Record<string, string> = {}
      response.headers.forEach((value, name) => {
        answered[name.toLowerCase()] = value
      })
      return { status: response.status, headers: answered, body }
    },

    exec,

    async format(projectId, files) {
      const running = runningOf(await state.get(projectId))
      if (!running) return null
      let handle: SiteSandboxHandle
      try {
        handle = await sdk.get(running.sandboxId)
      } catch {
        return null
      }
      const safe = files.filter((file) => isSafeSitePath(file.path))
      const fits = (file: SiteFile) => Buffer.byteLength(file.content) <= SITE_FORMAT_LIMITS.maxFileBytes
      const formattable = safe.filter(fits)
      // A file too large to format still reaches the VM, stamped as sync would write it.
      const unformatted = safe.filter((file) => !fits(file))
      try {
        if (unformatted.length > 0) await handle.writeFiles(siteWrites(unformatted))
        if (formattable.length > 0) await handle.writeFiles(siteWrites(formattable, { raw: true }))
      } catch {
        return null
      }
      if (formattable.length === 0) return files
      const paths = formattable.map((file) => file.path)
      let formatted: Map<string, string> | null = null
      try {
        for (const run of FORMAT_RUNS) {
          const result = await exec(projectId, "node_modules/.bin/biome", [...run.args, ...paths], run.timeoutMs)
          if (result.exitCode === 124 || result.exitCode === 127) {
            throw new SiteFormatError("biome", result, { label: run.label, timeoutMs: run.timeoutMs })
          }
        }
        // Written raw just before, so unstamped unless a sync raced the format. Unstamped either way, so a stamp
        // never reaches the store, and the restamp below never stamps twice.
        const read = await readBack(projectId, formattable)
        formatted = new Map([...read].map(([path, content]) => [path, unstampText(content)]))
      } finally {
        // Stamped again whatever happened: as Biome left them, or as stored when it didn't finish.
        const restamp = formattable.map((file) => ({ path: file.path, content: formatted?.get(file.path) ?? file.content }))
        await handle.writeFiles(siteWrites(restamp)).catch(() => console.warn("[site-sandbox] restamping formatted files failed"))
      }
      const read = formatted ?? new Map<string, string>()
      return files.map((file) => {
        const content = read.get(file.path)
        return content === undefined ? file : { path: file.path, content }
      })
    },
  }

  async function exec(projectId: string, cmd: SiteExecCommand, args: string[], timeoutMs: number): Promise<SiteExecResult> {
    // Checked and run as one copy, so what was checked is what runs.
    const argv = [...args]
    checkSiteExec(cmd, argv)
    const running = runningOf(await state.get(projectId))
    if (!running) throw new SiteNotRunningError()
    let handle: SiteSandboxHandle
    try {
      handle = await sdk.get(running.sandboxId)
    } catch {
      throw new SiteNotRunningError()
    }
    const signal = AbortSignal.timeout(timeoutMs)
    const timedOut: SiteExecResult = { exitCode: 124, stdout: "", stderr: `timed out after ${timeoutMs / 1000}s` }
    const max = SITE_BUILD_LIMITS.maxOutputBytes
    const run = (async (): Promise<SiteExecResult> => {
      const result = await handle.runCommand({
        cmd,
        args: argv,
        cwd: SITE_DIR,
        signal,
        timeoutMs: timeoutMs + EXEC_KILL_GRACE_MS,
      })
      const [stdout, stderr] = await Promise.all([result.stdout(), result.stderr()])
      return { exitCode: result.exitCode, stdout: lastBytes(stdout, max), stderr: lastBytes(stderr, max) }
    })()
    // Settles once the timeout fires, even if the SDK never does.
    const aborted = new Promise<null>((resolve) => {
      if (signal.aborted) resolve(null)
      else signal.addEventListener("abort", () => resolve(null), { once: true })
    })
    run.catch(() => {})
    try {
      return (await Promise.race([run, aborted])) ?? timedOut
    } catch (error) {
      if (signal.aborted) return timedOut
      throw error
    }
  }

  /**
   * What Biome left in each of `files`, read with appx/read-files.mjs in batches under its cap. A file it can't read
   * is left out. Throws SiteFormatError when the script fails or prints something other than its JSON.
   */
  async function readBack(projectId: string, files: SiteFile[]): Promise<Map<string, string>> {
    const read = new Map<string, string>()
    for (const batch of readBatches(files)) {
      let pending = batch
      while (pending.length > 0) {
        const result = await exec(projectId, "node", ["appx/read-files.mjs", ...pending], SITE_FORMAT_LIMITS.readBackMs)
        if (result.exitCode !== 0) throw new SiteFormatError("read-back", result)
        let parsed: unknown
        try {
          parsed = JSON.parse(result.stdout)
        } catch {
          parsed = undefined
        }
        if (!isStringRecord(parsed)) {
          throw new SiteFormatError("read-back", {
            exitCode: result.exitCode,
            stdout: "",
            stderr: "read-files.mjs printed something other than its JSON of files.",
          })
        }
        const got = Object.entries(parsed).filter(([path]) => pending.includes(path))
        for (const [path, content] of got) read.set(path, content)
        // The paths the cap left out. None read means a file over the cap on its own: it can't be read back.
        const left = result.stderr.split("\n").filter((path) => pending.includes(path) && !read.has(path))
        if (got.length === 0) break
        pending = left
      }
    }
    return read
  }
}

/** Phase 1's egress allow-list: AppxPrompt itself, Google Fonts, and the ImageKit endpoint when one is set. */
export function siteAllowedHosts(): string[] {
  const hosts = new Set<string>()
  for (const url of [process.env.NEXT_PUBLIC_APP_URL, process.env.IMAGEKIT_URL_ENDPOINT]) {
    if (!url) continue
    try {
      hosts.add(new URL(url).hostname)
    } catch {
      // Not a URL: nothing to allow.
    }
  }
  hosts.add("fonts.googleapis.com")
  hosts.add("fonts.gstatic.com")
  return [...hosts]
}

function maxRunningFromEnv() {
  const raw = process.env.SITE_PREVIEW_MAX_RUNNING
  const value = raw ? Number(raw) : NaN
  return Number.isInteger(value) && value >= 0 ? value : SITE_PREVIEW_LIMITS.defaultMaxRunning
}

/** The real thing: the Vercel SDK, the database state and the stored site files. Loaded on first use. */
export async function createProductionSiteRunner(): Promise<SiteRunner> {
  const snapshotId = process.env.SITE_TEMPLATE_SNAPSHOT_ID
  if (!snapshotId) throw new Error("SITE_TEMPLATE_SNAPSHOT_ID is not set")
  const [
    { Sandbox },
    { dbSiteSandboxStore },
    { listSiteFiles, putSiteFiles },
    { projectSiteHosts },
    { siteVmAllowedHosts },
    { db, users },
    { eq },
    { after },
  ] = await Promise.all([
    import("@vercel/sandbox"),
    import("@/lib/site-sandbox/state"),
    import("@/lib/generated-site/store"),
    import("@/lib/site-sandbox/site-hosts"),
    import("@/lib/site-server/credentials"),
    import("@/db"),
    import("drizzle-orm"),
    import("next/server"),
  ])
  const { VERCEL_TEAM_ID: teamId, VERCEL_PROJECT_ID: projectId, VERCEL_TOKEN: token } = process.env
  const auth = teamId && projectId && token ? { teamId, projectId, token } : {}
  const wrap = (sandbox: InstanceType<typeof Sandbox>): SiteSandboxHandle => ({
    name: sandbox.name,
    domain: (port) => sandbox.domain(port),
    writeFiles: (files) => sandbox.writeFiles(files),
    readdir: (dir, options) => sandbox.fs.readdir(dir, options),
    runCommand: ((params: SiteDetachedRun | SiteWaitedRun) =>
      params.detached ? sandbox.runCommand(params) : sandbox.runCommand(params)) as SiteSandboxHandle["runCommand"],
    extendTimeout: (ms) => sandbox.extendTimeout(ms),
    stop: async () => {
      await sandbox.stop()
    },
    delete: () => sandbox.delete(),
  })

  return createSiteRunner({
    sdk: {
      create: async (options) => wrap(await Sandbox.create({ ...options, ...auth })),
      get: async (name) => wrap(await Sandbox.get({ name, ...auth })),
    },
    state: dbSiteSandboxStore,
    files: listSiteFiles,
    saveFiles: (id, files) => putSiteFiles(id, files),
    siteHosts: projectSiteHosts,
    userPlan: async (userId) => {
      const [row] = await db.select({ plan: users.plan }).from(users).where(eq(users.id, userId))
      return row?.plan ?? "free"
    },
    // The preview's owner secret, never the live site's: this VM runs the agent's code.
    credentials: (id) => siteRuntimeSecrets(id, "preview"),
    // Phase 1's hosts and the connected services', which the site's routes call.
    allowedHosts: siteVmAllowedHosts,
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    snapshotId,
    maxRunning: maxRunningFromEnv(),
    keepAlive: (work) => after(() => work),
  })
}
