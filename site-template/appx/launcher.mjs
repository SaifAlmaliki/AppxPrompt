// Starts the site's `next dev` inside the preview VM. Its settings and the project's secrets arrive as one JSON
// line on stdin, never through args, env or files. Nothing here logs a value.

import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { childEnv, parseLaunchInput } from "./launch-config.mjs"

const PROBE_URL = "https://example.com"
const PROBE_TIMEOUT_MS = 5_000
const SITE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
// `node_modules/.bin/next` is a shell script on Linux and a .cmd file on Windows; Next's own entry runs on both.
const NEXT_BIN = path.join(SITE_DIR, "node_modules", "next", "dist", "bin", "next")

/** @returns {Promise<string>} */
function readFirstLine() {
  return new Promise((resolve, reject) => {
    let buffer = ""
    const done = () => {
      process.stdin.off("data", onData)
      process.stdin.off("end", done)
      process.stdin.off("error", reject)
      process.stdin.pause()
      const newline = buffer.indexOf("\n")
      resolve(newline === -1 ? buffer : buffer.slice(0, newline))
    }
    const onData = (/** @type {string} */ chunk) => {
      buffer += chunk
      if (buffer.includes("\n")) done()
    }
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", onData)
    process.stdin.on("end", done)
    process.stdin.on("error", reject)
  })
}

/** The same rule as sandbox-runtime/selfcheck.ts: egress is blocked when example.com can't be reached. */
async function egressBlocked() {
  try {
    await fetch(PROBE_URL, { redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    return false
  } catch {
    return true
  }
}

async function main() {
  let input
  try {
    input = parseLaunchInput(await readFirstLine())
  } catch (error) {
    console.error(`[appx] launcher: ${error instanceof Error ? error.message : "unreadable input"}`)
    process.exit(1)
  }

  /** @type {Record<string, string>} */
  const base = {}
  for (const [name, value] of Object.entries(process.env)) if (typeof value === "string") base[name] = value
  const names = Object.keys(input.secrets)
  const draft = childEnv(input, base, { egressBlocked: true, envKeys: 0 })
  const selfcheck = {
    egressBlocked: await egressBlocked(),
    envKeys: new Set(names.filter((name) => typeof draft[name] === "string")).size,
  }
  console.log(`[appx] launcher: egress blocked ${selfcheck.egressBlocked}, ${selfcheck.envKeys} of ${names.length} secrets set`)

  const child = spawn(process.execPath, [NEXT_BIN, "dev", "-p", String(input.port), "-H", "0.0.0.0"], {
    cwd: SITE_DIR,
    env: childEnv(input, base, selfcheck),
    stdio: ["ignore", "inherit", "inherit"],
  })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
  child.on("error", () => {
    console.error("[appx] launcher: next dev could not start")
    process.exit(1)
  })
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}

main()
