// The route kit a site's server/http.ts binds: what sandbox-runtime/dispatch.ts does for an app's server functions,
// for a site's app/api routes. Calls are cut off at 30 seconds, errors answer in fail()'s shape, outside calls go
// only to allowed https hosts, answers carrying a secret are blocked, and calls are reported to AppxPrompt.
// Web APIs and node:async_hooks only: every setting, env included, arrives through the config.

import { AsyncLocalStorage } from "node:async_hooks"
import {
  type CallDiagnostic,
  DIAGNOSTIC_HEADER,
  encodeDiagnostic,
  type FetchDiagnostic,
  type FetchError,
  MAX_DIAGNOSTIC_FETCHES,
  type ThrownDiagnostic,
} from "./diagnostic"
import {
  BadRequest,
  Conflict,
  Forbidden,
  HoneypotTripped,
  RateLimited,
  ServiceNotConnected,
  SITE_ERROR_STATUS,
  SignInRequired,
  SiteBusy,
  SiteError,
  type SiteErrorCode,
} from "./errors"
import { createScrubber, type Scrubber } from "./scrub"

export const SITE_RUNTIME_LIMITS = {
  callLimitMs: 30_000,
  maxBodyBytes: 1_048_576,
  maxRedirects: 5,
  fetchTimeoutMs: 10_000,
  maxFetchTimeoutMs: 25_000,
  reportTimeoutMs: 3_000,
  limitTimeoutMs: 1_500,
}

/** Sent by AppxPrompt's own calls (the self-test) with the site's internal secret: they get the diagnostic header. */
export const INTERNAL_HEADER = "x-appxprompt-internal"
/**
 * Sent as "1" with the internal secret by AppxPrompt's test call: server/data.ts then refuses every write, so a
 * test never saves anything. Without the secret (and a live site has none) it does nothing.
 */
export const DRY_RUN_HEADER = "x-appxprompt-dry-run"
const DRY_RUN_WRITE = "DryRunWrite"
const DRY_RUN_DIAGNOSTIC: ThrownDiagnostic = { name: DRY_RUN_WRITE, message: "A write was intercepted: a dry run saves nothing." }
const SERVER_KEY_HEADER = "x-appxprompt-server-key"
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_SCHEMA_MESSAGE_LENGTH = 200
const DEFAULT_RETRY_AFTER_SECONDS = 60

export type SiteMessages = Record<
  "failed" | "tooLong" | "tooMany" | "busy" | "taken" | "badInput" | "notConnected" | "signIn" | "forbidden",
  string
>

export type ServerKitConfig = {
  messages: SiteMessages
  /** Values of lib/env's SECRET_NAMES that are set. */
  secrets: () => string[]
  /** APPX_ALLOWED_HOSTS, split on ",". */
  allowedHosts: () => string[]
  internalSecret: () => string | undefined
  /** AppxPrompt's origin. */
  appUrl: () => string | undefined
  projectId: () => string | undefined
  serverKey: () => string | undefined
  /**
   * Whether x-forwarded-for comes from a proxy the site trusts (Vercel's), so its first entry is the visitor.
   * Outside Vercel no proxy vouches for the IP headers, and a visitor can set any of them (x-vercel-forwarded-for
   * and x-real-ip included). That's accepted: a spoofed IP only weakens the per-visitor form limit (a new bucket per
   * made-up IP); it never gets a call past the honeypot, the schema or anything else.
   */
  trustForwardedFor: boolean
  source: "preview" | "live"
  /** after() from next/server. */
  defer: (work: () => Promise<void>) => void
  /** unstable_rethrow from next/navigation. */
  rethrow: (error: unknown) => void
  // Tests only.
  fetch?: typeof fetch
  now?: () => number
  callLimitMs?: number
}

/** The structural safeParse of a Zod schema. */
export type SafeParser<T> = {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly { path?: readonly PropertyKey[]; message?: string }[] } }
}

export type FormLimit = { bucket: string; limit: number; windowSeconds: number }
export type ServerFetchInit = RequestInit & { timeoutMs?: number }
export type HmacInput = {
  payload: string
  signature: string
  secret: string
  hash: "SHA-256" | "SHA-1"
  encoding: "hex" | "base64"
}

type CallState = {
  startedAt: number
  fetches: FetchDiagnostic[]
  pending: Map<FetchDiagnostic, number>
  thrown?: ThrownDiagnostic
  /** AppxPrompt's test call, whose writes server/data.ts refuses. */
  dryRun: boolean
  timedOut: boolean
  deadline: AbortSignal
  scrubber: Scrubber
}

type FetchOutcome = { host: string; status?: number; error?: FetchError }

/**
 * An answer the kit makes. `report: false` is a call that is never reported (a bot's honeypot); `reportLive: false`
 * is one reported from the preview only (a busy backend, which isn't the site's to fix).
 */
type Answer = { response: Response; errorCode: string | null; service: string | null; report: boolean; reportLive?: boolean }

type ErrorInit = { service?: string; field?: string; headers?: HeadersInit }

class BlockedHostError extends TypeError {
  constructor(readonly host: string) {
    super(`${host} isn't one of this site's allowed hosts.`)
    this.name = "BlockedHostError"
  }
}

/** The route's own answer couldn't be sent: it wasn't a Response, was too large, or carried a secret. */
class AnswerRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AnswerRefused"
  }
}

const TIMED_OUT = Symbol("timed out")
const encoder = new TextEncoder()

function fetchErrorKind(error: unknown): FetchError {
  if (error instanceof BlockedHostError) return "blocked"
  const name = error && typeof error === "object" ? (error as { name?: unknown }).name : undefined
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "network"
}

/** Reads a stream, giving up (null) once it passes the limit. */
async function readCapped(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return new Uint8Array(0)
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Compares two strings without stopping at the first difference. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function hex(bytes: Uint8Array) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}

function base64(bytes: Uint8Array) {
  let text = ""
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text)
}

async function sha256hex(text: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text))))
}

function json(body: unknown, status: number, headers?: HeadersInit): Response {
  const merged = new Headers(headers)
  merged.set("content-type", "application/json")
  return new Response(JSON.stringify(body ?? null), { status, headers: merged })
}

function errorBody(code: string, message: string, init?: ErrorInit) {
  return {
    error: {
      code,
      message,
      ...(init?.service ? { service: init.service } : {}),
      ...(init?.field ? { field: init.field } : {}),
    },
  }
}

function isNamed(error: unknown, name: string): error is Error & { field?: unknown; code?: unknown; service?: unknown } {
  return error instanceof Error && error.name === name
}

const STRIPE_SIGNATURE_ERROR = "StripeSignatureVerificationError"
/** The answer to a webhook post that isn't signed by the provider. Its caller is the provider, not a visitor. */
export const UNSIGNED_EVENT = "That isn't a signed event."

// Stripe's errors leave `name` as "Error" and carry their class in `type`, so both are matched; the kit imports
// nothing from stripe.
function isStripeSignatureError(error: unknown): boolean {
  return (
    isNamed(error, STRIPE_SIGNATURE_ERROR) ||
    (error instanceof Error && (error as { type?: unknown }).type === STRIPE_SIGNATURE_ERROR)
  )
}

type Issue = { path?: readonly PropertyKey[]; message?: unknown }

function isZodError(error: unknown): error is Error & { issues: Issue[] } {
  return isNamed(error, "ZodError") && Array.isArray((error as { issues?: unknown }).issues)
}

// server/data.ts's BackendBusy, for a gateway 429. Sites generated before it had a name answered a bare Error naming
// the status, which is still matched.
function isBackendBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "BackendBusy" ||
      (error as { status?: unknown }).status === 429 ||
      (error.name === "Error" && error.message === "The backend answered 429"))
  )
}

function isSiteErrorCode(code: unknown): code is SiteErrorCode {
  return typeof code === "string" && Object.hasOwn(SITE_ERROR_STATUS, code)
}

function firstEntry(value: string | null): string | undefined {
  const entry = value?.split(",")[0]?.trim()
  return entry ? entry : undefined
}

function requestHost(request: Request): string | null {
  const host = firstEntry(request.headers.get("x-forwarded-host")) ?? request.headers.get("host")
  return host ? host.trim().toLowerCase() : null
}

// A browser sends Origin on every cross-site call: when it's there, its host must be the one the call went to.
function fromThisSite(request: Request): boolean {
  const origin = request.headers.get("origin")
  if (origin === null) return true
  const host = requestHost(request)
  if (!host) return false
  try {
    const url = new URL(origin)
    return (url.protocol === "https:" || url.protocol === "http:") && url.host.toLowerCase() === host
  } catch {
    return false
  }
}

function retryAfterOf(header: string | null): number {
  const value = header?.trim()
  return value && /^\d+$/.test(value) ? Number(value) : DEFAULT_RETRY_AFTER_SECONDS
}

// A thrown error's message, service and field can reach the answer, so one carrying a secret is answered as
// unexpected: generically, with only its scrubbed description in the diagnostic.
function carriesSecret(error: unknown, scrubber: Scrubber): boolean {
  if (!error || typeof error !== "object") return false
  try {
    const { message, service, field } = error as { message?: unknown; service?: unknown; field?: unknown }
    return [message, service, field].some((text) => typeof text === "string" && scrubber.leaks(text))
  } catch {
    return true
  }
}

const SERVICE_NAME = /^[A-Za-z0-9_.-]{1,60}$/

// The code and service a route's own error answer names, for its report.
function answeredError(body: Uint8Array, status: number): { errorCode: string | null; service: string | null } {
  if (status < 400) return { errorCode: null, service: null }
  try {
    const error = (JSON.parse(new TextDecoder().decode(body)) as { error?: { code?: unknown; service?: unknown } } | null)?.error
    const code = isSiteErrorCode(error?.code) ? error.code : null
    const service = typeof error?.service === "string" && SERVICE_NAME.test(error.service) ? error.service : null
    return { errorCode: code, service }
  } catch {
    return { errorCode: null, service: null }
  }
}

export function createServerKit(config: ServerKitConfig) {
  const { messages } = config
  const now = config.now ?? Date.now
  const rawFetch: typeof fetch = config.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const callLimitMs = config.callLimitMs ?? SITE_RUNTIME_LIMITS.callLimitMs
  const calls = new AsyncLocalStorage<CallState>()

  /** Whether the current call is AppxPrompt's dry run, in which server/data.ts saves nothing. False outside a call. */
  function isDryRun(): boolean {
    return calls.getStore()?.dryRun === true
  }

  // server/data.ts's DryRunWrite, in a dry run: the route reached its save, which is all a test call checks.
  function dryRunAnswer(error: unknown): Answer | null {
    if (!isNamed(error, DRY_RUN_WRITE) || !isDryRun()) return null
    return { response: json({ dryRun: true }, 200), errorCode: null, service: null, report: false }
  }

  // A webhook post whose Stripe signature doesn't verify: anyone can send one, so it's refused plainly and never
  // reported, on the preview or live. Nothing from the error reaches the answer.
  function signatureAnswer(error: unknown): Answer | null {
    if (!isStripeSignatureError(error)) return null
    return { ...coded("bad_request", UNSIGNED_EVENT), report: false }
  }

  function allowedHosts() {
    return config
      .allowedHosts()
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean)
  }

  function ok(body: unknown, status = 200): Response {
    return json(body, status)
  }

  /** Answers `{ error: { code, message, service?, field? } }`. The message is shown to visitors, so keep it plain. */
  function fail(code: SiteErrorCode, message: string, init?: ErrorInit): Response {
    return json(errorBody(code, message, init), SITE_ERROR_STATUS[code], init?.headers)
  }

  function answer(status: number, code: SiteErrorCode, message: string, init?: ErrorInit): Answer {
    return {
      response: json(errorBody(code, message, init), status, init?.headers),
      errorCode: code,
      service: init?.service ?? null,
      report: true,
    }
  }

  function coded(code: SiteErrorCode, message: string, init?: ErrorInit): Answer {
    return answer(SITE_ERROR_STATUS[code], code, message, init)
  }

  // The kit's errors, worded in the site's language, and server/http.ts's HttpError, which carries its own message.
  function knownAnswer(error: unknown): Answer | null {
    if (error instanceof ServiceNotConnected) return coded("not_connected", messages.notConnected, { service: error.service })
    if (error instanceof SignInRequired) return coded("sign_in", messages.signIn)
    if (error instanceof Forbidden) return coded("forbidden", messages.forbidden)
    if (error instanceof Conflict) return coded("conflict", messages.taken, { field: error.field })
    if (error instanceof SiteBusy)
      return coded("rate_limited", messages.busy, { headers: { "retry-after": String(error.retryAfterSeconds) } })
    if (error instanceof RateLimited)
      return coded("rate_limited", messages.tooMany, { headers: { "retry-after": String(error.retryAfterSeconds) } })
    if (error instanceof BadRequest) return coded("bad_request", error.message)
    // A code server/http.ts doesn't know is an unexpected error, answered as one.
    if (error instanceof SiteError) {
      return isSiteErrorCode(error.code) ? coded(error.code, error.message, { service: error.service }) : null
    }
    if (isNamed(error, "HttpError") && isSiteErrorCode(error.code)) {
      return coded(error.code, error.message, { service: typeof error.service === "string" ? error.service : undefined })
    }
    if (error instanceof HoneypotTripped)
      return { response: json({ ok: true }, 200), errorCode: null, service: null, report: false }
    // The data API is refusing the site's calls for now: the visitor tries again later, and nothing is broken.
    if (isBackendBusy(error)) return { ...answer(503, "unavailable", messages.tooMany), reportLive: false }
    return null
  }

  // server/data.ts's errors, told apart by name so the kit imports nothing generated, worded for a route's visitor.
  function dataAnswer(error: unknown): Answer | null {
    if (isNamed(error, "RecordConflictError")) {
      const field = typeof error.field === "string" ? error.field : undefined
      // `field` names what was taken (never its value), so a page tells a taken slot from a reused key. A reused key
      // keeps data.ts's own message and never gets the stored record.
      return coded("conflict", field === "idempotencyKey" ? error.message : messages.taken, { field })
    }
    if (isNamed(error, "RecordInputError")) return coded("bad_request", error.message)
    if (isNamed(error, "SignInRequired")) return coded("sign_in", messages.signIn)
    if (isNamed(error, "BackendNotConnected")) return coded("not_connected", messages.notConnected, { service: "backend" })
    return null
  }

  /** The answer for anything a route throws. Unexpected errors are never sent to the visitor. */
  function jsonError(error: unknown): Response {
    const known = knownAnswer(error) ?? dryRunAnswer(error) ?? signatureAnswer(error)
    if (known) return known.response
    if (isNamed(error, "RecordConflictError")) {
      return fail("conflict", error.message, { field: typeof error.field === "string" ? error.field : undefined })
    }
    if (isNamed(error, "RecordInputError")) return fail("bad_request", error.message)
    if (isNamed(error, "SignInRequired")) return fail("sign_in", error.message)
    if (isNamed(error, "BackendNotConnected")) return fail("not_connected", error.message, { service: "backend" })
    if (isZodError(error)) {
      const issue = error.issues[0]
      const path = issue?.path?.length ? issue.path.map(String).join(".") : "the request"
      const message = typeof issue?.message === "string" ? issue.message : "Invalid value"
      return fail("bad_request", `Please check ${path}: ${message}`)
    }
    if (error instanceof SyntaxError) return fail("bad_request", "The request wasn't valid JSON.")
    return json(errorBody("unavailable", messages.failed), 500)
  }

  // Records one outside call in the current call's diagnostic; the function it returns is told how it ended.
  function record(host: string): ((outcome: FetchOutcome) => void) | undefined {
    const state = calls.getStore()
    if (!state || state.fetches.length >= MAX_DIAGNOSTIC_FETCHES) return undefined
    const allowed = allowedHosts()
    const entry: FetchDiagnostic = { host: state.scrubber.safeHost(host, allowed), ms: 0 }
    const startedAt = now()
    state.fetches.push(entry)
    state.pending.set(entry, startedAt)
    return (outcome) => {
      state.pending.delete(entry)
      entry.ms = Math.max(0, now() - startedAt)
      entry.host = state.scrubber.safeHost(outcome.host, allowed)
      if (outcome.status !== undefined) entry.status = outcome.status
      if (outcome.error) entry.error = outcome.error
    }
  }

  function withDeadline(signal: AbortSignal): AbortSignal {
    const deadline = calls.getStore()?.deadline
    return deadline ? AbortSignal.any([signal, deadline]) : signal
  }

  /** fetch() for a route: https only, allowed hosts only (redirects included), and never longer than its timeout. */
  async function serverFetch(input: string | URL, init: ServerFetchInit = {}): Promise<Response> {
    const { timeoutMs, ...rest } = init
    const ms = Math.min(Math.max(1, timeoutMs ?? SITE_RUNTIME_LIMITS.fetchTimeoutMs), SITE_RUNTIME_LIMITS.maxFetchTimeoutMs)
    const timeout = withDeadline(AbortSignal.timeout(ms))
    let options: RequestInit = { ...rest, signal: rest.signal ? AbortSignal.any([rest.signal, timeout]) : timeout }
    const allowed = new Set(allowedHosts())
    const check = (target: URL) => {
      if (target.protocol !== "https:" || !allowed.has(target.hostname.toLowerCase()))
        throw new BlockedHostError(target.hostname || target.protocol)
    }

    let url = new URL(String(input))
    // The diagnostic names the host the route called, not where a redirect ended (a blocked redirect names the blocked target).
    const first = url.hostname
    const finished = record(first)
    for (let hop = 0; ; hop++) {
      try {
        check(url)
      } catch (error) {
        finished?.({ host: url.hostname || "unknown", error: "blocked" })
        throw error
      }
      let response: Response
      try {
        response = await rawFetch(url.href, { ...options, redirect: "manual" })
      } catch (error) {
        finished?.({ host: first, error: fetchErrorKind(error) })
        throw error
      }
      const location = response.headers.get("location")
      if (!REDIRECT_STATUSES.has(response.status) || !location) {
        finished?.({ host: first, status: response.status })
        return response
      }
      if (hop >= SITE_RUNTIME_LIMITS.maxRedirects) {
        finished?.({ host: first, error: "network" })
        await response.body?.cancel().catch(() => {})
        throw new TypeError("Too many redirects.")
      }

      const next = new URL(location, url)
      try {
        check(next)
      } catch (error) {
        finished?.({ host: next.hostname || "unknown", error: "blocked" })
        await response.body?.cancel().catch(() => {})
        throw error
      }
      const method = (options.method ?? "GET").toUpperCase()
      const toGet =
        response.status === 303 ? method !== "HEAD" : (response.status === 301 || response.status === 302) && method === "POST"
      // A caller's headers were meant for the host it called: across hosts none of them follow (the kit adds none).
      const headers = next.hostname === url.hostname ? new Headers(options.headers) : new Headers()
      options = { ...options, headers }
      if (toGet) {
        options = { ...options, method: "GET", body: undefined }
        headers.delete("content-type")
        headers.delete("content-length")
      }
      await response.body?.cancel().catch(() => {})
      url = next
    }
  }

  function isInternal(request: Request): boolean {
    const secret = config.internalSecret()
    const sent = request.headers.get(INTERNAL_HEADER)
    return Boolean(secret) && sent !== null && constantTimeEqual(sent, secret as string)
  }

  function appEndpoint(name: "site-report" | "site-limit"): { url: string; serverKey: string } | null {
    const appUrl = config.appUrl()
    const projectId = config.projectId()
    const serverKey = config.serverKey()
    if (!appUrl || !projectId || !serverKey) return null
    return { url: `${appUrl.replace(/\/+$/, "")}/api/apps/${encodeURIComponent(projectId)}/${name}`, serverKey }
  }

  function clientIp(request: Request): string | undefined {
    const headers = request.headers
    return (
      firstEntry(headers.get("x-vercel-forwarded-for")) ??
      firstEntry(headers.get("x-real-ip")) ??
      (config.trustForwardedFor ? firstEntry(headers.get("x-forwarded-for")) : undefined)
    )
  }

  // Asks AppxPrompt whether this visitor may send the form again. Only the IP hashed with the server key is sent.
  // Only a refusal (allowed: false, or a 429) refuses. A 429 whose body says `busy` is the whole site's allowance,
  // not this visitor's own limit. Anything else the limiter does (no answer, a timeout, a 5xx or another 4xx) lets
  // the form through: a rotated server key or a limiter bug must not block every lead.
  async function takeLimit(request: Request, limit: FormLimit): Promise<void> {
    const ip = clientIp(request)
    const endpoint = appEndpoint("site-limit")
    if (!ip || !endpoint) return
    const subject = await sha256hex(`${endpoint.serverKey}|${ip}`)
    const host = new URL(endpoint.url).hostname
    const finished = record(host)
    let response: Response
    try {
      response = await rawFetch(endpoint.url, {
        method: "POST",
        headers: { [SERVER_KEY_HEADER]: endpoint.serverKey, "content-type": "application/json" },
        body: JSON.stringify({ bucket: limit.bucket, subject, limit: limit.limit, windowSeconds: limit.windowSeconds }),
        redirect: "error",
        signal: withDeadline(AbortSignal.timeout(SITE_RUNTIME_LIMITS.limitTimeoutMs)),
      })
    } catch (error) {
      finished?.({ host, error: fetchErrorKind(error) })
      return
    }
    finished?.({ host, status: response.status })
    if (response.status === 429) {
      let busy = false
      try {
        const body = (await response.json()) as { busy?: unknown }
        busy = body?.busy === true
      } catch {
        busy = false
      }
      const retry = retryAfterOf(response.headers.get("retry-after"))
      throw busy ? new SiteBusy(retry) : new RateLimited(retry)
    }
    // Also a 400, 401 or 404: the limiter couldn't decide, which isn't a refusal.
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return
    }
    let decision: { allowed?: unknown; retryAfterSeconds?: unknown } | null
    try {
      decision = (await response.json()) as typeof decision
    } catch {
      return
    }
    if (decision?.allowed === false) {
      const retry = decision.retryAfterSeconds
      throw new RateLimited(typeof retry === "number" && retry > 0 ? retry : DEFAULT_RETRY_AFTER_SECONDS)
    }
  }

  /** The request's body as text, at most `maxBytes` (and never over 1 MB). */
  async function readText(request: Request, maxBytes: number = SITE_RUNTIME_LIMITS.maxBodyBytes): Promise<string> {
    const bytes = await readCapped(request.body, Math.min(maxBytes, SITE_RUNTIME_LIMITS.maxBodyBytes))
    if (!bytes) throw new BadRequest(messages.badInput)
    return new TextDecoder().decode(bytes)
  }

  // A cross-site form can't send JSON without a preflight, so insisting on it keeps other sites from posting here.
  async function readBody(request: Request): Promise<unknown> {
    const mediaType = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase()
    if (mediaType !== "application/json" && !mediaType.endsWith("+json")) throw new BadRequest(messages.badInput)
    const text = await readText(request)
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new BadRequest(messages.badInput)
    }
  }

  function checked<T>(value: unknown, schema: SafeParser<T>): T {
    const result = schema.safeParse(value)
    if (result.success) return result.data
    const issue = result.error.issues[0]
    const path = issue?.path?.length ? issue.path.map(String).join(".") : ""
    const message = typeof issue?.message === "string" && issue.message ? issue.message : messages.badInput
    throw new BadRequest((path ? `${path}: ${message}` : message).slice(0, MAX_SCHEMA_MESSAGE_LENGTH))
  }

  /** The request's JSON body, checked against `schema`. */
  async function readJson<T>(request: Request, schema: SafeParser<T>): Promise<T> {
    return checked(await readBody(request), schema)
  }

  /** A public form's JSON body: rate-limited per visitor, honeypot checked, then checked against `schema`. */
  async function readForm<T>(request: Request, schema: SafeParser<T>, limit: FormLimit): Promise<T> {
    await takeLimit(request, limit)
    let body = await readBody(request)
    if (body && typeof body === "object" && !Array.isArray(body) && Object.hasOwn(body, "website")) {
      const { website, ...rest } = body as Record<string, unknown>
      if (typeof website === "string" && website !== "") throw new HoneypotTripped()
      body = rest
    }
    return checked(body, schema)
  }

  /** The request's idempotency-key header, which a page sends once per booking or order. */
  function idempotencyKeyOf(request: Request): string {
    const key = request.headers.get("idempotency-key")
    if (key === null || !IDEMPOTENCY_KEY.test(key)) throw new BadRequest(messages.badInput)
    return key
  }

  /** Whether `signature` is the HMAC of `payload` with `secret`, as a webhook sends it. Never throws. */
  async function verifyHmacSignature(input: HmacInput): Promise<boolean> {
    try {
      const { payload, signature, secret, hash, encoding } = input
      if (!secret || typeof signature !== "string" || typeof payload !== "string") return false
      const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash }, false, ["sign"])
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)))
      const expected = encoding === "hex" ? hex(mac) : base64(mac)
      const given = encoding === "hex" ? signature.trim().toLowerCase() : signature.trim()
      return constantTimeEqual(expected, given)
    } catch {
      return false
    }
  }

  function diagnosticOf(state: CallState): CallDiagnostic {
    const at = now()
    const fetches = state.fetches.map((entry) => {
      const copy = { ...entry }
      const startedAt = state.pending.get(entry)
      if (startedAt !== undefined) {
        copy.ms = Math.max(0, at - startedAt)
        if (state.timedOut) copy.error = "timeout"
      }
      return copy
    })
    return { ms: Math.max(0, at - state.startedAt), fetches, ...(state.thrown ? { thrown: state.thrown } : {}) }
  }

  // The route's own answer, read whole (at most 1 MB) so nothing carrying a secret goes out.
  async function sentAnswer(result: unknown, state: CallState): Promise<Answer> {
    if (!(result instanceof Response)) throw new AnswerRefused("The route didn't answer with a Response.")
    const body = await readCapped(result.body, SITE_RUNTIME_LIMITS.maxBodyBytes)
    if (!body) throw new AnswerRefused("The route's answer was over 1 MB.")
    const headerText = [...result.headers].map(([name, value]) => `${name}: ${value}`).join("\n")
    if (state.scrubber.leaks(new TextDecoder().decode(body)) || state.scrubber.leaks(headerText)) {
      throw new AnswerRefused("The route tried to answer with a secret, so its answer was blocked.")
    }
    const headers = new Headers(result.headers)
    for (const name of ["content-length", "content-encoding", "transfer-encoding", DIAGNOSTIC_HEADER]) headers.delete(name)
    const response = new Response(body.byteLength ? (body as BodyInit) : null, {
      status: result.status,
      statusText: result.statusText,
      headers,
    })
    return { response, ...answeredError(body, result.status), report: true }
  }

  async function run(
    handler: (request: Request) => Promise<Response>,
    request: Request,
    state: CallState,
    controller: AbortController,
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => {
        state.timedOut = true
        controller.abort(new DOMException("The call took too long.", "TimeoutError"))
        resolve(TIMED_OUT)
      }, callLimitMs)
    })
    const pending = (async () => sentAnswer(await handler(request), state))()
    pending.catch(() => {})
    try {
      const result = await Promise.race([pending, timeout])
      if (result === TIMED_OUT) return answer(504, "unavailable", messages.tooLong)
      return result
    } catch (error) {
      // redirect(), notFound() and the like are Next's to answer: they leave here unchanged and aren't reported.
      config.rethrow(error)
      const intercepted = dryRunAnswer(error)
      if (intercepted) {
        state.thrown = DRY_RUN_DIAGNOSTIC
        return intercepted
      }
      const unsigned = signatureAnswer(error)
      if (unsigned) return unsigned
      const known =
        error instanceof AnswerRefused || carriesSecret(error, state.scrubber) ? null : (knownAnswer(error) ?? dataAnswer(error))
      if (known) return known
      if (isZodError(error)) return coded("bad_request", messages.badInput)
      state.thrown = state.scrubber.describeThrown(error)
      return answer(500, "unavailable", messages.failed)
    } finally {
      clearTimeout(timer)
    }
  }

  function report(request: Request, outcome: Answer, durationMs: number, diagnostic: CallDiagnostic) {
    const endpoint = appEndpoint("site-report")
    if (!endpoint) return
    // Any visitor can make a live call fail, so a live report never carries what the error said.
    const shared =
      config.source === "live" && diagnostic.thrown
        ? { ...diagnostic, thrown: { name: diagnostic.thrown.name, message: "" } }
        : diagnostic
    let path = "/"
    try {
      path = new URL(request.url).pathname
    } catch {
      // A relative or broken URL is reported at the root.
    }
    const body = JSON.stringify({
      path,
      method: request.method,
      status: outcome.response.status,
      errorCode: outcome.errorCode,
      service: outcome.service,
      durationMs,
      diagnostic: shared,
      source: config.source,
    })
    config.defer(async () => {
      try {
        const response = await rawFetch(endpoint.url, {
          method: "POST",
          headers: { [SERVER_KEY_HEADER]: endpoint.serverKey, "content-type": "application/json" },
          body,
          redirect: "error",
          signal: AbortSignal.timeout(SITE_RUNTIME_LIMITS.reportTimeoutMs),
        })
        await response.body?.cancel().catch(() => {})
      } catch {
        // A report that doesn't arrive is lost; the visitor's answer never waits for it.
      }
    })
  }

  /** Wraps a route handler: `export const POST = route(async (request) => ok(...))`. */
  function route(handler: (request: Request) => Promise<Response>): (request: Request, context: unknown) => Promise<Response> {
    return async (request) => {
      const internal = isInternal(request)
      const controller = new AbortController()
      const state: CallState = {
        startedAt: now(),
        fetches: [],
        pending: new Map(),
        // Only with the internal secret, which a live site doesn't have.
        dryRun: internal && request.headers.get(DRY_RUN_HEADER) === "1",
        timedOut: false,
        deadline: controller.signal,
        scrubber: createScrubber(config.secrets()),
      }

      let outcome: Answer
      const declared = Number(request.headers.get("content-length") ?? 0)
      if (!fromThisSite(request)) {
        outcome = coded("forbidden", messages.forbidden)
      } else if (declared > SITE_RUNTIME_LIMITS.maxBodyBytes) {
        outcome = answer(413, "bad_request", messages.badInput)
      } else {
        outcome = await calls.run(state, () => run(handler, request, state, controller))
      }

      const durationMs = Math.max(0, now() - state.startedAt)
      const diagnostic = diagnosticOf(state)
      const response = outcome.response
      response.headers.delete(DIAGNOSTIC_HEADER)
      if (internal) {
        const encoded = encodeDiagnostic(diagnostic)
        if (encoded) response.headers.set(DIAGNOSTIC_HEADER, encoded)
      }
      const reportedLive = response.status >= 500 && outcome.reportLive !== false
      if (outcome.report && !internal && (config.source === "preview" || reportedLive)) {
        report(request, outcome, durationMs, diagnostic)
      }
      return response
    }
  }

  return {
    route,
    ok,
    fail,
    jsonError,
    readJson,
    readForm,
    readText,
    serverFetch,
    verifyHmacSignature,
    idempotencyKeyOf,
    isDryRun,
  }
}

export type ServerKit = ReturnType<typeof createServerKit>
