// Tries a website's freshly written server route once in its preview VM, after the unit tests of the helpers it
// imports. Server only. The call runs as the site's owner, as a dry run: the site's server/data.ts refuses every
// write before it reaches the backend, and the kit answers that 200 { dryRun: true }, so a test never saves anything.

import { BACKEND_SERVICE } from "@/lib/agent-protocol"
import { importSources, scanCode } from "@/lib/agent/code-scan"
import { serverImportTarget } from "@/lib/agent/validate-server-route"
import type { SiteFile } from "@/lib/generated-site/files"
import { SandboxUnavailableError, type SandboxRunner } from "@/lib/sandbox/runner"
import { SELF_TEST_REASONS } from "@/lib/server-routes/self-test-protocol"
import { plainText, selfTestRoute, type SelfTestClock, type SelfTestResult } from "@/lib/server-routes/self-test"
import { getSiteRunner, type SiteRunner } from "@/lib/site-sandbox/runner"
import { siteApiRouteUrl } from "@/lib/site-server/paths"
import type { SiteServerRoute } from "@/lib/site-protocol"

/** The error codes a website route may answer its test call with and still pass. */
export const SITE_HANDLED_CODES = ["sign_in", "not_connected", "bad_request", "forbidden", "conflict", "rate_limited"] as const

/** How long the helpers' unit tests may run. */
export const SITE_UNIT_TEST_TIMEOUT_MS = 60_000
/**
 * Where Vitest writes its JSON report in the VM. Vitest 5's json reporter writes a file (by default
 * .vitest/json/output.json) and only prints "JSON report written to …", so the report is read back from here.
 * A `.next-*` folder, which the site's Vitest config already leaves out.
 */
export const SITE_UNIT_TEST_REPORT = ".next-vitest/report.json"
const REPORT_WRITTEN = "JSON report written to"
const READ_REPORT_TIMEOUT_MS = 10_000

const UNIT_TESTS_COULD_NOT_RUN = "the unit tests couldn't run"
const MAX_SUMMARY_ITEM = 200
const MAX_FAILURES = 2

/**
 * Asks the site's kit for a dry run, in which server/data.ts refuses every write. The kit only honours it beside
 * the internal header, which SiteRunner.request adds with the site's internal secret.
 */
export const SITE_DRY_RUN_HEADER = "x-appxprompt-dry-run"
const IDEMPOTENCY_HEADER = "idempotency-key"

/**
 * The project's VM as the self-test's runner: each call opens it for the build, then posts to the route as the
 * owner, always as a dry run, so the test never saves anything.
 */
export function siteSelfTestRunner(runner: SiteRunner, userId: number): SandboxRunner {
  return {
    async invoke(projectId, request) {
      let state: Awaited<ReturnType<SiteRunner["openForBuild"]>>
      try {
        state = await runner.openForBuild({ projectId, userId })
      } catch {
        throw new SandboxUnavailableError("failed")
      }
      if (state === "starting") throw new SandboxUnavailableError("starting")
      if (state === "unavailable") throw new SandboxUnavailableError("disabled")
      try {
        return await runner.request(projectId, request.path, {
          method: request.method === "GET" ? "GET" : "POST",
          headers: {
            // A booking's route reads its key before it saves, so the test reaches the save the dry run stops.
            [IDEMPOTENCY_HEADER]: crypto.randomUUID().replace(/-/g, ""),
            ...Object.fromEntries(Object.entries(request.headers).filter(([name]) => name.toLowerCase() !== SITE_DRY_RUN_HEADER)),
            [SITE_DRY_RUN_HEADER]: "1",
          },
          ...(request.body === null ? {} : { body: request.body }),
        })
      } catch {
        throw new SandboxUnavailableError("failed")
      }
    },
    // The VM is the preview's: a self-test never restarts or stops it.
    reload: async () => {},
    stop: async () => {},
  }
}

type VitestAssertion = { title?: unknown; status?: unknown; failureMessages?: unknown }
type VitestFile = { name?: unknown; status?: unknown; message?: unknown; assertionResults?: unknown }

const firstLine = (text: unknown) => (typeof text === "string" ? (text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "") : "")

/** The test file's path in the site, such as server/availability.test.ts, from Vitest's absolute one. */
function sitePathOf(name: unknown): string {
  if (typeof name !== "string") return "a test file"
  return /(?:^|\/)(server\/[^/]+\.test\.ts)$/.exec(name.replace(/\\/g, "/"))?.[1] ?? "a test file"
}

/**
 * What failed in Vitest's JSON report (`--reporter=json`): up to two failing tests, as `its unit test "<name>"
 * failed: <first line>`. Null when everything passed, and "the unit tests couldn't run" when it isn't a report.
 */
export function summarizeVitestJson(stdout: string): string | null {
  let report: unknown
  try {
    report = JSON.parse(stdout)
  } catch {
    return UNIT_TESTS_COULD_NOT_RUN
  }
  if (typeof report !== "object" || report === null || !Array.isArray((report as { testResults?: unknown }).testResults)) return UNIT_TESTS_COULD_NOT_RUN
  const { testResults, success } = report as { testResults: VitestFile[]; success?: unknown }

  const failures: string[] = []
  for (const file of testResults) {
    const assertions = Array.isArray(file?.assertionResults) ? (file.assertionResults as VitestAssertion[]) : []
    const failed = assertions.filter((assertion) => assertion?.status === "failed")
    for (const assertion of failed) {
      const title = typeof assertion.title === "string" ? assertion.title : "a test"
      const messages = Array.isArray(assertion.failureMessages) ? assertion.failureMessages : []
      failures.push(plainText(`its unit test "${title}" failed: ${firstLine(messages[0]) || "it didn't pass"}`, MAX_SUMMARY_ITEM))
    }
    // A file that failed with no failing test didn't load, such as for an import that isn't there.
    if (failed.length === 0 && file?.status === "failed") {
      failures.push(plainText(`its unit tests in ${sitePathOf(file.name)} couldn't run: ${firstLine(file.message) || "they didn't load"}`, MAX_SUMMARY_ITEM))
    }
  }
  if (failures.length > 0) return failures.slice(0, MAX_FAILURES).join("; ")
  return success === false ? UNIT_TESTS_COULD_NOT_RUN : null
}

/** The helpers `code` (at `from`) imports, and the helpers those import, among `helpers`. */
function importedHelpers(from: string, code: string, helpers: { path: string; code: string }[]): { path: string; code: string }[] {
  const byPath = new Map(helpers.filter((helper) => !helper.path.endsWith(".test.ts")).map((helper) => [helper.path, helper]))
  const found = new Map<string, { path: string; code: string }>()
  const visit = (path: string, source: string) => {
    for (const specifier of importSources(scanCode(source))) {
      const target = serverImportTarget(path, specifier)
      const helper = target === null ? undefined : byPath.get(target)
      if (!helper || found.has(helper.path)) continue
      found.set(helper.path, helper)
      visit(helper.path, helper.code)
    }
  }
  visit(from, code)
  return [...found.values()]
}

export async function trySiteRoute(input: {
  projectId: string
  userId: number
  route: SiteServerRoute
  code: string
  testBody: Record<string, unknown>
  helpers: { path: string; code: string }[]
  connectedServices: string[]
  backendConnected: boolean
  /** The time for the unit tests and the call together. */
  budgetMs: number
  runner?: SiteRunner
  clock?: SelfTestClock
}): Promise<SelfTestResult> {
  const { projectId, userId, route, code, budgetMs } = input
  const runner = input.runner ?? getSiteRunner()
  const now = input.clock?.now ?? Date.now
  const startedAt = now()

  const imported = importedHelpers(route.path, code, input.helpers)
  const testPaths = new Set(imported.map((helper) => helper.path.replace(/\.ts$/, ".test.ts")))
  const tests = input.helpers.filter((helper) => testPaths.has(helper.path))
  const files: SiteFile[] = [
    { path: route.path, content: code },
    ...[...imported, ...tests].map((helper) => ({ path: helper.path, content: helper.code })),
  ]

  try {
    if (!(await runner.sync(projectId, files))) {
      const state = await runner.openForBuild({ projectId, userId })
      if (state === "starting") return { status: "skipped", reason: SELF_TEST_REASONS.stillStarting }
      if (state === "unavailable") return { status: "skipped", reason: SELF_TEST_REASONS.serverNotRunning }
      if (!(await runner.sync(projectId, files))) return { status: "skipped", reason: SELF_TEST_REASONS.couldNotReach }
    }
  } catch {
    return { status: "skipped", reason: SELF_TEST_REASONS.couldNotReach }
  }

  if (tests.length > 0) {
    let summary: string | null
    try {
      const timeout = Math.max(1, Math.min(SITE_UNIT_TEST_TIMEOUT_MS, budgetMs))
      const ran = await runner.exec(
        projectId,
        "node_modules/.bin/vitest",
        ["run", "--reporter=json", `--outputFile=${SITE_UNIT_TEST_REPORT}`, ...tests.map((test) => test.path)],
        timeout,
      )
      if (!ran.stdout.includes(REPORT_WRITTEN)) {
        summary = UNIT_TESTS_COULD_NOT_RUN
      } else {
        const report = await runner.exec(projectId, "tail", ["-c", "+1", SITE_UNIT_TEST_REPORT], READ_REPORT_TIMEOUT_MS)
        summary = summarizeVitestJson(report.stdout)
      }
    } catch {
      return { status: "skipped", reason: SELF_TEST_REASONS.couldNotReach }
    }
    if (summary !== null) return { status: "failed", reason: summary }
  }

  const left = budgetMs - (now() - startedAt)
  if (left <= 0) return { status: "skipped", reason: SELF_TEST_REASONS.notEnoughTime }
  const result = await selfTestRoute({
    projectId,
    path: route.path,
    testBody: input.testBody,
    url: siteApiRouteUrl(route.path),
    handledCodes: SITE_HANDLED_CODES,
    runner: siteSelfTestRunner(runner, userId),
    usesServices: route.services,
    connectedServices: input.connectedServices,
    backendConnected: input.backendConnected,
    backendSlug: BACKEND_SERVICE,
    budgetMs: left,
    ...(input.clock ? { clock: input.clock } : {}),
  })

  return result
}
