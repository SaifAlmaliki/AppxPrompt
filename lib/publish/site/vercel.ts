// The Vercel REST client for the sites team: one Vercel project per published website. It only ever uses the
// sites token and team from SitesConfig, never the main VERCEL_* credentials.

import { createHash } from "node:crypto"

import type { SitesConfig } from "@/lib/publish/site/config"

const BASE_URL = "https://api.vercel.com"
const TIMEOUT_MS = 30_000
/** How much of Vercel's own error message an error keeps. */
const MESSAGE_MAX = 300
/** The most domains one list request returns. */
const DOMAINS_LIMIT = 100

/** A failed Vercel call. The message has the method, the path without its query, the status and Vercel's error only. */
export class VercelError extends Error {
  readonly status: number
  readonly code: string | null

  constructor(method: string, path: string, status: number, code: string | null, detail: string | null) {
    super(`Vercel ${method} ${path} failed (${status}${code ? ` ${code}` : ""})${detail ? `: ${detail}` : ""}`)
    this.name = "VercelError"
    this.status = status
    this.code = code
  }
}

/**
 * Vercel refused a deployment because the team doesn't have some of the files it names by sha (`missing_files`).
 * `missing` is those shas, as @vercel/client reads them from `error.missing`: upload them, then ask again.
 */
export class VercelMissingFilesError extends VercelError {
  readonly missing: string[]

  constructor(method: string, path: string, status: number, missing: string[]) {
    super(method, path, status, "missing_files", `${missing.length} files missing`)
    this.name = "VercelMissingFilesError"
    this.missing = missing
  }
}

/** A file's sha1 and size, as a deployment names it. Worked out here, with no request. */
export function fileRef(data: Buffer): { sha: string; size: number } {
  return { sha: createHash("sha1").update(data).digest("hex"), size: data.byteLength }
}

export type SiteEnvVar = { key: string; value: string; secret: boolean }

export type DeploymentState = "building" | "ready" | "error" | "canceled"

export type SiteDeploymentFile = { file: string; sha: string; size: number }

export interface VercelSites {
  ensureProject(name: string): Promise<{ id: string }>
  upsertEnv(projectId: string, vars: SiteEnvVar[]): Promise<void>
  uploadFile(data: Buffer): Promise<{ sha: string; size: number }>
  /** Throws VercelMissingFilesError when the team lacks some of `files`. */
  createDeployment(input: {
    projectId: string
    name: string
    files: SiteDeploymentFile[]
    meta: Record<string, string>
  }): Promise<{ id: string }>
  getDeployment(id: string): Promise<{ state: DeploymentState; errorMessage: string | null }>
  findDeploymentByMeta(projectId: string, key: string, value: string): Promise<string | null>
  buildLogTail(id: string, lines?: number): Promise<string>
  listDomains(projectId: string): Promise<string[]>
  addDomain(projectId: string, domain: string): Promise<void>
  removeDomain(projectId: string, domain: string): Promise<void>
  deleteProject(idOrName: string): Promise<void>
}

const STATES: Record<string, DeploymentState> = {
  QUEUED: "building",
  INITIALIZING: "building",
  BLOCKED: "building",
  BUILDING: "building",
  READY: "ready",
  ERROR: "error",
  CANCELED: "canceled",
}

type Reply = { status: number; ok: boolean; data: unknown }

type Request = {
  query?: Record<string, string>
  json?: unknown
  bytes?: Buffer
  headers?: Record<string, string>
  /** Values that must never reach an error message, even if Vercel echoes them back. */
  redact?: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const segment = (value: string) => encodeURIComponent(value)

function redacted(text: string, secrets: string[]): string {
  let out = text
  for (const secret of secrets) if (secret) out = out.split(secret).join("[redacted]")
  return out
}

function clip(text: string): string {
  return text.length > MESSAGE_MAX ? `${text.slice(0, MESSAGE_MAX)}…` : text
}

/** Vercel's `{ error: { code, message } }`, or whatever of it there is. */
function vercelError(method: string, path: string, reply: Reply, redact: string[] = [], fallback?: unknown): VercelError {
  const body = fallback ?? (isRecord(reply.data) ? reply.data.error : undefined)
  const code = isRecord(body) && typeof body.code === "string" ? clip(redacted(body.code, redact)) : null
  const message = isRecord(body) && typeof body.message === "string" ? clip(redacted(body.message, redact)) : null
  return new VercelError(method, path, reply.status, code, message)
}

function unexpected(method: string, path: string, status: number, what: string): VercelError {
  return new VercelError(method, path, status, "unexpected_response", what)
}

export function createVercelSites(config: SitesConfig, fetchImpl: typeof fetch = fetch): VercelSites {
  async function send(method: string, path: string, request: Request = {}): Promise<Reply> {
    const params = new URLSearchParams({ ...request.query, teamId: config.teamId })
    const headers: Record<string, string> = { authorization: `Bearer ${config.token}`, ...request.headers }
    let body: BodyInit | undefined
    if (request.json !== undefined) {
      headers["content-type"] = "application/json"
      body = JSON.stringify(request.json)
    } else if (request.bytes) {
      body = new Uint8Array(request.bytes)
    }
    const response = await fetchImpl(`${BASE_URL}${path}?${params}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    })
    const text = await response.text()
    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = null
      }
    }
    return { status: response.status, ok: response.ok, data }
  }

  /** Sends and throws a VercelError unless the answer is 2xx or one of `allow`. */
  async function call(method: string, path: string, request: Request = {}, allow: number[] = []): Promise<Reply> {
    const reply = await send(method, path, request)
    if (!reply.ok && !allow.includes(reply.status)) throw vercelError(method, path, reply, request.redact)
    return reply
  }

  function idOf(method: string, path: string, reply: Reply): string {
    const id = isRecord(reply.data) ? reply.data.id : undefined
    if (typeof id !== "string" || !id) throw unexpected(method, path, reply.status, "no id in the response")
    return id
  }

  async function getProject(name: string): Promise<{ id: string } | null> {
    const path = `/v9/projects/${segment(name)}`
    const reply = await call("GET", path, {}, [404])
    return reply.status === 404 ? null : { id: idOf("GET", path, reply) }
  }

  async function listDomains(projectId: string): Promise<string[]> {
    const path = `/v9/projects/${segment(projectId)}/domains`
    const reply = await call("GET", path, { query: { limit: String(DOMAINS_LIMIT) } })
    const domains = isRecord(reply.data) && Array.isArray(reply.data.domains) ? reply.data.domains : []
    return domains.flatMap((domain) => (isRecord(domain) && typeof domain.name === "string" ? [domain.name] : []))
  }

  return {
    async ensureProject(name) {
      const existing = await getProject(name)
      if (existing) return existing
      const path = "/v11/projects"
      const created = await call(
        "POST",
        path,
        { json: { name, framework: "nextjs", ssoProtection: { deploymentType: "all_except_custom_domains" } } },
        [409],
      )
      if (created.status !== 409) return { id: idOf("POST", path, created) }
      const raced = await getProject(name)
      if (!raced) throw vercelError("POST", path, created)
      return raced
    },

    async upsertEnv(projectId, vars) {
      if (vars.length === 0) return
      const path = `/v10/projects/${segment(projectId)}/env`
      const redact = vars.map((v) => v.value)
      const reply = await call("POST", path, {
        query: { upsert: "true" },
        json: vars.map((v) => ({
          key: v.key,
          value: v.value,
          type: v.secret ? "sensitive" : "encrypted",
          target: ["production"],
        })),
        redact,
      })
      // A 201 can still list variables it didn't save.
      const failed = isRecord(reply.data) && Array.isArray(reply.data.failed) ? reply.data.failed : []
      const first = failed.find(isRecord)
      if (first) throw vercelError("POST", path, reply, redact, isRecord(first.error) ? first.error : {})
    },

    async uploadFile(data) {
      const { sha, size } = fileRef(data)
      await call("POST", "/v2/files", {
        bytes: data,
        headers: { "content-type": "application/octet-stream", "x-vercel-digest": sha, "content-length": String(size) },
      })
      return { sha, size }
    },

    async createDeployment({ projectId, name, files, meta }) {
      const path = "/v13/deployments"
      const reply = await send("POST", path, {
        query: { skipAutoDetectionConfirmation: "1" },
        json: {
          name,
          project: projectId,
          target: "production",
          files,
          meta,
          projectSettings: { framework: "nextjs", nodeVersion: "24.x", installCommand: "npm ci" },
        },
      })
      if (!reply.ok) {
        const error = isRecord(reply.data) ? reply.data.error : undefined
        if (isRecord(error) && error.code === "missing_files") {
          const missing = Array.isArray(error.missing) ? error.missing.filter((sha): sha is string => typeof sha === "string") : []
          throw new VercelMissingFilesError("POST", path, reply.status, missing)
        }
        throw vercelError("POST", path, reply)
      }
      return { id: idOf("POST", path, reply) }
    },

    async getDeployment(id) {
      const path = `/v13/deployments/${segment(id)}`
      const reply = await call("GET", path)
      const data = isRecord(reply.data) ? reply.data : {}
      const state = typeof data.readyState === "string" ? STATES[data.readyState] : undefined
      if (!state) throw unexpected("GET", path, reply.status, "unknown readyState")
      return { state, errorMessage: typeof data.errorMessage === "string" ? data.errorMessage : null }
    },

    async findDeploymentByMeta(projectId, key, value) {
      const reply = await call("GET", "/v7/deployments", { query: { projectId, limit: "20" } })
      const deployments = isRecord(reply.data) && Array.isArray(reply.data.deployments) ? reply.data.deployments : []
      for (const deployment of deployments) {
        if (!isRecord(deployment) || !isRecord(deployment.meta)) continue
        if (deployment.meta[key] === value && typeof deployment.uid === "string") return deployment.uid
      }
      return null
    },

    async buildLogTail(id, lines = 60) {
      const path = `/v3/deployments/${segment(id)}/events`
      const reply = await call("GET", path, { query: { direction: "backward", limit: "300" } })
      const events = Array.isArray(reply.data) ? reply.data : []
      const texts: string[] = []
      for (const event of events) {
        if (!isRecord(event) || (event.type !== "stdout" && event.type !== "stderr")) continue
        const text = isRecord(event.payload) && typeof event.payload.text === "string" ? event.payload.text : event.text
        if (typeof text === "string") texts.push(text)
      }
      // `backward` answers newest first.
      const all = texts.reverse().join("\n").split("\n")
      return lines > 0 ? all.slice(-lines).join("\n") : ""
    },

    listDomains,

    async addDomain(projectId, domain) {
      const path = `/v10/projects/${segment(projectId)}/domains`
      const reply = await call("POST", path, { json: { name: domain } }, [400, 409])
      if (reply.ok) return
      const mine = await listDomains(projectId)
      if (mine.some((name) => name.toLowerCase() === domain.toLowerCase())) return
      throw vercelError("POST", path, reply)
    },

    async removeDomain(projectId, domain) {
      await call("DELETE", `/v9/projects/${segment(projectId)}/domains/${segment(domain)}`, {}, [404])
    },

    async deleteProject(idOrName) {
      await call("DELETE", `/v9/projects/${segment(idOrName)}`, {}, [404])
    },
  }
}
