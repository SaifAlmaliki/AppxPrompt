// The Vercel REST client for the sites team: one Vercel project per published website. It only ever uses the
// token and team from SitesConfig. That team may be AppxPrompt's own, so before any request it refuses
// AppxPrompt's own projects (`protectedProjects`), any project name that isn't a site's, AppxPrompt's own
// address on the domain calls, and any reserved domain (`reservedDomainProblem`) on every domain call but a remove.

import { createHash } from "node:crypto"

import type { SitesConfig } from "@/lib/publish/site/config"
import {
  apexOf,
  reservedDomainProblem,
  reservedDomainRoots,
  type DomainEntry,
  type VercelDomainConfig,
  type VercelProjectDomain,
} from "@/lib/publish/site/domains"
import { RESERVED_SITE_NAMES } from "@/lib/publish/site/names"

const BASE_URL = "https://api.vercel.com"
const TIMEOUT_MS = 30_000
/** How much of Vercel's own error message an error keeps. */
const MESSAGE_MAX = 300
/** The most domains one list request returns. */
const DOMAINS_LIMIT = 100
/** The most pages of a project's variables one listing follows. */
const ENV_PAGES_MAX = 10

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
 * A domain another Vercel project has, or one this team may not use: an add answered 409 with the domain not on this
 * project, or 403, or a verify answered `existing_project_domain` or `invalid_project`. The message names the route
 * only, never the domain or the project.
 */
export class DomainInUseError extends VercelError {
  constructor(method: string, route: string, status: number, code: string | null) {
    super(method, route, status, code, "the domain is in use elsewhere")
    this.name = "DomainInUseError"
  }
}

/** What a domain redirects to, as a project domain's `redirect` and `redirectStatusCode`. */
export type DomainRedirect = { to: string; statusCode: 308 }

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

const SITE_PROJECT_NAME = /^site-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PROJECT_ID = /^prj_[A-Za-z0-9]+$/

/** What `siteProjectName` makes from a project's id (a Postgres uuid, lowercase): `site-<uuid>`. */
export function isSiteProjectName(name: string): boolean {
  return SITE_PROJECT_NAME.test(name)
}

/** A file's sha1 and size, as a deployment names it. Worked out here, with no request. */
export function fileRef(data: Buffer): { sha: string; size: number } {
  return { sha: createHash("sha1").update(data).digest("hex"), size: data.byteLength }
}

export type SiteEnvVar = { key: string; value: string; secret: boolean }

export type DeploymentState = "building" | "ready" | "error" | "canceled"

export type SiteDeploymentFile = { file: string; sha: string; size: number }

/** A variable on a project, without its value. `system` is one Vercel itself manages. */
export type SiteEnvEntry = { id: string; key: string; system: boolean }

export interface VercelSites {
  ensureProject(name: string): Promise<{ id: string }>
  upsertEnv(projectId: string, vars: SiteEnvVar[]): Promise<void>
  /** Every variable on a site's project, taken only by its `site-<uuid>` name. */
  listEnv(siteProject: string): Promise<SiteEnvEntry[]>
  /** Deletes the variables `ids` from a site's project, taken only by its `site-<uuid>` name. One already gone is removed. */
  removeEnv(siteProject: string, ids: string[]): Promise<void>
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
  /** The project's domains, each with the domain it redirects to. */
  listDomains(projectId: string): Promise<DomainEntry[]>
  /**
   * Adds `domain` to the project, redirecting to `redirect.to` when given. One already on the project counts as
   * added. Throws DomainInUseError when another project has it, or the team may not use it.
   */
  addDomain(projectId: string, domain: string, redirect?: DomainRedirect): Promise<VercelProjectDomain>
  /** The domain as the project has it, or null when it isn't on the project. */
  getProjectDomain(projectId: string, domain: string): Promise<VercelProjectDomain | null>
  /**
   * Asks Vercel to check the domain's verification challenge, and answers the domain as it is after: still unverified
   * when the challenge isn't met yet. Throws DomainInUseError when another project has it.
   */
  verifyProjectDomain(projectId: string, domain: string): Promise<VercelProjectDomain>
  /** How the domain's DNS points, as the project would be given it. */
  getDomainConfig(domain: string, projectId: string): Promise<VercelDomainConfig>
  /** Makes a domain already on the project redirect to `redirect.to`, or, with null, not redirect at all. */
  updateDomainRedirect(projectId: string, domain: string, redirect: DomainRedirect | null): Promise<VercelProjectDomain>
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

/** A verify's 400 codes that mean the domain is another project's, not that its challenge isn't met yet. */
const VERIFY_IN_USE = new Set(["existing_project_domain", "invalid_project"])

/** What a domain call sent, to keep out of its errors: longest first, so no part of one is left. */
const sentValues = (...values: (string | undefined)[]) =>
  [...new Set(values.filter((value): value is string => !!value))].sort((a, b) => b.length - a.length)

/** A project domain from Vercel's answer. What it leaves out comes from the name asked for, or is unverified. */
function projectDomainOf(data: unknown, asked: string): VercelProjectDomain {
  const body = isRecord(data) ? data : {}
  const name = typeof body.name === "string" && body.name ? body.name : asked
  const apexName = typeof body.apexName === "string" && body.apexName ? body.apexName : apexOf(name)
  const verification = (Array.isArray(body.verification) ? body.verification : []).flatMap((entry) =>
    isRecord(entry) && typeof entry.type === "string" && typeof entry.domain === "string" && typeof entry.value === "string"
      ? [{ type: entry.type, domain: entry.domain, value: entry.value, reason: typeof entry.reason === "string" ? entry.reason : "" }]
      : [],
  )
  const redirect = typeof body.redirect === "string" && body.redirect ? body.redirect : null
  return { name, apexName, verified: body.verified === true, redirect, verification }
}

/** A domain's configuration from Vercel's answer. Misconfigured unless it says otherwise. */
function domainConfigOf(data: unknown): VercelDomainConfig {
  const body = isRecord(data) ? data : {}
  const ranked = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord).filter((entry) => typeof entry.rank === "number") : [])
  return {
    misconfigured: body.misconfigured !== false,
    recommendedIPv4: ranked(body.recommendedIPv4).flatMap((entry) =>
      Array.isArray(entry.value) ? [{ rank: entry.rank as number, value: entry.value.filter((ip): ip is string => typeof ip === "string") }] : [],
    ),
    recommendedCNAME: ranked(body.recommendedCNAME).flatMap((entry) => (typeof entry.value === "string" ? [{ rank: entry.rank as number, value: entry.value }] : [])),
  }
}

/** `env` supplies the reserved domains (`reservedDomainRoots`), read on each add. */
export function createVercelSites(
  config: SitesConfig,
  fetchImpl: typeof fetch = fetch,
  env: Record<string, string | undefined> = process.env,
): VercelSites {
  const ownAddresses = new Set([config.domain, `www.${config.domain}`, `*.${config.domain}`])

  // Each refusal names the call by its route, never the project or domain it was given.
  function guardProject(method: string, route: string, target: string) {
    if (config.protectedProjects.has(target.trim().toLowerCase())) {
      throw new VercelError(method, route, 0, "protected_project", "refused before sending: it's one of AppxPrompt's own projects")
    }
  }

  /** A project this client may create or delete by name: only a site's. */
  function guardSiteName(method: string, route: string, name: string) {
    guardProject(method, route, name)
    if (!isSiteProjectName(name)) throw new VercelError(method, route, 0, "protected_project", "refused before sending: not a site project's name")
  }

  /** A site's own address: one label, not a reserved site name, under the sites domain. */
  function isSiteHost(name: string) {
    if (!name.endsWith(`.${config.domain}`)) return false
    const label = name.slice(0, -(config.domain.length + 1))
    return /^[a-z0-9-]{1,63}$/.test(label) && !RESERVED_SITE_NAMES.has(label)
  }

  /**
   * Refuses AppxPrompt's own address. When `strict`, on every domain call but a remove, also refuses every reserved
   * domain (`reservedDomainProblem`), except a site's own address that isn't itself one of the reserved names.
   * Removing is left to the first check, so a domain that became reserved later can still be taken off.
   */
  function guardDomain(method: string, route: string, domain: string, strict = false) {
    const name = domain.trim().toLowerCase().replace(/\.$/, "")
    if (ownAddresses.has(name)) {
      throw new VercelError(method, route, 0, "protected_domain", "refused before sending: it's AppxPrompt's own address")
    }
    if (!strict || !reservedDomainProblem(name, config.domain, env)) return
    if (isSiteHost(name) && !reservedDomainRoots(config.domain, env).includes(name)) return
    throw new VercelError(method, route, 0, "protected_domain", "refused before sending: it's a reserved domain")
  }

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

  /**
   * Sends and throws a VercelError unless the answer is 2xx or one of `allow`. The error names `route`, which is the
   * path unless the path holds a value that mustn't reach an error.
   */
  async function call(method: string, path: string, request: Request = {}, allow: number[] = [], route = path): Promise<Reply> {
    const reply = await send(method, path, request)
    if (!reply.ok && !allow.includes(reply.status)) throw vercelError(method, route, reply, request.redact)
    return reply
  }

  function idOf(method: string, path: string, reply: Reply): string {
    const id = isRecord(reply.data) ? reply.data.id : undefined
    if (typeof id !== "string" || !id) throw unexpected(method, path, reply.status, "no id in the response")
    return id
  }

  /** A project id Vercel answered, which must not be one of AppxPrompt's own either. */
  function siteIdOf(method: string, path: string, reply: Reply): { id: string } {
    const id = idOf(method, path, reply)
    guardProject(method, "/v9/projects/:project", id)
    return { id }
  }

  async function getProject(name: string): Promise<{ id: string } | null> {
    const path = `/v9/projects/${segment(name)}`
    const reply = await call("GET", path, {}, [404])
    return reply.status === 404 ? null : siteIdOf("GET", path, reply)
  }

  async function listDomains(projectId: string): Promise<DomainEntry[]> {
    guardProject("GET", "/v9/projects/:project/domains", projectId)
    const path = `/v9/projects/${segment(projectId)}/domains`
    const reply = await call("GET", path, { query: { limit: String(DOMAINS_LIMIT) } })
    const domains = isRecord(reply.data) && Array.isArray(reply.data.domains) ? reply.data.domains : []
    return domains.flatMap((domain) =>
      isRecord(domain) && typeof domain.name === "string"
        ? [{ name: domain.name, redirect: typeof domain.redirect === "string" && domain.redirect ? domain.redirect : null }]
        : [],
    )
  }

  async function getProjectDomain(projectId: string, domain: string): Promise<VercelProjectDomain | null> {
    const route = "/v9/projects/:project/domains/:domain"
    guardProject("GET", route, projectId)
    guardDomain("GET", route, domain, true)
    const path = `/v9/projects/${segment(projectId)}/domains/${segment(domain)}`
    const reply = await call("GET", path, { redact: sentValues(domain, projectId) }, [404], route)
    return reply.status === 404 ? null : projectDomainOf(reply.data, domain)
  }

  return {
    async ensureProject(name) {
      guardSiteName("GET", "/v9/projects/:project", name)
      const existing = await getProject(name)
      if (existing) return existing
      const path = "/v11/projects"
      const created = await call(
        "POST",
        path,
        { json: { name, framework: "nextjs", ssoProtection: { deploymentType: "all_except_custom_domains" } } },
        [409],
      )
      if (created.status !== 409) return siteIdOf("POST", path, created)
      const raced = await getProject(name)
      if (!raced) throw vercelError("POST", path, created)
      return raced
    },

    async upsertEnv(projectId, vars) {
      guardProject("POST", "/v10/projects/:project/env", projectId)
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

    async listEnv(siteProject) {
      guardSiteName("GET", "/v10/projects/:project/env", siteProject)
      const path = `/v10/projects/${segment(siteProject)}/env`
      const found = new Map<string, SiteEnvEntry>()
      let until: string | null = null
      // Vercel answers a plain array, or { envs } with a pagination object whose `next` is passed back as `until`.
      for (let page = 0; page < ENV_PAGES_MAX; page++) {
        const reply = await call("GET", path, until === null ? {} : { query: { until } })
        const data = reply.data
        const envs = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.envs) ? data.envs : []
        const before = found.size
        for (const env of envs) {
          if (!isRecord(env) || typeof env.id !== "string" || !env.id || typeof env.key !== "string") continue
          found.set(env.id, { id: env.id, key: env.key, system: env.system === true || env.type === "system" })
        }
        const pagination = isRecord(data) && isRecord(data.pagination) ? data.pagination : null
        const next = pagination && typeof pagination.next === "number" ? String(pagination.next) : null
        if (next === null || found.size === before) break
        until = next
      }
      return [...found.values()]
    },

    async removeEnv(siteProject, ids) {
      guardSiteName("DELETE", "/v9/projects/:project/env/:id", siteProject)
      for (const id of ids) await call("DELETE", `/v9/projects/${segment(siteProject)}/env/${segment(id)}`, {}, [404])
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
      guardProject("POST", path, projectId)
      guardProject("POST", path, name)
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
      guardProject("GET", "/v7/deployments", projectId)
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

    async addDomain(projectId, domain, redirect) {
      const route = "/v10/projects/:project/domains"
      guardProject("POST", route, projectId)
      guardDomain("POST", route, domain, true)
      if (redirect) guardDomain("POST", route, redirect.to, true)
      const path = `/v10/projects/${segment(projectId)}/domains`
      const json = redirect ? { name: domain, redirect: redirect.to, redirectStatusCode: redirect.statusCode } : { name: domain }
      const redact = sentValues(domain, redirect?.to, projectId)
      const reply = await call("POST", path, { json, redact }, [400, 403, 409], route)
      if (reply.ok) return projectDomainOf(reply.data, domain)
      const refused = vercelError("POST", route, reply, redact)
      if (reply.status === 403) throw new DomainInUseError("POST", route, reply.status, refused.code)
      // A 409 or 400 may be Vercel saying the project has the domain already: it's added then.
      const mine = await getProjectDomain(projectId, domain)
      if (mine) return mine
      if (reply.status === 409) throw new DomainInUseError("POST", route, reply.status, refused.code)
      throw refused
    },

    getProjectDomain,

    async verifyProjectDomain(projectId, domain) {
      const route = "/v9/projects/:project/domains/:domain/verify"
      guardProject("POST", route, projectId)
      guardDomain("POST", route, domain, true)
      const path = `/v9/projects/${segment(projectId)}/domains/${segment(domain)}/verify`
      const redact = sentValues(domain, projectId)
      const reply = await call("POST", path, { redact }, [400], route)
      if (reply.ok) {
        const answered = projectDomainOf(reply.data, domain)
        // A verify's answer has no challenge list, which an unverified domain still needs.
        return answered.verified ? answered : ((await getProjectDomain(projectId, domain)) ?? answered)
      }
      const refused = vercelError("POST", route, reply, redact)
      if (refused.code && VERIFY_IN_USE.has(refused.code)) throw new DomainInUseError("POST", route, reply.status, refused.code)
      // Any other 400 is a challenge that isn't met yet: the domain stays pending.
      const current = await getProjectDomain(projectId, domain)
      if (!current) throw refused
      return current
    },

    async getDomainConfig(domain, projectId) {
      const route = "/v6/domains/:domain/config"
      guardProject("GET", route, projectId)
      guardDomain("GET", route, domain, true)
      const path = `/v6/domains/${segment(domain)}/config`
      const reply = await call("GET", path, { query: { projectIdOrName: projectId }, redact: sentValues(domain, projectId) }, [], route)
      return domainConfigOf(reply.data)
    },

    async updateDomainRedirect(projectId, domain, redirect) {
      const route = "/v9/projects/:project/domains/:domain"
      guardProject("PATCH", route, projectId)
      guardDomain("PATCH", route, domain, true)
      if (redirect) guardDomain("PATCH", route, redirect.to, true)
      const path = `/v9/projects/${segment(projectId)}/domains/${segment(domain)}`
      const json = redirect ? { redirect: redirect.to, redirectStatusCode: redirect.statusCode } : { redirect: null, redirectStatusCode: null }
      const reply = await call("PATCH", path, { json, redact: sentValues(domain, redirect?.to, projectId) }, [], route)
      return projectDomainOf(reply.data, domain)
    },

    async removeDomain(projectId, domain) {
      const route = "/v9/projects/:project/domains/:domain"
      guardProject("DELETE", route, projectId)
      guardDomain("DELETE", route, domain)
      const path = `/v9/projects/${segment(projectId)}/domains/${segment(domain)}`
      await call("DELETE", path, { redact: sentValues(domain, projectId) }, [404], route)
    },

    async deleteProject(idOrName) {
      const route = "/v9/projects/:project"
      guardProject("DELETE", route, idOrName)
      if (!isSiteProjectName(idOrName) && !PROJECT_ID.test(idOrName)) {
        throw new VercelError("DELETE", route, 0, "protected_project", "refused before sending: neither a site project's name nor a project id")
      }
      await call("DELETE", `/v9/projects/${segment(idOrName)}`, {}, [404])
    },
  }
}
