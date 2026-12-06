// Whether a page the builder just wrote renders in the project's running next dev: the response, and what next dev
// printed while it rendered. Server only.

import { stripVTControlCharacters } from "node:util"

import { cleanSiteOutput, cleanToolOutput, filesInOutput, siteOutputSecrets } from "@/lib/agent/web/tool-output"
import { siteImportsOf } from "@/lib/agent/web/validate-site-file"
import type { SiteFile } from "@/lib/generated-site/files"
import { getSiteRunner, type SiteRunner, SiteNotRunningError } from "@/lib/site-sandbox/runner"

/** `retry` means the VM wasn't running, so the page wasn't checked: nothing for the builder to fix. */
export type PageCheck = { ok: true } | { ok: false; problem: string; retry?: true }

/** A line of next dev's output that reports a failure. */
export const DEV_ERROR_LINE = /^\s*(?:⨯|Error:|Failed to compile|Module not found|Type error)/m

/** site-template/appx/launch-config.mjs's DEV_LOG_PATH: next dev's stdout and stderr. */
const DEV_LOG = "/tmp/appx-dev.log"
const EXEC_TIMEOUT_MS = 10_000
/** How much of next dev's output a problem quotes, leaving room for its first sentence within cleanToolOutput's 4000. */
const SHOWN_OUTPUT = 3_500

/**
 * The page's file and every stored file it reaches through value `@/` imports, page first. These are the files a
 * dev error must name to count against the page.
 */
export function pageRelevantFiles(pagePath: string, files: SiteFile[]): string[] {
  const modules = new Map<string, string | null>(files.map((file) => [file.path, file.content]))
  const found = [pagePath]
  const seen = new Set(found)
  for (let i = 0; i < found.length; i++) {
    const code = modules.get(found[i])
    if (!code || !/\.tsx?$/.test(found[i])) continue
    for (const path of siteImportsOf(code, modules)) {
      if (seen.has(path)) continue
      seen.add(path)
      found.push(path)
    }
  }
  return found
}

/**
 * What's wrong with the page, or null: a status other than 200, Next's error document, or a dev error line in
 * `devOutput` (what next dev printed during the request) when that output names one of `files`.
 */
export function pageCheckProblem(response: { status: number; body: string }, devOutput: string, files: string[]): string | null {
  const output = stripVTControlCharacters(devOutput).trim()
  const hasErrorLine = DEV_ERROR_LINE.test(output)
  const shown = cleanToolOutput(output, SHOWN_OUTPUT)
  const withOutput = (problem: string) => (hasErrorLine ? `${problem}\n\nnext dev printed:\n${shown}` : problem)
  if (response.status !== 200) return withOutput(`The page answered with status ${response.status} instead of 200.`)
  if (response.body.includes('id="__next_error__"')) return withOutput("The page rendered Next's error page instead of its content.")
  if (hasErrorLine && filesInOutput(output, files).length > 0) return `next dev reported an error while rendering the page:\n${shown}`
  return null
}

function logSize(result: { exitCode: number; stdout: string }): number {
  if (result.exitCode !== 0) return 0
  const size = Number.parseInt(result.stdout.trim(), 10)
  return Number.isFinite(size) && size >= 0 ? size : 0
}

/**
 * Checks `path` of the project's running site as its owner sees it. `files` are the page's relevant files
 * (pageRelevantFiles). The problem is cleaned for the fix prompt, without `secrets(projectId)` or a preview token.
 */
export function createPageChecker(
  runner: Pick<SiteRunner, "request" | "exec">,
  secrets: (projectId: string) => string[],
): (projectId: string, path: string, files: string[]) => Promise<PageCheck> {
  return async (projectId, path, files) => {
    const sizeOf = async () => logSize(await runner.exec(projectId, "wc", ["-c", DEV_LOG], EXEC_TIMEOUT_MS))
    try {
      const before = await sizeOf()
      const response = await runner.request(projectId, path)
      const after = await sizeOf()
      // Smaller means the log started over during the request: all of it is new.
      const from = after < before ? 1 : before + 1
      const tail = await runner.exec(projectId, "tail", ["-c", `+${from}`, DEV_LOG], EXEC_TIMEOUT_MS)
      // Redacted before pageCheckProblem shortens it, so no part of a secret is left at the cut.
      const devOutput = cleanSiteOutput(tail.exitCode === 0 ? tail.stdout : "", projectId, secrets(projectId), Number.POSITIVE_INFINITY)
      const problem = pageCheckProblem(response, devOutput, files)
      return problem === null ? { ok: true } : { ok: false, problem }
    } catch (error) {
      if (error instanceof SiteNotRunningError) return { ok: false, problem: "The site's VM isn't running.", retry: true }
      throw error
    }
  }
}

/** createPageChecker bound to the project's VM. `files` is pageRelevantFiles(the page's file, the stored files). */
export function checkPage(projectId: string, path: string, files: string[]): Promise<PageCheck> {
  return createPageChecker(getSiteRunner(), siteOutputSecrets)(projectId, path, files)
}
