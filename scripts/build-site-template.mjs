// Builds the template snapshot every website preview VM starts from: site-template/ with node_modules installed and
// a warm next dev cache. Run `node --env-file=.env scripts/build-site-template.mjs` with VERCEL_TEAM_ID,
// VERCEL_PROJECT_ID and VERCEL_TOKEN set, then put the SITE_TEMPLATE_SNAPSHOT_ID=... line it prints in the env.
// `--probe` also reports whether next's static files and HMR websocket sit behind the preview gate.

import { randomBytes } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import { Readable } from "node:stream"

import { Sandbox } from "@vercel/sandbox"

const TEMPLATE_DIR = path.resolve("site-template")
const SITE_DIR = "/vercel/sandbox/site"
const PORT = 3000
const SANDBOX_TIMEOUT_MS = 15 * 60_000
const HEALTH_WAIT_MS = 3 * 60_000
const PAGE_TIMEOUT_MS = 3 * 60_000
const INTERNAL_HEADER = "x-appxprompt-internal"
/** Never copied into the VM: installed or generated there, or local-only. */
const SKIPPED = new Set(["node_modules", ".next", "next-env.d.ts", "AGENTS.md", "CLAUDE.md", ".vercel"])

const { VERCEL_TEAM_ID: teamId, VERCEL_PROJECT_ID: projectId, VERCEL_TOKEN: token } = process.env
if (!teamId || !projectId || !token) {
  console.error("Set VERCEL_TEAM_ID, VERCEL_PROJECT_ID and VERCEL_TOKEN (e.g. node --env-file=.env scripts/build-site-template.mjs).")
  process.exit(1)
}
const probe = process.argv.includes("--probe")

const redact = (text) => String(text).split(token).join("[redacted]")
const started = Date.now()
const log = (message) => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${redact(message)}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function templateFiles(dir = TEMPLATE_DIR) {
  const files = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name) || entry.name.endsWith(".tsbuildinfo") || /^\.env(?!\.example$)/.test(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await templateFiles(full)))
    else if (entry.isFile()) {
      const relative = path.relative(TEMPLATE_DIR, full).split(path.sep).join("/")
      files.push({ path: `${SITE_DIR}/${relative}`, content: await readFile(full) })
    }
  }
  return files
}

async function run(sandbox, cmd, args) {
  const result = await sandbox.runCommand({ cmd, args, cwd: SITE_DIR })
  if (result.exitCode !== 0) {
    const output = `${await result.stdout()}\n${await result.stderr()}`.trim().split("\n").slice(-40).join("\n")
    throw new Error(`${cmd} ${args.join(" ")} exited with ${result.exitCode}:\n${output}`)
  }
  return result
}

async function waitForHealth(domain, internalSecret) {
  const until = Date.now() + HEALTH_WAIT_MS
  for (;;) {
    try {
      const response = await fetch(`${domain}/appx-internal/health`, {
        headers: { [INTERNAL_HEADER]: internalSecret },
        signal: AbortSignal.timeout(10_000),
      })
      if (response.status === 200) return
    } catch {
      // Not up yet.
    }
    if (Date.now() >= until) throw new Error("next dev did not become healthy in time.")
    await sleep(1_000)
  }
}

/** Whether next's static files and its HMR websocket answer a request that has no preview cookie. */
async function probeGate(domain, internalSecret) {
  const html = await (await fetch(domain, { headers: { [INTERNAL_HEADER]: internalSecret } })).text()
  const asset = html.match(/\/_next\/static\/[^"'\s]+/)?.[0]
  if (asset) {
    log(`probe: GET ${asset} without a cookie -> ${(await fetch(`${domain}${asset}`)).status}`)
    log(`probe: GET ${asset} with the internal header -> ${(await fetch(`${domain}${asset}`, { headers: { [INTERNAL_HEADER]: internalSecret } })).status}`)
  } else log("probe: the page links no /_next/static asset")
  const outcome = await new Promise((resolve) => {
    const socket = new WebSocket(`${domain.replace(/^http/, "ws")}/_next/hmr`)
    const timer = setTimeout(() => {
      socket.close()
      resolve("no answer in 10s")
    }, 10_000)
    socket.onmessage = (event) => {
      clearTimeout(timer)
      socket.close()
      resolve(`opened and sent ${String(event.data).slice(0, 60)}...`)
    }
    socket.onerror = () => {
      clearTimeout(timer)
      resolve("refused")
    }
  })
  log(`probe: websocket ${"/_next/hmr"} without a cookie -> ${outcome}`)
}

let sandbox = null
let snapshotId = null
try {
  const files = await templateFiles()
  log(`creating the sandbox (${files.length} template files)`)
  sandbox = await Sandbox.create({
    teamId,
    projectId,
    token,
    image: "vercel/sandbox/node:24",
    resources: { vcpus: 2 },
    ports: [PORT],
    timeout: SANDBOX_TIMEOUT_MS,
    networkPolicy: "allow-all",
    persistent: false,
  })
  log(`sandbox ${sandbox.name} is up; writing files`)
  await sandbox.writeFiles(files)

  log("npm ci")
  await run(sandbox, "npm", ["ci", "--no-audit", "--no-fund"])
  log("npm ci done")

  const internalSecret = randomBytes(24).toString("hex")
  const input = { projectId: "template", previewSecret: randomBytes(24).toString("hex"), internalSecret, port: PORT, secrets: {} }
  const dev = await sandbox.runCommand({
    cmd: "node",
    args: ["appx/launcher.mjs"],
    cwd: SITE_DIR,
    detached: true,
    stdin: Readable.from([`${JSON.stringify(input)}\n`]),
  })
  const domain = sandbox.domain(PORT)
  log("waiting for /appx-internal/health")
  await waitForHealth(domain, internalSecret)
  log("healthy; requesting / to warm the dev cache")
  const page = await fetch(domain, { headers: { [INTERNAL_HEADER]: internalSecret }, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) })
  await page.text()
  if (page.status !== 200) throw new Error(`/ answered ${page.status}.`)
  const gated = await fetch(domain, { redirect: "manual" })
  if (gated.status !== 401) throw new Error(`/ without credentials answered ${gated.status}, not 401.`)
  log("/ answered 200, and 401 without credentials")
  if (probe) await probeGate(domain, internalSecret)

  await dev.kill("SIGTERM")
  await Promise.race([dev.wait(), sleep(15_000)])
  log("next dev stopped")
  const listing = await sandbox.runCommand({ cmd: "sh", args: ["-c", "du -sh node_modules .next 2>/dev/null; ls -a .next/dev 2>/dev/null"], cwd: SITE_DIR })
  log(`in the VM:\n${(await listing.stdout()).trim()}`)

  log("snapshotting")
  const snapshot = await sandbox.snapshot({ expiration: 0 })
  snapshotId = snapshot.snapshotId
  log(`snapshot ${snapshot.status}, ${(snapshot.sizeBytes / 1e6).toFixed(0)} MB`)
} catch (error) {
  console.error(`Building the template snapshot failed: ${redact(error instanceof Error ? error.message : error)}`)
  process.exitCode = 1
} finally {
  if (sandbox) {
    await sandbox.stop().catch(() => {})
    await sandbox.delete().catch((error) => console.error(`Deleting the sandbox failed: ${redact(error?.message ?? error)}`))
    log("sandbox stopped and deleted")
  }
}

if (snapshotId) console.log(`SITE_TEMPLATE_SNAPSHOT_ID=${snapshotId}`)
