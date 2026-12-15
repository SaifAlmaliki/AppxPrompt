import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Project } from "@/db/schema"

import { FREE_USER, SITE_PROJECT } from "./fixtures"

const mocks = vi.hoisted(() => ({
  project: null as Record<string, unknown> | null,
  run: undefined as object | undefined,
  /** What happened, in order: taking the site down, then deleting the project row. */
  order: [] as string[],
  deleted: [] as string[],
  deleteSiteHosting: vi.fn(),
  refresh: vi.fn(),
  deleteObjects: vi.fn(),
}))

vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>()
  const { getTableName } = await import("drizzle-orm")
  return {
    ...actual,
    db: {
      select: () => ({ from: () => ({ where: async () => [{ storageKey: "assets/logo.png" }] }) }),
      delete: (table: Parameters<typeof getTableName>[0]) => ({
        where: async () => {
          mocks.order.push("db.delete")
          mocks.deleted.push(getTableName(table))
        },
      }),
    },
  }
})
vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session")>()),
  getCurrentUser: async () => FREE_USER,
}))
vi.mock("@/lib/project-access", () => ({ getProjectAccess: async () => ({ role: "owner", project: mocks.project }) }))
vi.mock("@/lib/agent/runs", () => ({ getRun: () => mocks.run }))
vi.mock("@/lib/agent/builds", () => ({ activeBuild: async () => null }))
vi.mock("@/lib/i18n/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/i18n/server")>()),
  errorResponse: async (key: string, status: number) => Response.json({ key }, { status }),
}))
vi.mock("@/lib/storage", () => ({ deleteObjects: mocks.deleteObjects }))
vi.mock("@/lib/publish/site/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/publish/site/publish")>()),
  deleteSiteHosting: mocks.deleteSiteHosting,
  refreshSitePublish: mocks.refresh,
}))

import { DELETE } from "@/app/api/projects/[projectId]/route"
import { dbSitePublishStore } from "@/lib/publish/site/store"

const ID = SITE_PROJECT.id

async function remove(project: Partial<Project> = {}) {
  mocks.project = { ...SITE_PROJECT, ...project }
  const response = await DELETE(new Request(`https://appxprompt.com/api/projects/${ID}`, { method: "DELETE" }), {
    params: Promise.resolve({ projectId: ID }),
  })
  return { status: response.status, body: await response.json() }
}

beforeEach(() => {
  mocks.run = undefined
  mocks.order = []
  mocks.deleted = []
  for (const fn of [mocks.deleteSiteHosting, mocks.refresh, mocks.deleteObjects]) fn.mockReset()
  mocks.deleteSiteHosting.mockImplementation(async () => void mocks.order.push("hosting"))
  mocks.refresh.mockResolvedValue(null)
  mocks.deleteObjects.mockResolvedValue(undefined)
  for (const key of ["SITES_VERCEL_TOKEN", "SITES_VERCEL_TEAM_ID", "SITES_HOLDING_PROJECT"]) vi.stubEnv(key, "")
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("DELETE /api/projects/[projectId] for a website", () => {
  it("deletes the site's Vercel project before the database row", async () => {
    mocks.refresh.mockResolvedValue({ status: "ready", step: null })
    expect(await remove()).toEqual({ status: 200, body: { ok: true } })
    expect(mocks.deleteSiteHosting).toHaveBeenCalledWith(ID, FREE_USER.id)
    expect(mocks.order).toEqual(["hosting", "db.delete"])
    expect(mocks.deleted).toEqual(["projects"])
    expect(mocks.deleteObjects).toHaveBeenCalledWith(["assets/logo.png"])
  })

  it("keeps the project when the site can't be taken down", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.deleteSiteHosting.mockRejectedValue(new TypeError("token sk_live_secret refused"))
    expect(await remove()).toEqual({ status: 502, body: { key: "siteDeleteFailed" } })
    expect(mocks.deleted).toEqual([])
    expect(mocks.deleteObjects).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalled()
    const text = logged.mock.calls.flat().map(String).join(" ")
    expect(text).toContain("TypeError")
    expect(text).not.toContain("sk_live_secret")
  })

  it.each(["checking", "uploading"])("refuses while a publish is %s its files", async (step) => {
    mocks.refresh.mockResolvedValue({ status: "deploying", step })
    expect(await remove()).toEqual({ status: 409, body: { key: "sitePublishRunning" } })
    expect(mocks.refresh).toHaveBeenCalledWith(ID)
    expect(mocks.deleteSiteHosting).not.toHaveBeenCalled()
    expect(mocks.deleted).toEqual([])
  })

  it.each([
    ["checking", "open:0:0~1"],
    ["checking", "build:0:0@1"],
    ["uploading", "upload:0:0@1"],
  ])("refuses while a publish may still make the site's Vercel project (%s, %s)", async (step, gateStep) => {
    mocks.refresh.mockResolvedValue({ status: "deploying", step, gateStep })
    expect(await remove()).toEqual({ status: 409, body: { key: "sitePublishRunning" } })
    expect(mocks.deleteSiteHosting).not.toHaveBeenCalled()
  })

  it.each([
    ["building", null],
    ["going-live", null],
    ["uploading", "redeploy:0:0@1"],
    ["building", "redeploy:0:0~1"],
  ])("deletes while a publish is %s (%s), which teardown stops and which makes no project", async (step, gateStep) => {
    mocks.refresh.mockResolvedValue({ status: "deploying", step, gateStep })
    expect(await remove()).toEqual({ status: 200, body: { ok: true } })
    expect(mocks.order).toEqual(["hosting", "db.delete"])
  })

  it("waits for the agent before looking at the publish", async () => {
    mocks.run = {}
    expect(await remove()).toEqual({ status: 409, body: { key: "agentBusyDelete" } })
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(mocks.deleteSiteHosting).not.toHaveBeenCalled()
    expect(mocks.deleted).toEqual([])
  })

  it("deletes a website that was never published, on a server with no sites team", async () => {
    const actual = await vi.importActual<typeof import("@/lib/publish/site/publish")>("@/lib/publish/site/publish")
    mocks.deleteSiteHosting.mockImplementation(actual.deleteSiteHosting)
    vi.spyOn(dbSitePublishStore, "get").mockResolvedValue(null)
    const stop = vi.spyOn(dbSitePublishStore, "stopAttempt").mockResolvedValue(undefined as never)
    const release = vi.spyOn(dbSitePublishStore, "releaseAndForget").mockResolvedValue()
    expect(await remove()).toEqual({ status: 200, body: { ok: true } })
    expect(stop).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith(ID, FREE_USER.id, expect.any(Date))
    expect(mocks.deleted).toEqual(["projects"])
  })
})

describe("DELETE /api/projects/[projectId] for a mobile project", () => {
  it("never touches hosting for a mobile project", async () => {
    expect(await remove({ platform: "ios-android", plan: null })).toEqual({ status: 200, body: { ok: true } })
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(mocks.deleteSiteHosting).not.toHaveBeenCalled()
    expect(mocks.order).toEqual(["db.delete"])
  })
})
