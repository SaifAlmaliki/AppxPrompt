// Starts the site's `next dev` inside the preview VM. Its settings and the project's secrets arrive as one JSON
// line on stdin, never through args, env or files. Nothing here logs a value.
//
// next dev listens on 127.0.0.1 only, on a port the VM doesn't expose. The public port is a small front server that
// checks every request and websocket upgrade (front-gate.mjs) before passing it on, because next dev answers its own
// dev endpoints before proxy.ts runs.

import { spawn } from "node:child_process"
import http from "node:http"
import net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gateDecision, upstreamHeaders } from "./front-gate.mjs"
import { childEnv, openDevLog, parseLaunchInput } from "./launch-config.mjs"

const PROBE_URL = "https://example.com"
const PROBE_TIMEOUT_MS = 5_000
const INTERNAL_HOST = "127.0.0.1"
const INTERNAL_HEADER = "x-appxprompt-internal"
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

/** @returns {Promise<number>} */
function freeInternalPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, INTERNAL_HOST, () => {
      const { port } = /** @type {net.AddressInfo} */ (probe.address())
      probe.close(() => resolve(port))
    })
  })
}

const single = (/** @type {string | string[] | undefined} */ value) => (Array.isArray(value) ? value[0] : value)

/** @param {http.IncomingMessage} req @param {{ APPX_PROJECT_ID: string; APPX_PREVIEW_SECRET: string; APPX_INTERNAL_SECRET: string }} env */
function decide(req, env, isUpgrade) {
  return gateDecision(
    {
      method: req.method ?? "",
      rawUrl: req.url ?? "",
      cookieHeader: single(req.headers.cookie),
      internalHeader: single(req.headers[INTERNAL_HEADER]),
      isUpgrade,
    },
    env,
  ).catch(() => /** @type {const} */ ("unauthorized"))
}

const REFUSALS = {
  unauthorized: { status: 401, text: "This preview is private. Open it from AppxPrompt." },
  blocked: { status: 404, text: "Not found." },
}

/** @param {{ port: number; internalPort: number; env: { APPX_PROJECT_ID: string; APPX_PREVIEW_SECRET: string; APPX_INTERNAL_SECRET: string } }} options */
function startFrontServer({ port, internalPort, env }) {
  const internalOrigin = `http://${INTERNAL_HOST}:${internalPort}`
  const agent = new http.Agent({ keepAlive: true })

  const server = http.createServer(async (req, res) => {
    req.on("error", () => {})
    res.on("error", () => {})
    const decision = await decide(req, env, false)
    if (decision !== "pass") {
      const refusal = REFUSALS[decision]
      res.writeHead(refusal.status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
      res.end(refusal.text)
      req.resume()
      return
    }
    const upstream = http.request({
      host: INTERNAL_HOST,
      port: internalPort,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req.headers, { rawUrl: req.url ?? "", internalOrigin }),
      agent,
    })
    upstream.on("response", (upstreamRes) => {
      const headers = upstreamHeaders(upstreamRes.headers, { rawUrl: "", internalOrigin })
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, headers)
      upstreamRes.pipe(res)
      upstreamRes.on("error", () => res.destroy())
    })
    upstream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
        res.end("The preview is starting.")
      } else res.destroy()
    })
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy()
    })
    req.pipe(upstream)
  })

  server.on("upgrade", async (req, socket, head) => {
    socket.on("error", () => {})
    const decision = await decide(req, env, true)
    if (decision !== "pass") {
      const refusal = REFUSALS[decision]
      socket.end(`HTTP/1.1 ${refusal.status} ${refusal.status === 401 ? "Unauthorized" : "Not Found"}\r\n\r\n`)
      socket.destroy()
      return
    }
    const upstream = http.request({
      host: INTERNAL_HOST,
      port: internalPort,
      method: req.method,
      path: req.url,
      headers: upstreamHeaders(req.headers, { rawUrl: req.url ?? "", internalOrigin, upgrade: true }),
    })
    upstream.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
      upstreamSocket.on("error", () => socket.destroy())
      socket.on("error", () => upstreamSocket.destroy())
      let reply = `HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`
      for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
        reply += `${upstreamRes.rawHeaders[i]}: ${upstreamRes.rawHeaders[i + 1]}\r\n`
      }
      socket.write(`${reply}\r\n`)
      if (upstreamHead.length > 0) socket.write(upstreamHead)
      if (head.length > 0) upstreamSocket.write(head)
      upstreamSocket.pipe(socket)
      socket.pipe(upstreamSocket)
      socket.on("close", () => upstreamSocket.destroy())
      upstreamSocket.on("close", () => socket.destroy())
    })
    upstream.on("response", (upstreamRes) => {
      socket.end(`HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n\r\n`)
      upstreamRes.resume()
    })
    upstream.on("error", () => socket.destroy())
    socket.on("close", () => upstream.destroy())
    upstream.end()
  })

  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")
    socket.destroy()
  })
  server.listen(port, "0.0.0.0")
  return server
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

  const internalPort = await freeInternalPort()
  const env = childEnv(input, base, selfcheck)
  const front = startFrontServer({ port: input.port, internalPort, env })
  front.on("error", () => {
    console.error("[appx] launcher: the front server could not listen")
    process.exit(1)
  })

  // next dev's output goes to the launcher's own output and to the dev log, emptied at each start. It holds what next
  // dev prints, never the env: neither next dev nor the launcher prints a value from it.
  const devLog = openDevLog()
  const child = spawn(process.execPath, [NEXT_BIN, "dev", "-p", String(internalPort), "-H", INTERNAL_HOST], {
    cwd: SITE_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
    process.stdout.write(chunk)
    devLog.write(chunk)
  })
  child.stderr.on("data", (/** @type {Buffer} */ chunk) => {
    process.stderr.write(chunk)
    devLog.write(chunk)
  })
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
  child.on("error", () => {
    console.error("[appx] launcher: next dev could not start")
    process.exit(1)
  })
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}

main()
