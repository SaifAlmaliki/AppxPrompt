import { beforeEach, describe, expect, it, vi } from "vitest"

import type { AgentEvent, AppPlan } from "@/lib/agent-protocol"
import type { SiteFile } from "@/lib/generated-site/files"
import type { SitePlan } from "@/lib/site-protocol"

const tables = vi.hoisted(() => ({
  cloudhikeConnections: { name: "cloudhikeConnections", userId: "userId" },
  projectBackends: { name: "projectBackends", projectId: "projectId", state: "state", updatedAt: "updatedAt" },
  projects: { name: "projects", id: "id", plan: "plan", userId: "userId" },
  screens: { name: "screens", code: "code", projectId: "projectId" },
}))

const mocks = vi.hoisted(() => ({
  plan: null as unknown,
  screens: [] as { code: string | null }[],
  siteFiles: [] as SiteFile[],
  mergePlan: vi.fn(),
  mergeSitePlan: vi.fn(),
  siteBackendChanged: vi.fn(),
  prepareAppDatabase: vi.fn(),
  findProject: vi.fn(),
  createProject: vi.fn(),
}))

function rowsOf(table: unknown) {
  if (table === tables.projectBackends) {
    return [{ projectId: "p", state: "provisioning", updatedAt: new Date(), services: [], cloudhikeProjectId: null, cloudhikeProjectSlug: null, error: null }]
  }
  if (table === tables.cloudhikeConnections) return [{ userId: 7, accessToken: "token", mcpUrl: "https://mcp", apiUrl: "https://api" }]
  if (table === tables.projects) return [{ plan: mocks.plan }]
  if (table === tables.screens) return mocks.screens
  return []
}

vi.mock("@/db", () => {
  const where = (table: unknown) => {
    const result = Promise.resolve(rowsOf(table))
    return Object.assign(result, { returning: async () => rowsOf(table) })
  }
  return {
    ...tables,
    db: {
      select: () => ({ from: (table: unknown) => ({ where: () => where(table) }) }),
      update: (table: unknown) => ({ set: () => ({ where: () => where(table) }) }),
      delete: () => ({ where: async () => [] }),
    },
  }
})
vi.mock("@/lib/cloudhike/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/cloudhike/client")>()
  const services = [
    { type: "postgres", status: "ready" },
    { type: "auth", status: "ready" },
  ]
  class CloudHikeClient {
    findProject = mocks.findProject
    createProject = mocks.createProject
    getProject = async () => ({ project: { id: "ch1", slug: "slug" }, services })
    deployServices = async () => {}
    getEnvironment = async () => ({ AUTH_URL: "https://auth.example", AUTH_PUBLISHABLE_KEY: "pk_1", DATABASE_URL: "postgres://secret" })
  }
  return { ...original, CloudHikeClient }
})
vi.mock("@/lib/generated-site/store", () => ({ listSiteFiles: async () => mocks.siteFiles }))
vi.mock("@/lib/generated-site/refresh", () => ({ siteBackendChanged: mocks.siteBackendChanged }))
vi.mock("@/lib/agent/changes", () => ({ mergePlan: mocks.mergePlan }))
vi.mock("@/lib/agent/web/site-plan", () => ({ mergeSitePlan: mocks.mergeSitePlan }))
vi.mock("@/lib/cloudhike/gateway", () => ({ closeAppConnection: vi.fn(), prepareAppDatabase: mocks.prepareAppDatabase }))
vi.mock("@/lib/cloudhike/crypto", () => ({ seal: (value: string) => value, unseal: (value: string) => value }))
vi.mock("@/lib/services/server-key", () => ({ rotateServerKey: vi.fn() }))
vi.mock("@/lib/i18n/server", () => ({ chatLocale: () => "en", translatorFor: () => (key: string) => key }))

import type { Project } from "@/db"
import { setUpBackend } from "@/lib/cloudhike/backend"

import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const BACKEND = { apiPath: `/api/apps/${PROJECT}`, authUrl: "https://auth.example", authKey: "pk_1", services: ["postgres", "auth"] }
const APP_PLAN = { appName: "Habit Tracker", screens: [], collections: [] } as unknown as AppPlan
const SITE_PLAN: SitePlan = { ...SITE_PLAN_FIXTURE, siteName: "  Harbour   Physio\tand Sports Clinic of Leith  " }
const SITE_FILES: SiteFile[] = [{ path: "lib/site-config.ts", content: "export const x = 1" }]

function project(platform: Project["platform"], plan: AppPlan | SitePlan): Project {
  return { id: PROJECT, userId: 7, platform, plan, title: "Untitled project", chatLocale: "en" } as unknown as Project
}

async function run(target: Project) {
  const events: AgentEvent[] = []
  const result = await setUpBackend(target, { emit: (event) => events.push(event) })
  return { result, events, types: events.map((event) => event.type) }
}

beforeEach(() => {
  mocks.screens = []
  mocks.siteFiles = []
  mocks.mergePlan.mockReset()
  mocks.mergePlan.mockImplementation(async (_id: string, changes: Partial<AppPlan>) => ({ ...APP_PLAN, ...changes }))
  mocks.mergeSitePlan.mockReset()
  mocks.mergeSitePlan.mockImplementation(async (_id: string, changes: Partial<SitePlan>) => ({ ...SITE_PLAN, ...changes }))
  mocks.siteBackendChanged.mockReset()
  mocks.siteBackendChanged.mockResolvedValue(SITE_FILES)
  mocks.prepareAppDatabase.mockReset()
  mocks.prepareAppDatabase.mockResolvedValue({ skippedUnique: [] })
  mocks.findProject.mockReset()
  mocks.findProject.mockResolvedValue({ id: "ch1", name: "x", slug: "slug" })
  mocks.createProject.mockReset()
})

describe("setUpBackend for a website", () => {
  beforeEach(() => {
    mocks.plan = SITE_PLAN
  })

  it("saves the backend into the site plan and says so with site-plan", async () => {
    const { result, events, types } = await run(project("web", SITE_PLAN))
    expect(result.ok).toBe(true)
    expect(mocks.mergeSitePlan).toHaveBeenCalledWith(PROJECT, { backend: BACKEND })
    expect(mocks.mergePlan).not.toHaveBeenCalled()
    expect(types).not.toContain("plan")
    const sitePlan = events.find((event) => event.type === "site-plan")
    expect(sitePlan).toEqual({ type: "site-plan", plan: { ...SITE_PLAN, backend: BACKEND } })
    expect(result.ok && result.plan).toEqual({ ...SITE_PLAN, backend: BACKEND })
  })

  it("refreshes the generated files after saving the backend, and sends the ones it wrote", async () => {
    const { events } = await run(project("web", SITE_PLAN))
    expect(mocks.siteBackendChanged).toHaveBeenCalledWith(PROJECT, "set-up")
    expect(mocks.siteBackendChanged.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.mergeSitePlan.mock.invocationCallOrder[0])
    expect(events).toContainEqual({ type: "site-files", put: SITE_FILES, removed: [] })
  })

  it("sends no site-files when no generated file changed", async () => {
    mocks.siteBackendChanged.mockResolvedValue([])
    const { types } = await run(project("web", SITE_PLAN))
    expect(types).not.toContain("site-files")
    expect(types).toContain("site-plan")
  })

  it("creates the website's tables from its collections", async () => {
    await run(project("web", SITE_PLAN))
    expect(mocks.prepareAppDatabase).toHaveBeenCalledWith(expect.anything(), SITE_PLAN.collections)
  })

  it("says which unique fields it couldn't make unique yet, as existing records repeat them", async () => {
    const { result } = await run(project("web", SITE_PLAN))
    expect(result.ok && result.skippedUnique).toEqual([])
    mocks.prepareAppDatabase.mockResolvedValue({ skippedUnique: ["bookings.slot"] })
    const repeated = await run(project("web", SITE_PLAN))
    expect(repeated.result.ok && repeated.result.skippedUnique).toEqual(["bookings.slot"])
  })

  it("names the CloudHike project after the site, tidied as an app's name is", async () => {
    await run(project("web", SITE_PLAN))
    expect(mocks.findProject).toHaveBeenCalledWith(`Harbour Physio and Sports Clin ${PROJECT.slice(0, 8)}`)
  })
})

describe("setUpBackend for a mobile app", () => {
  beforeEach(() => {
    mocks.plan = APP_PLAN
  })

  it("saves the backend into the app plan with plan, as before", async () => {
    const { result, events, types } = await run(project("ios-android", APP_PLAN))
    expect(result.ok).toBe(true)
    expect(mocks.mergePlan).toHaveBeenCalledWith(PROJECT, { backend: BACKEND })
    expect(mocks.mergeSitePlan).not.toHaveBeenCalled()
    expect(mocks.siteBackendChanged).not.toHaveBeenCalled()
    expect(types).not.toContain("site-plan")
    expect(types).not.toContain("site-files")
    expect(events).toContainEqual({ type: "plan", plan: { ...APP_PLAN, backend: BACKEND } })
    expect(result).not.toHaveProperty("skippedUnique")
  })

  it("names the CloudHike project after the app", async () => {
    await run(project("ios", APP_PLAN))
    expect(mocks.findProject).toHaveBeenCalledWith(`Habit Tracker ${PROJECT.slice(0, 8)}`)
  })

  it("falls back to the project's title", async () => {
    await run(project("android", { ...APP_PLAN, appName: "" }))
    expect(mocks.findProject).toHaveBeenCalledWith(`Untitled project ${PROJECT.slice(0, 8)}`)
  })
})
