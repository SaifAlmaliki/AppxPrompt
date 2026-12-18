// The only module that reads or writes the `site_publishes`, `released_site_names` and `site_publish_usage` tables,
// including the custom domain columns domain-service.ts changes (`dbSiteDomainStore`). Server only.

import { and, eq, inArray, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm"

import { db, releasedSiteNames, sitePublishUsage, sitePublishes, type ReleasedSiteName, type SitePublish } from "@/db"
import { CHECK_EVERY_MS } from "@/lib/publish/builds"
import type { DomainColumns, SiteDomainStore } from "@/lib/publish/site/domain-service"
import { apexOf } from "@/lib/publish/site/domains"
import type { SiteDeploymentFile } from "@/lib/publish/site/vercel"
import type { SitePublishStatus, SitePublishStep } from "@/lib/site-publish-protocol"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** How long a released name stays out of reach of anyone but the person who released it. */
export const RELEASED_NAME_HOLD_DAYS = 90
const RELEASED_NAME_HOLD_MS = RELEASED_NAME_HOLD_DAYS * 24 * 60 * 60 * 1000

/** The most of a failed build's output that's kept: its end, where the error is. */
export const ERROR_OUTPUT_MAX = 8000

/** A publish deploying for longer than this has died, and a new one may take its place. */
export const PUBLISH_STALE_MS = 30 * 60 * 1000

const UNIQUE_VIOLATION = "23505"
/** Tries of `releaseAndForget` while the site's name keeps changing under it. */
const FORGET_TRIES = 3

/** A deploying row has a publish running, and a suspended one takes no publish or new name. */
const BUSY: SitePublishStatus[] = ["deploying", "suspended"]

const ATTEMPT_FIELDS = ["step", "gateStep", "deploymentId", "vercelProjectId"] as const

/** What a running publish may change. Never the name: that changes only through `claimName` and `renameSite`. */
export type SitePublishAttemptPatch = Partial<Pick<SitePublish, (typeof ATTEMPT_FIELDS)[number]>>

export type SitePublishOutcome =
  /** `dropCustomDomain`: the owner's plan has no custom domain, so going live took them off and forgets them (P8-R1). */
  | { status: "ready"; liveUrl: string; publishedAt: Date; dropCustomDomain?: boolean }
  | { status: "failed"; error: string; errorOutput: string | null }

export interface SitePublishStore {
  get(projectId: string): Promise<SitePublish | null>
  /**
   * Starts a publish: a conditional upsert to deploying at the checking step (or at `stage`, for a redeploy), which
   * keeps the name, the live address and the Vercel project. Null when the site is suspended, or a publish started
   * less than `PUBLISH_STALE_MS` before `startedAt` is still deploying.
   */
  beginAttempt(projectId: string, attempt: { attemptId: string; startedAt: Date; stage?: AttemptStage }): Promise<SitePublish | null>
  /**
   * Applies only while `attemptId` is the running publish and, with `expect`, while `gate_step` is still
   * `expect.gateStep` (a compare-and-set). Null otherwise, which tells a stale run to stop; an empty patch is the
   * check alone.
   */
  updateAttempt(projectId: string, attemptId: string, patch: SitePublishAttemptPatch, expect?: StageExpectation): Promise<SitePublish | null>
  /** Saves the files the running publish `attemptId` is deploying as `upload_files`, with the same guards. */
  recordUploadFiles(projectId: string, attemptId: string, files: SiteDeploymentFile[], expect?: StageExpectation): Promise<SitePublish | null>
  /**
   * Ends the running publish `attemptId`, with the same guards, and clears `upload_files`. Ready, in the same write,
   * makes them `live_files`, and with `dropCustomDomain` clears the custom domain, its status and a pending
   * replacement. A failure leaves the
   * live address and `live_files` as they were, and clears `env_fingerprint` and `files_fingerprint`: what it synced
   * and shipped may not be what the live deployment runs with.
   */
  finishAttempt(projectId: string, attemptId: string, outcome: SitePublishOutcome, expect?: StageExpectation): Promise<SitePublish | null>
  /** Saves `env_fingerprint`, what the running publish `attemptId` has just synced, with the same guards. */
  recordEnvFingerprint(projectId: string, attemptId: string, fingerprint: string, expect?: StageExpectation): Promise<SitePublish | null>
  /** Saves `files_fingerprint`, the stored files the running publish `attemptId` is shipping, with the same guards. */
  recordFilesFingerprint(projectId: string, attemptId: string, fingerprint: string, expect?: StageExpectation): Promise<SitePublish | null>
  /** Clears `env_stale` for the running publish `attemptId`, with the same guards, before it reads the env it syncs. */
  clearEnvStale(projectId: string, attemptId: string, expect?: StageExpectation): Promise<SitePublish | null>
  /**
   * Sets `env_stale`: the site's credentials changed after the env its deployment has. With `whileDeploying`, only
   * while a publish is running. True when it wrote.
   */
  markEnvStale(projectId: string, opts: { whileDeploying: boolean }): Promise<boolean>
  /**
   * Counts one credential redeploy of the site on `day` (`publishDay`), unless it has had `limit` that day already. A
   * new day starts again at one. True when it counted.
   */
  countRedeploy(projectId: string, day: string, limit: number): Promise<boolean>
  /** Takes back one counted redeploy on `day`, never below zero, when its attempt didn't begin. */
  uncountRedeploy(projectId: string, day: string): Promise<void>
  /**
   * Sets `checked_at` to `at` only when it's null or at least CHECK_EVERY_MS before `at`. True when it wrote: only
   * then may the caller ask Vercel.
   */
  markChecked(projectId: string, at: Date): Promise<boolean>
  /**
   * Stops the publish running on the row, if any, so its next guarded write fails: no attempt, step or stage, and
   * ready when the site is live, else idle. Rows that aren't deploying are left as they are.
   */
  stopAttempt(projectId: string): Promise<void>
  /**
   * Gives the project `name`, making an idle row when there's none. False when another project has it, when someone
   * other than `userId` released it less than 90 days before `at`, or when the row is deploying or suspended (the
   * caller checks those first). A successful claim ends any hold on the name. For a site's first name; a site that
   * has one changes it with `renameSite`.
   */
  claimName(projectId: string, name: string, userId: number, at: Date): Promise<boolean>
  /** Claims `newName` as `claimName` does and, when that works, holds the site's old name for `userId` from `at`. */
  renameSite(projectId: string, newName: string, userId: number, at: Date): Promise<boolean>
  /** Holds a name a site no longer has for `userId`, from `at`. Releasing it again restarts the hold. */
  releaseName(name: string, userId: number | null, at: Date): Promise<void>
  /**
   * Holds the site's name for `userId` from `at`, or for no one when the site is suspended (`releasedNameHolder`), and
   * deletes its row. Call it before the project or its owner is deleted, since the cascade would drop the name
   * without holding it.
   */
  releaseAndForget(projectId: string, userId: number | null, at: Date): Promise<void>
  setBadge(projectId: string, show: boolean): Promise<SitePublish>
  /** Takes the site down, stopping any publish that's running. */
  suspend(projectId: string, suspension: { by: number; reason: string | null; at: Date }): Promise<SitePublish>
  /** Back to ready when the site was live, else idle, with the last failure cleared. Null when there's no suspended row. */
  unsuspend(projectId: string): Promise<SitePublish | null>
  setVercelProject(projectId: string, vercelProjectId: string): Promise<void>
  /** Counts one more publish for the person on `day` (`publishDay`), across all their projects. Returns the new count. */
  countPublish(userId: number, day: string): Promise<number>
  /** Takes back one counted publish, never below zero, when the start it was counted for is refused. */
  uncountPublish(userId: number, day: string): Promise<void>
}

/** What `gate_step` must still be for a guarded write to apply. */
export type StageExpectation = { gateStep: string | null }

/** Where an attempt begins, when not at the checking step's first stage. */
export type AttemptStage = { step: SitePublishStep; gateStep: string }

export function stageIs(row: Pick<SitePublish, "gateStep">, expect: StageExpectation | undefined): boolean {
  return !expect || row.gateStep === expect.gateStep
}

/** Whether a row last checked at `checkedAt` may be checked again at `at`. */
export function checkIsDue(checkedAt: Date | null, at: Date): boolean {
  return checkedAt === null || checkedAt.getTime() <= at.getTime() - CHECK_EVERY_MS
}

/** The UTC day publishes are counted on, as YYYY-MM-DD. */
export function publishDay(at: Date): string {
  return at.toISOString().slice(0, 10)
}

/** Whether `released` keeps `userId` from claiming the name at `at`. */
export function nameIsHeld(released: Pick<ReleasedSiteName, "userId" | "releasedAt"> | null | undefined, userId: number, at: Date): boolean {
  return !!released && released.userId !== userId && at.getTime() - released.releasedAt.getTime() < RELEASED_NAME_HOLD_MS
}

/**
 * Who a forgotten site's name is held for: its owner, except when the site was taken down. Then no one may have it
 * for 90 days, so the owner can't delete the project, make it again and publish the same site at the same address.
 */
export function releasedNameHolder(status: SitePublishStatus, userId: number | null): number | null {
  return status === "suspended" ? null : userId
}

/** Whether a publish starting at `startedAt` may take over `row`. */
export function canBeginAttempt(row: Pick<SitePublish, "status" | "startedAt"> | null | undefined, startedAt: Date): boolean {
  if (!row || row.status !== "deploying") return row?.status !== "suspended"
  return !row.startedAt || row.startedAt.getTime() < startedAt.getTime() - PUBLISH_STALE_MS
}

/** Only the fields a running publish may change, whatever else the patch carries. */
export function attemptPatch(patch: SitePublishAttemptPatch): SitePublishAttemptPatch {
  return Object.fromEntries(ATTEMPT_FIELDS.filter((field) => field in patch).map((field) => [field, patch[field]]))
}

export function clipErrorOutput(output: string | null): string | null {
  return output !== null && output.length > ERROR_OUTPUT_MAX ? output.slice(-ERROR_OUTPUT_MAX) : output
}

/**
 * Live addresses of the websites in `projectIds`, keyed by project. A row with `suspendedAt` set is left out, so a
 * taken-down site has no address here and its card shows page sketches. An empty list reads nothing.
 */
export async function liveUrls(projectIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(projectIds)]
  if (ids.length === 0) return new Map()
  const rows = await db
    .select({ projectId: sitePublishes.projectId, liveUrl: sitePublishes.liveUrl, suspendedAt: sitePublishes.suspendedAt })
    .from(sitePublishes)
    .where(and(inArray(sitePublishes.projectId, ids), isNull(sitePublishes.suspendedAt)))
  const urls = new Map<string, string>()
  for (const row of rows) {
    if (row.suspendedAt || !row.liveUrl) continue
    urls.set(row.projectId, row.liveUrl)
  }
  return urls
}

/**
 * The file manifests a finished publish sets: ready makes `uploaded` (the row's upload_files) the live ones. A
 * failure also forgets the env and files fingerprints, so the next credential change redeploys, and a redeploy that
 * would publish in full doesn't take the stored files for the live ones.
 */
export function finishedFiles<T>(
  outcome: SitePublishOutcome,
  uploaded: T,
): { liveFiles: T; uploadFiles: null } | { uploadFiles: null; envFingerprint: null; filesFingerprint: null } {
  return outcome.status === "ready" ? { liveFiles: uploaded, uploadFiles: null } : { uploadFiles: null, envFingerprint: null, filesFingerprint: null }
}

/** The columns a finished publish sets. */
export function outcomeValues(outcome: SitePublishOutcome) {
  if (outcome.status === "failed") {
    return { status: "failed" as const, step: null, gateStep: null, error: outcome.error, errorOutput: clipErrorOutput(outcome.errorOutput) }
  }
  const ready = { status: "ready" as const, step: null, gateStep: null, liveUrl: outcome.liveUrl, publishedAt: outcome.publishedAt, error: null, errorOutput: null }
  return outcome.dropCustomDomain ? { ...ready, customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null } : ready
}

function isUniqueViolation(error: unknown): boolean {
  // Drizzle wraps the driver's error, and keeps it as the cause.
  for (let current = error, depth = 0; current && typeof current === "object" && depth < 3; current = (current as { cause?: unknown }).cause, depth++) {
    if ((current as { code?: unknown }).code === UNIQUE_VIOLATION) return true
  }
  return false
}

/** A unique violation aborts the transaction, so it's turned into `false` only once the transaction has rolled back. */
async function falseOnUniqueViolation(run: () => Promise<boolean>): Promise<boolean> {
  try {
    return await run()
  } catch (cause) {
    if (isUniqueViolation(cause)) return false
    throw cause
  }
}

/** Every claim and release of `name` waits for the others, until the transaction ends. */
async function lockName(tx: Transaction, name: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('site-name:' || ${name}::text))`)
}

function nameIs(name: string | null) {
  return name === null ? isNull(sitePublishes.name) : eq(sitePublishes.name, name)
}

async function holdName(tx: Transaction, name: string, userId: number | null, at: Date) {
  await tx
    .insert(releasedSiteNames)
    .values({ name, userId, releasedAt: at })
    .onConflictDoUpdate({ target: releasedSiteNames.name, set: { userId, releasedAt: at } })
}

/**
 * The claim itself, with `name` locked. With `from`, it changes the row only while its name is still `from`, the name
 * the caller locked. Without it, only a row with no name yet (or this one) takes it, so an old name is never dropped
 * without a hold.
 */
async function claimLocked(tx: Transaction, projectId: string, name: string, userId: number, at: Date, from?: { name: string | null }) {
  const [released] = await tx.select().from(releasedSiteNames).where(eq(releasedSiteNames.name, name))
  if (nameIsHeld(released, userId, at)) return false
  const free = notInArray(sitePublishes.status, BUSY)
  const rows = await tx
    .insert(sitePublishes)
    .values({ projectId, name })
    .onConflictDoUpdate({
      target: sitePublishes.projectId,
      set: { name, updatedAt: new Date() },
      setWhere: from ? and(free, nameIs(from.name)) : and(free, or(isNull(sitePublishes.name), eq(sitePublishes.name, name))),
    })
    .returning({ projectId: sitePublishes.projectId })
  if (rows.length === 0) return false
  if (released) await tx.delete(releasedSiteNames).where(eq(releasedSiteNames.name, name))
  return true
}

function attemptIs(projectId: string, attemptId: string, expect?: StageExpectation) {
  const running = and(eq(sitePublishes.projectId, projectId), eq(sitePublishes.attemptId, attemptId), eq(sitePublishes.status, "deploying"))
  if (!expect) return running
  return and(running, expect.gateStep === null ? isNull(sitePublishes.gateStep) : eq(sitePublishes.gateStep, expect.gateStep))
}

function columnIs(column: typeof sitePublishes.customDomain | typeof sitePublishes.pendingDomain, value: string | null) {
  return value === null ? isNull(column) : eq(column, value)
}

const UNPROVEN = "verifying-ownership"

/** A claim in `domain`'s column past "verifying-ownership", on one of `names` (lowercase). Null statuses aren't proven. */
function provenClaimOn(names: string[]) {
  return or(
    and(inArray(sql`lower(${sitePublishes.customDomain})`, names), sql`${sitePublishes.customDomainStatus} <> ${UNPROVEN}`),
    and(inArray(sql`lower(${sitePublishes.pendingDomain})`, names), sql`${sitePublishes.pendingDomainStatus} <> ${UNPROVEN}`),
  )
}

function unproven(status: typeof sitePublishes.customDomainStatus | typeof sitePublishes.pendingDomainStatus) {
  return or(isNull(status), eq(status, UNPROVEN))
}

/** The write `next` is, on the row only while its domains are still `expect`'s and it isn't suspended. */
function domainWrite(executor: Pick<typeof db, "update">, projectId: string, expect: { customDomain: string | null; pendingDomain: string | null }, next: DomainColumns) {
  return executor
    .update(sitePublishes)
    .set({
      customDomain: next.customDomain,
      customDomainStatus: next.customDomainStatus,
      pendingDomain: next.pendingDomain,
      pendingDomainStatus: next.pendingDomainStatus,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(sitePublishes.projectId, projectId),
        columnIs(sitePublishes.customDomain, expect.customDomain),
        columnIs(sitePublishes.pendingDomain, expect.pendingDomain),
        ne(sitePublishes.status, "suspended"),
      ),
    )
    .returning({ projectId: sitePublishes.projectId })
}

/** The custom domain columns of `site_publishes`, for domain-service.ts. */
export const dbSiteDomainStore: SiteDomainStore = {
  async get(projectId) {
    return dbSitePublishStore.get(projectId)
  },

  async projectUsingDomain(domain, exceptProjectId) {
    const [row] = await db
      .select({ projectId: sitePublishes.projectId })
      .from(sitePublishes)
      .where(and(ne(sitePublishes.projectId, exceptProjectId), provenClaimOn([domain.trim().toLowerCase()])))
      .limit(1)
    return row?.projectId ?? null
  },

  async updateDomains(projectId, expect, next) {
    try {
      return (await domainWrite(db, projectId, expect, next)).length > 0 ? "done" : "stale"
    } catch (cause) {
      // 0028's unique indexes: another site has proved the domain as its custom or pending one.
      if (isUniqueViolation(cause)) return "in-use"
      throw cause
    }
  },

  async claimDomain(projectId, expect, next, names) {
    const lowered = [...new Set(names.map((name) => name.trim().toLowerCase()))]
    try {
      return await db.transaction(async (tx) => {
        // Every proven claim of a pair waits for the others, so two at once can't both find it free: the indexes
        // can't see a claim in the other column, or of the pair's other name.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('site-domain:' || ${apexOf(lowered[0])}::text))`)
        const [held] = await tx
          .select({ projectId: sitePublishes.projectId })
          .from(sitePublishes)
          .where(and(ne(sitePublishes.projectId, projectId), provenClaimOn(lowered)))
          .limit(1)
        if (held) return "in-use" as const
        if ((await domainWrite(tx, projectId, expect, next)).length === 0) return "stale" as const
        // The takeover: other sites' unproven claims of the pair go, as if never made.
        const others = ne(sitePublishes.projectId, projectId)
        await tx
          .update(sitePublishes)
          .set({ customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null, updatedAt: new Date() })
          .where(and(others, inArray(sql`lower(${sitePublishes.customDomain})`, lowered), unproven(sitePublishes.customDomainStatus)))
        await tx
          .update(sitePublishes)
          .set({ pendingDomain: null, pendingDomainStatus: null, updatedAt: new Date() })
          .where(and(others, inArray(sql`lower(${sitePublishes.pendingDomain})`, lowered), unproven(sitePublishes.pendingDomainStatus)))
        return "done" as const
      })
    } catch (cause) {
      if (isUniqueViolation(cause)) return "in-use"
      throw cause
    }
  },
}

export const dbSitePublishStore: SitePublishStore = {
  async get(projectId) {
    const [row] = await db.select().from(sitePublishes).where(eq(sitePublishes.projectId, projectId))
    return row ?? null
  },

  async beginAttempt(projectId, { attemptId, startedAt, stage }) {
    const values = {
      status: "deploying" as const,
      step: stage?.step ?? ("checking" as const),
      gateStep: stage?.gateStep ?? null,
      attemptId,
      startedAt,
      deploymentId: null,
      uploadFiles: null,
      error: null,
      errorOutput: null,
      updatedAt: new Date(),
    }
    const stale = and(
      eq(sitePublishes.status, "deploying"),
      or(isNull(sitePublishes.startedAt), lt(sitePublishes.startedAt, new Date(startedAt.getTime() - PUBLISH_STALE_MS))),
    )
    const [row] = await db
      .insert(sitePublishes)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: sitePublishes.projectId, set: values, setWhere: or(notInArray(sitePublishes.status, BUSY), stale) })
      .returning()
    return row ?? null
  },

  async updateAttempt(projectId, attemptId, patch, expect) {
    const [row] = await db
      .update(sitePublishes)
      .set({ ...attemptPatch(patch), updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId, expect))
      .returning()
    return row ?? null
  },

  async recordUploadFiles(projectId, attemptId, files, expect) {
    const [row] = await db
      .update(sitePublishes)
      .set({ uploadFiles: files, updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId, expect))
      .returning()
    return row ?? null
  },

  async finishAttempt(projectId, attemptId, outcome, expect) {
    // Postgres reads the row as it was for every column set, so upload_files is the attempt's, before it's cleared.
    const [row] = await db
      .update(sitePublishes)
      .set({ ...outcomeValues(outcome), ...finishedFiles(outcome, sql<SiteDeploymentFile[]>`${sitePublishes.uploadFiles}`), updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId, expect))
      .returning()
    return row ?? null
  },

  async recordEnvFingerprint(projectId, attemptId, fingerprint, expect) {
    const [row] = await db
      .update(sitePublishes)
      .set({ envFingerprint: fingerprint, updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId, expect))
      .returning()
    return row ?? null
  },

  async recordFilesFingerprint(projectId, attemptId, fingerprint, expect) {
    const [row] = await db
      .update(sitePublishes)
      .set({ filesFingerprint: fingerprint, updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId, expect))
      .returning()
    return row ?? null
  },

  async clearEnvStale(projectId, attemptId, expect) {
    const [row] = await db
      .update(sitePublishes)
      .set({ envStale: false, updatedAt: new Date() })
      .where(attemptIs(projectId, attemptId, expect))
      .returning()
    return row ?? null
  },

  async markEnvStale(projectId, { whileDeploying }) {
    const site = eq(sitePublishes.projectId, projectId)
    const rows = await db
      .update(sitePublishes)
      .set({ envStale: true, updatedAt: new Date() })
      .where(whileDeploying ? and(site, eq(sitePublishes.status, "deploying")) : site)
      .returning({ projectId: sitePublishes.projectId })
    return rows.length > 0
  },

  async countRedeploy(projectId, day, limit) {
    // One statement, so two changes at once can't both take the last redeploy of the day.
    const rows = await db
      .update(sitePublishes)
      .set({
        redeployDay: day,
        redeployCount: sql`case when ${sitePublishes.redeployDay} = ${day}::date then ${sitePublishes.redeployCount} + 1 else 1 end`,
      })
      .where(
        and(
          eq(sitePublishes.projectId, projectId),
          or(isNull(sitePublishes.redeployDay), ne(sitePublishes.redeployDay, day), lt(sitePublishes.redeployCount, limit)),
        ),
      )
      .returning({ projectId: sitePublishes.projectId })
    return rows.length > 0
  },

  async uncountRedeploy(projectId, day) {
    await db
      .update(sitePublishes)
      .set({ redeployCount: sql`greatest(0, ${sitePublishes.redeployCount} - 1)` })
      .where(and(eq(sitePublishes.projectId, projectId), eq(sitePublishes.redeployDay, day)))
  },

  async markChecked(projectId, at) {
    const rows = await db
      .update(sitePublishes)
      .set({ checkedAt: at })
      .where(
        and(
          eq(sitePublishes.projectId, projectId),
          or(isNull(sitePublishes.checkedAt), lte(sitePublishes.checkedAt, new Date(at.getTime() - CHECK_EVERY_MS))),
        ),
      )
      .returning({ projectId: sitePublishes.projectId })
    return rows.length > 0
  },

  async stopAttempt(projectId) {
    await db
      .update(sitePublishes)
      .set({
        status: sql`case when ${sitePublishes.liveUrl} is not null then 'ready'::site_publish_status else 'idle'::site_publish_status end`,
        attemptId: null,
        step: null,
        gateStep: null,
        deploymentId: null,
        // It may have synced an env, and taken files, the live deployment doesn't run with.
        envFingerprint: null,
        filesFingerprint: null,
        updatedAt: new Date(),
      })
      .where(and(eq(sitePublishes.projectId, projectId), eq(sitePublishes.status, "deploying")))
  },

  async claimName(projectId, name, userId, at) {
    return falseOnUniqueViolation(() =>
      db.transaction(async (tx) => {
        await lockName(tx, name)
        return claimLocked(tx, projectId, name, userId, at)
      }),
    )
  },

  async renameSite(projectId, newName, userId, at) {
    return falseOnUniqueViolation(() =>
      db.transaction(async (tx) => {
        const [row] = await tx.select({ name: sitePublishes.name }).from(sitePublishes).where(eq(sitePublishes.projectId, projectId))
        const oldName = row?.name ?? null
        // Sorted, so two renames between the same names can't each hold the lock the other waits for.
        for (const name of [...new Set([newName, oldName ?? newName])].sort()) await lockName(tx, name)
        if (!(await claimLocked(tx, projectId, newName, userId, at, { name: oldName }))) return false
        if (oldName !== null && oldName !== newName) await holdName(tx, oldName, userId, at)
        return true
      }),
    )
  },

  async releaseName(name, userId, at) {
    await db.transaction(async (tx) => {
      await lockName(tx, name)
      await holdName(tx, name, userId, at)
    })
  },

  async releaseAndForget(projectId, userId, at) {
    for (let tries = 0; tries < FORGET_TRIES; tries++) {
      // Each try is its own transaction, so a name lock taken for a name the site no longer has isn't kept.
      const done = await db.transaction(async (tx) => {
        const [row] = await tx.select({ name: sitePublishes.name }).from(sitePublishes).where(eq(sitePublishes.projectId, projectId))
        if (!row) return true
        if (row.name !== null) await lockName(tx, row.name)
        const [deleted] = await tx
          .delete(sitePublishes)
          .where(and(eq(sitePublishes.projectId, projectId), nameIs(row.name)))
          .returning({ projectId: sitePublishes.projectId, status: sitePublishes.status })
        if (!deleted) return false
        // The status as the row was deleted, so a suspension that landed after the read still counts.
        if (row.name !== null) await holdName(tx, row.name, releasedNameHolder(deleted.status, userId), at)
        return true
      })
      if (done) return
    }
    throw new Error(`The name of the site of project ${projectId} kept changing while it was being released.`)
  },

  async setBadge(projectId, show) {
    const [row] = await db
      .insert(sitePublishes)
      .values({ projectId, badge: show })
      .onConflictDoUpdate({ target: sitePublishes.projectId, set: { badge: show, updatedAt: new Date() } })
      .returning()
    return row
  },

  async suspend(projectId, { by, reason, at }) {
    const values = {
      status: "suspended" as const,
      attemptId: null,
      step: null,
      gateStep: null,
      suspendedAt: at,
      suspendedBy: by,
      suspendedReason: reason,
      envFingerprint: null,
      filesFingerprint: null,
      updatedAt: new Date(),
    }
    const [row] = await db
      .insert(sitePublishes)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: sitePublishes.projectId, set: values })
      .returning()
    return row
  },

  async unsuspend(projectId) {
    const [row] = await db
      .update(sitePublishes)
      .set({
        status: sql`case when ${sitePublishes.liveUrl} is not null then 'ready'::site_publish_status else 'idle'::site_publish_status end`,
        error: null,
        errorOutput: null,
        suspendedAt: null,
        suspendedBy: null,
        suspendedReason: null,
        updatedAt: new Date(),
      })
      .where(and(eq(sitePublishes.projectId, projectId), eq(sitePublishes.status, "suspended")))
      .returning()
    return row ?? null
  },

  async setVercelProject(projectId, vercelProjectId) {
    await db.update(sitePublishes).set({ vercelProjectId }).where(eq(sitePublishes.projectId, projectId))
  },

  async countPublish(userId, day) {
    const [row] = await db
      .insert(sitePublishUsage)
      .values({ userId, day, count: 1 })
      .onConflictDoUpdate({ target: [sitePublishUsage.userId, sitePublishUsage.day], set: { count: sql`${sitePublishUsage.count} + 1` } })
      .returning({ count: sitePublishUsage.count })
    return row.count
  },

  async uncountPublish(userId, day) {
    await db
      .update(sitePublishUsage)
      .set({ count: sql`greatest(0, ${sitePublishUsage.count} - 1)` })
      .where(and(eq(sitePublishUsage.userId, userId), eq(sitePublishUsage.day, day)))
  },
}
