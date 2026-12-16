import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const PROJECT = "11111111-1111-4111-8111-111111111111"

const mocks = vi.hoisted(() => ({
  user: { id: 7 } as { id: number } | null,
  access: null as { role: string; project: { id: string; platform: string } } | null,
  status: vi.fn(),
  push: vi.fn(),
  link: vi.fn(),
  create: vi.fn(),
}))

vi.mock("@/lib/session", () => ({ getCurrentUser: async () => mocks.user }))
vi.mock("@/lib/project-access", () => ({
  getProjectAccess: async () => mocks.access,
  ExportUnavailableError: class ExportUnavailableError extends Error {},
}))
vi.mock("@/lib/i18n/server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/i18n/server")>()
  return {
    ...real,
    errorResponse: async (key: string, status: number) => Response.json({ key }, { status }),
    serverT: async () => (key: string) => key,
  }
})
vi.mock("@/lib/github/projects", () => ({
  REPO_FULL_NAME: /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/,
  REPO_NAME: /^[A-Za-z0-9._-]{1,100}$/,
  getGitHubStatus: mocks.status,
  pushProject: mocks.push,
  linkExistingRepository: mocks.link,
  createAndLinkRepository: mocks.create,
}))

import { GET, POST, PUT } from "@/app/api/projects/[projectId]/github/route"
import { GET as connect } from "@/app/api/projects/[projectId]/github/connect/route"

const params = () => ({ params: Promise.resolve({ projectId: PROJECT }) })
const get = () => GET(new Request(`http://x/api/projects/${PROJECT}/github`), params())
const put = () =>
  PUT(
    new Request(`http://x/api/projects/${PROJECT}/github`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repository: "octo/site" }),
    }),
    params(),
  )
const post = () => POST(new Request(`http://x/api/projects/${PROJECT}/github`, { method: "POST" }), params())
const open = () => connect(new NextRequest(`https://appxprompt.com/api/projects/${PROJECT}/github/connect`), params())

function scopeOf(response: Response) {
  return new URL(response.headers.get("location") ?? "").searchParams.get("scope")
}

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  vi.stubEnv("GITHUB_CLIENT_ID", "client")
  vi.stubEnv("GITHUB_CLIENT_SECRET", "secret")
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "key")
  mocks.user = { id: 7 }
  mocks.access = { role: "owner", project: { id: PROJECT, platform: "web" } }
  mocks.status.mockReset()
  mocks.push.mockReset()
  mocks.link.mockReset()
  mocks.create.mockReset()
  mocks.status.mockResolvedValue({ available: true, account: null, repository: null })
  mocks.push.mockResolvedValue({
    outcome: "pushed",
    repository: "octo/site",
    branch: "main",
    newBranch: false,
    commitMessage: null,
    filesChanged: 1,
    url: "https://github.com/octo/site",
    compareUrl: null,
  })
  mocks.link.mockResolvedValue(undefined)
  mocks.create.mockResolvedValue(undefined)
})

afterEach(() => vi.unstubAllEnvs())

describe("the github route while websites are off", () => {
  it("answers 409 webNotYet for a website before any GitHub call", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    for (const response of [await get(), await put(), await post()]) {
      expect(response.status).toBe(409)
      expect((await response.json()).key).toBe("webNotYet")
    }
    expect(mocks.status).not.toHaveBeenCalled()
    expect(mocks.push).not.toHaveBeenCalled()
    expect(mocks.link).not.toHaveBeenCalled()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it("still talks to GitHub for a mobile project", async () => {
    mocks.access = { role: "owner", project: { id: PROJECT, platform: "ios-android" } }
    vi.stubEnv("WEB_PROJECTS", "")
    expect((await get()).status).toBe(200)
    expect(mocks.status).toHaveBeenCalledWith(PROJECT, 7)
    const pushed = await post()
    expect(pushed.status).toBe(200)
    await pushed.text()
    expect(mocks.push).toHaveBeenCalled()
  })
})

describe("the github route while websites are on", () => {
  it("reads status and pushes a website", async () => {
    expect((await get()).status).toBe(200)
    expect(mocks.status).toHaveBeenCalledWith(PROJECT, 7)
    const pushed = await post()
    expect(pushed.status).toBe(200)
    await pushed.text()
    expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({ platform: "web" }), 7, expect.any(Function), expect.anything())
  })
})

describe("github connect", () => {
  it("asks GitHub for repo and workflow when a website connects", async () => {
    const response = await open()
    expect(response.status).toBe(307)
    expect(scopeOf(response)).toBe("repo workflow")
  })

  it("answers 409 webNotYet for a website while websites are off, before sending the browser to GitHub", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    const response = await open()
    expect(response.status).toBe(409)
    expect((await response.json()).key).toBe("webNotYet")
    expect(response.headers.get("location")).toBeNull()
  })

  it("still asks only for repo when a mobile project connects, websites on or off", async () => {
    mocks.access = { role: "owner", project: { id: PROJECT, platform: "ios-android" } }
    expect(scopeOf(await open())).toBe("repo")
    vi.stubEnv("WEB_PROJECTS", "")
    const response = await open()
    expect(response.status).toBe(307)
    expect(scopeOf(response)).toBe("repo")
  })
})
