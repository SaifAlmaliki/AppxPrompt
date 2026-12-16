// A live site redeployed with its new credentials (P7-R6): the publisher's redeploy path, which syncs the env and
// deploys the live files again with no gate, waits for a running publish (env_stale), coalesces, is capped per day,
// falls back to a full publish when the files are gone, and keeps the live site when it fails.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { translatorFor } from "@/lib/i18n/server"
import { applicationFailure, failureText, storeFailure } from "@/lib/publish/errors"
import { BADGE_PATH } from "@/lib/publish/site/bundle"
import type { PublishedSiteServices } from "@/lib/publish/site/env"
import type { PlanId } from "@/lib/plans"
import { parseStageToken, REDEPLOY_DAILY_LIMIT, STAGE_LEASE_MS, takesSnapshot, toSiteSummary } from "@/lib/publish/site/publish"
import { PUBLISH_STALE_MS } from "@/lib/publish/site/store"
import type { VercelSites } from "@/lib/publish/site/vercel"

import { FREE_USER, PRO_USER, SITE_PROJECT } from "./fixtures"
import { CONFIG, ID, publisherHarness, START } from "./harness"

const OLD_KEY = "sk-live-OLDVALUE1234567890abcd"
const NEW_KEY = "sk-live-NEWVALUE1234567890abcd"
const services = (value: string): PublishedSiteServices => ({
  credentials: { OPENAI_API_KEY: value },
  allowedHosts: ["api.openai.com"],
  secretNames: ["OPENAI_API_KEY"],
})
const t = translatorFor("en", "errors")
const text = (key: Parameters<typeof applicationFailure>[0]) => failureText(storeFailure(applicationFailure(key)), t)
const TODAY = new Date(START).toISOString().slice(0, 10)

let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  errorLog.mockRestore()
})

/** A site that's live with OLD_KEY, whose credential is then changed to NEW_KEY. */
async function liveSite() {
  let current = services(OLD_KEY)
  const c = publisherHarness({ services: async () => current })
  await c.goLive()
  current = services(NEW_KEY)
  vi.mocked(c.deps.gate).mockClear()
  vi.mocked(c.deps.openVm).mockClear()
  vi.mocked(c.deps.refreshGenerated).mockClear()
  const live = (await c.store.get(ID))!
  /** The deployment that's READY moves the site on: one look after it. */
  const ready = async () => {
    const row = (await c.store.get(ID))!
    c.vercel.state(row.deploymentId!, "ready")
    c.clock.advance(15_000)
    const after = await c.publisher.refresh(ID)
    c.clock.advance(15_000)
    return after!
  }
  const lastEnv = () => c.vercel.calls.upsertEnv.at(-1)!.vars.find((v) => v.key === "OPENAI_API_KEY")?.value
  const redeploys = () => c.vercel.calls.createDeployment.filter((call) => call.meta.appxReason === "credentials")
  return { ...c, live, ready, lastEnv, redeploys, setServices: (next: PublishedSiteServices) => (current = next) }
}

describe("when a redeploy runs", () => {
  it.each([
    ["never published", null],
    ["suspended", { name: "physio", status: "suspended" as const, liveUrl: "https://physio.appxprompt.com", liveFiles: [{ file: "a", sha: "b", size: 1 }] }],
    ["never live", { name: "physio", status: "failed" as const, liveUrl: null }],
  ])("does nothing for a site %s", async (_label, row) => {
    const c = publisherHarness()
    if (row) c.seed(row)
    expect(await c.publisher.redeploy(ID)).toBeNull()
    expect(c.vercel.vercelCalls()).toBe(0)
    expect(c.jobs.queue).toEqual([])
    expect((await c.store.get(ID))?.envStale ?? false).toBe(false)
  })

  it("does nothing while publishing is unavailable, and keeps the change for later", async () => {
    const c = await liveSite()
    const calls = c.vercel.vercelCalls()
    c.deps.publishingAvailable = () => false
    expect(await c.publisher.redeploy(ID)).toBeNull()
    expect(c.vercel.vercelCalls()).toBe(calls)
    expect(c.jobs.queue).toEqual([])
    expect((await c.store.get(ID))!.envStale).toBe(true)
  })
})

describe("a redeploy", () => {
  it("syncs the new env, then deploys the live files again, with no gate and no upload", async () => {
    const c = await liveSite()
    const order: string[] = []
    const vercel = c.vercel.vercel as VercelSites
    const upsert = vercel.upsertEnv.bind(vercel)
    const create = vercel.createDeployment.bind(vercel)
    vercel.upsertEnv = async (...args) => (order.push("env"), upsert(...args))
    vercel.createDeployment = async (input) => (order.push("deploy"), create(input))
    const uploads = c.vercel.calls.uploadFile.length

    const begun = (await c.publisher.redeploy(ID))!
    expect(begun).toMatchObject({ status: "deploying", step: "uploading" })
    expect(parseStageToken(begun.gateStep)).toMatchObject({ stage: "redeploy", claimed: false })
    await c.settle()

    // It ships no stored file, so the owner's edits aren't held while it runs.
    expect(takesSnapshot(begun)).toBe(false)
    expect(order).toEqual(["env", "deploy"])
    expect(c.lastEnv()).toBe(NEW_KEY)
    const [redeploy] = c.redeploys()
    expect(redeploy.files).toEqual(c.live.liveFiles)
    expect(redeploy.meta).toEqual({ appxAttempt: begun.attemptId, appxProject: ID, appxReason: "credentials" })
    expect(c.vercel.calls.uploadFile.length).toBe(uploads)
    expect(c.deps.gate).not.toHaveBeenCalled()
    expect(c.deps.openVm).not.toHaveBeenCalled()
    expect(c.deps.refreshGenerated).not.toHaveBeenCalled()
    expect((await c.store.get(ID))!).toMatchObject({ status: "deploying", step: "building" })
  })

  it("sets upload_files to the live files before it creates the deployment, so READY keeps them live", async () => {
    const c = await liveSite()
    const vercel = c.vercel.vercel as VercelSites
    const create = vercel.createDeployment.bind(vercel)
    const seen: unknown[] = []
    vercel.createDeployment = async (input) => {
      seen.push((await c.store.get(ID))!.uploadFiles)
      return create(input)
    }
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(seen).toEqual([c.live.liveFiles])

    const live = await c.ready()
    expect(live).toMatchObject({ status: "ready", liveUrl: c.live.liveUrl, uploadFiles: null })
    expect(live.liveFiles).toEqual(c.live.liveFiles)
  })

  it("isn't counted toward the owner's daily publish limit, and counts one redeploy for the site today", async () => {
    const c = await liveSite()
    const usage = new Map(c.store.usage)
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.store.usage).toEqual(usage)
    expect(await c.store.get(ID)).toMatchObject({ redeployDay: TODAY, redeployCount: 1 })
  })

  it("keeps the live site when its deployment fails, and says so in plain words", async () => {
    const c = await liveSite()
    await c.publisher.redeploy(ID)
    await c.settle()
    c.vercel.state((await c.store.get(ID))!.deploymentId!, "error", `Build failed ${NEW_KEY}`)
    c.clock.advance(15_000)
    const failed = (await c.publisher.refresh(ID))!
    expect(failed).toMatchObject({ status: "failed", liveUrl: c.live.liveUrl, publishedAt: c.live.publishedAt })
    expect(failed.liveFiles).toEqual(c.live.liveFiles)
    expect(failureText(failed.error, t)).toBe(text("sitePublishRedeployFailed"))
    expect(failureText(failed.error, translatorFor("ar", "errors"))).not.toBe(text("sitePublishRedeployFailed"))
    expect(JSON.stringify(failed)).not.toContain(NEW_KEY)
    const summary = toSiteSummary(failed, "free", CONFIG, t)!
    expect(summary).toMatchObject({ status: "failed", url: c.live.liveUrl, error: text("sitePublishRedeployFailed") })
  })

  it("keeps the live site when Vercel refuses it, and logs only the error's name", async () => {
    const c = await liveSite()
    const refused = Object.assign(new Error(`refused ${NEW_KEY}`), { name: "VercelError", status: 400 })
    c.vercel.failNext("createDeployment", refused)
    await c.publisher.redeploy(ID)
    await c.settle()
    const failed = (await c.store.get(ID))!
    expect(failed).toMatchObject({ status: "failed", liveUrl: c.live.liveUrl })
    expect(failed.liveFiles).toEqual(c.live.liveFiles)
    expect(failureText(failed.error, t)).toBe(text("sitePublishRedeployFailed"))
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(NEW_KEY)
  })

  it("creates one deployment however often Jobs delivers its stage", async () => {
    const c = await liveSite()
    const begun = (await c.publisher.redeploy(ID))!
    await Promise.all([c.publisher.advance(ID, begun.attemptId!), c.publisher.advance(ID, begun.attemptId!)])
    c.jobs.queue.length = 0
    await c.publisher.advance(ID, begun.attemptId!)
    expect(c.redeploys()).toHaveLength(1)
  })

  it("adopts the deployment a delivery that died had created, never making a second", async () => {
    const c = await liveSite()
    const begun = (await c.publisher.redeploy(ID))!
    c.vercel.addDeployment("dpl_died", { projectId: c.live.vercelProjectId!, name: `site-${ID}`, files: c.live.liveFiles!, meta: { appxAttempt: begun.attemptId! } })
    await c.settle()
    expect(c.redeploys()).toHaveLength(0)
    expect((await c.store.get(ID))!).toMatchObject({ step: "building", deploymentId: "dpl_died", uploadFiles: c.live.liveFiles })
  })

  it("is queued again by a later look when its delivery never came", async () => {
    const c = await liveSite()
    const begun = (await c.publisher.redeploy(ID))!
    c.jobs.queue.length = 0
    c.clock.advance(STAGE_LEASE_MS + 1)
    const row = (await c.publisher.refresh(ID))!
    expect(parseStageToken(row.gateStep)).toMatchObject({ stage: "redeploy", kicks: 1, claimed: false })
    expect(c.jobs.queue).toEqual([{ projectId: ID, attemptId: begun.attemptId, delayMs: 0 }])
    await c.settle()
    expect(c.redeploys()).toHaveLength(1)
  })

  it("stops, with no Vercel call, when the site is suspended mid-redeploy", async () => {
    const c = await liveSite()
    const calls = c.vercel.vercelCalls()
    c.deps.services = async () => {
      await c.store.suspend(ID, { by: 1, reason: null, at: new Date(c.clock.now()) })
      return services(NEW_KEY)
    }
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.vercel.vercelCalls()).toBe(calls)
    expect((await c.store.get(ID))!).toMatchObject({ status: "suspended", liveUrl: c.live.liveUrl })
  })

  it("never makes the site's Vercel project, so a teardown after its claim leaves none behind", async () => {
    const c = await liveSite()
    const ensured = c.vercel.calls.ensureProject.length
    c.deps.services = async () => {
      // Between the claim and the first Vercel call.
      await c.publisher.teardown(ID)
      return services(NEW_KEY)
    }
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.vercel.calls.ensureProject.length).toBe(ensured)
    expect(c.vercel.calls.deleteProject).toEqual([`site-${ID}`])
    expect(c.vercel.projects.has(`site-${ID}`)).toBe(false)
    expect(c.vercel.calls.upsertEnv).toHaveLength(1)
    expect(c.redeploys()).toHaveLength(0)
  })

  it("makes no Vercel project call even when it runs to the end", async () => {
    const c = await liveSite()
    const ensured = c.vercel.calls.ensureProject.length
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.vercel.calls.ensureProject.length).toBe(ensured)
    expect(c.redeploys()[0].projectId).toBe(c.live.vercelProjectId)
  })

  it("fails as a redeploy when the watchdog gives up on it before a deployment", async () => {
    const c = await liveSite()
    await c.publisher.redeploy(ID)
    c.jobs.queue.length = 0
    c.clock.advance(PUBLISH_STALE_MS + 1)
    const failed = (await c.publisher.refresh(ID))!
    expect(failed).toMatchObject({ status: "failed", liveUrl: c.live.liveUrl })
    expect(failureText(failed.error, t)).toBe(text("sitePublishRedeployFailed"))
  })

  it("makes no deployment when the site is torn down mid-redeploy", async () => {
    const c = await liveSite()
    const vercel = c.vercel.vercel as VercelSites
    const upsert = vercel.upsertEnv.bind(vercel)
    vercel.upsertEnv = async (...args) => {
      await c.publisher.teardown(ID)
      return upsert(...args)
    }
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.vercel.calls.deleteProject).toEqual([`site-${ID}`])
    expect(c.redeploys()).toHaveLength(0)
    expect((await c.store.get(ID))!.status).toBe("ready")
  })
})

describe("falling back to a full publish", () => {
  it("publishes in full, in the same attempt, when Vercel no longer has the live files", async () => {
    const c = await liveSite()
    c.vercel.uploads.clear()
    const begun = (await c.publisher.redeploy(ID))!
    await c.settle()
    expect(c.vercel.calls.missingFiles.length).toBeGreaterThan(0)
    expect(c.deps.gate).toHaveBeenCalledTimes(1)
    const deployed = c.vercel.calls.createDeployment.at(-1)!
    expect(deployed.meta).toEqual({ appxAttempt: begun.attemptId, appxProject: ID })
    expect((await c.store.get(ID))!).toMatchObject({ attemptId: begun.attemptId, status: "deploying", step: "building" })
    expect(c.lastEnv()).toBe(NEW_KEY)
    const live = await c.ready()
    expect(live.status).toBe("ready")
  })

  it("publishes in full when the row has no Vercel project, rather than make one itself", async () => {
    const c = await liveSite()
    c.store.rows.set(ID, { ...(await c.store.get(ID))!, vercelProjectId: null })
    const ensured = c.vercel.calls.ensureProject.length
    const begun = (await c.publisher.redeploy(ID))!
    await c.settle()
    expect(c.redeploys()).toHaveLength(0)
    expect(c.deps.gate).toHaveBeenCalledTimes(1)
    // The full publish's upload stage makes it, under the guards a publish has.
    expect(c.vercel.calls.ensureProject.length).toBe(ensured + 1)
    expect(c.vercel.calls.createDeployment.at(-1)!.meta.appxAttempt).toBe(begun.attemptId)
  })

  it("publishes in full when there's no record of the live files", async () => {
    const c = await liveSite()
    await c.store.rows.set(ID, { ...(await c.store.get(ID))!, liveFiles: null })
    const begun = (await c.publisher.redeploy(ID))!
    await c.settle()
    expect(c.redeploys()).toHaveLength(0)
    expect(c.deps.gate).toHaveBeenCalledTimes(1)
    expect(c.vercel.calls.createDeployment.at(-1)!.meta.appxAttempt).toBe(begun.attemptId)
    expect(c.lastEnv()).toBe(NEW_KEY)
  })

  it("never publishes in full while the agent is building: it fails, keeps the change, and starts no check", async () => {
    const c = await liveSite()
    await c.store.rows.set(ID, { ...(await c.store.get(ID))!, liveFiles: null })
    c.deps.agentBusy = async () => true
    const begun = (await c.publisher.redeploy(ID))!
    await c.settle()
    expect(c.deps.gate).not.toHaveBeenCalled()
    expect(c.deps.openVm).not.toHaveBeenCalled()
    expect(c.deps.refreshGenerated).not.toHaveBeenCalled()
    expect(c.vercel.calls.createDeployment.at(-1)!.meta.appxAttempt).not.toBe(begun.attemptId)
    const failed = (await c.store.get(ID))!
    expect(failed).toMatchObject({ status: "failed", attemptId: begun.attemptId, liveUrl: c.live.liveUrl, envStale: true })
    expect(failureText(failed.error, t)).toBe(text("sitePublishRedeployFailed"))
    // No redeploy follows the failure: the owner's next publish carries the change.
    expect(c.jobs.queue).toEqual([])
  })

  it("never publishes in full while the agent is building, when Vercel no longer has the live files", async () => {
    const c = await liveSite()
    c.vercel.uploads.clear()
    c.deps.agentBusy = async () => true
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.deps.gate).not.toHaveBeenCalled()
    const failed = (await c.store.get(ID))!
    expect(failed).toMatchObject({ status: "failed", liveUrl: c.live.liveUrl, envStale: true })
    expect(c.jobs.queue).toEqual([])
  })
})

describe("the badge and the drafts (P8-R7, Ruling DRAFTS)", () => {
  /** A site that went live on Pro without the badge, whose owner is then on Free, and whose credential then changes. */
  async function liveWithoutBadge() {
    let plan: PlanId = "pro"
    let current = services(OLD_KEY)
    const c = publisherHarness({ services: async () => current, ownerPlan: async () => plan })
    c.seed({ badge: false })
    await c.goLive(PRO_USER)
    const live = (await c.store.get(ID))!
    expect(live.liveFiles!.map((file) => file.file)).not.toContain(BADGE_PATH)
    plan = "free"
    current = services(NEW_KEY)
    vi.mocked(c.deps.gate).mockClear()
    vi.mocked(c.deps.openVm).mockClear()
    const stored = c.deps.siteFiles
    /** The owner edits the stored files after the live publish. */
    const editDrafts = () => {
      c.deps.siteFiles = async (projectId) => [...(await stored(projectId)), { path: "app/(marketing)/about/page.tsx", content: "export default function About() {\n  return <main>New</main>\n}\n" }]
    }
    return { ...c, live, editDrafts }
  }

  it("records a fingerprint of the stored files the publish shipped", async () => {
    const c = await liveWithoutBadge()
    expect(c.live.filesFingerprint).toMatch(/^[0-9a-f]{64}$/)
  })

  it("publishes in full when the owner's plan shows the badge and the live files lack it", async () => {
    const c = await liveWithoutBadge()
    const begun = (await c.publisher.redeploy(ID))!
    await c.settle()
    expect(c.vercel.calls.createDeployment.filter((call) => call.meta.appxReason === "credentials")).toHaveLength(0)
    expect(c.deps.gate).toHaveBeenCalledTimes(1)
    const deployed = c.vercel.calls.createDeployment.at(-1)!
    expect(deployed.meta.appxAttempt).toBe(begun.attemptId)
    expect(deployed.files.map((file) => file.file)).toContain(BADGE_PATH)
    expect(c.vercel.calls.upsertEnv.at(-1)!.vars.find((v) => v.key === "OPENAI_API_KEY")?.value).toBe(NEW_KEY)
  })

  it("doesn't publish drafts: when the stored files changed, it marks the env stale and ends, with nothing published", async () => {
    const c = await liveWithoutBadge()
    c.editDrafts()
    const deployments = c.vercel.calls.createDeployment.length
    const begun = (await c.publisher.redeploy(ID))!
    await c.settle()
    expect(c.deps.gate).not.toHaveBeenCalled()
    expect(c.deps.openVm).not.toHaveBeenCalled()
    expect(c.vercel.calls.createDeployment).toHaveLength(deployments)
    const ended = (await c.store.get(ID))!
    expect(ended).toMatchObject({ status: "failed", attemptId: begun.attemptId, liveUrl: c.live.liveUrl, envStale: true })
    expect(ended.liveFiles).toEqual(c.live.liveFiles)
    expect(failureText(ended.error, t)).toBe(text("sitePublishRedeployFailed"))
    // No redeploy follows: the owner's next publish carries the env.
    expect(c.jobs.queue).toEqual([])
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(NEW_KEY)
  })

  it("doesn't publish drafts for the other fallbacks either: no record of the live files, or Vercel lost them", async () => {
    for (const lose of [
      (c: Awaited<ReturnType<typeof liveSite>>) => c.store.rows.set(ID, { ...c.store.rows.get(ID)!, liveFiles: null }),
      (c: Awaited<ReturnType<typeof liveSite>>) => c.vercel.uploads.clear(),
    ]) {
      const c = await liveSite()
      lose(c)
      const stored = c.deps.siteFiles
      c.deps.siteFiles = async (projectId) => [...(await stored(projectId)), { path: "app/(marketing)/about/page.tsx", content: "export default function About() {\n  return <main>New</main>\n}\n" }]
      const deployments = c.vercel.calls.createDeployment.length
      await c.publisher.redeploy(ID)
      await c.settle()
      expect(c.deps.gate).not.toHaveBeenCalled()
      expect(c.vercel.calls.createDeployment).toHaveLength(deployments)
      expect((await c.store.get(ID))!).toMatchObject({ status: "failed", liveUrl: c.live.liveUrl, envStale: true })
      expect(c.jobs.queue).toEqual([])
    }
  })

  it("counts the stored files as changed when no fingerprint was recorded", async () => {
    const c = await liveSite()
    c.store.rows.set(ID, { ...c.store.rows.get(ID)!, liveFiles: null, filesFingerprint: null })
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.deps.gate).not.toHaveBeenCalled()
    expect((await c.store.get(ID))!).toMatchObject({ status: "failed", envStale: true })
  })

  it("forgets the fingerprint when a publish fails or is stopped, since the live files aren't the ones it took", async () => {
    const c = await liveSite()
    vi.mocked(c.deps.gate).mockResolvedValue({ ok: false, step: "build", output: "Type error" } as never)
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect((await c.store.get(ID))!).toMatchObject({ status: "failed", filesFingerprint: null })

    const stopped = await liveSite()
    await stopped.publisher.start(SITE_PROJECT, FREE_USER)
    await stopped.settle()
    expect((await stopped.store.get(ID))!.filesFingerprint).toMatch(/^[0-9a-f]{64}$/)
    await stopped.store.stopAttempt(ID)
    expect((await stopped.store.get(ID))!.filesFingerprint).toBeNull()
  })

  it("redeploys the live files as before on Pro, or when they carry the badge", async () => {
    const c = await liveWithoutBadge()
    c.deps.ownerPlan = async () => "pro"
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.vercel.calls.createDeployment.filter((call) => call.meta.appxReason === "credentials")).toHaveLength(1)
    expect(c.deps.gate).not.toHaveBeenCalled()

    const free = await liveSite()
    await free.publisher.redeploy(ID)
    await free.settle()
    expect(free.redeploys()).toHaveLength(1)
    expect(free.deps.gate).not.toHaveBeenCalled()
  })
})

describe("a running publish", () => {
  it("that has synced already: marks the env stale, then redeploys once it finishes", async () => {
    const c = await liveSite()
    c.setServices(services(OLD_KEY))
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.setServices(services(NEW_KEY))
    expect(await c.publisher.redeploy(ID)).toBeNull()
    expect((await c.store.get(ID))!.envStale).toBe(true)
    expect(c.jobs.queue).toEqual([])
    expect(c.redeploys()).toHaveLength(0)

    await c.ready()
    expect(c.jobs.queue).toHaveLength(1)
    await c.settle()
    expect(c.redeploys()).toHaveLength(1)
    expect(c.lastEnv()).toBe(NEW_KEY)
    expect((await c.store.get(ID))!.envStale).toBe(false)
    await c.ready()
    expect(c.jobs.queue).toEqual([])
    expect(c.redeploys()).toHaveLength(1)
  })

  it("that hasn't synced yet: carries the change itself, and no redeploy follows", async () => {
    const c = await liveSite()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    expect(await c.publisher.redeploy(ID)).toBeNull()
    expect((await c.store.get(ID))!.envStale).toBe(true)
    await c.settle()
    expect(c.lastEnv()).toBe(NEW_KEY)
    expect((await c.store.get(ID))!.envStale).toBe(false)
    await c.ready()
    expect(c.jobs.queue).toEqual([])
    expect(c.redeploys()).toHaveLength(0)
  })

  it("that fails before it syncs: redeploys the live files after it", async () => {
    const c = await liveSite()
    vi.mocked(c.deps.gate).mockResolvedValue({ ok: false, step: "build", output: "Type error" } as never)
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.publisher.redeploy(ID)
    await c.settle()
    expect(c.redeploys()).toHaveLength(1)
    expect(c.redeploys()[0].files).toEqual(c.live.liveFiles)
    expect(c.lastEnv()).toBe(NEW_KEY)
  })
})

describe("whether the live env would change (env_fingerprint)", () => {
  it("records what each publish synced, so the same values change nothing and new ones do", async () => {
    const c = await liveSite()
    c.setServices(services(OLD_KEY))
    expect((await c.store.get(ID))!.envFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(await c.publisher.envChanged(ID)).toBe(false)
    expect(JSON.stringify(await c.store.get(ID))).not.toContain(OLD_KEY)

    c.setServices(services(NEW_KEY))
    expect(await c.publisher.envChanged(ID)).toBe(true)
    // A host or a secret's name the site's code reads changes it too.
    c.setServices({ ...services(OLD_KEY), allowedHosts: ["api.openai.com", "api.stripe.com"] })
    expect(await c.publisher.envChanged(ID)).toBe(true)
    c.setServices({ ...services(OLD_KEY), secretNames: [] })
    expect(await c.publisher.envChanged(ID)).toBe(true)
  })

  it("records what a redeploy synced", async () => {
    const c = await liveSite()
    expect(await c.publisher.envChanged(ID)).toBe(true)
    await c.publisher.redeploy(ID)
    await c.settle()
    await c.ready()
    expect(await c.publisher.envChanged(ID)).toBe(false)
  })

  it("counts as changed when unknown: never synced, a failed publish, a stopped one, or no sites team", async () => {
    const fresh = publisherHarness()
    expect(await fresh.publisher.envChanged(ID)).toBe(true)

    const c = await liveSite()
    c.setServices(services(OLD_KEY))
    vi.mocked(c.deps.gate).mockResolvedValue({ ok: false, step: "build", output: "Type error" } as never)
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect((await c.store.get(ID))!).toMatchObject({ status: "failed", envFingerprint: null })
    expect(await c.publisher.envChanged(ID)).toBe(true)

    const stopped = await liveSite()
    stopped.setServices(services(OLD_KEY))
    await stopped.store.stopAttempt(ID)
    expect(await stopped.publisher.envChanged(ID)).toBe(false)
    await stopped.publisher.start(SITE_PROJECT, FREE_USER)
    await stopped.store.stopAttempt(ID)
    expect(await stopped.publisher.envChanged(ID)).toBe(true)

    const unconfigured = await liveSite()
    unconfigured.setServices(services(OLD_KEY))
    unconfigured.deps.sites = () => null
    expect(await unconfigured.publisher.envChanged(ID)).toBe(true)
  })
})

describe("coalescing and the daily cap", () => {
  it("makes one redeploy of several changes in a row", async () => {
    const c = await liveSite()
    expect(await c.publisher.redeploy(ID)).not.toBeNull()
    expect(await c.publisher.redeploy(ID)).toBeNull()
    expect(await c.publisher.redeploy(ID)).toBeNull()
    await c.settle()
    await c.ready()
    expect(c.jobs.queue).toEqual([])
    expect(c.redeploys()).toHaveLength(1)
    expect((await c.store.get(ID))!).toMatchObject({ envStale: false, redeployCount: 1 })
  })

  it("makes one redeploy of two changes at once: the loser takes its count back and marks the env", async () => {
    const c = await liveSite()
    const uncount = vi.spyOn(c.store, "uncountRedeploy")
    const results = await Promise.all([c.publisher.redeploy(ID), c.publisher.redeploy(ID)])
    expect(results.filter((row) => row !== null)).toHaveLength(1)
    expect(uncount).toHaveBeenCalledTimes(1)
    expect(await c.store.get(ID)).toMatchObject({ status: "deploying", envStale: true, redeployCount: 1 })
    expect(c.jobs.queue).toHaveLength(1)
    await c.settle()
    await c.ready()
    expect(c.redeploys()).toHaveLength(1)
    expect(c.jobs.queue).toEqual([])
  })

  it("refuses the owner's publish while a redeploy runs, and doesn't count it", async () => {
    const c = await liveSite()
    await c.publisher.redeploy(ID)
    const usage = new Map(c.store.usage)
    const error = await c.publisher.start(SITE_PROJECT, FREE_USER).catch((cause: unknown) => cause)
    expect(error).toMatchObject({ key: "sitePublishRunning", status: 409 })
    expect(c.store.usage).toEqual(usage)
    expect(parseStageToken((await c.store.get(ID))!.gateStep)).toMatchObject({ stage: "redeploy" })
  })

  it(`redeploys at most ${REDEPLOY_DAILY_LIMIT} times a UTC day, then leaves the change for the next publish`, async () => {
    const c = await liveSite()
    expect(REDEPLOY_DAILY_LIMIT).toBe(10)
    c.store.rows.set(ID, { ...(await c.store.get(ID))!, redeployDay: TODAY, redeployCount: REDEPLOY_DAILY_LIMIT })
    expect(await c.publisher.redeploy(ID)).toBeNull()
    expect(c.jobs.queue).toEqual([])
    expect(await c.store.get(ID)).toMatchObject({ envStale: true, redeployCount: REDEPLOY_DAILY_LIMIT })
    expect(errorLog).toHaveBeenCalled()
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(NEW_KEY)

    // The next owner publish carries it.
    await c.goLive()
    expect(c.lastEnv()).toBe(NEW_KEY)
    expect((await c.store.get(ID))!.envStale).toBe(false)
    expect(c.redeploys()).toHaveLength(0)

    // A new day counts again from one.
    c.clock.advance(24 * 60 * 60_000)
    expect(await c.publisher.redeploy(ID)).not.toBeNull()
    expect(await c.store.get(ID)).toMatchObject({ redeployCount: 1 })
    expect((await c.store.get(ID))!.redeployDay).not.toBe(TODAY)
  })
})
