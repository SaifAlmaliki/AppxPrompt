// Builds the template snapshot every website preview VM starts from: site-template/ with node_modules installed and
// a warm next dev cache. Run `node --env-file=.env scripts/build-site-template.mjs` with VERCEL_TEAM_ID,
// VERCEL_PROJECT_ID and VERCEL_TOKEN set, then put the SITE_TEMPLATE_SNAPSHOT_ID=... line it prints in the env.
// Before snapshotting it checks the launcher's gate from outside the VM, and refuses to snapshot if it leaks.

import { createHmac, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import https from "node:https"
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
const SKIPPED = new Set(["node_modules", ".next", "next-env.d.ts", "AGENTS.md", "CLAUDE.md", ".vercel", ".sample-files.json", ".next-before-sample"])

// The sample site written in by scripts/sample-site.mjs would be snapshotted as if it were the template's own.
if (existsSync(path.join(TEMPLATE_DIR, ".sample-files.json"))) {
  console.error(
    "site-template/ still has the sample site written into it (site-template/.sample-files.json). Run `node scripts/sample-site.mjs clean` first.",
  )
  process.exit(1)
}

const { VERCEL_TEAM_ID: teamId, VERCEL_PROJECT_ID: projectId, VERCEL_TOKEN: token } = process.env
if (!teamId || !projectId || !token) {
  console.error("Set VERCEL_TEAM_ID, VERCEL_PROJECT_ID and VERCEL_TOKEN (e.g. node --env-file=.env scripts/build-site-template.mjs).")
  process.exit(1)
}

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

/** A token the VM's preview secret signs, as lib/site-sandbox/token.ts makes them. */
function previewToken(project, previewSecret) {
  const payload = `${project}.1.${Math.floor(Date.now() / 1000) + 600}`
  return `${payload}.${createHmac("sha256", previewSecret).update(payload).digest("base64url")}`
}

const status = async (url, headers = {}) => {
  const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(60_000) })
  await response.arrayBuffer()
  return response.status
}

/** The status of a websocket upgrade: 101 when it opens, otherwise the refusal. */
function upgradeStatus(url, headers = {}) {
  return new Promise((resolve) => {
    const request = https.request(url, {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
        ...headers,
      },
      timeout: 20_000,
    })
    request.on("upgrade", (response, socket) => {
      socket.destroy()
      resolve(String(response.statusCode))
    })
    request.on("response", (response) => {
      response.resume()
      resolve(String(response.statusCode))
    })
    request.on("timeout", () => request.destroy(new Error("timeout")))
    request.on("error", (error) => resolve(`closed (${error.code ?? error.message})`))
    request.end()
  })
}

/** Every dev endpoint must be refused without credentials; the site and HMR must work with them. */
async function checkGate(domain, internalSecret, previewSecret, project) {
  const internal = { [INTERNAL_HEADER]: internalSecret }
  const html = await (await fetch(domain, { headers: internal, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) })).text()
  const asset = html.match(/\/_next\/static\/[^"'\s]+/)?.[0]
  if (!asset) throw new Error("The page links no /_next/static asset to check.")
  const cookie = `appx_preview=${previewToken(project, previewSecret)}`
  const host = new URL(domain).host
  const refused = (value) => ["401", "404"].includes(String(value)) || String(value).startsWith("closed")

  const checks = [
    ["no credentials: GET /", () => status(domain), refused],
    ["no credentials: GET /__nextjs_source-map?filename=x", () => status(`${domain}/__nextjs_source-map?filename=x`), refused],
    ["no credentials: GET /__nextjs_server_status", () => status(`${domain}/__nextjs_server_status`), refused],
    ["no credentials: GET /__nextjs_launch-editor", () => status(`${domain}/__nextjs_launch-editor`), refused],
    ["no credentials: GET /_next/mcp", () => status(`${domain}/_next/mcp`), refused],
    [`no credentials: GET ${asset}`, () => status(`${domain}${asset}`), refused],
    ["no credentials: GET /appx-internal/health", () => status(`${domain}/appx-internal/health`), refused],
    ["no credentials: upgrade /_next/hmr", () => upgradeStatus(`${domain}/_next/hmr`), refused],
    ["internal header: GET /", () => status(domain, internal), (value) => value === 200],
    ["internal header: GET /_next/mcp", () => status(`${domain}/_next/mcp`, internal), (value) => value === 404],
    ["preview cookie: GET /", () => status(domain, { cookie }), (value) => value === 200],
    [`preview cookie: GET ${asset}`, () => status(`${domain}${asset}`, { cookie }), (value) => value === 200],
    [
      `preview cookie: upgrade /_next/hmr with Origin https://${host}`,
      () => upgradeStatus(`${domain}/_next/hmr`, { cookie, origin: `https://${host}` }),
      (value) => value === "101",
    ],
    [
      "preview cookie: upgrade /_next/hmr with a foreign Origin",
      () => upgradeStatus(`${domain}/_next/hmr`, { cookie, origin: "https://evil.example" }),
      (value) => value !== "101",
    ],
  ]
  const failures = []
  for (const [label, check, ok] of checks) {
    const value = await check()
    const passed = ok(value)
    log(`gate: ${label} -> ${value}${passed ? "" : "  (UNEXPECTED)"}`)
    if (!passed) failures.push(label)
  }
  if (failures.length > 0) throw new Error(`The gate check failed: ${failures.join("; ")}`)
}

let sandbox = null
let snapshotId = null
try {
  const files = await templateFiles()
  // The preview's inspector, and the placeholder hosts it imports until AppxPrompt writes the real ones.
  for (const required of ["appx/inspector.ts", "appx/inspector-protocol.ts", "instrumentation-client.ts", "lib/site-hosts.json"]) {
    if (!files.some((file) => file.path === `${SITE_DIR}/${required}`)) throw new Error(`site-template/${required} is missing.`)
  }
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

  // The site build's checks run these through SiteRunner.exec.
  for (const bin of ["node_modules/.bin/biome", "node_modules/.bin/tsc", "node_modules/.bin/vitest"]) {
    const version = (await (await run(sandbox, bin, ["--version"])).stdout()).trim()
    log(`${bin} --version: ${version}`)
    if (bin.endsWith("/tsc") && !/\b7\.\d+\.\d+/.test(version)) throw new Error("tsc is not 7.x.")
  }
  // Names only: what a command exec runs starts with.
  const envNames = await run(sandbox, "node", ["-e", "console.log(Object.keys(process.env).sort().join(' '))"])
  log(`a command's env names: ${(await envNames.stdout()).trim()}`)

  const project = "template"
  const internalSecret = randomBytes(24).toString("hex")
  const previewSecret = randomBytes(24).toString("hex")
  const input = { projectId: project, previewSecret, internalSecret, port: PORT, secrets: {} }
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
  log("/ answered 200; checking the gate")
  await checkGate(domain, internalSecret, previewSecret, project)

  const devLog = (await (await run(sandbox, "wc", ["-c", "/tmp/appx-dev.log"])).stdout()).trim()
  log(`dev log: ${devLog}`)
  if (!/^[1-9]\d* /.test(devLog)) throw new Error("next dev's output did not reach /tmp/appx-dev.log.")
  const readBack = JSON.parse(await (await run(sandbox, "node", ["appx/read-files.mjs", "app/(marketing)/page.tsx", "../package.json"])).stdout())
  log(`read-files: ${Object.keys(readBack).join(", ")}`)
  if (Object.keys(readBack).join() !== "app/(marketing)/page.tsx") throw new Error("appx/read-files.mjs did not read back only the home page.")
  // A count, never a value: how many processes' env a command can read that holds the preview's internal secret.
  const exposed = await run(sandbox, "sh", ["-c", "grep -l APPX_INTERNAL_SECRET /proc/[0-9]*/environ 2>/dev/null | wc -l"])
  log(`processes whose env a command can read and that hold APPX_INTERNAL_SECRET: ${(await exposed.stdout()).trim()}`)

  await dev.kill("SIGTERM")
  await Promise.race([dev.wait(), sleep(15_000)])
  log("next dev stopped")
  const listing = await sandbox.runCommand({ cmd: "sh", args: ["-c", "du -sh node_modules .next 2>/dev/null"], cwd: SITE_DIR })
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
