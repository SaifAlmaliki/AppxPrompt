import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  user: null as { id: number; plan: string } | null,
  access: null as { role: string; project?: { platform: string } } | null,
  open: vi.fn(),
}))

vi.mock("@/lib/session", () => ({ getCurrentUser: async () => mocks.user }))
vi.mock("@/lib/project-access", () => ({ getProjectAccess: async () => mocks.access }))
vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number) => Response.json({ key }, { status }),
}))
vi.mock("@/lib/site-sandbox/runner", () => ({ getSiteRunner: () => ({ open: mocks.open }) }))

import { POST } from "@/app/api/projects/[projectId]/site-preview/route"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const run = () => POST(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ projectId: PROJECT }) })

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  vi.stubEnv("SANDBOX_ALLOWED_USERS", "")
  mocks.user = { id: 7, plan: "free" }
  mocks.access = { role: "owner", project: { platform: "web" } }
  mocks.open.mockReset()
  mocks.open.mockResolvedValue({ state: "running", url: "https://preview.example" })
})

afterEach(() => vi.unstubAllEnvs())

async function expectNotFound(response: Response) {
  expect(response.status).toBe(404)
  expect((await response.json()).key).toBe("projectNotFound")
  expect(mocks.open).not.toHaveBeenCalled()
}

describe("POST site-preview", () => {
  it("opens the preview for the owner of a web project", async () => {
    const response = await run()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ state: "running", url: "https://preview.example" })
    expect(mocks.open).toHaveBeenCalledWith({ projectId: PROJECT, userId: 7, plan: "free" })
  })

  it("passes on an explicit retry from the JSON body", async () => {
    const response = await POST(
      new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ retry: true }) }),
      { params: Promise.resolve({ projectId: PROJECT }) },
    )
    expect(response.status).toBe(200)
    expect(mocks.open).toHaveBeenCalledWith({ projectId: PROJECT, userId: 7, plan: "free", retry: true })
  })

  it.each([
    ["an empty body", undefined],
    ["a body that isn't JSON", "retry"],
    ["retry that isn't true", JSON.stringify({ retry: "yes" })],
    ["a JSON array", "[true]"],
    ["JSON null", "null"],
  ])("opens without a retry for %s", async (_label, body) => {
    const response = await POST(new Request("http://x", { method: "POST", body }), { params: Promise.resolve({ projectId: PROJECT }) })
    expect(response.status).toBe(200)
    expect(mocks.open).toHaveBeenCalledWith({ projectId: PROJECT, userId: 7, plan: "free" })
  })

  it("401s a signed-out visitor", async () => {
    mocks.user = null
    const response = await run()
    expect(response.status).toBe(401)
    expect((await response.json()).key).toBe("signInRequired")
    expect(mocks.open).not.toHaveBeenCalled()
  })

  it.each([
    ["a viewer", { role: "viewer", project: { platform: "web" } }],
    ["a stranger", null],
  ])("404s %s without opening a VM", async (_name, access) => {
    mocks.access = access
    await expectNotFound(await run())
  })

  it("404s a mobile project", async () => {
    mocks.access = { role: "owner", project: { platform: "ios-android" } }
    await expectNotFound(await run())
  })

  it("404s when WEB_PROJECTS is off", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    await expectNotFound(await run())
  })

  it("404s an owner outside SANDBOX_ALLOWED_USERS", async () => {
    vi.stubEnv("SANDBOX_ALLOWED_USERS", "1, 2")
    await expectNotFound(await run())
  })
})
