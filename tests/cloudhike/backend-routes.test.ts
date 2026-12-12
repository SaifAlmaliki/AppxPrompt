import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const mocks = vi.hoisted(() => ({
  user: { id: 7 } as { id: number } | null,
  project: null as { id: string; platform: string } | null,
  status: { state: "ready", accountConnected: true } as Record<string, unknown>,
  disconnectProject: vi.fn(),
  siteBackendChanged: vi.fn(),
}))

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
  linkProject: vi.fn(),
}))
vi.mock("@/lib/generated-site/refresh", () => ({ siteBackendChanged: mocks.siteBackendChanged }))
vi.mock("@/lib/cloudhike/client", () => ({
  isCloudHikeAvailable: () => true,
  cloudhikeCallbackUrl: (origin: string) => `${origin}/api/cloudhike/callback`,
  cloudhikeConnectUrl: (redirect: string, state: string) => `https://cloudhike.example/connect?r=${encodeURIComponent(redirect)}&s=${state}`,
}))

import { DELETE } from "@/app/api/projects/[projectId]/backend/route"
import { GET as connect } from "@/app/api/projects/[projectId]/backend/connect/route"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const params = () => ({ params: Promise.resolve({ projectId: PROJECT }) })
const open = () => connect(new NextRequest(`http://x/api/projects/${PROJECT}/backend/connect`), params())

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  mocks.user = { id: 7 }
  mocks.project = { id: PROJECT, platform: "web" }
  mocks.status = { state: "ready", accountConnected: true }
  mocks.disconnectProject.mockReset()
  mocks.siteBackendChanged.mockReset()
  mocks.siteBackendChanged.mockResolvedValue([])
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

  it("leaves a mobile app's disconnect as it was", async () => {
    mocks.project = { id: PROJECT, platform: "android" }
    expect((await DELETE(new Request("http://x"), params())).status).toBe(200)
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
