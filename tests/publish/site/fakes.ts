// An in-memory SitePublishStore with the same guards as the database one, a recording Vercel, a Jobs queue and a clock.

import { createHash } from "node:crypto"

import type { ReleasedSiteName, SitePublish } from "@/db/schema"
import {
  attemptPatch,
  canBeginAttempt,
  checkIsDue,
  finishedFiles,
  nameIsHeld,
  outcomeValues,
  releasedNameHolder,
  stageIs,
  type SitePublishStore,
} from "@/lib/publish/site/store"
import type { DomainColumns, SiteDomainStore } from "@/lib/publish/site/domain-service"
import { apexOf, type VercelProjectDomain } from "@/lib/publish/site/domains"
import { VercelError, VercelMissingFilesError, type DeploymentState, type SiteDeploymentFile, type SiteEnvVar, type VercelSites } from "@/lib/publish/site/vercel"

type VercelMethod = keyof VercelSites

type FakeEnvVar = { id: string; key: string; value: string; secret: boolean; system: boolean }

type FakeDeployment = { projectId: string; name: string; files: SiteDeploymentFile[]; meta: Record<string, string>; state: DeploymentState; errorMessage: string | null }

/** A Vercel sites team in memory. Every call is recorded; `failNext` makes a method's next calls throw. */
export function fakeVercel() {
  const calls = {
    ensureProject: [] as string[],
    upsertEnv: [] as { projectId: string; vars: SiteEnvVar[] }[],
    listEnv: [] as string[],
    removeEnv: [] as { projectId: string; ids: string[] }[],
    /** The sha of each file sent. */
    uploadFile: [] as string[],
    /** The deployments made: a request refused for missing files is in `missingFiles` instead. */
    createDeployment: [] as { projectId: string; name: string; files: SiteDeploymentFile[]; meta: Record<string, string> }[],
    /** The shas each refused deployment request lacked. */
    missingFiles: [] as string[][],
    getDeployment: [] as string[],
    findDeploymentByMeta: [] as [string, string, string][],
    buildLogTail: [] as string[],
    listDomains: [] as string[],
    /** `[projectId, domain]`, and the redirect's target third when it has one. */
    addDomain: [] as ([string, string] | [string, string, string])[],
    getProjectDomain: [] as [string, string][],
    verifyProjectDomain: [] as [string, string][],
    getDomainConfig: [] as [string, string][],
    /** `[projectId, domain, the redirect's target or null]`. */
    updateDomainRedirect: [] as [string, string, string | null][],
    removeDomain: [] as [string, string][],
    deleteProject: [] as string[],
  }
  /** Project ids by name. */
  const projects = new Map<string, string>()
  /** Each project's domains, by project id. */
  const domains = new Map<string, string[]>()
  /** Where a domain redirects, by `${projectId} ${domain}`. */
  const redirects = new Map<string, string>()
  /** Domains Vercel has verified for their project. Everything else is unverified, and misconfigured. */
  const verified = new Set<string>()
  /** Verified domains whose DNS still doesn't point at Vercel. */
  const unpointed = new Set<string>()
  const deployments = new Map<string, FakeDeployment>()
  /** The team's files, by sha: what a deployment may name without sending it again. */
  const uploads = new Map<string, Buffer>()
  let keepUploads = true
  const failures = new Map<VercelMethod, unknown[]>()
  /** Each project's variables, by the project id or name they were sent to. */
  const envs = new Map<string, FakeEnvVar[]>()
  let logTail = ""
  let projectCount = 0
  let deploymentCount = 0
  let envCount = 0

  const maybeFail = (method: VercelMethod) => {
    const queued = failures.get(method)
    if (queued && queued.length > 0) throw queued.shift()
  }

  const projectDomain = (projectId: string, domain: string): VercelProjectDomain | null => {
    if (!(domains.get(projectId) ?? []).includes(domain)) return null
    const apexName = apexOf(domain)
    const isVerified = verified.has(domain)
    return {
      name: domain,
      apexName,
      verified: isVerified,
      redirect: redirects.get(`${projectId} ${domain}`) ?? null,
      verification: isVerified ? [] : [{ type: "TXT", domain: `_vercel.${apexName}`, value: `vc-domain-verify=${domain},fake`, reason: "pending_domain_verification" }],
    }
  }

  const vercel: VercelSites = {
    async ensureProject(name) {
      calls.ensureProject.push(name)
      maybeFail("ensureProject")
      let id = projects.get(name)
      if (!id) {
        id = `prj_${++projectCount}`
        projects.set(name, id)
        domains.set(id, [`${name}.vercel.app`])
      }
      return { id }
    },
    async upsertEnv(projectId, vars) {
      calls.upsertEnv.push({ projectId, vars })
      maybeFail("upsertEnv")
      const list = envs.get(projectId) ?? []
      for (const v of vars) {
        const existing = list.find((entry) => entry.key === v.key)
        if (existing) Object.assign(existing, { value: v.value, secret: v.secret })
        else list.push({ id: `env_${++envCount}`, key: v.key, value: v.value, secret: v.secret, system: false })
      }
      envs.set(projectId, list)
    },
    async listEnv(projectId) {
      calls.listEnv.push(projectId)
      maybeFail("listEnv")
      return (envs.get(projectId) ?? []).map(({ id, key, system }) => ({ id, key, system }))
    },
    async removeEnv(projectId, ids) {
      calls.removeEnv.push({ projectId, ids })
      maybeFail("removeEnv")
      envs.set(
        projectId,
        (envs.get(projectId) ?? []).filter((entry) => !ids.includes(entry.id)),
      )
    },
    async uploadFile(data) {
      const sha = createHash("sha1").update(data).digest("hex")
      calls.uploadFile.push(sha)
      maybeFail("uploadFile")
      if (keepUploads) uploads.set(sha, Buffer.from(data))
      return { sha, size: data.byteLength }
    },
    async createDeployment(input) {
      maybeFail("createDeployment")
      // As Vercel does: a request naming a sha the team has never been sent is refused with what it lacks.
      const missing = [...new Set(input.files.map((file) => file.sha).filter((sha) => !uploads.has(sha)))]
      if (missing.length > 0) {
        calls.missingFiles.push(missing)
        throw new VercelMissingFilesError("POST", "/v13/deployments", 400, missing)
      }
      calls.createDeployment.push(input)
      const id = `dpl_${++deploymentCount}`
      deployments.set(id, { ...input, state: "building", errorMessage: null })
      return { id }
    },
    async getDeployment(id) {
      calls.getDeployment.push(id)
      maybeFail("getDeployment")
      const deployment = deployments.get(id)
      if (!deployment) throw new Error(`no deployment ${id}`)
      return { state: deployment.state, errorMessage: deployment.errorMessage }
    },
    async findDeploymentByMeta(projectId, key, value) {
      calls.findDeploymentByMeta.push([projectId, key, value])
      maybeFail("findDeploymentByMeta")
      for (const [id, deployment] of deployments) if (deployment.projectId === projectId && deployment.meta[key] === value) return id
      return null
    },
    async buildLogTail(id) {
      calls.buildLogTail.push(id)
      maybeFail("buildLogTail")
      return logTail
    },
    async listDomains(projectId) {
      calls.listDomains.push(projectId)
      maybeFail("listDomains")
      return (domains.get(projectId) ?? []).map((name) => ({ name, redirect: redirects.get(`${projectId} ${name}`) ?? null }))
    },
    async addDomain(projectId, domain, redirect) {
      calls.addDomain.push(redirect ? [projectId, domain, redirect.to] : [projectId, domain])
      maybeFail("addDomain")
      const list = domains.get(projectId) ?? []
      if (!list.includes(domain)) domains.set(projectId, [...list, domain])
      if (redirect) redirects.set(`${projectId} ${domain}`, redirect.to)
      return projectDomain(projectId, domain)!
    },
    async getProjectDomain(projectId, domain) {
      calls.getProjectDomain.push([projectId, domain])
      maybeFail("getProjectDomain")
      return projectDomain(projectId, domain)
    },
    async verifyProjectDomain(projectId, domain) {
      calls.verifyProjectDomain.push([projectId, domain])
      maybeFail("verifyProjectDomain")
      const found = projectDomain(projectId, domain)
      if (!found) throw new VercelError("POST", "/v9/projects/:project/domains/:domain/verify", 400, "domain_does_not_exist", null)
      return found
    },
    async getDomainConfig(domain, projectId) {
      calls.getDomainConfig.push([domain, projectId])
      maybeFail("getDomainConfig")
      return { misconfigured: !verified.has(domain) || unpointed.has(domain), recommendedIPv4: [{ rank: 1, value: ["76.76.21.21"] }], recommendedCNAME: [{ rank: 1, value: "cname.vercel-dns.com." }] }
    },
    async updateDomainRedirect(projectId, domain, redirect) {
      calls.updateDomainRedirect.push([projectId, domain, redirect?.to ?? null])
      maybeFail("updateDomainRedirect")
      if (!(domains.get(projectId) ?? []).includes(domain)) throw new VercelError("PATCH", "/v9/projects/:project/domains/:domain", 404, "not_found", null)
      if (redirect) redirects.set(`${projectId} ${domain}`, redirect.to)
      else redirects.delete(`${projectId} ${domain}`)
      return projectDomain(projectId, domain)!
    },
    async removeDomain(projectId, domain) {
      calls.removeDomain.push([projectId, domain])
      maybeFail("removeDomain")
      // Cautious: Vercel doesn't document refusing it, but this fake refuses to remove a domain another one on the
      // project still redirects to, so every caller has to take the redirect off first.
      const list = domains.get(projectId) ?? []
      if (list.some((name) => name !== domain && redirects.get(`${projectId} ${name}`) === domain)) {
        throw new VercelError("DELETE", "/v9/projects/:project/domains/:domain", 400, "domain_is_redirect_target", null)
      }
      domains.set(projectId, list.filter((name) => name !== domain))
      redirects.delete(`${projectId} ${domain}`)
    },
    async deleteProject(idOrName) {
      calls.deleteProject.push(idOrName)
      maybeFail("deleteProject")
      for (const [name, id] of projects) if (name === idOrName || id === idOrName) projects.delete(name)
    },
  }

  return {
    vercel,
    calls,
    projects,
    domains,
    redirects,
    /** Vercel verifies `domain` for whichever project has it, and finds it pointed. */
    verify(domain: string) {
      verified.add(domain)
    },
    /** Vercel has verified `domain`, but its DNS doesn't point at Vercel. */
    misconfigure(domain: string) {
      verified.add(domain)
      unpointed.add(domain)
    },
    deployments,
    uploads,
    envs,
    /** A variable already on the project, as an earlier publish or Vercel itself (`system`) left it. */
    seedEnv(projectId: string, key: string, opts: { value?: string; system?: boolean } = {}) {
      const list = envs.get(projectId) ?? []
      list.push({ id: `env_${++envCount}`, key, value: opts.value ?? "", secret: true, system: opts.system ?? false })
      envs.set(projectId, list)
    },
    /** Moves a deployment to `state`. */
    state(id: string, state: DeploymentState, errorMessage: string | null = null) {
      const deployment = deployments.get(id)
      if (!deployment) throw new Error(`no deployment ${id}`)
      deployments.set(id, { ...deployment, state, errorMessage })
    },
    /** An existing deployment, as if a request died after creating it. */
    addDeployment(id: string, deployment: Omit<FakeDeployment, "state" | "errorMessage"> & { state?: DeploymentState }) {
      deployments.set(id, { state: "building", errorMessage: null, ...deployment })
    },
    setLogTail(text: string) {
      logTail = text
    },
    /** From now on, uploads are accepted but never kept, so a deployment keeps lacking them. */
    dropUploads() {
      keepUploads = false
    },
    failNext(method: VercelMethod, ...errors: unknown[]) {
      failures.set(method, [...(failures.get(method) ?? []), ...errors])
    },
    /** What a deployment's file at `path` was uploaded as. */
    deployedText(deploymentIndex: number, path: string): string | undefined {
      const file = calls.createDeployment[deploymentIndex]?.files.find((entry) => entry.file === path)
      return file ? uploads.get(file.sha)?.toString("utf8") : undefined
    },
    vercelCalls(): number {
      return Object.values(calls).reduce((sum, list) => sum + list.length, 0)
    },
  }
}

export function fakeClock(start: number) {
  let now = start
  return {
    now: () => now,
    advance(ms: number) {
      now += ms
    },
  }
}

export type QueuedJob = { projectId: string; attemptId: string; delayMs: number; look?: true }

/** CloudHike Jobs in memory: `drain` delivers each queued job in turn, moving the clock on by its delay first. */
export function fakeJobs(clock: { advance(ms: number): void }) {
  const queue: QueuedJob[] = []
  const delivered: QueuedJob[] = []
  /** Looks queued when a stage is claimed. Drain sets them aside: delivering one would run refresh, not the stage. */
  const looks: QueuedJob[] = []
  return {
    queue,
    delivered,
    looks,
    async enqueue(projectId: string, attemptId: string, delayMs = 0, look = false) {
      queue.push(look ? { projectId, attemptId, delayMs, look: true } : { projectId, attemptId, delayMs })
    },
    async drain(advance: (projectId: string, attemptId: string) => Promise<void>, max = 500) {
      for (let i = 0; queue.length > 0; i++) {
        if (i >= max) throw new Error("The Jobs queue never emptied")
        const job = queue.shift()!
        if (job.look) {
          looks.push(job)
          continue
        }
        delivered.push(job)
        clock.advance(job.delayMs)
        await advance(job.projectId, job.attemptId)
      }
    },
  }
}

export function blankSitePublish(projectId: string, now = new Date()): SitePublish {
  return {
    projectId,
    vercelProjectId: null,
    name: null,
    status: "idle",
    step: null,
    gateStep: null,
    attemptId: null,
    deploymentId: null,
    liveUrl: null,
    error: null,
    errorOutput: null,
    badge: true,
    customDomain: null,
    customDomainStatus: null,
    pendingDomain: null,
    pendingDomainStatus: null,
    startedAt: null,
    checkedAt: null,
    publishedAt: null,
    suspendedAt: null,
    suspendedBy: null,
    suspendedReason: null,
    liveFiles: null,
    uploadFiles: null,
    envStale: false,
    envFingerprint: null,
    filesFingerprint: null,
    redeployDay: null,
    redeployCount: 0,
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * A SiteDomainStore over `rows`, with the database one's guards: a write applies only while both domain columns are
 * what the caller read and the site isn't suspended; each column is unique among proven claims, case-insensitively,
 * as 0028's partial indexes make it; and `claimDomain` runs whole, as the database's locked transaction does.
 */
export function memorySiteDomainStore(rows: Map<string, SitePublish>): SiteDomainStore {
  const lower = (value: string | null) => value?.toLowerCase() ?? null
  const proven = (status: string | null) => status !== null && status !== "verifying-ownership"
  const provenHolder = (names: string[], exceptProjectId: string) => {
    const wanted = names.map((name) => name.toLowerCase())
    for (const row of rows.values()) {
      if (row.projectId === exceptProjectId) continue
      if (proven(row.customDomainStatus) && wanted.includes(lower(row.customDomain)!)) return row.projectId
      if (proven(row.pendingDomainStatus) && wanted.includes(lower(row.pendingDomain)!)) return row.projectId
    }
    return null
  }
  const guardOk = (projectId: string, expect: { customDomain: string | null; pendingDomain: string | null }) => {
    const row = rows.get(projectId)
    return row && row.status !== "suspended" && row.customDomain === expect.customDomain && row.pendingDomain === expect.pendingDomain ? row : null
  }
  const indexRefuses = (projectId: string, next: DomainColumns) => {
    for (const other of rows.values()) {
      if (other.projectId === projectId) continue
      const custom = next.customDomain && proven(next.customDomainStatus) && proven(other.customDomainStatus) && lower(other.customDomain) === lower(next.customDomain)
      const pending = next.pendingDomain && proven(next.pendingDomainStatus) && proven(other.pendingDomainStatus) && lower(other.pendingDomain) === lower(next.pendingDomain)
      if (custom || pending) return true
    }
    return false
  }
  return {
    async get(projectId) {
      const row = rows.get(projectId)
      return row ? { ...row } : null
    },
    async projectUsingDomain(domain, exceptProjectId) {
      return provenHolder([domain], exceptProjectId)
    },
    async updateDomains(projectId, expect, next) {
      const row = guardOk(projectId, expect)
      if (!row) return "stale"
      if (indexRefuses(projectId, next)) return "in-use"
      rows.set(projectId, { ...row, ...next, updatedAt: new Date() })
      return "done"
    },
    async claimDomain(projectId, expect, next, names) {
      const row = guardOk(projectId, expect)
      if (!row) return "stale"
      if (provenHolder(names, projectId) || indexRefuses(projectId, next)) return "in-use"
      const wanted = names.map((name) => name.toLowerCase())
      for (const other of rows.values()) {
        if (other.projectId === projectId) continue
        if (other.customDomain && !proven(other.customDomainStatus) && wanted.includes(lower(other.customDomain)!)) {
          rows.set(other.projectId, { ...other, customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null })
        } else if (other.pendingDomain && !proven(other.pendingDomainStatus) && wanted.includes(lower(other.pendingDomain)!)) {
          rows.set(other.projectId, { ...other, pendingDomain: null, pendingDomainStatus: null })
        }
      }
      rows.set(projectId, { ...row, ...next, updatedAt: new Date() })
      return "done"
    },
  }
}

export function memorySitePublishStore(): SitePublishStore & {
  rows: Map<string, SitePublish>
  released: Map<string, ReleasedSiteName>
  /** Publish counts by `${userId}:${day}`. */
  usage: Map<string, number>
} {
  const rows = new Map<string, SitePublish>()
  const released = new Map<string, ReleasedSiteName>()
  const usage = new Map<string, number>()
  const busy = (row: SitePublish | undefined) => row?.status === "deploying" || row?.status === "suspended"
  const copy = (row: SitePublish) => ({ ...row })
  const upsert = (projectId: string, values: Partial<SitePublish>) => {
    const row = { ...(rows.get(projectId) ?? blankSitePublish(projectId)), ...values, updatedAt: new Date() }
    rows.set(projectId, row)
    return copy(row)
  }
  const attempt = (projectId: string, attemptId: string) => {
    const row = rows.get(projectId)
    return row && row.attemptId === attemptId && row.status === "deploying" ? row : null
  }
  const claim = (projectId: string, name: string, userId: number, at: Date) => {
    const hold = released.get(name)
    if (nameIsHeld(hold, userId, at)) return false
    if (busy(rows.get(projectId))) return false
    for (const row of rows.values()) if (row.projectId !== projectId && row.name === name) return false
    upsert(projectId, { name })
    if (hold) released.delete(name)
    return true
  }

  return {
    rows,
    released,
    usage,
    async get(projectId) {
      const row = rows.get(projectId)
      return row ? copy(row) : null
    },
    async beginAttempt(projectId, { attemptId, startedAt, stage }) {
      if (!canBeginAttempt(rows.get(projectId), startedAt)) return null
      return upsert(projectId, {
        status: "deploying",
        step: stage?.step ?? "checking",
        gateStep: stage?.gateStep ?? null,
        attemptId,
        startedAt,
        deploymentId: null,
        uploadFiles: null,
        error: null,
        errorOutput: null,
      })
    },
    async updateAttempt(projectId, attemptId, patch, expect) {
      const row = attempt(projectId, attemptId)
      if (!row || !stageIs(row, expect)) return null
      return upsert(projectId, attemptPatch(patch))
    },
    async recordUploadFiles(projectId, attemptId, files, expect) {
      const row = attempt(projectId, attemptId)
      if (!row || !stageIs(row, expect)) return null
      return upsert(projectId, { uploadFiles: files.map((file) => ({ ...file })) })
    },
    async finishAttempt(projectId, attemptId, outcome, expect) {
      const row = attempt(projectId, attemptId)
      if (!row || !stageIs(row, expect)) return null
      return upsert(projectId, { ...outcomeValues(outcome), ...finishedFiles(outcome, row.uploadFiles) })
    },
    async recordEnvFingerprint(projectId, attemptId, fingerprint, expect) {
      const row = attempt(projectId, attemptId)
      if (!row || !stageIs(row, expect)) return null
      return upsert(projectId, { envFingerprint: fingerprint })
    },
    async recordFilesFingerprint(projectId, attemptId, fingerprint, expect) {
      const row = attempt(projectId, attemptId)
      if (!row || !stageIs(row, expect)) return null
      return upsert(projectId, { filesFingerprint: fingerprint })
    },
    async clearEnvStale(projectId, attemptId, expect) {
      const row = attempt(projectId, attemptId)
      if (!row || !stageIs(row, expect)) return null
      return upsert(projectId, { envStale: false })
    },
    async markEnvStale(projectId, { whileDeploying }) {
      const row = rows.get(projectId)
      if (!row || (whileDeploying && row.status !== "deploying")) return false
      upsert(projectId, { envStale: true })
      return true
    },
    async countRedeploy(projectId, day, limit) {
      const row = rows.get(projectId)
      if (!row) return false
      const sameDay = row.redeployDay === day
      if (sameDay && row.redeployCount >= limit) return false
      upsert(projectId, { redeployDay: day, redeployCount: sameDay ? row.redeployCount + 1 : 1 })
      return true
    },
    async uncountRedeploy(projectId, day) {
      const row = rows.get(projectId)
      if (row?.redeployDay === day) rows.set(projectId, { ...row, redeployCount: Math.max(0, row.redeployCount - 1) })
    },
    async markChecked(projectId, at) {
      const row = rows.get(projectId)
      if (!row || !checkIsDue(row.checkedAt, at)) return false
      rows.set(projectId, { ...row, checkedAt: at })
      return true
    },
    async stopAttempt(projectId) {
      const row = rows.get(projectId)
      if (row?.status !== "deploying") return
      upsert(projectId, {
        status: row.liveUrl ? "ready" : "idle",
        attemptId: null,
        step: null,
        gateStep: null,
        deploymentId: null,
        envFingerprint: null,
        filesFingerprint: null,
      })
    },
    async claimName(projectId, name, userId, at) {
      const current = rows.get(projectId)?.name ?? null
      if (current !== null && current !== name) return false
      return claim(projectId, name, userId, at)
    },
    async renameSite(projectId, newName, userId, at) {
      const oldName = rows.get(projectId)?.name ?? null
      if (!claim(projectId, newName, userId, at)) return false
      if (oldName !== null && oldName !== newName) released.set(oldName, { name: oldName, userId, releasedAt: at })
      return true
    },
    async releaseName(name, userId, at) {
      released.set(name, { name, userId, releasedAt: at })
    },
    async releaseAndForget(projectId, userId, at) {
      const row = rows.get(projectId)
      if (!row) return
      if (row.name !== null) released.set(row.name, { name: row.name, userId: releasedNameHolder(row.status, userId), releasedAt: at })
      rows.delete(projectId)
    },
    async setBadge(projectId, show) {
      return upsert(projectId, { badge: show })
    },
    async suspend(projectId, { by, reason, at }) {
      return upsert(projectId, {
        status: "suspended",
        attemptId: null,
        step: null,
        gateStep: null,
        suspendedAt: at,
        suspendedBy: by,
        suspendedReason: reason,
        envFingerprint: null,
        filesFingerprint: null,
      })
    },
    async unsuspend(projectId) {
      const row = rows.get(projectId)
      if (row?.status !== "suspended") return null
      return upsert(projectId, {
        status: row.liveUrl ? "ready" : "idle",
        error: null,
        errorOutput: null,
        suspendedAt: null,
        suspendedBy: null,
        suspendedReason: null,
      })
    },
    async setVercelProject(projectId, vercelProjectId) {
      const row = rows.get(projectId)
      if (row) rows.set(projectId, { ...row, vercelProjectId })
    },
    async countPublish(userId, day) {
      const key = `${userId}:${day}`
      const count = (usage.get(key) ?? 0) + 1
      usage.set(key, count)
      return count
    },
    async uncountPublish(userId, day) {
      const key = `${userId}:${day}`
      const count = usage.get(key)
      if (count !== undefined) usage.set(key, Math.max(0, count - 1))
    },
  }
}
