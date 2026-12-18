import { readFileSync } from "node:fs"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  startJobRun: vi.fn(),
  jobTimeoutSeconds: vi.fn(() => 300),
  activeBuild: vi.fn(),
  sync: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  openForBuild: vi.fn(),
  runGateStep: vi.fn(),
  listSiteFiles: vi.fn(),
  refreshGeneratedSiteFiles: vi.fn(),
  siteRuntimeSecrets: vi.fn(),
  /** What each `db.select()` chain answers, in turn. */
  selects: [] as unknown[][],
  teardownCalls: [] as string[],
  releaseAndForget: vi.fn(),
}))

vi.mock("@/lib/jobs", () => ({ startJobRun: mocks.startJobRun, jobTimeoutSeconds: mocks.jobTimeoutSeconds }))
vi.mock("@/lib/agent/builds", () => ({ activeBuild: mocks.activeBuild }))
vi.mock("@/lib/site-sandbox/runner", () => ({
  getSiteRunner: () => ({ sync: mocks.sync, list: mocks.list, remove: mocks.remove, openForBuild: mocks.openForBuild }),
}))
vi.mock("@/lib/agent/web/quality-gate", () => ({ runGateStep: mocks.runGateStep }))
vi.mock("@/lib/generated-site/store", () => ({ listSiteFiles: mocks.listSiteFiles }))
vi.mock("@/lib/generated-site/refresh", () => ({ refreshGeneratedSiteFiles: mocks.refreshGeneratedSiteFiles }))
vi.mock("@/lib/site-sandbox/secrets", () => ({ siteRuntimeSecrets: mocks.siteRuntimeSecrets }))
vi.mock("@/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db")>()
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") {
            const result = mocks.selects.shift() ?? []
            return (resolve: (value: unknown) => void) => resolve(result)
          }
          return () => chain()
        },
      },
    )
  return { ...real, db: { select: () => chain() } }
})

import { PLANNER_HARD_STOP_MS } from "@/lib/agent/turn-budget"
import {
  deleteSiteHosting,
  PLANNER_PENDING_MS,
  productionSiteDeps,
  productionSitePublisher,
  SITE_PUBLISH_MAX_DURATION_S,
  SITE_PUBLISH_PATH,
  STAGE_LEASE_MS,
} from "@/lib/publish/site/publish"
import { BADGE_PATH } from "@/lib/generated-site/badge-marks"
import { siteTemplateBinaryFiles, siteTemplateFiles } from "@/lib/generated-site/template-files"
import { isPublishedPath } from "@/lib/publish/site/bundle"
import { dbSitePublishStore } from "@/lib/publish/site/store"

import { SITE_PLAN, SITE_PROJECT } from "./fixtures"

const ID = SITE_PROJECT.id
const ATTEMPT = "22222222-2222-4222-8222-222222222222"
const SITES = { SITES_VERCEL_TOKEN: "t", SITES_VERCEL_TEAM_ID: "team", SITES_HOLDING_PROJECT: "prj_h" }

beforeEach(() => {
  for (const mock of [mocks.startJobRun, mocks.activeBuild, mocks.sync, mocks.list, mocks.remove, mocks.openForBuild, mocks.runGateStep, mocks.listSiteFiles]) mock.mockReset()
  mocks.jobTimeoutSeconds.mockReturnValue(300)
  mocks.startJobRun.mockResolvedValue("run_1")
  mocks.listSiteFiles.mockResolvedValue([{ path: "app/page.tsx", content: "x" }])
  mocks.sync.mockResolvedValue(true)
  mocks.list.mockResolvedValue([])
  mocks.remove.mockResolvedValue(true)
  mocks.runGateStep.mockResolvedValue({ ok: true })
  mocks.selects = []
  for (const [key, value] of Object.entries(SITES)) vi.stubEnv(key, value)
})

afterEach(() => vi.unstubAllEnvs())

describe("the route's time budget", () => {
  it("keeps a stage's claim longer than the route may run", () => {
    expect(STAGE_LEASE_MS).toBeGreaterThan(SITE_PUBLISH_MAX_DURATION_S * 1000)
  })

  it("has the route's maxDuration as the shared constant", () => {
    const source = readFileSync(path.join(process.cwd(), "app/api/jobs/site-publish/route.ts"), "utf8")
    const match = /export const maxDuration = (\d+)\b/.exec(source)
    expect(match).not.toBeNull()
    expect(Number(match![1])).toBe(SITE_PUBLISH_MAX_DURATION_S)
  })

  it("is the path Task 6's tracing includes key on", () => {
    expect(SITE_PUBLISH_PATH).toBe("/api/jobs/site-publish")
  })
})

describe("productionSiteDeps", () => {
  it("queues a stage as a Jobs run of the site-publish route, after the delay, within the route's budget", async () => {
    await productionSiteDeps().enqueue(ID, ATTEMPT, 15_000)
    expect(mocks.startJobRun).toHaveBeenCalledWith({
      path: "/api/jobs/site-publish",
      body: { projectId: ID, attemptId: ATTEMPT },
      retries: expect.any(Number),
      delaySeconds: 15,
      timeoutSeconds: SITE_PUBLISH_MAX_DURATION_S,
    })
    await productionSiteDeps().enqueue(ID, ATTEMPT)
    expect(mocks.startJobRun.mock.calls[1][0]).toMatchObject({ delaySeconds: 0 })
    await productionSiteDeps().enqueue(ID, ATTEMPT, 1_200)
    expect(mocks.startJobRun.mock.calls[2][0]).toMatchObject({ delaySeconds: 2 })
  })

  it("caps the Jobs timeout at the route's maxDuration when JOBS_TIMEOUT_SECONDS is raised", async () => {
    mocks.jobTimeoutSeconds.mockReturnValue(3600)
    await productionSiteDeps().enqueue(ID, ATTEMPT)
    expect(mocks.startJobRun.mock.calls[0][0].timeoutSeconds).toBe(SITE_PUBLISH_MAX_DURATION_S)
    mocks.jobTimeoutSeconds.mockReturnValue(120)
    await productionSiteDeps().enqueue(ID, ATTEMPT)
    expect(mocks.startJobRun.mock.calls[1][0].timeoutSeconds).toBe(120)
  })

  it("queues a look as its own delivery, a lease later", async () => {
    await productionSiteDeps().enqueue(ID, ATTEMPT, STAGE_LEASE_MS, true)
    expect(mocks.startJobRun).toHaveBeenCalledWith({
      path: "/api/jobs/site-publish",
      body: { projectId: ID, attemptId: ATTEMPT, look: true },
      retries: expect.any(Number),
      delaySeconds: STAGE_LEASE_MS / 1000,
      timeoutSeconds: SITE_PUBLISH_MAX_DURATION_S,
    })
  })

  it("lets a Jobs error carry its status", async () => {
    const error = Object.assign(new Error("CloudHike Jobs answered 429"), { status: 429 })
    mocks.startJobRun.mockRejectedValue(error)
    await expect(productionSiteDeps().enqueue(ID, ATTEMPT)).rejects.toMatchObject({ status: 429 })
  })

  it("writes the stored files into the VM before the gate's build step", async () => {
    const order: string[] = []
    mocks.sync.mockImplementation(async () => (order.push("sync"), true))
    mocks.runGateStep.mockImplementation(async () => (order.push("gate"), { ok: true }))
    expect(await productionSiteDeps().gate(ID, SITE_PLAN)).toEqual({ ok: true })
    expect(mocks.sync).toHaveBeenCalledWith(ID, [{ path: "app/page.tsx", content: "x" }])
    expect(mocks.runGateStep).toHaveBeenCalledWith(ID, "build", { build: true, plan: SITE_PLAN })
    expect(order).toEqual(["sync", "gate"])
  })

  it("removes a safe site file the VM still has when the store and the template don't, before the build", async () => {
    const order: string[] = []
    mocks.list.mockResolvedValue([
      "app/page.tsx",
      "app/layout.tsx",
      "app/globals.css",
      "components/old-hero.tsx",
      "lib/utils.ts",
      "appx/launcher.mjs",
      "node_modules/left/index.js",
      ".next/server/page.js",
    ])
    mocks.sync.mockImplementation(async () => (order.push("sync"), true))
    mocks.remove.mockImplementation(async () => (order.push("remove"), true))
    mocks.runGateStep.mockImplementation(async () => (order.push("gate"), { ok: true }))
    expect(await productionSiteDeps().gate(ID, SITE_PLAN)).toEqual({ ok: true })
    expect(mocks.sync).toHaveBeenCalledWith(ID, [{ path: "app/page.tsx", content: "x" }])
    expect(mocks.remove).toHaveBeenCalledWith(ID, ["components/old-hero.tsx"])
    expect(order).toEqual(["sync", "remove", "gate"])
  })

  it("says the VM was lost when a stale file can't be removed, and does not build", async () => {
    mocks.list.mockResolvedValue(["components/old-hero.tsx"])
    mocks.remove.mockResolvedValue(false)
    expect(await productionSiteDeps().gate(ID, SITE_PLAN)).toEqual({ ok: false, vmLost: true })
    expect(mocks.runGateStep).not.toHaveBeenCalled()
  })

  it("says the VM was lost when it can't take the files, so the publish opens it again", async () => {
    mocks.sync.mockResolvedValue(false)
    expect(await productionSiteDeps().gate(ID, SITE_PLAN)).toEqual({ ok: false, vmLost: true })
    mocks.sync.mockRejectedValue(new Error("gone"))
    expect(await productionSiteDeps().gate(ID, SITE_PLAN)).toEqual({ ok: false, vmLost: true })
    expect(mocks.runGateStep).not.toHaveBeenCalled()
  })

  it("opens the VM on the build allowance", async () => {
    mocks.openForBuild.mockResolvedValue("starting")
    expect(await productionSiteDeps().openVm(ID, 7)).toBe("starting")
    expect(mocks.openForBuild).toHaveBeenCalledWith({ projectId: ID, userId: 7 })
  })

  it("sends the live owner secret", async () => {
    mocks.siteRuntimeSecrets.mockResolvedValue({ APPX_OWNER_SECRET: "s" })
    expect(await productionSiteDeps().runtimeSecrets(ID)).toEqual({ APPX_OWNER_SECRET: "s" })
    expect(mocks.siteRuntimeSecrets).toHaveBeenCalledWith(ID, "live")
  })

  describe("agentBusy", () => {
    const ago = (ms: number) => new Date(Date.now() - ms)

    it("is true while a build is active, without reading the chat", async () => {
      mocks.activeBuild.mockResolvedValue({ id: "b1" })
      expect(await productionSiteDeps().agentBusy(ID)).toBe(true)
      expect(mocks.selects).toEqual([])
    })

    it("is true while the chat's latest message is the person's and recent: a planner turn is pending or running", async () => {
      mocks.activeBuild.mockResolvedValue(null)
      mocks.selects.push([{ role: "user", createdAt: ago(60_000) }])
      expect(await productionSiteDeps().agentBusy(ID)).toBe(true)
      mocks.selects.push([{ role: "user", createdAt: ago(PLANNER_PENDING_MS - 5_000) }])
      expect(await productionSiteDeps().agentBusy(ID)).toBe(true)
    })

    it("is false once the agent answered, for an empty chat, and for a person's message older than the bound", async () => {
      mocks.activeBuild.mockResolvedValue(null)
      mocks.selects.push([{ role: "assistant", createdAt: ago(1_000) }])
      expect(await productionSiteDeps().agentBusy(ID)).toBe(false)
      mocks.selects.push([])
      expect(await productionSiteDeps().agentBusy(ID)).toBe(false)
      mocks.selects.push([{ role: "user", createdAt: ago(PLANNER_PENDING_MS + 1_000) }])
      expect(await productionSiteDeps().agentBusy(ID)).toBe(false)
    })

    it("bounds a pending turn by more than the planner's hard stop", () => {
      expect(PLANNER_PENDING_MS).toBeGreaterThan(PLANNER_HARD_STOP_MS)
    })
  })

  it("refreshes the generated files and reads the stored ones", async () => {
    await productionSiteDeps().refreshGenerated(ID)
    expect(mocks.refreshGeneratedSiteFiles).toHaveBeenCalledWith(ID)
    expect(await productionSiteDeps().siteFiles(ID)).toEqual([{ path: "app/page.tsx", content: "x" }])
  })

  it("ships the template's text files and only its published binary ones", () => {
    const template = productionSiteDeps().template()
    expect(template.text).toEqual(siteTemplateFiles())
    expect(template.binary).toEqual(siteTemplateBinaryFiles().filter((file) => isPublishedPath(file.path)))
    expect(template.text.some((file) => file.path === BADGE_PATH)).toBe(false)
  })

  it("reads the owner's plan, the built pages, and only a website as the project", async () => {
    mocks.selects.push([{ plan: "pro" }])
    expect(await productionSiteDeps().ownerPlan(ID)).toBe("pro")
    mocks.selects.push([])
    expect(await productionSiteDeps().ownerPlan(ID)).toBeNull()
    mocks.selects.push([{ count: 3 }])
    expect(await productionSiteDeps().builtPages(ID)).toBe(3)
    mocks.selects.push([SITE_PROJECT])
    expect(await productionSiteDeps().loadProject(ID)).toEqual(SITE_PROJECT)
    mocks.selects.push([{ ...SITE_PROJECT, platform: "ios-android" }])
    expect(await productionSiteDeps().loadProject(ID)).toBeNull()
  })

  it("has the sites team only when it's configured, and one client per config", () => {
    const deps = productionSiteDeps()
    const first = deps.sites()
    expect(first?.config).toMatchObject({ teamId: "team", holdingProject: "prj_h" })
    expect(deps.sites()).toBe(first)
    vi.stubEnv("SITES_VERCEL_TOKEN", "")
    vi.stubEnv("VERCEL_TOKEN", "")
    expect(deps.sites()).toBeNull()
  })

  it("makes a new client when the protected projects change", () => {
    const deps = productionSiteDeps()
    const first = deps.sites()
    vi.stubEnv("APPXPROMPT_VERCEL_PROJECTS", "prj_prod")
    const second = deps.sites()
    expect(second).not.toBe(first)
    expect(second?.config.protectedProjects.has("prj_prod")).toBe(true)
  })

  it("publishes only with the sites team and AppxPrompt's public address", () => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "key")
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    expect(productionSiteDeps().publishingAvailable()).toBe(true)
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000")
    expect(productionSiteDeps().publishingAvailable()).toBe(false)
  })

  it("makes 4-character suffixes", () => {
    expect(productionSiteDeps().randomSuffix()).toMatch(/^[a-z0-9]{4}$/)
  })
})

describe("productionSitePublisher", () => {
  it("is made once", () => {
    expect(productionSitePublisher()).toBe(productionSitePublisher())
  })
})

describe("deleteSiteHosting", () => {
  it("takes the site down, then holds its name for the owner and forgets the row", async () => {
    const order: string[] = []
    const teardown = vi.spyOn(productionSitePublisher(), "teardown").mockImplementation(async () => void order.push("teardown"))
    const release = vi.spyOn(dbSitePublishStore, "releaseAndForget").mockImplementation(async () => void order.push("release"))
    try {
      await deleteSiteHosting(ID, 7)
      expect(teardown).toHaveBeenCalledWith(ID)
      expect(release).toHaveBeenCalledWith(ID, 7, expect.any(Date))
      expect(order).toEqual(["teardown", "release"])
    } finally {
      teardown.mockRestore()
      release.mockRestore()
    }
  })

  it("keeps the row when the site couldn't be taken down, so deleting can be tried again", async () => {
    const teardown = vi.spyOn(productionSitePublisher(), "teardown").mockRejectedValue(new Error("Vercel down"))
    const release = vi.spyOn(dbSitePublishStore, "releaseAndForget").mockResolvedValue()
    try {
      await expect(deleteSiteHosting(ID, 7)).rejects.toThrow("Vercel down")
      expect(release).not.toHaveBeenCalled()
    } finally {
      teardown.mockRestore()
      release.mockRestore()
    }
  })
})
