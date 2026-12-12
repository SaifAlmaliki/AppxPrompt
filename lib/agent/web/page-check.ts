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

/** next/dynamic's `ssr: false` (and useSearchParams without Suspense) skip server rendering on purpose with this digest. */
const BAILOUT_TO_CSR = "BAILOUT_TO_CLIENT_SIDE_RENDERING"
const SHOWN_MESSAGE = 1_000

type FailedBoundary = { digest: string | null; message: string | null }

const HTML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }

function decodeHtml(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (match, hex: string, dec: string, name: string) => {
    if (hex || dec) {
      const code = Number.parseInt(hex ?? dec, hex ? 16 : 10)
      return code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return HTML_ENTITIES[name.toLowerCase()] ?? match
  })
}

function templateAttribute(attributes: string, name: string): string | null {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)
  return found ? decodeHtml(found[1]) : null
}

const JS_STRING = String.raw`"(?:[^"\\]|\\.)*"`

/**
 * The Suspense boundaries the server rendering gave up on, as react-dom/server (Next 16.4's) writes them. A boundary
 * that errors still lets the response be a 200 (every marketing page sits in (marketing)/loading.tsx's Suspense):
 * - in the first HTML, `<!--$!-->` then `<template data-dgst="…" data-msg="…" …></template>`, HTML-escaped, each
 *   attribute only when set (`<template data-rxi="" data-bid="…" …>` with the external runtime);
 * - after streaming started, `$RX("B:<id>", digest | null, message, stack, componentStack)` in a script, with
 *   JSON-escaped strings and trailing arguments left out.
 * In next dev the message is the error's own; in production only the digest is sent.
 */
function failedBoundaries(body: string): FailedBoundary[] {
  const found: FailedBoundary[] = []
  for (const match of body.matchAll(/<!--\$!-->\s*(?:<template\b([^>]*)>)?|<template data-rxi=""([^>]*)>/g)) {
    const attributes = match[1] ?? match[2] ?? ""
    found.push({ digest: templateAttribute(attributes, "data-dgst"), message: templateAttribute(attributes, "data-msg") })
  }
  for (const match of body.matchAll(new RegExp(String.raw`\$RX\((${JS_STRING}(?:,(?:null|${JS_STRING}))*)\)`, "g"))) {
    let args: unknown[]
    try {
      args = JSON.parse(`[${match[1]}]`)
    } catch {
      args = []
    }
    const text = (value: unknown) => (typeof value === "string" ? value : null)
    found.push({ digest: text(args[1]), message: text(args[2]) })
  }
  return found.filter((boundary) => boundary.digest !== BAILOUT_TO_CSR)
}

function boundaryProblem(failed: FailedBoundary[]): string {
  const messages = [...new Set(failed.map((boundary) => boundary.message?.trim()).filter((message): message is string => !!message))]
  const head = "Part of the page failed to render on the server, so it shows its loading or error state instead."
  if (messages.length === 0) return head
  return `${head}\n\n${messages.map((message) => cleanToolOutput(message, SHOWN_MESSAGE)).join("\n\n")}`
}

/**
 * What's wrong with the page, or null: a status other than 200, Next's error document, a Suspense boundary the
 * server rendering gave up on (except next/dynamic's bail-out to the browser), or a dev error line in `devOutput`
 * (what next dev printed during the request) when that output names one of `files`.
 *
 * All of it is what the server sees. An error only the browser hits (in an effect, an event handler, or hydration)
 * doesn't show in the response or next dev's log, so this can't catch it.
 */
export function pageCheckProblem(response: { status: number; body: string }, devOutput: string, files: string[]): string | null {
  const output = stripVTControlCharacters(devOutput).trim()
  const hasErrorLine = DEV_ERROR_LINE.test(output)
  const shown = cleanToolOutput(output, SHOWN_OUTPUT)
  const withOutput = (problem: string) => (hasErrorLine ? `${problem}\n\nnext dev printed:\n${shown}` : problem)
  if (response.status !== 200) return withOutput(`The page answered with status ${response.status} instead of 200.`)
  if (response.body.includes('id="__next_error__"')) return withOutput("The page rendered Next's error page instead of its content.")
  const failed = failedBoundaries(response.body)
  if (failed.length > 0) return withOutput(boundaryProblem(failed))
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
  secrets: (projectId: string) => Promise<string[]>,
): (projectId: string, path: string, files: string[]) => Promise<PageCheck> {
  return async (projectId, path, files) => {
    const sizeOf = async () => logSize(await runner.exec(projectId, "wc", ["-c", DEV_LOG], EXEC_TIMEOUT_MS))
    // Loaded before the request, so nothing it prints is ever cleaned without them.
    const redacted = await secrets(projectId)
    try {
      const before = await sizeOf()
      const response = await runner.request(projectId, path)
      const after = await sizeOf()
      // Smaller means the log started over during the request: all of it is new.
      const from = after < before ? 1 : before + 1
      const tail = await runner.exec(projectId, "tail", ["-c", `+${from}`, DEV_LOG], EXEC_TIMEOUT_MS)
      // Redacted before pageCheckProblem shortens them, so no part of a secret is left at a cut. The body can quote
      // an error message.
      const redact = (text: string) => cleanSiteOutput(text, projectId, redacted, Number.POSITIVE_INFINITY)
      const devOutput = redact(tail.exitCode === 0 ? tail.stdout : "")
      const problem = pageCheckProblem({ status: response.status, body: redact(response.body) }, devOutput, files)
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
