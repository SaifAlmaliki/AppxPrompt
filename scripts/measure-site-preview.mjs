// Measures how long a website preview VM takes to start, the way lib/site-sandbox/vercel-site-runner.ts starts one:
// a sandbox from SITE_TEMPLATE_SNAPSHOT_ID with the runner's options, the sample site written under site/, and the
// launcher given its settings on stdin. It times the VM part only, without the database or the workspace route.
// Run `node --env-file=.env --import tsx scripts/measure-site-preview.mjs [coldRuns] [warmOpens]` with VERCEL_TEAM_ID,
// VERCEL_PROJECT_ID, VERCEL_TOKEN and SITE_TEMPLATE_SNAPSHOT_ID set. Every sandbox is stopped and deleted at the end.

import { randomBytes } from "node:crypto"
import { Readable } from "node:stream"

import { Sandbox } from "@vercel/sandbox"

import { sampleSiteFiles } from "../lib/generated-site/sample-site.ts"

// The same numbers as SITE_PREVIEW_LIMITS in lib/site-sandbox/runner.ts.
const PORT = 3000
const SANDBOX_HOME = "/vercel/sandbox"
const SESSION_MS = 10 * 60_000
const VCPUS = 2
const INTERNAL_HEADER = "x-appxprompt-internal"
const HEALTH_TIMEOUT_MS = 3_000
const HEALTH_POLL_MS = 500
const HEALTH_WAIT_MS = 90_000
const PAGE_TIMEOUT_MS = 90_000
const SELFCHECK_TIMEOUT_MS = 10_000

const { VERCEL_TEAM_ID: teamId, VERCEL_PROJECT_ID: projectId, VERCEL_TOKEN: token, SITE_TEMPLATE_SNAPSHOT_ID: snapshotId } =
  process.env
if (!teamId || !projectId || !token || !snapshotId) {
  console.error("Set VERCEL_TEAM_ID, VERCEL_PROJECT_ID, VERCEL_TOKEN and SITE_TEMPLATE_SNAPSHOT_ID.")
  process.exit(1)
}
const coldRuns = Number(process.argv[2] ?? 5)
const warmOpens = Number(process.argv[3] ?? 5)

const redact = (text) => String(text).split(token).join("[redacted]")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const seconds = (ms) => (ms / 1000).toFixed(2)
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** The same list as siteAllowedHosts() in lib/site-sandbox/vercel-site-runner.ts. */
function allowedHosts() {
  const hosts = new Set()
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

const live = new Set()

async function discard(sandbox) {
  await sandbox.stop().catch(() => {})
  await sandbox.delete().catch((error) => console.error(`  deleting ${sandbox.name} failed: ${redact(error?.message ?? error)}`))
  live.delete(sandbox)
  console.log(`  ${sandbox.name} stopped and deleted`)
}

let interrupted = false
process.on("SIGINT", async () => {
  if (interrupted) return
  interrupted = true
  console.log("\nInterrupted: stopping and deleting the sandboxes")
  for (const sandbox of [...live]) await discard(sandbox)
  process.exit(130)
})

async function get(domain, route, internalSecret, timeoutMs) {
  const response = await fetch(`${domain}${route}`, {
    headers: { [INTERNAL_HEADER]: internalSecret },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  })
  const body = await response.text()
  return { status: response.status, body }
}

async function waitForHealth(domain, internalSecret) {
  const until = Date.now() + HEALTH_WAIT_MS
  for (;;) {
    try {
      if ((await get(domain, "/appx-internal/health", internalSecret, HEALTH_TIMEOUT_MS)).status === 200) return
    } catch {
      // Not up yet.
    }
    if (Date.now() >= until) throw new Error("the VM did not become healthy in 90 s")
    await sleep(HEALTH_POLL_MS)
  }
}

/** One cold start. With `keep`, the healthy sandbox is returned instead of discarded, for the warm opens. */
async function coldRun(index, keep) {
  const project = `measure-${randomBytes(4).toString("hex")}`
  const internalSecret = randomBytes(24).toString("hex")
  const previewSecret = randomBytes(24).toString("hex")
  const hosts = allowedHosts()
  // Absolute: a VM started from the snapshot resolves relative writes against /vercel, not /vercel/sandbox.
  const files = sampleSiteFiles("Measure").map((file) => ({ path: `${SANDBOX_HOME}/site/${file.path}`, content: Buffer.from(file.content) }))
  let sandbox = null
  const t0 = performance.now()
  const at = () => performance.now() - t0
  const timing = { run: index }
  try {
    sandbox = await Sandbox.create({
      name: `site-measure-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
      source: { type: "snapshot", snapshotId },
      ports: [PORT],
      timeout: SESSION_MS,
      resources: { vcpus: VCPUS },
      persistent: false,
      networkPolicy: hosts.length > 0 ? { allow: hosts } : "deny-all",
      teamId,
      projectId,
      token,
    })
    live.add(sandbox)
    timing.created = at()
    await sandbox.writeFiles(files)
    timing.filesWritten = at()
    const launch = JSON.stringify({ projectId: project, previewSecret, internalSecret, port: PORT, secrets: {} })
    await sandbox.runCommand({
      cmd: "node",
      args: ["site/appx/launcher.mjs"],
      cwd: SANDBOX_HOME,
      detached: true,
      stdin: Readable.from([`${launch}\n`]),
    })
    timing.launched = at()
    const domain = sandbox.domain(PORT)
    await waitForHealth(domain, internalSecret)
    timing.healthy = at()
    const check = await get(domain, "/appx-internal/selfcheck", internalSecret, SELFCHECK_TIMEOUT_MS)
    const selfcheck = JSON.parse(check.body)
    if (check.status !== 200 || selfcheck.egressBlocked !== true || selfcheck.envKeys !== 0) {
      throw new Error(`the self-check refused the VM (status ${check.status})`)
    }
    timing.running = at()
    const first = await get(domain, "/", internalSecret, PAGE_TIMEOUT_MS)
    if (first.status !== 200) throw new Error(`/ answered ${first.status}`)
    if (!first.body.includes("Measure")) throw new Error("/ did not show the sample site")
    timing.firstPage = at()
    const secondStart = performance.now()
    const second = await get(domain, "/", internalSecret, PAGE_TIMEOUT_MS)
    if (second.status !== 200) throw new Error(`the second / answered ${second.status}`)
    timing.warmPageMs = performance.now() - secondStart
    console.log(
      `cold ${index}: create ${seconds(timing.created)}s, files ${seconds(timing.filesWritten)}s, launcher ${seconds(timing.launched)}s, ` +
        `healthy ${seconds(timing.healthy)}s, running ${seconds(timing.running)}s, first page ${seconds(timing.firstPage)}s, ` +
        `second page ${seconds(timing.warmPageMs)}s`,
    )
    if (keep) return { timing, sandbox, domain, internalSecret }
    return { timing }
  } catch (error) {
    timing.error = redact(error instanceof Error ? error.message : error)
    console.log(`cold ${index}: FAILED after ${seconds(at())}s: ${timing.error}`)
    return { timing }
  } finally {
    if (sandbox && !(keep && !timing.error)) await discard(sandbox)
  }
}

/** What an open of a running preview does: a health probe, then the page in the frame. */
async function measureWarmOpens(sandbox, domain, internalSecret) {
  const results = []
  try {
    for (let index = 1; index <= warmOpens; index++) {
      const t0 = performance.now()
      const health = await get(domain, "/appx-internal/health", internalSecret, HEALTH_TIMEOUT_MS)
      const healthMs = performance.now() - t0
      const page = await get(domain, "/", internalSecret, PAGE_TIMEOUT_MS)
      const totalMs = performance.now() - t0
      results.push({ open: index, healthStatus: health.status, healthMs, pageStatus: page.status, pageMs: totalMs - healthMs, totalMs })
      console.log(
        `warm ${index}: health ${health.status} in ${seconds(healthMs)}s, page ${page.status} in ${seconds(totalMs - healthMs)}s, total ${seconds(totalMs)}s`,
      )
    }
  } finally {
    await discard(sandbox)
  }
  return results
}

console.log(`Measuring ${coldRuns} cold starts and ${warmOpens} warm opens (health poll every ${HEALTH_POLL_MS} ms)`)
const started = performance.now()
const cold = []
let warm = []
for (let index = 1; index <= coldRuns && !interrupted; index++) {
  const result = await coldRun(index, index === coldRuns && warmOpens > 0)
  cold.push(result.timing)
  if (index === 2 && cold[0].error && cold[1].error && cold[0].error === cold[1].error) {
    console.log("The first two runs failed the same way: stopping.")
    break
  }
  if (result.sandbox) warm = await measureWarmOpens(result.sandbox, result.domain, result.internalSecret)
}

const ok = cold.filter((run) => !run.error)
const summary = (key) => (ok.length > 0 ? `${seconds(median(ok.map((run) => run[key])))}s` : "n/a")
console.log(`\nCold runs that worked: ${ok.length} of ${cold.length}`)
console.log(`Median create: ${summary("created")}, healthy: ${summary("healthy")}, running: ${summary("running")}, first page: ${summary("firstPage")}, second page: ${summary("warmPageMs")}`)
if (warm.length > 0) {
  console.log(
    `Median warm open: health ${seconds(median(warm.map((open) => open.healthMs)))}s, page ${seconds(median(warm.map((open) => open.pageMs)))}s, total ${seconds(median(warm.map((open) => open.totalMs)))}s`,
  )
}
console.log(`Sandboxes left running: ${live.size}. Wall time ${seconds(performance.now() - started)}s`)
console.log(`\nRaw: ${JSON.stringify({ cold, warm })}`)
