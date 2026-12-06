// Helpers for launcher.mjs: what the VM's one line of stdin may contain, the env next dev gets, and the log of
// next dev's output. Error messages name fields, never values.

import fs from "node:fs"

const SECRET_NAME = /^[A-Z][A-Z0-9_]*$/

/** next dev's stdout and stderr, which AppxPrompt's page check reads with `wc -c` and `tail -c`. */
export const DEV_LOG_PATH = "/tmp/appx-dev.log"
/** Past this the log starts over, so a long session can't fill the disk. */
export const DEV_LOG_MAX_BYTES = 4_000_000

/**
 * Opens the dev log empty, for one start. Writes append, and one that would take it past `maxBytes` empties it first
 * (keeping at most the last `maxBytes` of that write). Never throws: a log that can't be written is skipped.
 * @param {string} [file]
 * @param {number} [maxBytes]
 */
export function openDevLog(file = DEV_LOG_PATH, maxBytes = DEV_LOG_MAX_BYTES) {
  /** @type {number | null} */
  let fd = null
  let size = 0
  try {
    fd = fs.openSync(file, "w")
  } catch {
    fd = null
  }
  return {
    /** @param {string | Uint8Array} chunk */
    write(chunk) {
      if (fd === null) return
      try {
        let bytes = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        if (bytes.length > maxBytes) bytes = bytes.subarray(bytes.length - maxBytes)
        if (size + bytes.length > maxBytes) {
          fs.ftruncateSync(fd, 0)
          size = 0
        }
        fs.writeSync(fd, bytes, 0, bytes.length, size)
        size += bytes.length
      } catch {
        // A full or missing /tmp never stops the preview.
      }
    },
    close() {
      if (fd === null) return
      try {
        fs.closeSync(fd)
      } catch {
        // Already closed.
      }
      fd = null
    },
  }
}

/** @param {unknown} value */
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value)

/** @param {unknown} value */
const isText = (value) => typeof value === "string" && value.length > 0

/**
 * @param {string} line
 * @returns {{ projectId: string; previewSecret: string; internalSecret: string; port: number; secrets: Record<string, string> }}
 */
export function parseLaunchInput(line) {
  let value
  try {
    value = JSON.parse(line)
  } catch {
    throw new Error("The launch input is not JSON.")
  }
  if (!isRecord(value)) throw new Error("The launch input is not an object.")
  for (const field of ["projectId", "previewSecret", "internalSecret"]) {
    if (!isText(value[field])) throw new Error(`The launch input has no ${field}.`)
  }
  const { port } = value
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("The launch input has no valid port.")
  }
  if (!isRecord(value.secrets)) throw new Error("The launch input has no secrets object.")
  /** @type {Record<string, string>} */
  const secrets = {}
  for (const [name, secret] of Object.entries(value.secrets)) {
    if (!SECRET_NAME.test(name)) throw new Error("A secret name isn't upper snake case.")
    if (name.startsWith("NEXT_PUBLIC_")) throw new Error(`The secret ${name} would be sent to browsers.`)
    if (typeof secret !== "string") throw new Error(`The secret ${name} is not a string.`)
    secrets[name] = secret
  }
  return {
    projectId: value.projectId,
    previewSecret: value.previewSecret,
    internalSecret: value.internalSecret,
    port,
    secrets,
  }
}

/**
 * The preview settings come last, so neither the base env nor a secret can replace them.
 * @param {ReturnType<typeof parseLaunchInput>} input
 * @param {Record<string, string>} base
 * @param {{ egressBlocked: boolean; envKeys: number }} selfcheck
 * @returns {Record<string, string>}
 */
export function childEnv(input, base, selfcheck) {
  return {
    ...base,
    ...input.secrets,
    APPX_PROJECT_ID: input.projectId,
    APPX_PREVIEW_SECRET: input.previewSecret,
    APPX_INTERNAL_SECRET: input.internalSecret,
    APPX_SELFCHECK: JSON.stringify({ egressBlocked: selfcheck.egressBlocked, envKeys: selfcheck.envKeys }),
    PORT: String(input.port),
    NEXT_TELEMETRY_DISABLED: "1",
  }
}
