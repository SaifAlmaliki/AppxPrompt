import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  hook: vi.fn((_projectId: string) => {}),
  retestService: vi.fn(async (): Promise<unknown> => ({ slug: "openai" })),
  saveServiceValues: vi.fn(async (): Promise<unknown> => ({ slug: "openai" })),
  loadServiceSecrets: vi.fn(async (): Promise<unknown> => ({ definition: {}, approvedHosts: [], values: {} })),
  removeService: vi.fn(async () => {}),
  removeServiceValues: vi.fn(async () => {}),
  saveRefreshToken: vi.fn(async () => {}),
  exchangeCode: vi.fn(async (): Promise<unknown> => ({ refreshToken: "rt" })),
  rotateServerKey: vi.fn(async () => {}),
  listServiceSummaries: vi.fn(async (): Promise<unknown[]> => []),
}))

vi.mock("@/lib/site-server/credentials-changed", () => ({ afterSiteCredentialsChanged: mocks.hook }))
vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn(async () => ({ id: 7 })) }))
vi.mock("@/lib/project-access", () => ({
  getProjectAccess: vi.fn(async (projectId: string) => ({ role: "owner", project: { id: projectId, platform: "mobile" } })),
}))
vi.mock("@/lib/i18n/server", () => ({ errorResponse: vi.fn(async (_key: string, status: number) => new Response(null, { status })) }))
vi.mock("@/lib/services/definition", () => ({ validateValues: vi.fn((_definition: unknown, values: unknown) => values) }))
vi.mock("@/lib/services/store", () => ({
  listServiceSummaries: mocks.listServiceSummaries,
  loadServiceSecrets: mocks.loadServiceSecrets,
  removeService: mocks.removeService,
  removeServiceValues: mocks.removeServiceValues,
  retestService: mocks.retestService,
  saveServiceValues: mocks.saveServiceValues,
  saveRefreshToken: mocks.saveRefreshToken,
}))
vi.mock("@/lib/services/oauth", () => ({
  OAUTH_STATE_COOKIE: "oauth_state",
  parseOAuthState: () => ({ projectId: P, slug: "calendar", verifier: "v", state: "st" }),
  sameState: () => true,
}))
vi.mock("@/lib/services/check", () => ({ exchangeCode: mocks.exchangeCode }))
vi.mock("@/lib/services/rules", () => ({ unapprovedHosts: () => [] }))
vi.mock("@/lib/services/server-key", () => ({ rotateServerKey: mocks.rotateServerKey }))

import { GET as oauthCallback } from "@/app/api/oauth/callback/route"
import { POST as serverKey } from "@/app/api/projects/[projectId]/server-key/route"
import { DELETE, PUT } from "@/app/api/projects/[projectId]/services/[slug]/route"
import { getProjectAccess } from "@/lib/project-access"

const P = "11111111-1111-4111-8111-111111111111"
const context = { params: Promise.resolve({ projectId: P, slug: "openai" }) }
const put = (body: unknown) =>
  PUT(new Request("https://appxprompt.test/x", { method: "PUT", body: JSON.stringify(body) }), {
    params: Promise.resolve({ projectId: P, slug: "openai" }),
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe("the routes that change a project's credentials", () => {
  it("restart a website's preview after saving values", async () => {
    expect((await put({ values: { OPENAI_API_KEY: "sk" } })).status).toBe(200)
    expect(mocks.hook).toHaveBeenCalledWith(P)
  })

  it("restart it after a retest, which can connect or disconnect the service", async () => {
    expect((await put({ action: "retest" })).status).toBe(200)
    expect(mocks.hook).toHaveBeenCalledWith(P)
  })

  it("on a website, restart it after a retest only when the service's status changed", async () => {
    const web = () => vi.mocked(getProjectAccess).mockResolvedValueOnce({ role: "owner", project: { id: P, platform: "web" } } as never)
    web()
    mocks.listServiceSummaries.mockResolvedValueOnce([{ slug: "openai", status: "connected" }])
    mocks.retestService.mockResolvedValueOnce({ slug: "openai", status: "connected" })
    expect((await put({ action: "retest" })).status).toBe(200)
    expect(mocks.hook).not.toHaveBeenCalled()

    web()
    mocks.listServiceSummaries.mockResolvedValueOnce([{ slug: "openai", status: "connected" }])
    mocks.retestService.mockResolvedValueOnce({ slug: "openai", status: "rejected" })
    expect((await put({ action: "retest" })).status).toBe(200)
    expect(mocks.hook).toHaveBeenCalledWith(P)
  })

  it("leave a mobile app's retest as it was", async () => {
    mocks.retestService.mockResolvedValueOnce({ slug: "openai", status: "connected" })
    expect((await put({ action: "retest" })).status).toBe(200)
    expect(mocks.listServiceSummaries).not.toHaveBeenCalled()
    expect(mocks.hook).toHaveBeenCalledWith(P)
  })

  it("restart it after forgetting the values or removing the service", async () => {
    for (const scope of ["values", "service"]) {
      mocks.hook.mockClear()
      const response = await DELETE(new Request(`https://appxprompt.test/x?scope=${scope}`, { method: "DELETE" }), context)
      expect(response.status).toBe(200)
      expect(mocks.hook).toHaveBeenCalledWith(P)
    }
  })

  it("restart it after an OAuth connection saves its refresh token", async () => {
    mocks.loadServiceSecrets.mockResolvedValueOnce({
      definition: { authKind: "oauth2", oauth: { clientIdField: "ID", clientSecretField: "SECRET" } },
      approvedHosts: [],
      values: { ID: "id", SECRET: "secret" },
    })
    const request = new NextRequest("https://appxprompt.test/api/oauth/callback?state=st&code=c")
    const response = await oauthCallback(request)
    expect(response.headers.get("location")).toContain("serviceResult=connected")
    expect(mocks.saveRefreshToken).toHaveBeenCalled()
    expect(mocks.hook).toHaveBeenCalledWith(P)
  })

  it("restart a website's preview, and update its live site, after its server key is reset", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "1")
    vi.mocked(getProjectAccess).mockResolvedValueOnce({ role: "owner", project: { id: P, platform: "web" } } as never)
    const response = await serverKey(new Request("https://appxprompt.test/x", { method: "POST", body: JSON.stringify({ action: "rotate" }) }), {
      params: Promise.resolve({ projectId: P }),
    })
    expect(response.status).toBe(200)
    expect(mocks.rotateServerKey).toHaveBeenCalledWith(P)
    expect(mocks.hook).toHaveBeenCalledWith(P)
    vi.unstubAllEnvs()
  })

  it("reset a mobile app's server key as before, with no website hook", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "1")
    const response = await serverKey(new Request("https://appxprompt.test/x", { method: "POST", body: JSON.stringify({ action: "rotate" }) }), {
      params: Promise.resolve({ projectId: P }),
    })
    expect(response.status).toBe(200)
    expect(mocks.rotateServerKey).toHaveBeenCalledWith(P)
    expect(mocks.hook).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })

  it("don't after a failed server key reset", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "1")
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.rotateServerKey.mockRejectedValueOnce(new Error("db down"))
    vi.mocked(getProjectAccess).mockResolvedValueOnce({ role: "owner", project: { id: P, platform: "web" } } as never)
    const response = await serverKey(new Request("https://appxprompt.test/x", { method: "POST", body: JSON.stringify({ action: "rotate" }) }), {
      params: Promise.resolve({ projectId: P }),
    })
    errors.mockRestore()
    expect(response.status).toBe(500)
    expect(mocks.hook).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })

  it("don't when nothing changed", async () => {
    mocks.saveServiceValues.mockResolvedValueOnce(null)
    expect((await put({ values: {} })).status).toBe(404)
    mocks.retestService.mockResolvedValueOnce(null)
    expect((await put({ action: "retest" })).status).toBe(404)
    mocks.exchangeCode.mockResolvedValueOnce({ error: "denied" })
    await oauthCallback(new NextRequest("https://appxprompt.test/api/oauth/callback?state=st&code=c"))
    expect(mocks.hook).not.toHaveBeenCalled()
  })
})
