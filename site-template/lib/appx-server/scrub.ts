// Keeps a site's secrets out of its answers and its diagnostics. Ported from AppxPrompt's sandbox-runtime/dispatch.ts:
// the same secret forms, per-line handling of multi-line secrets and minimum length. Web APIs only.

import { isRecordableHost, MAX_THROWN_MESSAGE_LENGTH, MAX_THROWN_NAME_LENGTH, type ThrownDiagnostic } from "./diagnostic"
import { KEY_BOUNDARY, KEY_PATTERN_SOURCES } from "./key-patterns"

export const MIN_SECRET_LENGTH = 8

const HIDDEN = "[hidden]"
const PEM_ARMOUR = /^-----(BEGIN|END) [A-Z0-9 ]+-----$/
const KEY_PATTERN = new RegExp(`${KEY_BOUNDARY}(${KEY_PATTERN_SOURCES.join("|")})`, "g")
const KEY_PATTERN_ANYWHERE = new RegExp(KEY_PATTERN_SOURCES.join("|"), "i")
const MAX_SCRUBBED_LENGTH = 1_000_000
/** A web address in an error message: only its host is kept (no credentials, path or query). */
const URL_IN_TEXT = /https?:\/\/(?:[^\s/?#@]*@)?([^\s/?#:]+)(?::\d+)?[^\s]*/gi

function bytesToBase64(bytes: Uint8Array) {
  let text = ""
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text)
}

/** The ways a secret might be smuggled into an answer: as is, and encoded the usual ways. */
function secretForms(secret: string) {
  const bytes = new TextEncoder().encode(secret)
  const base64 = bytesToBase64(bytes)
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  return [
    secret,
    base64,
    base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    hex,
    hex.toUpperCase(),
    encodeURIComponent(secret),
    JSON.stringify(secret).slice(1, -1),
  ]
}

export type Scrubber = {
  /** The text with every form of every secret, and anything shaped like a key, hidden. */
  scrubText(text: string): string
  /** Whether the text carries any form of a secret, or of one line of a multi-line secret. */
  leaks(text: string): boolean
  /** A host that is on the allow list, or one that carries nothing that looks like a credential and can be shown. */
  safeHost(host: string, allowed: string[]): string
  /** The name and scrubbed first line of what was thrown, with web addresses cut to their host. */
  describeThrown(error: unknown): ThrownDiagnostic
}

export function createScrubber(secrets: string[]): Scrubber {
  const values = secrets.filter((value): value is string => typeof value === "string" && value.length >= MIN_SECRET_LENGTH)
  // A multi-line secret (a PEM key, a service-account JSON) is also found one line at a time. Its armour, blank and
  // short lines aren't secret, so an answer that merely contains them isn't blocked.
  const lines = values.flatMap((value) =>
    value.includes("\n")
      ? value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length >= MIN_SECRET_LENGTH && !PEM_ARMOUR.test(line))
      : [],
  )
  const forms = [...values, ...lines].filter((value, index, all) => all.indexOf(value) === index).flatMap(secretForms)
  const ordered = [...new Set(forms)].sort((a, b) => b.length - a.length)
  const lower = ordered.map((form) => form.toLowerCase())

  function leaks(text: string) {
    return ordered.some((form) => text.includes(form))
  }

  // Whole text first, so no line of a secret survives a later cut.
  function scrubText(text: string) {
    let out = text.slice(0, MAX_SCRUBBED_LENGTH)
    for (const form of ordered) out = out.split(form).join(HIDDEN)
    out = out.replace(KEY_PATTERN, (_match, prefix: string) => prefix + HIDDEN)
    return leaks(out) ? HIDDEN : out
  }

  function safeHost(host: string, allowed: string[]) {
    const lowered = host.toLowerCase()
    if (allowed.some((entry) => entry.toLowerCase() === lowered)) return lowered
    if (lower.some((form) => lowered.includes(form)) || KEY_PATTERN_ANYWHERE.test(lowered)) return "redacted"
    if (!lowered) return "unknown"
    return isRecordableHost(lowered) ? lowered : "invalid"
  }

  function describeThrown(error: unknown): ThrownDiagnostic {
    let name = "Error"
    let message = ""
    try {
      if (error && typeof error === "object") {
        const { name: n, message: m } = error as { name?: unknown; message?: unknown }
        if (typeof n === "string" && n) name = n
        if (typeof m === "string") message = m
      } else {
        message = String(error)
      }
    } catch {
      // A throwing getter leaves the plain defaults.
    }
    const scrubbed = scrubText(message).replace(URL_IN_TEXT, "$1")
    return {
      name: scrubText(name).slice(0, MAX_THROWN_NAME_LENGTH),
      message: scrubbed.split(/\r?\n/, 1)[0].slice(0, MAX_THROWN_MESSAGE_LENGTH),
    }
  }

  return { scrubText, leaks, safeHost, describeThrown }
}
