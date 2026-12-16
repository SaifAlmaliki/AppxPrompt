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
  dnsRecordsFor,
  normalizeCustomDomain,
  removalOrder,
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

export type SiteDomainRow = Pick<
  SitePublish,
  "vercelProjectId" | "status" | "liveUrl" | "customDomain" | "customDomainStatus" | "pendingDomain" | "pendingDomainStatus"
>

/**
 * The custom domain columns: the connected (or first) domain and its status, and a replacement waiting to be
 * connected and its status. A status of "verifying-ownership" (or null) is a claim not proved yet, which blocks no
 * one.
 */
export type DomainColumns = Pick<SitePublish, "customDomain" | "customDomainStatus" | "pendingDomain" | "pendingDomainStatus">

type DomainExpectation = Pick<DomainColumns, "customDomain" | "pendingDomain">

export interface SiteDomainStore {
  get(projectId: string): Promise<SiteDomainRow | null>
  /** Another project that has proved `domain` as its custom or pending one, case-insensitively, or null. */
  projectUsingDomain(domain: string, exceptProjectId: string): Promise<string | null>
  /**
   * Writes the four columns only while the custom and pending domains are still `expect`'s and the site isn't
   * suspended ("stale" otherwise), so a swap or a claim is never made on a row that moved under it. "in-use" when
   * 0028's unique indexes, over proven claims only, refuse it.
   */
  updateDomains(projectId: string, expect: DomainExpectation, next: DomainColumns): Promise<"done" | "stale" | "in-use">
  /**
   * A proven claim of the pair `names`: `updateDomains`, with the same guard, in one transaction under the pair's
   * lock, after making sure no other project has proved any of `names` ("in-use"), and then clearing every other
   * project's unproven claim of them (P8-R2's takeover): an unproven custom domain with its status and any pending
   * one, or an unproven pending domain with its status.
   */
  claimDomain(projectId: string, expect: DomainExpectation, next: DomainColumns, names: string[]): Promise<"done" | "stale" | "in-use">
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

const isProven = (status: string | null) => storedStatus(status) !== "verifying-ownership"

/**
 * What connecting `target` changes, or null when it changes nothing. `next` gives `target` its status: unproven
 * when it's a new claim, kept when it's the proven pair's own name. `drop`: names to take off the project after.
 */
function connectPlan(row: DomainColumns, target: string): { next: DomainColumns; drop: string[] } | null {
  const current = row.customDomain
  const pending = row.pendingDomain
  const pendingNames = pending ? customDomainNames(pending) : []
  // No domain, or one never proved, which nothing serves: the new one takes its place outright.
  if (!current || !isProven(row.customDomainStatus)) {
    if (target === current && !pending) return null
    const targetNames = customDomainNames(target)
    const old = [...(current ? customDomainNames(current) : []), ...pendingNames]
    return {
      next: { customDomain: target, customDomainStatus: target === current ? row.customDomainStatus : "verifying-ownership", pendingDomain: null, pendingDomainStatus: null },
      drop: [...new Set(old)].filter((name) => !targetNames.includes(name)),
    }
  }
  const currentNames = customDomainNames(current)
  const dropPending = (keep: string[]) => pendingNames.filter((name) => !keep.includes(name))
  // The connected domain again, or its own apex or www: the pair is on the project, so the swap is made now, and any
  // replacement is dropped.
  if (target === current || currentNames.includes(target)) {
    if (target === current && !pending) return null
    return { next: { customDomain: target, customDomainStatus: row.customDomainStatus, pendingDomain: null, pendingDomainStatus: null }, drop: dropPending(currentNames) }
  }
  if (target === pending) return null
  return {
    next: { customDomain: current, customDomainStatus: row.customDomainStatus, pendingDomain: target, pendingDomainStatus: "verifying-ownership" },
    drop: dropPending([...currentNames, ...customDomainNames(target)]),
  }
}

/** `next` with the domain it's about, the pending one when there is one, given `status`. */
function withTargetStatus(next: DomainColumns, status: CustomDomainStatus): DomainColumns {
  return next.pendingDomain ? { ...next, pendingDomainStatus: status } : { ...next, customDomainStatus: status }
}

function targetStatusOf(next: DomainColumns): string | null {
  return next.pendingDomain ? next.pendingDomainStatus : next.customDomainStatus
}

/**
 * Writes `next`. A claim that's proven goes through `claimDomain`, which refuses a domain another site proved and
 * takes it over from sites that never did; one that isn't blocks no one, so it's a plain guarded write.
 */
function writeClaim(deps: SiteDomainDeps, projectId: string, row: DomainColumns, next: DomainColumns) {
  const target = (next.pendingDomain ?? next.customDomain)!
  return isProven(targetStatusOf(next))
    ? deps.store.claimDomain(projectId, expectOf(row), next, customDomainNames(target))
    : deps.store.updateDomains(projectId, expectOf(row), next)
}

/**
 * The names in `names` that are still on the project, a redirect before its target. Names already absent are left
 * out. Listing has to succeed: a failure is thrown, and the assumed pair order is never used instead, so the caller
 * can retry without having cleared the saved columns.
 */
async function namesOnProject(deps: SiteDomainDeps, vercelProjectId: string, names: string[]) {
  if (names.length === 0) return []
  const wanted = new Set(names.map((name) => name.toLowerCase()))
  const listed = (await deps.vercel.listDomains(vercelProjectId)).filter((entry) => wanted.has(entry.name.toLowerCase()))
  return removalOrder(listed)
}

/** Deletes `ordered`. A failure is logged and the rest continue when `logRemoveError` is set; otherwise it throws. */
async function removeOrdered(
  deps: SiteDomainDeps,
  projectId: string,
  vercelProjectId: string,
  ordered: { name: string }[],
  logRemoveError: boolean,
) {
  for (const entry of ordered) {
    try {
      await deps.vercel.removeDomain(vercelProjectId, entry.name)
    } catch (error) {
      if (!logRemoveError) throw error
      logFailure(projectId, "taking a replaced domain off", error)
    }
  }
}

/**
 * Connects the domain the owner typed. Refused, in this order: a plan without custom domains, an invalid or reserved
 * domain (its companion too), a site that isn't published and live, a suspended one, a running publish (after a
 * look at it), another AppxPrompt site having proved it or its twin, and past the day's changes. Otherwise its
 * ownership record is looked for: matching, the claim is saved proven ("pending"), taking it over from any site that
 * only typed it (`claimDomain`), or `domainInUse` when another proved it first; not matching, it's saved as
 * verifying-ownership, beside anyone else's unproven claim. A new domain is the pending replacement of a proven one.
 * Then it's checked (`checkSiteDomain`), which sends a proven one to Vercel. Vercel answering that another project
 * has it is `domainInUse`, and the domain isn't kept.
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
    let next = plan_.next
    if (!isProven(targetStatusOf(next)) && (await checkDomainOwnership(deps.resolveTxt, projectId, target)) === "match") {
      next = withTargetStatus(next, "pending")
    }
    const dropping = row.vercelProjectId ? await namesOnProject(deps, row.vercelProjectId, plan_.drop) : []
    const written = await writeClaim(deps, projectId, row, next)
    if (written === "in-use") return { error: "domainInUse" }
    if (written === "stale") continue
    if (row.vercelProjectId) await removeOrdered(deps, projectId, row.vercelProjectId, dropping, true)
    return checkSiteDomain(deps, { projectId, plan })
  }
  throw new Error(`The custom domain of project ${projectId} kept changing while it was being connected.`)
}

/**
 * Takes the site's domain off, on any plan: a pending replacement only, when there is one (the connected domain
 * stays), else the connected domain. The names still on the project come off first, each redirect before its target,
 * then the columns are cleared, so a failure leaves it to be removed again. Refused for a suspended site and while a
 * publish runs, and past the day's changes.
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
    const going = customDomainNames((row.pendingDomain ?? row.customDomain)!).filter((name) => !kept.includes(name))
    if (row.vercelProjectId) {
      await removeOrdered(deps, projectId, row.vercelProjectId, await namesOnProject(deps, row.vercelProjectId, going), false)
    }
    const next: DomainColumns =
      row.pendingDomain && row.customDomain
        ? { customDomain: row.customDomain, customDomainStatus: row.customDomainStatus, pendingDomain: null, pendingDomainStatus: null }
        : { customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null }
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
 * - A claim not proved yet: its ownership record is looked for first, and until it matches nothing is sent to Vercel
 *   and the state is verifying-ownership. Once it matches, the claim is made proven (`claimDomain`: taken over from
 *   sites that only typed it, or `domainInUse`, dropped, when another site proved it first), and the domain and its
 *   companion are added. A proven domain missing from the project (removed in Vercel by hand), or a missing
 *   companion, is added again only once the record matches again. A missing record sends it back to
 *   verifying-ownership. DNS not answering leaves the stored status and adds nothing.
 * - On the project: its redirect is put right, then Vercel verifies it and reads its DNS: pending until verified,
 *   misconfigured until it points at Vercel, then connected. A pending replacement that's connected swaps in, and the
 *   old pair comes off.
 * - On a plan without custom domains, for a suspended site, or with no Vercel project: what's saved, asking nothing.
 * - Vercel answering that another project has the domain drops it, and answers `domainInUse`.
 */
export async function checkSiteDomain(
  deps: SiteDomainDeps,
  input: { projectId: string; plan: PlanId },
  /** How often the row changed under this check already. */
  depth = 0,
): Promise<SiteDomainState | DomainRefusal> {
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
  // The status saved for the domain worked on: past verifying-ownership, its claim is proven.
  let saved = replaces ? row.pendingDomainStatus : row.customDomainStatus

  /** The columns with the domain worked on at `status`. */
  const columns = (status: CustomDomainStatus | null): DomainColumns =>
    replaces
      ? { customDomain: replaces, customDomainStatus: row.customDomainStatus, pendingDomain: target, pendingDomainStatus: status }
      : { customDomain: target, customDomainStatus: status, pendingDomain: null, pendingDomainStatus: null }
  const save = async (status: CustomDomainStatus) => {
    if (status === saved) return
    await deps.store.updateDomains(projectId, expectOf(row), columns(status))
    saved = status
  }
  const lose = async (): Promise<DomainRefusal> => {
    const next: DomainColumns = replaces
      ? { customDomain: replaces, customDomainStatus: row.customDomainStatus, pendingDomain: null, pendingDomainStatus: null }
      : { customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null }
    const dropping = customDomainNames(target).filter((name) => !held.includes(name))
    const ordered = await namesOnProject(deps, vercelId, dropping)
    await deps.store.updateDomains(projectId, expectOf(row), next)
    await removeOrdered(deps, projectId, vercelId, ordered, true)
    return { error: "domainInUse" }
  }

  let ownership: OwnershipAnswer | null = null
  const owned = async () => (ownership ??= await checkDomainOwnership(deps.resolveTxt, projectId, target))
  // A claim not proved yet: nothing goes to Vercel until the record matches, and then the claim is made proven,
  // taking the domain over from any site that only typed it, or lost to one that proved it first.
  if (!isProven(saved)) {
    if ((await owned()) !== "match") {
      await save("verifying-ownership")
      return shown(target, "verifying-ownership", [ownRecord], replaces)
    }
    const claimed = await deps.store.claimDomain(projectId, expectOf(row), columns("pending"), customDomainNames(target))
    if (claimed === "in-use") return lose()
    if (claimed === "stale") {
      if (depth >= WRITE_TRIES) throw new Error(`The custom domain of project ${projectId} kept changing while it was being checked.`)
      return checkSiteDomain(deps, input, depth + 1)
    }
    saved = "pending"
  }

  let primary = await deps.vercel.getProjectDomain(vercelId, target)
  let twin: VercelProjectDomain | null = companion ? await deps.vercel.getProjectDomain(vercelId, companion.name) : null
  if (!primary) {
    const proof = await owned()
    // DNS not answering is not a missing record: the proven claim stays, and nothing is added.
    if (proof === "unknown") return shown(target, storedStatus(saved), [ownRecord], replaces)
    if (proof !== "match") {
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
    const names = customDomainNames(target)
    const ordered = await namesOnProject(deps, vercelId, customDomainNames(replaces).filter((name) => !names.includes(name)))
    const swapped = await deps.store.updateDomains(projectId, expectOf(row), {
      customDomain: target,
      customDomainStatus: "connected",
      pendingDomain: null,
      pendingDomainStatus: null,
    })
    if (swapped === "done") {
      await removeOrdered(deps, projectId, vercelId, ordered, true)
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
