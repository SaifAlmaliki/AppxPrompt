// A published website's custom domain: connect, check and remove. Server only.
//
// AppxPrompt's own ownership check comes first (P8-R2): a domain isn't sent to Vercel at all, by any add or re-add,
// until its `_appxprompt` TXT record matches (`ownership.ts`). Then Vercel's verification and its DNS config give
// pending, misconfigured and connected. A domain replacing a connected one waits in `pending_domain` while the old
// pair keeps serving, and the two swap in one guarded write once the new one is connected (D4); apex and www of the
// same pair swap straight away.

import { createHash } from "node:crypto"

import type { SitePublish } from "@/db"
import { sitesConfig } from "@/lib/publish/site/config"
import {
  customDomainNames,
  customDomainPair,
  customDomainRemovalOrder,
  dnsRecordsFor,
  normalizeCustomDomain,
  reservedDomainProblem,
  type VercelProjectDomain,
} from "@/lib/publish/site/domains"
import { checkDomainOwnership, dnsResolveTxt, ownershipRecord, type OwnershipAnswer, type ResolveTxt } from "@/lib/publish/site/ownership"
import { dbSiteDomainStore } from "@/lib/publish/site/store"
import { createVercelSites, DomainInUseError, type VercelSites } from "@/lib/publish/site/vercel"
import { PLANS, type PlanId } from "@/lib/plans"
import { CUSTOM_DOMAIN_STATUSES, type CustomDomainStatus, type DnsRecord, type SiteDomainState } from "@/lib/site-domain-protocol"

export { dbSiteDomainStore }

type Env = Record<string, string | undefined>

/** The connects and removes a site gets in a UTC day (P8-R9). */
export const DOMAIN_CHANGES_PER_DAY = 10
const LIMIT_BUCKET = "domain"
const DAY_SECONDS = 86_400
/** Tries of a connect or remove whose row changed between reading and writing it. */
const WRITE_TRIES = 3

export type SiteDomainRow = Pick<SitePublish, "vercelProjectId" | "status" | "liveUrl" | "customDomain" | "customDomainStatus" | "pendingDomain">

/** The custom domain columns: the connected (or first) domain, its status, and a replacement waiting to be connected. */
export type DomainColumns = Pick<SitePublish, "customDomain" | "customDomainStatus" | "pendingDomain">

export interface SiteDomainStore {
  get(projectId: string): Promise<SiteDomainRow | null>
  /** Another project whose custom or pending domain is `domain`, case-insensitively, or null. */
  projectUsingDomain(domain: string, exceptProjectId: string): Promise<string | null>
  /**
   * Writes the three columns only while the custom and pending domains are still `expect`'s and the site isn't
   * suspended ("stale" otherwise), so a swap or a claim is never made on a row that moved under it. "in-use" when
   * 0028's unique indexes refuse it.
   */
  updateDomains(
    projectId: string,
    expect: Pick<DomainColumns, "customDomain" | "pendingDomain">,
    next: DomainColumns,
  ): Promise<"done" | "stale" | "in-use">
}

export type SiteDomainDeps = {
  vercel: VercelSites
  store: SiteDomainStore
  sitesDomain: string
  /** `node:dns/promises` `resolveTxt`, for AppxPrompt's ownership record. */
  resolveTxt: ResolveTxt
  /** Counts one connect or remove of the site's domain today, against DOMAIN_CHANGES_PER_DAY. */
  takeLimit(projectId: string): Promise<{ allowed: boolean; retryAfterSeconds: number }>
  /** `refreshSitePublish`: looks after a running publish, which may have finished. */
  refreshPublish(projectId: string): Promise<unknown>
  now(): Date
  /** Where the reserved domains are read from (`reservedDomainRoots`); process.env when unset. */
  env?: Env
}

export type DomainError =
  | "domainLocked"
  | "domainPublishFirst"
  | "domainSuspended"
  | "domainInvalid"
  | "domainReserved"
  | "domainInUse"
  | "sitePublishRunning"
  | "domainTooManyChanges"

export type DomainRefusal = { error: DomainError; retryAfterSeconds?: number }

type Shown = Exclude<SiteDomainState, { state: "none" }>

const NONE: SiteDomainState = { state: "none" }

function storedStatus(value: string | null): CustomDomainStatus {
  return CUSTOM_DOMAIN_STATUSES.includes(value as CustomDomainStatus) ? (value as CustomDomainStatus) : "verifying-ownership"
}

const expectOf = (row: DomainColumns) => ({ customDomain: row.customDomain, pendingDomain: row.pendingDomain })

/** Logged by the error's name only: never a domain, a token or a record's value. */
function logFailure(projectId: string, what: string, error: unknown) {
  console.error(`Custom domain of project ${projectId}: ${what} failed (${error instanceof Error ? error.name : "unknown error"}).`)
}

/**
 * The window `takeSiteLimit` is asked with so its count is a UTC day's: it reaches back to the last midnight, so a
 * count from before then has expired. Rounded up, so none of today's counts falls outside it. The retry waits until
 * the next midnight.
 */
export function domainLimitWindow(now: Date): { windowSeconds: number; retryAfterSeconds: number } {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const elapsed = (now.getTime() - midnight) / 1000
  return {
    windowSeconds: Math.min(DAY_SECONDS, Math.max(1, Math.ceil(elapsed))),
    retryAfterSeconds: Math.max(1, Math.ceil(DAY_SECONDS - elapsed)),
  }
}

/**
 * The site, when its domain may change now: not suspended, no publish running (after a look at one), and, to
 * connect, published and live. Null when it has no row.
 */
async function changeableSite(
  deps: SiteDomainDeps,
  projectId: string,
  connecting: boolean,
): Promise<{ row: SiteDomainRow } | { refusal: DomainRefusal } | null> {
  let row = await deps.store.get(projectId)
  if (!row) return null
  if (row.status === "suspended") return { refusal: { error: "domainSuspended" } }
  if (row.status === "deploying") {
    await deps.refreshPublish(projectId)
    row = await deps.store.get(projectId)
    if (!row) return null
    if (row.status === "suspended") return { refusal: { error: "domainSuspended" } }
    if (row.status === "deploying") return { refusal: { error: "sitePublishRunning" } }
  }
  if (connecting && (!row.vercelProjectId || row.status !== "ready" || !row.liveUrl)) return { refusal: { error: "domainPublishFirst" } }
  return { row }
}

/** What connecting `target` changes, or null when it changes nothing. */
function connectPlan(row: DomainColumns, target: string): { next: DomainColumns; drop: string[] } | null {
  const current = row.customDomain
  const pending = row.pendingDomain
  if (!current) return { next: { customDomain: target, customDomainStatus: "verifying-ownership", pendingDomain: null }, drop: pending ? customDomainRemovalOrder(pending) : [] }
  const currentNames = customDomainNames(current)
  const keep = (names: string[]) => (pending ? customDomainRemovalOrder(pending).filter((name) => !names.includes(name)) : [])
  // The connected domain again, or its own apex or www: the pair is on the project, so the swap is made now, and any
  // replacement is dropped.
  if (target === current || currentNames.includes(target)) {
    if (target === current && !pending) return null
    return { next: { customDomain: target, customDomainStatus: row.customDomainStatus, pendingDomain: null }, drop: keep(currentNames) }
  }
  if (target === pending) return null
  return {
    next: { customDomain: current, customDomainStatus: row.customDomainStatus, pendingDomain: target },
    drop: keep([...currentNames, ...customDomainNames(target)]),
  }
}

/** Takes `names` off the site's project, in that order, logging what fails: a publish's reconcile removes them later. */
async function dropNames(deps: SiteDomainDeps, projectId: string, vercelProjectId: string | null, names: string[]) {
  if (!vercelProjectId) return
  for (const name of names) {
    try {
      await deps.vercel.removeDomain(vercelProjectId, name)
    } catch (error) {
      logFailure(projectId, "taking a replaced domain off", error)
    }
  }
}

/**
 * Connects the domain the owner typed. Refused, in this order: a plan without custom domains, an invalid or reserved
 * domain (its companion too), a site that isn't published and live, a suspended one, a running publish (after a
 * look at it), another AppxPrompt site having it or its twin, and past the day's changes. Otherwise it's saved,
 * first as verifying-ownership, or as the pending replacement of a connected one, and then checked
 * (`checkSiteDomain`), which sends it to Vercel once its ownership record matches. Vercel answering that another
 * project has it is `domainInUse`, and the domain isn't kept.
 */
export async function connectSiteDomain(
  deps: SiteDomainDeps,
  input: { projectId: string; plan: PlanId; input: string },
): Promise<SiteDomainState | DomainRefusal> {
  const { projectId, plan } = input
  if (!PLANS[plan].customDomain) return { error: "domainLocked" }
  const env = deps.env ?? process.env
  const normalized = normalizeCustomDomain(input.input, deps.sitesDomain, env)
  if (!normalized.ok) return { error: normalized.reason === "reserved" ? "domainReserved" : "domainInvalid" }
  const target = normalized.domain
  if (customDomainNames(target).some((name) => reservedDomainProblem(name, deps.sitesDomain, env))) return { error: "domainReserved" }

  let counted = false
  for (let tries = 0; tries < WRITE_TRIES; tries++) {
    const site = await changeableSite(deps, projectId, true)
    if (!site) return { error: "domainPublishFirst" }
    if ("refusal" in site) return site.refusal
    const { row } = site
    for (const name of customDomainNames(target)) {
      if (await deps.store.projectUsingDomain(name, projectId)) return { error: "domainInUse" }
    }
    const plan_ = connectPlan(row, target)
    if (!plan_) return checkSiteDomain(deps, { projectId, plan })
    if (!counted) {
      const limit = await deps.takeLimit(projectId)
      if (!limit.allowed) return { error: "domainTooManyChanges", retryAfterSeconds: limit.retryAfterSeconds }
      counted = true
    }
    const written = await deps.store.updateDomains(projectId, expectOf(row), plan_.next)
    if (written === "in-use") return { error: "domainInUse" }
    if (written === "stale") continue
    await dropNames(deps, projectId, row.vercelProjectId, plan_.drop)
    return checkSiteDomain(deps, { projectId, plan })
  }
  throw new Error(`The custom domain of project ${projectId} kept changing while it was being connected.`)
}

/**
 * Takes the site's domain off, on any plan: a pending replacement only, when there is one (the connected domain
 * stays), else the connected domain. Its pair comes off Vercel first, companion first, then the columns are cleared,
 * so a failure leaves it to be removed again. Refused for a suspended site and while a publish runs, and past the
 * day's changes.
 */
export async function removeSiteDomain(deps: SiteDomainDeps, input: { projectId: string; plan: PlanId }): Promise<SiteDomainState | DomainRefusal> {
  const { projectId, plan } = input
  let counted = false
  for (let tries = 0; tries < WRITE_TRIES; tries++) {
    const site = await changeableSite(deps, projectId, false)
    if (!site) return NONE
    if ("refusal" in site) return site.refusal
    const { row } = site
    if (!row.customDomain && !row.pendingDomain) return NONE
    if (!counted) {
      const limit = await deps.takeLimit(projectId)
      if (!limit.allowed) return { error: "domainTooManyChanges", retryAfterSeconds: limit.retryAfterSeconds }
      counted = true
    }
    const kept = row.pendingDomain && row.customDomain ? customDomainNames(row.customDomain) : []
    const going = customDomainRemovalOrder((row.pendingDomain ?? row.customDomain)!).filter((name) => !kept.includes(name))
    if (row.vercelProjectId) for (const name of going) await deps.vercel.removeDomain(row.vercelProjectId, name)
    const next: DomainColumns =
      row.pendingDomain && row.customDomain
        ? { customDomain: row.customDomain, customDomainStatus: row.customDomainStatus, pendingDomain: null }
        : { customDomain: null, customDomainStatus: null, pendingDomain: null }
    const written = await deps.store.updateDomains(projectId, expectOf(row), next)
    if (written === "stale") continue
    if (written === "in-use") throw new Error(`Clearing the custom domain of project ${projectId} was refused by a unique index.`)
    return next.customDomain ? checkSiteDomain(deps, { projectId, plan }) : NONE
  }
  throw new Error(`The custom domain of project ${projectId} kept changing while it was being removed.`)
}

/** Vercel's TXT rows before the pointing ones, AppxPrompt's own first of all; one record listed twice, once. */
function orderRecords(records: DnsRecord[]): DnsRecord[] {
  const rank = { ownership: 0, verify: 1, point: 2 } as const
  const seen = new Set<string>()
  return records
    .map((record, index) => ({ record, index }))
    .sort((a, b) => rank[a.record.purpose] - rank[b.record.purpose] || a.index - b.index)
    .map(({ record }) => record)
    .filter((record) => {
      const key = `${record.type} ${record.host} ${record.value}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
}

/**
 * Where the site's domain is, checked again, with what's saved brought up to date. The domain worked on is a pending
 * replacement while there is one, else the connected domain.
 *
 * - Not yet on the site's project: its ownership record is looked for first, and until it matches nothing is sent to
 *   Vercel and the state is verifying-ownership. Once it matches, the domain and its companion are added. The same
 *   goes for a re-add of one removed in Vercel by hand, and for a companion that's missing.
 * - On the project: its redirect is put right, then Vercel verifies it and reads its DNS: pending until verified,
 *   misconfigured until it points at Vercel, then connected. A pending replacement that's connected swaps in, and the
 *   old pair comes off.
 * - On a plan without custom domains, for a suspended site, or with no Vercel project: what's saved, asking nothing.
 * - Vercel answering that another project has the domain drops it, and answers `domainInUse`.
 */
export async function checkSiteDomain(deps: SiteDomainDeps, input: { projectId: string; plan: PlanId }): Promise<SiteDomainState | DomainRefusal> {
  const { projectId, plan } = input
  const row = await deps.store.get(projectId)
  if (!row?.customDomain) return NONE
  const removeOnNextPublish = !PLANS[plan].customDomain
  const checkedAt = deps.now().toISOString()
  const shown = (domain: string, state: CustomDomainStatus, records: DnsRecord[], replaces: string | null): Shown => ({
    state,
    domain,
    companion: customDomainPair(domain).companion?.name ?? null,
    url: `https://${domain}`,
    records,
    checkedAt,
    removeOnNextPublish,
    replaces,
  })
  if (removeOnNextPublish || row.status === "suspended" || !row.vercelProjectId) {
    return shown(row.customDomain, storedStatus(row.customDomainStatus), [], null)
  }

  const vercelId = row.vercelProjectId
  const target = row.pendingDomain ?? row.customDomain
  const replaces = row.pendingDomain ? row.customDomain : null
  // Names the connected pair has a role for until a replacement sharing them is connected, as reconcile keeps them.
  const held = replaces ? customDomainNames(replaces) : []
  const { companion } = customDomainPair(target)
  const ownRecord = ownershipRecord(projectId, target)
  // Only the connected domain, past verifying-ownership, is known to be on the project; anything else is proved first.
  const known = !replaces && storedStatus(row.customDomainStatus) !== "verifying-ownership"

  const save = async (status: CustomDomainStatus) => {
    if (replaces || status === row.customDomainStatus) return
    await deps.store.updateDomains(projectId, expectOf(row), { customDomain: row.customDomain, customDomainStatus: status, pendingDomain: null })
  }
  const lose = async (): Promise<DomainRefusal> => {
    const next: DomainColumns = replaces
      ? { customDomain: row.customDomain, customDomainStatus: row.customDomainStatus, pendingDomain: null }
      : { customDomain: null, customDomainStatus: null, pendingDomain: null }
    await deps.store.updateDomains(projectId, expectOf(row), next)
    await dropNames(deps, projectId, vercelId, customDomainRemovalOrder(target).filter((name) => !held.includes(name)))
    return { error: "domainInUse" }
  }

  let ownership: OwnershipAnswer | null = null
  const owned = async () => (ownership ??= await checkDomainOwnership(deps.resolveTxt, projectId, target))
  if (!known && (await owned()) !== "match") {
    await save("verifying-ownership")
    return shown(target, "verifying-ownership", [ownRecord], replaces)
  }

  let primary = await deps.vercel.getProjectDomain(vercelId, target)
  let twin: VercelProjectDomain | null = companion ? await deps.vercel.getProjectDomain(vercelId, companion.name) : null
  if (!primary) {
    if ((await owned()) !== "match") {
      await save("verifying-ownership")
      return shown(target, "verifying-ownership", [ownRecord], replaces)
    }
    try {
      primary = await deps.vercel.addDomain(vercelId, target)
    } catch (error) {
      if (error instanceof DomainInUseError) return lose()
      throw error
    }
  }
  if (companion && !twin && !held.includes(companion.name) && (await owned()) === "match") {
    try {
      twin = await deps.vercel.addDomain(vercelId, companion.name, { to: target, statusCode: 308 })
    } catch (error) {
      // The domain works without it: it's tried again on the next check.
      if (!(error instanceof DomainInUseError)) throw error
      logFailure(projectId, "adding the companion, which another project holds,", error)
    }
  }

  // A primary that still redirects (after an apex/www swap) stops first, so the pair never redirects in a loop.
  if (primary.redirect && !held.includes(target)) primary = await deps.vercel.updateDomainRedirect(vercelId, target, null)
  if (companion && twin && !held.includes(companion.name) && twin.redirect?.toLowerCase() !== target) {
    twin = await deps.vercel.updateDomainRedirect(vercelId, companion.name, { to: target, statusCode: 308 })
  }

  try {
    if (!primary.verified) primary = await deps.vercel.verifyProjectDomain(vercelId, target)
  } catch (error) {
    if (error instanceof DomainInUseError) return lose()
    throw error
  }
  const config = await deps.vercel.getDomainConfig(target, vercelId)
  const records = [ownRecord, ...dnsRecordsFor(primary, config, false)]
  if (companion && twin) {
    try {
      if (!twin.verified) twin = await deps.vercel.verifyProjectDomain(vercelId, companion.name)
      records.push(...dnsRecordsFor(twin, await deps.vercel.getDomainConfig(companion.name, vercelId), true))
    } catch (error) {
      if (!(error instanceof DomainInUseError)) throw error
      logFailure(projectId, "verifying the companion, which another project holds,", error)
    }
  }
  const status: CustomDomainStatus = !primary.verified ? "pending" : config.misconfigured ? "misconfigured" : "connected"

  if (replaces && status === "connected") {
    const swapped = await deps.store.updateDomains(projectId, expectOf(row), { customDomain: target, customDomainStatus: "connected", pendingDomain: null })
    if (swapped === "done") {
      const names = customDomainNames(target)
      await dropNames(deps, projectId, vercelId, customDomainRemovalOrder(replaces).filter((name) => !names.includes(name)))
      return shown(target, status, orderRecords(records), null)
    }
    return shown(target, status, orderRecords(records), replaces)
  }
  await save(status)
  return shown(target, status, orderRecords(records), replaces)
}

/** This server's domain service, or null when it has no sites team. */
export function productionDomainDeps(): SiteDomainDeps | null {
  const config = sitesConfig()
  if (!config) return null
  return {
    vercel: createVercelSites(config),
    store: dbSiteDomainStore,
    sitesDomain: config.domain,
    resolveTxt: dnsResolveTxt,
    async takeLimit(projectId) {
      const { takeSiteLimit } = await import("@/lib/site-server/rate-limit")
      const window = domainLimitWindow(new Date())
      const subject = createHash("sha256").update(projectId).digest("hex")
      const taken = await takeSiteLimit(projectId, { bucket: LIMIT_BUCKET, subject, limit: DOMAIN_CHANGES_PER_DAY, windowSeconds: window.windowSeconds })
      return { allowed: taken.allowed, retryAfterSeconds: window.retryAfterSeconds }
    },
    async refreshPublish(projectId) {
      const { refreshSitePublish } = await import("@/lib/publish/site/publish")
      return refreshSitePublish(projectId)
    },
    now: () => new Date(),
  }
}
