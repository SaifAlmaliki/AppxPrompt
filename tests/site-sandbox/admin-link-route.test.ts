import { readFileSync } from "node:fs"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePlan } from "@/lib/site-protocol"

const mocks = vi.hoisted(() => ({
  user: null as { id: number; plan: string } | null,
  /** The stored project. The owner guard only finds it for its owner. */
  project: null as Record<string, unknown> | null,
  sandbox: null as Record<string, unknown> | null,
  get: vi.fn(),
  /** The site's publish row. */
  site: null as Record<string, unknown> | null,
  getSite: vi.fn(),
  runner: {} as Record<string, ReturnType<typeof vi.fn>>,
}))

vi.mock("@/lib/session", () => ({ getCurrentUser: async () => mocks.user }))
vi.mock("@/db", () => ({
  projects: { id: "id", userId: "userId", platform: "platform", plan: "plan" },
  db: {
    select: () => ({
      from: () => ({ where: async () => (mocks.project && mocks.project.userId === mocks.user?.id ? [mocks.project] : []) }),
    }),
  },
}))
vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number, extra: Record<string, unknown> = {}) => Response.json({ key, ...extra }, { status }),
}))
vi.mock("@/lib/site-sandbox/state", () => ({ dbSiteSandboxStore: { get: mocks.get } }))
vi.mock("@/lib/site-sandbox/runner", () => ({ getSiteRunner: () => mocks.runner }))
vi.mock("@/lib/publish/site/store", () => ({ dbSitePublishStore: { get: mocks.getSite } }))

import { POST } from "@/app/api/projects/[projectId]/site-admin-link/route"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { createSiteOwnerToken, createSitePreviewToken, siteOwnerSecret } from "@/lib/site-sandbox/token"

import { loadSiteModule } from "../generated-site/load"
import { SITE_HTTP_EXTERNALS } from "../generated-site/site-http"
import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const NOW = 1_800_000_000_000
const DOMAIN = "https://sb-abc.vercel.run"
const ROUTE = "app/api/projects/[projectId]/site-admin-link/route.ts"
const LIVE = "https://physio-clinic-x7k2.appxprompt.com"
const NOW_S = NOW / 1000

/** The generated site's own owner module, which checks the link on the site. */
function siteOwner() {
  return loadSiteModule(generatedSiteFiles(SITE_PLAN_FIXTURE), "server/owner.ts", {
    "server-only": {},
    "@/lib/env": { env: {} },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    ...SITE_HTTP_EXTERNALS,
  })
}

const plan: SitePlan = {
  ...SITE_PLAN_FIXTURE,
  pages: SITE_PLAN_FIXTURE.pages.map((page) => (page.id === "admin" ? { ...page, path: "/admin/enquiries" } : page)),
}

const params = (projectId = PROJECT) => ({ params: Promise.resolve({ projectId }) })
const post = (body?: string, headers: Record<string, string> = {}, projectId?: string) =>
  POST(new Request("http://x/api", { method: "POST", headers, body }), params(projectId))
const postJson = (body: unknown) => post(JSON.stringify(body), { "content-type": "application/json" })

function expectNoVm() {
  for (const [name, fn] of Object.entries(mocks.runner)) expect(fn, name).not.toHaveBeenCalled()
}

async function expectError(response: Response, status: number, key: string) {
  expect(response.status).toBe(status)
  expect((await response.json()).key).toBe(key)
  expectNoVm()
}

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  vi.stubEnv("SANDBOX_ALLOWED_USERS", "")
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  mocks.user = { id: 7, plan: "free" }
  mocks.project = { id: PROJECT, userId: 7, platform: "web", plan }
  mocks.sandbox = { userId: 7, sandboxId: "sb_1", domain: DOMAIN, deadlineAt: new Date(NOW + 60_000) }
  mocks.get.mockReset()
  mocks.get.mockImplementation(async () => mocks.sandbox)
  mocks.site = null
  mocks.getSite.mockReset()
  mocks.getSite.mockImplementation(async () => mocks.site)
  mocks.runner = { open: vi.fn(), ensureRunning: vi.fn(), sync: vi.fn(), request: vi.fn(), exec: vi.fn(), stop: vi.fn() }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("POST site-admin-link", () => {
  it("returns a link for the owner while the preview runs", async () => {
    const response = await post()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { url } = await response.json()
    const ownerStep = `/api/appx/owner?t=${createSiteOwnerToken(PROJECT, 7, "preview", NOW)}&to=${encodeURIComponent("/admin/enquiries")}`
    expect(url).toBe(`${DOMAIN}/appx-enter?t=${createSitePreviewToken(PROJECT, 7, NOW)}&to=${encodeURIComponent(ownerStep)}`)
    expect(mocks.get).toHaveBeenCalledWith(PROJECT)
    expectNoVm()
  })

  it("answers the preview for an explicit preview target", async () => {
    const response = await postJson({ target: "preview" })
    expect(response.status).toBe(200)
    expect((await response.json()).url).toContain(`${DOMAIN}/appx-enter?`)
  })

  it("falls back to /admin for a project without a plan", async () => {
    mocks.project = { ...mocks.project, plan: null }
    const { url } = await (await post()).json()
    expect(new URL(new URL(url).searchParams.get("to")!, DOMAIN).searchParams.get("to")).toBe("/admin")
  })

  it.each([
    ["no sandbox row", null],
    ["no domain", { userId: 7, sandboxId: null, domain: null, deadlineAt: null }],
    ["no deadline", { userId: 7, sandboxId: "sb_1", domain: DOMAIN, deadlineAt: null }],
    ["a deadline that has passed", { userId: 7, sandboxId: "sb_1", domain: DOMAIN, deadlineAt: new Date(NOW - 1) }],
    ["a deadline of now", { userId: 7, sandboxId: "sb_1", domain: DOMAIN, deadlineAt: new Date(NOW) }],
  ])("409s sitePreviewNotRunning with %s and starts no VM", async (_label, sandbox) => {
    mocks.sandbox = sandbox
    const response = await post()
    expect((await response.clone().json()).reason).toBe("sitePreviewNotRunning")
    await expectError(response, 409, "sitePreviewNotRunning")
  })

  it("answers the live admin link once the site is live", async () => {
    mocks.site = { projectId: PROJECT, status: "ready", liveUrl: LIVE }
    mocks.sandbox = null
    const response = await postJson({ target: "live" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const { url } = await response.json()
    expect(url.startsWith(`${LIVE}/api/appx/owner?t=`)).toBe(true)
    expect(url).toBe(`${LIVE}/api/appx/owner?t=${createSiteOwnerToken(PROJECT, 7, "live", NOW)}&to=${encodeURIComponent("/admin/enquiries")}`)
    expect(url).not.toContain("appx-enter")

    const t = new URL(url).searchParams.get("t")!
    const owner = siteOwner()
    expect(await owner.verifySiteToken(t, PROJECT, siteOwnerSecret(PROJECT, "live"), NOW_S, "owner-link")).toBe(true)
    expect(await owner.verifySiteToken(t, PROJECT, siteOwnerSecret(PROJECT, "preview"), NOW_S, "owner-link")).toBe(false)
    expect(mocks.getSite).toHaveBeenCalledWith(PROJECT)
    expect(mocks.get).not.toHaveBeenCalled()
    expectNoVm()
  })

  it("answers the live link while a new publish runs, since the last one stays online", async () => {
    mocks.site = { projectId: PROJECT, status: "deploying", liveUrl: LIVE }
    const response = await postJson({ target: "live" })
    expect(response.status).toBe(200)
    expect((await response.json()).url.startsWith(`${LIVE}/api/appx/owner?t=`)).toBe(true)
  })

  it.each([
    ["before a publish", null],
    ["after a first publish failed", { projectId: PROJECT, status: "failed", liveUrl: null }],
    ["while the first publish runs", { projectId: PROJECT, status: "deploying", liveUrl: null }],
    ["while suspended", { projectId: PROJECT, status: "suspended", liveUrl: LIVE }],
  ])("409s siteNotPublished for target live %s, even while the preview runs", async (_label, site) => {
    mocks.site = site
    const response = await postJson({ target: "live" })
    expect((await response.clone().json()).reason).toBe("siteNotPublished")
    await expectError(response, 409, "siteNotPublished")
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it.each([
    ["a viewer", () => (mocks.project = { ...mocks.project, userId: 8 })],
    ["an owner outside SANDBOX_ALLOWED_USERS", () => vi.stubEnv("SANDBOX_ALLOWED_USERS", "1, 2")],
  ])("404s %s asking for the live link", async (_label, arrange) => {
    mocks.site = { projectId: PROJECT, status: "ready", liveUrl: LIVE }
    arrange()
    await expectError(await postJson({ target: "live" }), 404, "projectNotFound")
    expect(mocks.getSite).not.toHaveBeenCalled()
  })

  it("400s a target that isn't preview or live", async () => {
    await expectError(await postJson({ target: "staging" }), 400, "invalidRequest")
  })

  it.each([
    ["an empty body", undefined, {}],
    ["a body that isn't JSON", "target=live", { "content-type": "application/x-www-form-urlencoded" }],
    ["a text/plain body", '{"target":"live"}', { "content-type": "text/plain" }],
    ["a JSON array", '["live"]', { "content-type": "application/json" }],
    ["JSON null", "null", { "content-type": "application/json" }],
  ])("reads %s as the preview", async (_label, body, headers) => {
    const response = await post(body, headers)
    expect(response.status).toBe(200)
    expect((await response.json()).url).toContain(`${DOMAIN}/appx-enter?`)
  })

  it.each([
    ["a viewer", () => (mocks.project = { ...mocks.project, userId: 8 })],
    ["a stranger", () => (mocks.project = null)],
    ["a mobile project", () => (mocks.project = { ...mocks.project, platform: "ios-android" })],
    ["an owner outside SANDBOX_ALLOWED_USERS", () => vi.stubEnv("SANDBOX_ALLOWED_USERS", "1, 2")],
  ])("404s %s", async (_label, arrange) => {
    arrange()
    await expectError(await post(), 404, "projectNotFound")
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it("404s a project id that isn't a UUID", async () => {
    await expectError(await post(undefined, {}, "nope"), 404, "projectNotFound")
  })

  it("409s webNotYet with the flag off", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    await expectError(await post(), 409, "webNotYet")
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it("401s a signed-out visitor", async () => {
    mocks.user = null
    await expectError(await post(), 401, "signInRequired")
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it("never reaches for the site runner", () => {
    expect(readFileSync(ROUTE, "utf8")).not.toMatch(/getSiteRunner|site-sandbox\/runner/)
  })
})
