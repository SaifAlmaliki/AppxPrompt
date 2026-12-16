// Proves an exported website installs, passes its own checks, builds, and serves.
// Usage: node scripts/check-site-export.mjs <dir>
// Writes .env.local from .env.example (NAME=placeholder), then npm install, lint,
// typecheck, test and build. Starts `npm run start -- -p 3210`, prints GET / and
// GET /book, and always stops that server.

import { spawn } from "node:child_process"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const PORT = 3210
const READY_MS = 90_000
const dirArg = process.argv[2]

if (!dirArg) {
  console.error("Usage: node scripts/check-site-export.mjs <dir>")
  process.exit(1)
}

const dir = resolve(dirArg)

function pass(step) {
  console.log(`pass: ${step}`)
}

function fail(step) {
  console.error(`fail: ${step}`)
  process.exitCode = 1
}

/** npm is a batch file on Windows. Node runs npm-cli.js directly, with no shell. */
function npmCliPath() {
  const beside = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")
  if (existsSync(beside)) return beside
  if (process.env.npm_execpath && existsSync(process.env.npm_execpath) && process.env.npm_execpath.endsWith(".js")) {
    return process.env.npm_execpath
  }
  throw new Error(`Can't find npm-cli.js next to ${process.execPath}`)
}

function namesInExample(text) {
  const names = []
  const seen = new Set()
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === "" || trimmed.startsWith("#")) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(trimmed)
    if (!match || seen.has(match[1])) continue
    seen.add(match[1])
    names.push(match[1])
  }
  return names
}

function writeEnvLocal() {
  const examplePath = join(dir, ".env.example")
  if (!existsSync(examplePath)) throw new Error(`${examplePath} is missing`)
  const names = namesInExample(readFileSync(examplePath, "utf8"))
  const body = names.map((name) => `${name}=placeholder`).join("\n")
  writeFileSync(join(dir, ".env.local"), body === "" ? "" : `${body}\n`)
  return names
}

function runNpm(npmCli, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [npmCli, ...args], {
      cwd: dir,
      shell: false,
      stdio: "inherit",
      windowsHide: true,
      env: process.env,
    })
    child.on("error", reject)
    child.on("exit", (code, signal) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`exited with ${signal ?? code}`))
    })
  })
}

function killTree(child) {
  if (child.pid == null || child.exitCode != null || child.signalCode != null) return Promise.resolve()
  return new Promise((resolvePromise) => {
    const done = () => resolvePromise()
    if (process.platform === "win32") {
      const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe")
      const killer = spawn(taskkill, ["/pid", String(child.pid), "/t", "/f"], {
        shell: false,
        stdio: "ignore",
        windowsHide: true,
      })
      killer.on("error", () => {
        try {
          child.kill()
        } catch {
          // already gone
        }
        done()
      })
      killer.on("exit", done)
      return
    }
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {
      try {
        child.kill("SIGTERM")
      } catch {
        // already gone
      }
    }
    child.once("exit", done)
    setTimeout(done, 5_000)
  })
}

async function statusOf(origin, pathname) {
  const response = await fetch(`${origin}${pathname}`, { redirect: "follow", signal: AbortSignal.timeout(10_000) })
  await response.arrayBuffer()
  return response.status
}

async function waitForHome(origin, child) {
  const deadline = Date.now() + READY_MS
  let last = "the server has not answered yet"
  while (Date.now() < deadline) {
    if (child.exitCode != null || child.signalCode != null) {
      throw new Error(`the server exited with ${child.signalCode ?? child.exitCode}`)
    }
    try {
      const status = await statusOf(origin, "/")
      if (status === 200) return
      last = `GET / returned ${status}`
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    await delay(400)
  }
  throw new Error(`GET / did not return 200 within ${READY_MS / 1000}s (${last})`)
}

async function serve(npmCli) {
  const logs = []
  const push = (chunk) => {
    logs.push(String(chunk))
    const text = logs.join("")
    if (text.length > 200_000) {
      logs.length = 0
      logs.push(text.slice(-100_000))
    }
  }
  const child = spawn(process.execPath, [npmCli, "run", "start", "--", "-p", String(PORT)], {
    cwd: dir,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: process.env,
    detached: process.platform !== "win32",
  })
  child.stdout?.on("data", push)
  child.stderr?.on("data", push)

  const origin = `http://127.0.0.1:${PORT}`
  try {
    await waitForHome(origin, child)
    const home = await statusOf(origin, "/")
    const book = await statusOf(origin, "/book")
    console.log(`GET / ${home}`)
    console.log(`GET /book ${book}`)
    if (home !== 200) {
      console.error(logs.join(""))
      fail("GET /")
      return
    }
    pass("GET /")
    if (book !== 200) {
      console.error(logs.join(""))
      fail("GET /book")
      return
    }
    pass("GET /book")
  } catch (error) {
    console.error(logs.join(""))
    console.error(error instanceof Error ? error.message : error)
    fail("npm run start")
  } finally {
    await killTree(child)
    child.stdout?.destroy()
    child.stderr?.destroy()
    if (child.exitCode == null && child.signalCode == null) {
      await Promise.race([new Promise((resolvePromise) => child.once("exit", resolvePromise)), delay(5_000)])
    }
  }
}

async function main() {
  let info
  try {
    info = statSync(dir)
  } catch {
    throw new Error(`${dir} does not exist`)
  }
  if (!info.isDirectory()) throw new Error(`${dir} is not a directory`)

  const npmCli = npmCliPath()
  const names = writeEnvLocal()
  pass(`write .env.local (${names.length} names)`)

  const steps = [
    ["npm install", ["install"]],
    ["npm run lint", ["run", "lint"]],
    ["npm run typecheck", ["run", "typecheck"]],
    ["npm test", ["test"]],
    ["npm run build", ["run", "build"]],
  ]
  for (const [label, args] of steps) {
    try {
      await runNpm(npmCli, args)
    } catch (error) {
      console.error(error instanceof Error ? error.message : error)
      fail(label)
      return
    }
    pass(label)
  }

  await serve(npmCli)
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error(error instanceof Error ? error.message : error)
    if (!process.exitCode) fail("check-site-export")
    process.exit(process.exitCode ?? 1)
  },
)
