import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const mocks = vi.hoisted(() => ({
  user: { id: 7 } as { id: number } | null,
  project: null as { id: string; platform: string; status?: string } | null,
  status: { state: "ready", accountConnected: true } as Record<string, unknown>,
  build: null as object | null,
  disconnectProject: vi.fn(),
  linkProject: vi.fn(),
  siteBackendChanged: vi.fn(),
  snapshot: vi.fn(),
}))

vi.mock("@/lib/publish/site/snapshot", () => ({ publishSnapshotRunning: mocks.snapshot }))

vi.mock("@/lib/session", () => ({ getCurrentUser: async () => mocks.user }))
vi.mock("@/db", () => ({
  projects: { id: "id", userId: "userId", platform: "platform" },
  db: { select: () => ({ from: () => ({ where: async () => (mocks.project ? [mocks.project] : []) }) }) },
}))
vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number) => Response.json({ key }, { status }),
  serverT: async () => (key: string) => key,
}))
vi.mock("@/lib/cloudhike/backend", () => ({
  disconnectProject: mocks.disconnectProject,
  getBackendStatus: async () => mocks.status,
  linkProject: mocks.linkProject,
}))
vi.mock("@/lib/agent/builds", () => ({ activeBuild: async () => mocks.build }))
vi.mock("@/lib/generated-site/refresh", () => ({ siteBackendChanged: mocks.siteBackendChanged }))
vi.mock("@/lib/cloudhike/client", () => ({
  isCloudHikeAvailable: () => true,
  cloudhikeCallbackUrl: (origin: string) => `${origin}/api/cloudhike/callback`,
  cloudhikeConnectUrl: (redirect: string, state: string) => `https://cloudhike.example/connect?r=${encodeURIComponent(redirect)}&s=${state}`,
}))

import { DELETE, POST } from "@/app/api/projects/[projectId]/backend/route"
import { GET as connect } from "@/app/api/projects/[projectId]/backend/connect/route"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const params = () => ({ params: Promise.resolve({ projectId: PROJECT }) })
const open = () => connect(new NextRequest(`http://x/api/projects/${PROJECT}/backend/connect`), params())

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  mocks.user = { id: 7 }
  mocks.project = { id: PROJECT, platform: "web", status: "ready" }
  mocks.status = { state: "ready", accountConnected: true }
  mocks.build = null
  mocks.disconnectProject.mockReset()
  mocks.linkProject.mockReset()
  mocks.siteBackendChanged.mockReset()
  mocks.siteBackendChanged.mockResolvedValue([])
  mocks.snapshot.mockReset()
  mocks.snapshot.mockResolvedValue(false)
})

afterEach(() => vi.unstubAllEnvs())

describe("GET backend/connect", () => {
  it("sends a website's owner to CloudHike while websites are on", async () => {
    const response = await open()
    expect(response.status).toBe(307)
    expect(response.headers.get("location")).toContain("https://cloudhike.example/connect")
  })

  it("409 webNotYet for a website while websites are off", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    const response = await open()
    expect(response.status).toBe(409)
    expect((await response.json()).key).toBe("webNotYet")
  })

  it("sends a mobile app's owner to CloudHike either way, as before", async () => {
    mocks.project = { id: PROJECT, platform: "ios-android" }
    expect((await open()).headers.get("location")).toContain("https://cloudhike.example/connect")
    vi.stubEnv("WEB_PROJECTS", "")
    const response = await open()
    expect(response.status).toBe(307)
    expect(response.headers.get("location")).toContain("https://cloudhike.example/connect")
  })
})

describe("DELETE backend", () => {
  it("refreshes a website's generated files and stops its VM after disconnecting", async () => {
    const response = await DELETE(new Request("http://x"), params())
    expect(response.status).toBe(200)
    expect(mocks.disconnectProject).toHaveBeenCalledWith(PROJECT, 7)
    expect(mocks.siteBackendChanged).toHaveBeenCalledWith(PROJECT, "disconnected")
    expect(mocks.siteBackendChanged.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.disconnectProject.mock.invocationCallOrder[0])
  })

  it("answers a website's disconnect with the generated files it rewrote, beside the status", async () => {
    const files = [{ path: "lib/backend/config.ts", content: "local" }]
    mocks.siteBackendChanged.mockResolvedValue(files)
    expect(await (await DELETE(new Request("http://x"), params())).json()).toEqual({ ...mocks.status, files })
  })

  it("leaves a mobile app's disconnect as it was", async () => {
    mocks.project = { id: PROJECT, platform: "android" }
    const response = await DELETE(new Request("http://x"), params())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(mocks.status)
    expect(mocks.disconnectProject).toHaveBeenCalledWith(PROJECT, 7)
    expect(mocks.siteBackendChanged).not.toHaveBeenCalled()
  })

  it("changes nothing while the backend is being set up", async () => {
    mocks.status = { state: "provisioning", accountConnected: true }
    expect((await DELETE(new Request("http://x"), params())).status).toBe(409)
    expect(mocks.disconnectProject).not.toHaveBeenCalled()
    expect(mocks.siteBackendChanged).not.toHaveBeenCalled()
  })
})

const link = () => POST(new Request("http://x", { method: "POST" }), params())
const unlink = () => DELETE(new Request("http://x", { method: "DELETE" }), params())

describe("POST and DELETE backend for a website", () => {
  it.each([
    ["the project is building", () => (mocks.project!.status = "building")],
    ["a build is active", () => (mocks.build = { id: "b1" })],
  ])("409 agentBusy while %s, changing nothing", async (_label, arrange) => {
    arrange()
    for (const response of [await link(), await unlink()]) {
      expect(response.status).toBe(409)
      expect((await response.json()).key).toBe("agentBusy")
    }
    expect(mocks.linkProject).not.toHaveBeenCalled()
    expect(mocks.disconnectProject).not.toHaveBeenCalled()
    expect(mocks.siteBackendChanged).not.toHaveBeenCalled()
  })

  it("409 webNotYet while websites are off, changing nothing", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    for (const response of [await link(), await unlink()]) {
      expect(response.status).toBe(409)
      expect((await response.json()).key).toBe("webNotYet")
    }
    expect(mocks.linkProject).not.toHaveBeenCalled()
    expect(mocks.disconnectProject).not.toHaveBeenCalled()
  })

  it("links a website that isn't building", async () => {
    expect((await link()).status).toBe(200)
    expect(mocks.linkProject).toHaveBeenCalledWith(PROJECT)
  })

  it("409 sitePublishRunning while a publish takes its snapshot, changing nothing", async () => {
    mocks.snapshot.mockResolvedValue(true)
    for (const response of [await link(), await unlink()]) {
      expect(response.status).toBe(409)
      expect((await response.json()).key).toBe("sitePublishRunning")
    }
    expect(mocks.snapshot).toHaveBeenCalledWith(expect.objectContaining({ id: PROJECT, platform: "web" }))
    expect(mocks.linkProject).not.toHaveBeenCalled()
    expect(mocks.disconnectProject).not.toHaveBeenCalled()
    expect(mocks.siteBackendChanged).not.toHaveBeenCalled()
  })
})

describe("POST and DELETE backend for a mobile app", () => {
  beforeEach(() => {
    mocks.project = { id: PROJECT, platform: "ios-android", status: "building" }
    mocks.build = { id: "b1" }
    vi.stubEnv("WEB_PROJECTS", "")
  })

  it("links and disconnects as before, even while building or with websites off", async () => {
    expect((await link()).status).toBe(200)
    expect(mocks.linkProject).toHaveBeenCalledWith(PROJECT)
    expect((await unlink()).status).toBe(200)
    expect(mocks.disconnectProject).toHaveBeenCalledWith(PROJECT, 7)
    expect(mocks.siteBackendChanged).not.toHaveBeenCalled()
    expect(mocks.snapshot).not.toHaveBeenCalled()
  })

  it("still refuses with connectCloudHikeFirst and backendBusy", async () => {
    mocks.status = { state: "provisioning", accountConnected: false }
    expect((await (await link()).json()).key).toBe("connectCloudHikeFirst")
    expect((await (await unlink()).json()).key).toBe("backendBusy")
  })
})
