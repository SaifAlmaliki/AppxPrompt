// The Vercel Sandbox implementation of SiteRunner: one VM per website project, started from the template snapshot,
// running the site's `next dev` behind the launcher's gate. Credentials reach the VM only as one JSON line on stdin,
// never through create options, args, files or logs.

import { randomBytes } from "node:crypto"
import { Readable } from "node:stream"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { PLANS, type PlanId } from "@/lib/plans"
import type { SitePreviewStatus } from "@/lib/site-preview-protocol"
import { SITE_PREVIEW_LIMITS, type SiteRunner } from "@/lib/site-sandbox/runner"
import type { SiteSandboxState, SiteSandboxStore } from "@/lib/site-sandbox/state"
import { createSitePreviewToken, siteInternalSecret, sitePreviewEnterUrl, sitePreviewSecret } from "@/lib/site-sandbox/token"

const INTERNAL_HEADER = "x-appxprompt-internal"
/** Where the snapshot has the template, in `site/`. File writes and the launcher's cwd are under it. */
const SANDBOX_HOME = "/vercel/sandbox"
const SITE_PREFIX = "site/"
/** A session ending this soon is treated as over. */
const SOON_MS = 5_000
const HEALTH_TIMEOUT_MS = 3_000
const HEALTH_POLL_MS = 1_000
const SELFCHECK_TIMEOUT_MS = 10_000
/** Room for the last health poll (a sleep and a probe) and the save after the self-check, before the start claim ends. */
const CLAIM_MARGIN_MS = 10_000

export type SiteSandboxHandle = {
  /** Stored in site_sandboxes.sandbox_id. */
  name: string
  domain(port: number): string
  writeFiles(files: { path: string; content: Buffer }[]): Promise<void>
  runCommand(params: { cmd: string; args: string[]; cwd?: string; detached: true; stdin: Readable }): Promise<unknown>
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
 * The project's files as the VM's paths, leaving out any path a site may not have. Absolute, because a VM started
 * from the snapshot resolves relative writes against /vercel rather than SANDBOX_HOME.
 */
function siteWrites(files: SiteFile[]) {
  return files
    .filter((file) => isSafeSitePath(file.path))
    .map((file) => ({ path: `${SANDBOX_HOME}/${SITE_PREFIX}${file.path}`, content: Buffer.from(file.content) }))
}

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

  /** Gives `ms` back to both allowances. Best effort, and never below zero. */
  async function refund(projectId: string, userId: number, ms: number, onDay: string) {
    if (ms <= 0) return
    await state.addProjectUsage(projectId, -ms, onDay).catch(() => {})
    await state.addUserUsage(userId, -ms, onDay).catch(() => {})
  }

  /** Gives back the part of a session's charge that the VM never used, on the day the project's usage was counted. */
  async function refundUnused(projectId: string, st: SiteSandboxState) {
    if (st.deadlineAt) await refund(projectId, st.userId, st.deadlineAt.getTime() - deps.now(), st.usageDay ?? day())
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
   * Runs in the background holding the start claim `claim`, with a session already charged on `chargedOn`. Never throws.
   * If the claim is gone by the end (it ran out and another start took over, `stop` ended it, or the project was
   * deleted), the VM is discarded rather than saved.
   */
  async function start(projectId: string, userId: number, chargedOn: string, claim: Date) {
    let handle: SiteSandboxHandle | null = null
    let startedAt = 0
    /** What the start was doing, logged when it fails: a fixed phrase, never a value. */
    let stage = "loading the site"
    let claimGone = false
    try {
      const [files, credentials, hosts] = await Promise.all([
        deps.files(projectId),
        deps.credentials(projectId),
        deps.allowedHosts(projectId),
      ])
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
      await refund(projectId, userId, sessionMs - used, chargedOn)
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

  /** Extends a session that is about to end, when both allowances have room and the session stays under its maximum. */
  async function extendIfNeeded(input: { projectId: string; userId: number; plan: PlanId }, running: Running) {
    const { projectId, userId } = input
    const now = deps.now()
    const deadline = running.deadlineAt.getTime()
    if (deadline - now >= SITE_PREVIEW_LIMITS.extendWhenMs) return
    const startedAt = running.sessionStartedAt?.getTime() ?? now
    if (deadline + extendByMs - startedAt > SITE_PREVIEW_LIMITS.maxSessionMs) return
    const allowance = PLANS[input.plan].sitePreviewDailyMs
    const today = day()
    try {
      if ((await state.addProjectUsage(projectId, extendByMs, today)) > allowance.project) {
        await state.addProjectUsage(projectId, -extendByMs, today).catch(() => {})
        return
      }
      if ((await state.addUserUsage(userId, extendByMs, today)) > allowance.user) {
        await refund(projectId, userId, extendByMs, today)
        return
      }
    } catch {
      return
    }
    const extended = new Date(deadline + extendByMs)
    // Only one of several opens near the deadline moves it, so only one extends and stays charged.
    if (!(await state.extendDeadline(projectId, running.sandboxId, running.deadlineAt, extended).catch(() => false))) {
      await refund(projectId, userId, extendByMs, today)
      return
    }
    try {
      await (await sdk.get(running.sandboxId)).extendTimeout(extendByMs)
    } catch {
      // The platform refused (or the VM is gone): this session ends on time, and the next open starts another.
      await state.extendDeadline(projectId, running.sandboxId, extended, running.deadlineAt).catch(() => false)
      await refund(projectId, userId, extendByMs, today)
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
            await extendIfNeeded(input, running)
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
            inBackground(start(projectId, userId, today, claim))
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

    async stop(projectId) {
      const st = await state.get(projectId)
      if (!st) return
      // A start in flight then can't save: it discards its VM and refunds.
      if (st.startingUntil) await state.releaseClaim(projectId, st.startingUntil)
      if (!st.sandboxId) return
      if (await state.clearIfCurrent(projectId, st.sandboxId).catch(() => false)) await refundUnused(projectId, st)
      await discard(st.sandboxId)
    },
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
  const [{ Sandbox }, { dbSiteSandboxStore }, { listSiteFiles }, { after }] = await Promise.all([
    import("@vercel/sandbox"),
    import("@/lib/site-sandbox/state"),
    import("@/lib/generated-site/store"),
    import("next/server"),
  ])
  const { VERCEL_TEAM_ID: teamId, VERCEL_PROJECT_ID: projectId, VERCEL_TOKEN: token } = process.env
  const auth = teamId && projectId && token ? { teamId, projectId, token } : {}
  const wrap = (sandbox: InstanceType<typeof Sandbox>): SiteSandboxHandle => ({
    name: sandbox.name,
    domain: (port) => sandbox.domain(port),
    writeFiles: (files) => sandbox.writeFiles(files),
    runCommand: (params) => sandbox.runCommand(params),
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
    // Phase 5 wires siteRuntimeSecrets(projectId) in here.
    credentials: async () => ({}),
    allowedHosts: async () => siteAllowedHosts(),
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    snapshotId,
    maxRunning: maxRunningFromEnv(),
    keepAlive: (work) => after(() => work),
  })
}
