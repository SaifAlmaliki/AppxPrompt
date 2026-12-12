// The website build's quality gate, one step at a time: Biome's formatter and linter on the agent's own files, then
// tsc and Vitest on the whole site, and `next build` when asked. Each step is one Jobs delivery, so each stays well
// under the worker's 300 s. Server only.

import { cleanSiteOutput, filesInOutput, siteOutputSecrets } from "@/lib/agent/web/tool-output"
import { isTemplateOwned, type SiteFile } from "@/lib/generated-site/files"
import { GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import { listSiteFiles, replaceSiteFile } from "@/lib/generated-site/store"
import type { GateStep, SitePlan } from "@/lib/site-protocol"
import {
  getSiteRunner,
  SITE_FORMAT_LIMITS,
  type SiteExecCommand,
  type SiteExecResult,
  SiteFormatError,
  SiteNotRunningError,
  type SiteRunner,
} from "@/lib/site-sandbox/runner"

export { filesInOutput }

/** `retry` means the step didn't get to check the code (the VM wasn't running): run the same step again later. */
export type GateResult = { ok: true } | { ok: false; step: GateStep; output: string; retry?: true }

export type GateOptions = {
  build: boolean
  /** When given, every file the plan generates is left out of format and lint, not only GENERATED_SITE_PATHS. */
  plan?: SitePlan | null
}

export const GATE_STEPS: readonly GateStep[] = ["format", "lint", "types", "tests", "build"]

type GateCommand = { cmd: SiteExecCommand; args: readonly string[]; timeoutMs: number; label: string }

/** Format runs in the VM's runner (SiteRunner.format), on the agent's files as stored rather than the VM's stamped copy. */
export const GATE_FORMAT = {
  label: "Biome's formatter",
  timeoutMs: SITE_FORMAT_LIMITS.sortClassesMs + SITE_FORMAT_LIMITS.checkMs,
} as const

/** Lint also takes the agent's paths. */
export const GATE_COMMANDS: Readonly<Record<Exclude<GateStep, "format">, GateCommand>> = {
  // The linter only: the VM's copy is stamped, so `check` would report its longer lines as unformatted. Format has
  // already formatted and sorted imports on the files as stored. --no-errors-on-unmatched: a path Biome's includes
  // leave out isn't a failure.
  lint: { cmd: "node_modules/.bin/biome", args: ["lint", "--no-errors-on-unmatched"], timeoutMs: 60_000, label: "Biome" },
  types: { cmd: "node_modules/.bin/tsc", args: ["--noEmit", "-p", "tsconfig.json"], timeoutMs: 120_000, label: "TypeScript" },
  tests: { cmd: "node_modules/.bin/vitest", args: ["run", "--passWithNoTests"], timeoutMs: 90_000, label: "Vitest" },
  // With its cleanup (BUILD_CLEANUP), at most 240 s.
  build: {
    cmd: "env",
    args: ["APPX_DIST_DIR=.next-build", "node_modules/.bin/next", "build"],
    timeoutMs: 220_000,
    label: "next build",
  },
}

const BUILD_DIR = ".next-build"
const BUILD_CLEANUP = { readMs: 5_000, rmMs: 10_000, restoreMs: 5_000 }
/** `next build` rewrites next-env.d.ts to point into .next-build, which is removed after it. */
const READ_NEXT_ENV =
  "const fs=require('fs');let t=null;try{t=fs.readFileSync('next-env.d.ts','utf8')}catch(e){if(e.code!=='ENOENT')throw e}process.stdout.write(JSON.stringify(t))"
const WRITE_NEXT_ENV = "require('fs').writeFileSync('next-env.d.ts',process.argv[1])"
const REMOVE_NEXT_ENV = "require('fs').rmSync('next-env.d.ts',{force:true})"

/** Room for a step's first sentence within the 4000 characters a fix prompt quotes. */
const QUOTED_OUTPUT = 3_800

/** The step after `step` (null: the first), or null when the gate is done. `build` only runs when `opts.build`. */
export function nextGateStep(step: GateStep | null, opts: { build: boolean }): GateStep | null {
  const steps = opts.build ? GATE_STEPS : GATE_STEPS.filter((s) => s !== "build")
  if (step === null) return steps[0]
  const index = steps.indexOf(step)
  return index === -1 ? null : (steps[index + 1] ?? null)
}

function plannedPaths(plan: SitePlan | null | undefined): Set<string> {
  if (!plan) return new Set()
  try {
    return new Set(generatedSiteFiles(plan).map((file) => file.path))
  } catch {
    return new Set()
  }
}

/**
 * The stored .ts and .tsx files the agent wrote: not generated (GENERATED_SITE_PATHS, and every file the plan
 * generates when it's given), not template-owned and not under public/. Sorted.
 */
export function agentWrittenPaths(files: SiteFile[], plan?: SitePlan | null): string[] {
  const generated = plannedPaths(plan)
  const paths = files
    .map((file) => file.path)
    .filter(
      (path) =>
        /\.tsx?$/.test(path) &&
        !GENERATED_SITE_PATHS(path) &&
        !generated.has(path) &&
        !isTemplateOwned(path) &&
        !path.startsWith("public/"),
    )
  return [...new Set(paths)].sort()
}

export type GateDeps = {
  runner: Pick<SiteRunner, "exec" | "sync" | "format">
  files(projectId: string): Promise<SiteFile[]>
  /** Saves a formatted file only while it's still `previous`; false when it changed since. */
  replace(projectId: string, path: string, previous: string, content: string): Promise<boolean>
  /** Values to redact from what the step prints. */
  secrets(projectId: string): Promise<string[]>
}

export function createGateStep(deps: GateDeps): (projectId: string, step: GateStep, opts: GateOptions) => Promise<GateResult> {
  return async (projectId, step, opts) => {
    // Loaded before anything runs, so no output is ever cleaned without them.
    const secrets = await deps.secrets(projectId)
    const clean = (text: string, max = 4000) => cleanSiteOutput(text, projectId, secrets, max)
    const printed = (result: SiteExecResult) => [result.stdout, result.stderr].filter((text) => text.trim() !== "").join("\n")
    const exec = (cmd: SiteExecCommand, args: string[], timeoutMs: number) => deps.runner.exec(projectId, cmd, args, timeoutMs)

    /** `command` names what ran, with its budget: the step's command, or one of format's Biome runs. */
    const failure = (
      result: SiteExecResult,
      command: { label: string; timeoutMs: number } = step === "format" ? GATE_FORMAT : GATE_COMMANDS[step],
    ): GateResult => {
      if (result.exitCode === 127) {
        return { ok: false, step, output: `${command.label} couldn't run: its command wasn't found in the site's VM.\n${clean(printed(result), QUOTED_OUTPUT)}` }
      }
      if (result.exitCode === 124) {
        return { ok: false, step, output: `${command.label} timed out after ${command.timeoutMs / 1000} s.\n${clean(printed(result), QUOTED_OUTPUT)}` }
      }
      return { ok: false, step, output: clean(printed(result)) }
    }
    const retry = (output: string): GateResult => ({ ok: false, step, output, retry: true })

    const runCommand = async (paths: string[] = []): Promise<SiteExecResult> => {
      const command = GATE_COMMANDS[step as Exclude<GateStep, "format">]
      return exec(command.cmd, [...command.args, ...paths], command.timeoutMs)
    }

    const format = async (): Promise<GateResult> => {
      const files = await deps.files(projectId)
      const paths = new Set(agentWrittenPaths(files, opts.plan))
      // The other files as stored; the agent's are written by the formatter, which formats them unstamped.
      const others = files.filter((file) => !paths.has(file.path))
      if (!(await deps.runner.sync(projectId, others))) return retry("The site's VM isn't running, so its files couldn't be written to it.")
      if (paths.size === 0) return { ok: true }
      const agents = [...paths].map((path) => files.find((file) => file.path === path)!)
      // As read now, before Biome runs: what each save expects to replace.
      const stored = new Map(files.map((file) => [file.path, file.content]))
      let formatted: SiteFile[] | null
      try {
        // Biome exits non-zero for what it can't fix, which lint reports next.
        formatted = await deps.runner.format(projectId, agents)
      } catch (error) {
        if (!(error instanceof SiteFormatError)) throw error
        if (error.stage === "biome") return failure(error.result, error.run ?? undefined)
        return retry(`Reading back the formatted files failed.\n${clean(printed(error.result), QUOTED_OUTPUT)}`)
      }
      if (formatted === null) return retry("The site's VM isn't running, so its files couldn't be formatted.")
      const changed = formatted.filter((file) => stored.get(file.path) !== file.content)
      // A file edited while Biome ran keeps the edit: the formatted copy of the older one is dropped.
      const skipped: string[] = []
      for (const file of changed) {
        if (!(await deps.replace(projectId, file.path, stored.get(file.path)!, file.content))) skipped.push(file.path)
      }
      if (skipped.length > 0) {
        console.warn(`[quality-gate] not saving the formatted ${skipped.join(", ")}: changed while it was formatted`)
        // The VM has the formatted older copy, so it gets the newer one back. Lint and types then check that.
        const current = await deps.files(projectId)
        const newer = current.filter((file) => skipped.includes(file.path))
        if (newer.length > 0 && !(await deps.runner.sync(projectId, newer))) {
          return retry("The site's VM isn't running, so a file edited while it was formatted couldn't be written back to it.")
        }
      }
      return { ok: true }
    }

    const lint = async (): Promise<GateResult> => {
      const paths = agentWrittenPaths(await deps.files(projectId), opts.plan)
      if (paths.length === 0) return { ok: true }
      const run = await runCommand(paths)
      return run.exitCode === 0 ? { ok: true } : failure(run)
    }

    const build = async (): Promise<GateResult> => {
      const before = await exec("node", ["-e", READ_NEXT_ENV], BUILD_CLEANUP.readMs)
      let nextEnv: unknown
      try {
        nextEnv = before.exitCode === 0 ? JSON.parse(before.stdout) : undefined
      } catch {
        nextEnv = undefined
      }
      if (typeof nextEnv !== "string" && nextEnv !== null) {
        return retry(`Couldn't read next-env.d.ts before the build, so it didn't run.\n${clean(printed(before), QUOTED_OUTPUT)}`)
      }
      const saved = nextEnv
      // Whether the build passes, fails or throws: rm first, then next-env.d.ts back as it was (or gone, as it was).
      const cleanup = async (): Promise<boolean> => {
        try {
          const removed = await exec("rm", ["-rf", BUILD_DIR], BUILD_CLEANUP.rmMs)
          const restored =
            saved === null
              ? await exec("node", ["-e", REMOVE_NEXT_ENV], BUILD_CLEANUP.restoreMs)
              : // After `--`, node reads nothing as its own option, and process.argv[1] is still the content.
                await exec("node", ["-e", WRITE_NEXT_ENV, "--", saved], BUILD_CLEANUP.restoreMs)
          return removed.exitCode === 0 && restored.exitCode === 0
        } catch {
          return false
        }
      }
      let run: SiteExecResult
      let cleaned = false
      try {
        run = await runCommand()
      } finally {
        cleaned = await cleanup()
      }
      if (run.exitCode !== 0) return failure(run)
      // Left behind, next-env.d.ts would point at the removed .next-build and fail the next type check.
      if (!cleaned) return retry("next build passed, but removing .next-build or restoring next-env.d.ts after it failed.")
      return { ok: true }
    }

    const whole = async (): Promise<GateResult> => {
      const run = await runCommand()
      return run.exitCode === 0 ? { ok: true } : failure(run)
    }

    try {
      if (step === "format") return await format()
      if (step === "lint") return await lint()
      if (step === "build") return await build()
      return await whole()
    } catch (error) {
      if (error instanceof SiteNotRunningError) return retry("The site's VM isn't running.")
      throw error
    }
  }
}

/** createGateStep bound to the project's VM and its stored files. */
export function runGateStep(projectId: string, step: GateStep, opts: GateOptions): Promise<GateResult> {
  return createGateStep({
    runner: getSiteRunner(),
    files: listSiteFiles,
    replace: (id, path, previous, content) => replaceSiteFile(id, path, previous, content),
    secrets: siteOutputSecrets,
  })(projectId, step, opts)
}
