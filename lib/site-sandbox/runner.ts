// Where a website project's live preview runs: `next dev` in a disposable VM started from the template snapshot.
// The Vercel Sandbox implementation lives in vercel-site-runner.ts, and anything else answers "unavailable".

import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import type { PlanId } from "@/lib/plans"
import type { SitePreviewStatus } from "@/lib/site-preview-protocol"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

export type SiteRequestInit = { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }
export type SiteResponse = { status: number; headers: Record<string, string>; body: string }
export type SiteExecResult = { exitCode: number; stdout: string; stderr: string }

export interface SiteRunner {
  /**
   * Starts, extends or reuses the project's VM. Never waits for a start: that runs in the background. After a failed
   * start it answers "unavailable" for a while, and after `maxFailedStarts` in a row until `retry` clears the streak.
   */
  open(input: { projectId: string; userId: number; plan: PlanId; retry?: boolean }): Promise<SitePreviewStatus>
  /** Writes the files into the running VM. False when no VM is running. */
  sync(projectId: string, files: SiteFile[]): Promise<boolean>
  /**
   * The safe site paths (`isSafeSitePath`) on the running VM, sorted. Null when no VM is running. Never names
   * `appx/`, `node_modules` or `.next`: those folders are not walked.
   */
  list(projectId: string): Promise<string[] | null>
  /**
   * Deletes the site's files at `paths` from the running VM, as `rm -f`. Throws TypeError, before anything runs, for a
   * path a site may not have. False when no VM is running or rm failed.
   */
  remove(projectId: string, paths: string[]): Promise<boolean>
  stop(projectId: string): Promise<void>
  /**
   * The same VM for a build, charged to the project's build allowance instead of the preview one. Never waits for a
   * start. "starting" also covers a lost claim, the platform ceiling and a backoff after a failed start; "unavailable"
   * is the build allowance used up, `maxFailedStarts` failed starts in a row, or website projects off.
   */
  openForBuild(input: { projectId: string; userId: number }): Promise<"running" | "starting" | "unavailable">
  /**
   * Fetches a path of the running site as its owner sees it, without following redirects. Throws TypeError for a path
   * that isn't a plain absolute path, and SiteNotRunningError without a running VM.
   */
  request(projectId: string, path: string, init?: SiteRequestInit): Promise<SiteResponse>
  /**
   * Runs one of SITE_EXEC_COMMANDS in the site folder and waits for it. Internal: only AppxPrompt's own code calls it,
   * never the model. Throws TypeError for a command or args `checkSiteExec` refuses, and SiteNotRunningError without a VM.
   */
  exec(projectId: string, cmd: SiteExecCommand, args: string[], timeoutMs: number): Promise<SiteExecResult>
  /**
   * Formats the files with the VM's Biome, as written (unstamped): sorts their Tailwind classes, then `biome check
   * --write`. Returns what Biome left, unstamped, in the order given, and leaves the VM with that stamped. A file over
   * `maxFileBytes` isn't formatted and comes back as it is. Null when no VM is running. Throws SiteFormatError when a
   * Biome run timed out or wasn't found, or the files couldn't be read back; Biome's other exit codes are ignored, since
   * the gate's lint reports what it couldn't fix.
   */
  format(projectId: string, files: SiteFile[]): Promise<SiteFile[] | null>
}

/** `format`'s limits. Its two Biome runs together stay within the gate's 60 s format step. */
export const SITE_FORMAT_LIMITS = {
  sortClassesMs: 20_000,
  checkMs: 40_000,
  readBackMs: 15_000,
  /** The largest file `format` formats: the read-back must fit read-files.mjs's 60,000-byte cap. */
  maxFileBytes: 50_000,
  /** Well under read-files.mjs's cap, so formatting and JSON escaping rarely push a batch over it. */
  readBatchBytes: 30_000,
}

/** One of `format`'s Biome runs, as its errors name it. */
export type SiteFormatRun = { label: string; timeoutMs: number }

/**
 * `format` couldn't finish: a Biome run timed out (124) or wasn't found (127), or reading the files back failed. `run`
 * is the Biome run that failed (null for the read-back).
 */
export class SiteFormatError extends Error {
  constructor(
    readonly stage: "biome" | "read-back",
    readonly result: SiteExecResult,
    readonly run: SiteFormatRun | null = null,
  ) {
    super(stage === "biome" ? "Biome couldn't format the site's files." : "Reading back the formatted files failed.")
    this.name = "SiteFormatError"
  }
}

/**
 * What `exec` may run. Not a sandbox: `node` runs anything. The arg checks catch our own mistakes.
 * - `env` is only for `env KEY=VALUE… command…`, never bare `env` (it would print the process env), nor with flags.
 *   KEY is one of a short allow-list, and the command is checked as if run directly.
 * - `rm` only takes site file paths, or `-rf` on a `.next-*` build folder.
 */
export const SITE_EXEC_COMMANDS = [
  "node",
  "node_modules/.bin/biome",
  "node_modules/.bin/tsc",
  "node_modules/.bin/vitest",
  "env",
  "rm",
  "tail",
  "wc",
] as const
export type SiteExecCommand = (typeof SITE_EXEC_COMMANDS)[number]

export const SITE_BUILD_LIMITS = { requestTimeoutMs: 30_000, maxBodyBytes: 200_000, maxOutputBytes: 64_000 }

export class SiteNotRunningError extends Error {
  constructor(message = "The project's VM isn't running.") {
    super(message)
    this.name = "SiteNotRunningError"
  }
}

export const SITE_PREVIEW_LIMITS = {
  port: 3000,
  sessionMs: 10 * 60_000,
  extendWhenMs: 5 * 60_000,
  extendByMs: 5 * 60_000,
  maxSessionMs: 4 * 3_600_000,
  startClaimMs: 120_000,
  startWaitMs: 90_000,
  vcpus: 2,
  defaultMaxRunning: 100,
  /** No start for this long after a failed one, doubling with each failure in a row. */
  failureBackoffMs: 30_000,
  /** After this many failed starts in a row, none until the owner retries. */
  maxFailedStarts: 3,
  /** Before a second health probe, when the first of a running VM didn't answer. */
  healthRetryMs: 1_000,
}

/** Starts with exactly one `/`, with no backslash or control character, so it can only name a path on the VM's domain. */
function isSiteRequestPath(path: string): boolean {
  return typeof path === "string" && /^\/(?!\/)/.test(path) && !/[\\\u0000-\u001f\u007f-\u009f]/.test(path)
}

/** Throws TypeError for a path `request` must not fetch. */
export function checkSiteRequestPath(path: string): void {
  if (!isSiteRequestPath(path)) throw new TypeError("A site request path starts with one / and has no \\ or control characters.")
}

const ENV_ASSIGNMENT = /^[A-Z_][A-Z0-9_]*=/
/**
 * The only names `env` may set. APPX_DIST_DIR is the gate's `next build` folder; the rest only change how tools run
 * and print. Never PATH, NODE_OPTIONS, HOME or LD_*, which change what runs.
 */
const ENV_NAMES: readonly string[] = ["APPX_DIST_DIR", "NODE_ENV", "CI", "NO_COLOR", "FORCE_COLOR"]
/** What `env` may run after its assignments: the other commands, and `next build` for the gate's build step. */
const ENV_COMMANDS: readonly string[] = [...SITE_EXEC_COMMANDS.filter((cmd) => cmd !== "env"), "node_modules/.bin/next"]
/** A build folder of its own, such as `.next-build`: never `.next`, which the running next dev owns. */
const DIST_DIR = /^\.next-[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Throws TypeError for a command `exec` must not run. */
export function checkSiteExec(cmd: string, args: string[]): void {
  if (!(SITE_EXEC_COMMANDS as readonly string[]).includes(cmd)) throw new TypeError("exec can't run that command.")
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) throw new TypeError("exec takes a list of strings.")
  if (cmd === "env") {
    let i = 0
    while (i < args.length && ENV_ASSIGNMENT.test(args[i])) {
      if (!ENV_NAMES.includes(args[i].slice(0, args[i].indexOf("=")))) throw new TypeError("env can't set that variable.")
      i++
    }
    const command = args[i]
    if (i === 0 || command === undefined || !ENV_COMMANDS.includes(command)) {
      throw new TypeError("env only runs as `env KEY=VALUE… command…`.")
    }
    if (command !== "node_modules/.bin/next") checkSiteExec(command, args.slice(i + 1))
  }
  if (cmd === "rm") checkRm(args)
}

/** How long `remove`'s rm may take. */
export const SITE_REMOVE_TIMEOUT_MS = 10_000

/** Throws TypeError unless every path is one a site may have, so `remove` never deletes anything else. */
export function checkSiteRemovePaths(paths: string[]): void {
  if (!Array.isArray(paths) || !paths.every((path) => isSafeSitePath(path))) {
    throw new TypeError("remove only deletes the site's own files.")
  }
}

function checkRm(args: string[]) {
  let recursive = false
  let options = true
  const paths: string[] = []
  for (const arg of args) {
    if (options && arg === "--") options = false
    else if (options && arg.startsWith("-")) {
      if (arg === "-r" || arg === "-rf" || arg === "-fr") recursive = true
      else if (arg !== "-f") throw new TypeError("rm takes only -f, -r and -rf.")
    } else paths.push(arg)
  }
  if (paths.length === 0) throw new TypeError("rm needs a path.")
  for (const path of paths) {
    const allowed = recursive ? DIST_DIR.test(path) : isSafeSitePath(path) || DIST_DIR.test(path)
    if (!allowed) throw new TypeError("rm only removes the site's own files, or -rf a .next-* build folder.")
  }
}

const disabledRunner: SiteRunner = {
  open: async () => ({ state: "unavailable" }),
  sync: async () => false,
  list: async () => null,
  remove: async (_projectId, paths) => {
    checkSiteRemovePaths(paths)
    return false
  },
  stop: async () => {},
  openForBuild: async () => "unavailable",
  // The same TypeErrors as the VM's runner, so a caller's mistake shows whichever runner it gets.
  request: async (_projectId, path) => {
    checkSiteRequestPath(path)
    throw new SiteNotRunningError()
  },
  exec: async (_projectId, cmd, args) => {
    checkSiteExec(cmd, args)
    throw new SiteNotRunningError()
  },
  format: async () => null,
}

/** Builds the real runner on first use, so nothing from the SDK or the database loads until it is needed. */
export function lazySiteRunner(factory: () => Promise<SiteRunner>): SiteRunner {
  let real: Promise<SiteRunner> | null = null
  const load = async () => {
    const attempt = (real ??= factory())
    try {
      return await attempt
    } catch {
      // Don't keep a failed load for the life of the process: the next call tries again.
      if (real === attempt) real = null
      console.warn("[site-sandbox] the runner could not be loaded")
      return null
    }
  }
  return {
    open: async (input) => (await load())?.open(input) ?? { state: "unavailable" },
    sync: async (projectId, files) => (await load())?.sync(projectId, files) ?? false,
    list: async (projectId) => (await load())?.list(projectId) ?? null,
    remove: async (projectId, paths) => (await load() ?? disabledRunner).remove(projectId, paths),
    stop: async (projectId) => {
      await (await load())?.stop(projectId)
    },
    openForBuild: async (input) => (await load())?.openForBuild(input) ?? "unavailable",
    request: async (projectId, path, init) => (await load() ?? disabledRunner).request(projectId, path, init),
    exec: async (projectId, cmd, args, timeoutMs) => (await load() ?? disabledRunner).exec(projectId, cmd, args, timeoutMs),
    format: async (projectId, files) => (await load())?.format(projectId, files) ?? null,
  }
}

let memoized: SiteRunner | null = null

export function getSiteRunner(): SiteRunner {
  if (!webProjectsEnabled() || !process.env.SITE_TEMPLATE_SNAPSHOT_ID) return disabledRunner
  return (memoized ??= lazySiteRunner(() =>
    import("@/lib/site-sandbox/vercel-site-runner").then((module) => module.createProductionSiteRunner()),
  ))
}
