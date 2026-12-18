// A fake Vercel SDK, an in-memory SiteSandboxStore, a fake clock and a fake fetch for the site runner's tests.

import type { SiteFile } from "@/lib/generated-site/files"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import type { PlanId } from "@/lib/plans"
import type { SiteSandboxState, SiteSandboxStore } from "@/lib/site-sandbox/state"
import type { SiteBackend } from "@/lib/site-protocol"
import {
  createSiteRunner,
  type SiteDetachedRun,
  type SiteSandboxHandle,
  type SiteWaitedRun,
} from "@/lib/site-sandbox/vercel-site-runner"

export const T0 = Date.UTC(2026, 0, 1, 12)
export const SECRET_VALUE = "sk-live-" + "s".repeat(40)

export function memoryStore(clock: () => number) {
  const rows = new Map<string, SiteSandboxState>()
  const users = new Map<string, number>()
  const userBuilds = new Map<string, number>()
  const blank = (userId: number): SiteSandboxState => ({
    userId, sandboxId: null, domain: null, startingUntil: null, sessionStartedAt: null, deadlineAt: null, usageDay: null, usageMs: 0,
    failureCount: 0, lastFailedAt: null, buildUsageDay: null, buildUsageMs: 0, chargedTo: "preview",
  })
  const store: SiteSandboxStore & {
    rows: Map<string, SiteSandboxState>
    users: Map<string, number>
    userBuilds: Map<string, number>
  } = {
    rows,
    users,
    userBuilds,
    async get(id) {
      const found = rows.get(id)
      return found ? { ...found } : null
    },
    async claimStart(id, userId, until) {
      const current = rows.get(id)
      if (current?.startingUntil && current.startingUntil.getTime() > clock()) return false
      rows.set(id, { ...(current ?? blank(userId)), userId, startingUntil: until })
      return true
    },
    async releaseClaim(id, claim) {
      const current = rows.get(id)
      if (current?.startingUntil?.getTime() === claim.getTime()) rows.set(id, { ...current, startingUntil: null })
    },
    async saveStarted(id, claim, s) {
      const current = rows.get(id)
      if (current?.startingUntil?.getTime() !== claim.getTime()) return false
      rows.set(id, { ...current, ...s, startingUntil: null, failureCount: 0, lastFailedAt: null })
      return true
    },
    async failStart(id, claim, at) {
      const current = rows.get(id)
      if (current?.startingUntil?.getTime() !== claim.getTime()) return false
      rows.set(id, { ...current, startingUntil: null, failureCount: current.failureCount + 1, lastFailedAt: at })
      return true
    },
    async clearFailures(id) {
      const current = rows.get(id)
      if (current) rows.set(id, { ...current, failureCount: 0, lastFailedAt: null })
    },
    async saveDeadline(id, deadlineAt) {
      const current = rows.get(id)
      if (current) rows.set(id, { ...current, deadlineAt })
    },
    async extendDeadline(id, sandboxId, from, to) {
      const current = rows.get(id)
      if (!current || current.sandboxId !== sandboxId || current.deadlineAt?.getTime() !== from.getTime()) return false
      rows.set(id, { ...current, deadlineAt: to })
      return true
    },
    async clearIfCurrent(id, sandboxId) {
      const current = rows.get(id)
      if (!current || current.sandboxId !== sandboxId) return false
      rows.set(id, { ...current, sandboxId: null, domain: null, sessionStartedAt: null, deadlineAt: null })
      return true
    },
    async addProjectUsage(id, ms, day) {
      const current = rows.get(id)
      if (!current) throw new Error("no row")
      // A refund for another day than the one counted changes nothing.
      if (ms < 0 && current.usageDay !== day) return current.usageMs
      const usageMs = Math.max(0, (current.usageDay === day ? current.usageMs : 0) + ms)
      rows.set(id, { ...current, usageDay: day, usageMs })
      return usageMs
    },
    async addBuildUsage(id, ms, day) {
      const current = rows.get(id)
      if (!current) throw new Error("no row")
      if (ms < 0 && current.buildUsageDay !== day) return current.buildUsageMs ?? 0
      const buildUsageMs = Math.max(0, (current.buildUsageDay === day ? (current.buildUsageMs ?? 0) : 0) + ms)
      rows.set(id, { ...current, buildUsageDay: day, buildUsageMs })
      return buildUsageMs
    },
    async addUserUsage(userId, ms, day) {
      const key = `${userId}:${day}`
      const usageMs = Math.max(0, (users.get(key) ?? 0) + ms)
      users.set(key, usageMs)
      return usageMs
    },
    async addUserBuildUsage(userId, ms, day) {
      const key = `${userId}:${day}`
      const buildUsageMs = Math.max(0, (userBuilds.get(key) ?? 0) + ms)
      userBuilds.set(key, buildUsageMs)
      return buildUsageMs
    },
    async countRunning(now, exceptProjectId) {
      return [...rows.entries()].filter(
        ([id, row]) =>
          id !== exceptProjectId &&
          ((row.sandboxId && row.deadlineAt && row.deadlineAt.getTime() > now.getTime()) ||
            (row.startingUntil && row.startingUntil.getTime() > now.getTime())),
      ).length
    },
  }
  return store
}

export type FakeHandle = SiteSandboxHandle & {
  stdin: string
  stops: number
  deletes: number
  extended: number[]
  writes: { path: string; content: string }[][]
  /** Site-relative paths a long-lived VM still has, for `list`. */
  sitePaths: string[]
  /** The launcher's detached run. */
  runArgs: Record<string, unknown> | null
  /** Every run the runner waited on (exec). */
  commands: SiteWaitedRun[]
  healthy: boolean
  /** How many of the next health probes time out even though the VM is healthy. */
  slowHealthProbes: number
}

export type SelfcheckAnswer = { status?: number; body: string }

export function setup(
  options: {
    selfcheck?: unknown
    selfcheckAnswer?: SelfcheckAnswer
    files?: SiteFile[]
    credentials?: Record<string, string>
    maxRunning?: number
    neverHealthy?: boolean
    /** Each create() waits until the test calls releaseCreate(i). */
    holdCreate?: boolean
    /** How far the clock moves while create() runs. */
    createTakesMs?: number
    /** The owner's plan, as deps.userPlan answers it. */
    plan?: PlanId
    /** What a waited run (exec) answers. Defaults to exit 0 with no output. */
    exec?: (params: SiteWaitedRun) => Promise<{ exitCode: number; stdout: string; stderr: string }>
    /** Answers a fetch of any other path than the internal ones. */
    page?: (url: URL, init: RequestInit | undefined) => Response
    /** The project's backend, as its saved plan holds it. */
    backend?: SiteBackend | null
  } = {},
) {
  let now = T0
  const clock = () => now
  const state = memoryStore(clock)
  const handles = new Map<string, FakeHandle>()
  const created: Record<string, unknown>[] = []
  const kept: Promise<unknown>[] = []
  const fetchCalls: { url: string; headers: Record<string, string>; at: number; init?: RequestInit }[] = []
  /** Each call to deps.saveFiles. */
  const saved: SiteFile[][] = []
  const createGates: { open: () => void; wait: Promise<void> }[] = []
  const gate = (i: number) => {
    while (createGates.length <= i) {
      let open: () => void = () => {}
      const wait = new Promise<void>((resolve) => (open = resolve))
      createGates.push({ open, wait })
    }
    return createGates[i]
  }
  const credentials = options.credentials ?? {}
  const selfcheck = {
    answer:
      options.selfcheckAnswer ??
      ({ status: 200, body: JSON.stringify(options.selfcheck ?? { egressBlocked: true, envKeys: Object.keys(credentials).length }) } as SelfcheckAnswer),
  }
  let files: SiteFile[] = options.files ?? [{ path: "app/page.tsx", content: "export default function Page() { return null }" }]
  /** While set, create() throws after `createTakesMs`, as when the platform refuses a VM. */
  const createFailure = { on: false }

  const sdk = {
    async create(opts: object) {
      const index = created.length
      created.push(opts as Record<string, unknown>)
      const name = (opts as { name: string }).name
      if (options.holdCreate) await gate(index).wait
      now += options.createTakesMs ?? 0
      if (createFailure.on) throw new Error(`the platform refused ${name}`)
      const fake: FakeHandle = {
        name,
        stdin: "",
        stops: 0,
        deletes: 0,
        extended: [],
        writes: [],
        sitePaths: [],
        runArgs: null,
        commands: [],
        healthy: !options.neverHealthy,
        slowHealthProbes: 0,
        domain: () => `https://${name}.vercel.run`,
        async writeFiles(list) {
          fake.writes.push(list.map((file) => ({ path: file.path, content: Buffer.from(file.content).toString("utf8") })))
        },
        async readdir(dir: string) {
          const root = "/vercel/sandbox/site/"
          if (!dir.startsWith(root)) return []
          const rel = dir.slice(root.length).replace(/\/$/, "")
          const prefix = rel ? `${rel}/` : ""
          const names = new Map<string, boolean>()
          for (const path of fake.sitePaths) {
            if (!path.startsWith(prefix)) continue
            const rest = path.slice(prefix.length)
            if (!rest) continue
            const slash = rest.indexOf("/")
            const name = slash === -1 ? rest : rest.slice(0, slash)
            if (!name) continue
            names.set(name, (names.get(name) ?? false) || slash !== -1)
          }
          return [...names].map(([name, isDir]) => ({ name, isDirectory: () => isDir, isFile: () => !isDir }))
        },
        async runCommand(params: SiteDetachedRun | SiteWaitedRun) {
          if (params.detached) {
            fake.runArgs = params as unknown as Record<string, unknown>
            for await (const chunk of params.stdin) fake.stdin += String(chunk)
            return { exitCode: 0, stdout: async () => "", stderr: async () => "" }
          }
          fake.commands.push(params)
          const answer = await (options.exec ?? (async () => ({ exitCode: 0, stdout: "", stderr: "" })))(params)
          return { exitCode: answer.exitCode, stdout: async () => answer.stdout, stderr: async () => answer.stderr }
        },
        async extendTimeout(ms) {
          fake.extended.push(ms)
        },
        async stop() {
          fake.stops++
          fake.healthy = false
        },
        async delete() {
          fake.deletes++
        },
      }
      handles.set(name, fake)
      return fake
    },
    async get(name: string) {
      const found = handles.get(name)
      if (!found) throw new Error("not found")
      return found
    },
  }

  const fetchFake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    fetchCalls.push({ url: url.href, headers: { ...((init?.headers as Record<string, string>) ?? {}) }, at: now, init })
    const handle = handles.get(url.hostname.replace(/\.vercel\.run$/, ""))
    if (!handle || !handle.healthy) throw new TypeError("fetch failed")
    if (url.pathname === "/appx-internal/health") {
      if (handle.slowHealthProbes > 0) {
        handle.slowHealthProbes--
        throw new DOMException("The operation timed out.", "TimeoutError")
      }
      return new Response("ok", { status: 200 })
    }
    if (url.pathname === "/appx-internal/selfcheck") {
      return new Response(selfcheck.answer.body, { status: selfcheck.answer.status ?? 200, headers: { "content-type": "application/json" } })
    }
    if (options.page) return options.page(url, init)
    return new Response("not found", { status: 404 })
  }) as typeof fetch

  const runner = createSiteRunner({
    sdk,
    state,
    files: async () => files,
    saveFiles: async (_projectId, list) => {
      saved.push(list)
      const byPath = new Map(files.map((file) => [file.path, file]))
      for (const file of list) byPath.set(file.path, file)
      files = [...byPath.values()]
    },
    siteHosts: async () => siteHostsFile(options.backend),
    userPlan: async () => options.plan ?? "pro",
    credentials: async () => credentials,
    allowedHosts: async () => ["appxprompt.test", "fonts.googleapis.com", "fonts.gstatic.com"],
    fetch: fetchFake,
    now: clock,
    snapshotId: "snap_template",
    maxRunning: options.maxRunning ?? 100,
    keepAlive: (work) => kept.push(work),
    sleep: async (ms) => {
      await new Promise((resolve) => setImmediate(resolve))
      now += ms
    },
  })

  /** Waits until every background start has finished. */
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.allSettled(kept)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  /** Lets pending work run without waiting for held creates. */
  const tick = async () => {
    for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve))
  }

  return {
    runner, state, handles, created, kept, fetchCalls, selfcheck, settle, tick, createFailure, saved,
    files: () => files,
    releaseCreate: (i: number) => gate(i).open(),
    setFiles: (value: SiteFile[]) => { files = value },
    setNow: (value: number) => { now = value },
    advance: (ms: number) => { now += ms },
    now: clock,
    day: () => new Date(now).toISOString().slice(0, 10),
    projectUsage: async (id: string) => (await state.get(id))?.usageMs ?? 0,
    userUsage: (userId: number, day = new Date(now).toISOString().slice(0, 10)) => state.users.get(`${userId}:${day}`) ?? 0,
    buildUsage: async (id: string) => (await state.get(id))?.buildUsageMs ?? 0,
    userBuildUsage: (userId: number, day = new Date(now).toISOString().slice(0, 10)) => state.userBuilds.get(`${userId}:${day}`) ?? 0,
  }
}
