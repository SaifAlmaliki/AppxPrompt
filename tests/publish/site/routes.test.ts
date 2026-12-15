import { readFileSync } from "node:fs"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePublish } from "@/db/schema"
import { PublishBlockedError } from "@/lib/publish/builds"
import type { SessionUser } from "@/lib/session"

import { blankSitePublish } from "./fakes"
import { FREE_USER, PRO_USER, SITE_PROJECT } from "./fixtures"

const mocks = vi.hoisted(() => ({
  user: null as SessionUser | null,
  /** The stored project. The owner guard only finds it for its owner. */
  project: null as Record<string, unknown> | null,
  start: vi.fn(),
  refresh: vi.fn(),
  rename: vi.fn(),
  setBadge: vi.fn(),
}))

vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session")>()),
  getCurrentUser: async () => mocks.user,
}))
vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  db: {
    select: () => ({
      from: () => ({ where: async () => (mocks.project && mocks.project.userId === mocks.user?.id ? [mocks.project] : []) }),
    }),
  },
}))
vi.mock("@/lib/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n/server")>()
  return {
    ...actual,
    serverT: async (namespace: "errors") => actual.translatorFor("en", namespace),
    errorResponse: async (key: string, status: number, extra: Record<string, unknown> = {}) => Response.json({ key, ...extra }, { status }),
  }
})
vi.mock("@/lib/publish/site/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/publish/site/publish")>()),
  startSitePublish: mocks.start,
  refreshSitePublish: mocks.refresh,
  renameSite: mocks.rename,
  setSiteBadge: mocks.setBadge,
}))

import { GET, POST } from "@/app/api/projects/[projectId]/publish/site/route"
import { PUT as PUT_BADGE } from "@/app/api/projects/[projectId]/publish/site/badge/route"
import { PUT as PUT_NAME } from "@/app/api/projects/[projectId]/publish/site/name/route"

const ID = SITE_PROJECT.id
const URL_BASE = `https://appxprompt.com/api/projects/${ID}/publish/site`
const ROUTES = [
  "app/api/projects/[projectId]/publish/site/route.ts",
  "app/api/projects/[projectId]/publish/site/name/route.ts",
  "app/api/projects/[projectId]/publish/site/badge/route.ts",
]

const params = (projectId = ID) => ({ params: Promise.resolve({ projectId }) })
const json = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body))
const get = (projectId?: string) => GET(new Request(URL_BASE), params(projectId))
const post = (projectId?: string) => POST(new Request(URL_BASE, { method: "POST" }), params(projectId))
const putName = (body: unknown, projectId?: string) =>
  PUT_NAME(new Request(`${URL_BASE}/name`, { method: "PUT", headers: { "content-type": "application/json" }, body: json(body) }), params(projectId))
const putBadge = (body: unknown, projectId?: string) =>
  PUT_BADGE(new Request(`${URL_BASE}/badge`, { method: "PUT", headers: { "content-type": "application/json" }, body: json(body) }), params(projectId))

const row = (values: Partial<SitePublish> = {}): SitePublish => ({ ...blankSitePublish(ID), name: "physio-clinic-x7k2", ...values })
const LIVE = "https://physio-clinic-x7k2.appxprompt.com"

async function expectKey(response: Response, status: number, key: string) {
  expect(response.status).toBe(status)
  expect((await response.json()).key).toBe(key)
}

function expectNothingRan() {
  for (const fn of [mocks.start, mocks.refresh, mocks.rename, mocks.setBadge]) expect(fn).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  vi.stubEnv("SITES_VERCEL_TOKEN", "t")
  vi.stubEnv("SITES_VERCEL_TEAM_ID", "team")
  vi.stubEnv("SITES_HOLDING_PROJECT", "prj_holding")
  vi.stubEnv("SITES_DOMAIN", "")
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", "")
  mocks.user = FREE_USER
  mocks.project = { ...SITE_PROJECT }
  for (const fn of [mocks.start, mocks.refresh, mocks.rename, mocks.setBadge]) fn.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("GET /publish/site", () => {
  it("returns the state for the owner of a web project", async () => {
    mocks.refresh.mockResolvedValue(row({ status: "ready", liveUrl: LIVE, publishedAt: new Date("2026-12-12T10:00:00.000Z") }))
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      available: true,
      site: {
        status: "ready",
        step: null,
        name: "physio-clinic-x7k2",
        address: LIVE,
        url: LIVE,
        error: null,
        buildOutput: null,
        publishedAt: "2026-12-12T10:00:00.000Z",
        badge: true,
        badgeSaved: true,
        canRemoveBadge: false,
        moving: false,
      },
    })
    expect(mocks.refresh).toHaveBeenCalledWith(ID)
  })

  it("words the badge for the owner's plan", async () => {
    mocks.user = PRO_USER
    mocks.project = { ...SITE_PROJECT, userId: PRO_USER.id }
    mocks.refresh.mockResolvedValue(row({ badge: false }))
    const { site } = await (await get()).json()
    expect(site).toMatchObject({ badge: false, canRemoveBadge: true })
  })

  it("answers a null site before the first publish", async () => {
    mocks.refresh.mockResolvedValue(null)
    expect(await (await get()).json()).toEqual({ available: true, site: null })
  })

  it("says unavailable while legacy cookies are accepted", async () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", new Date(Date.now() + 86_400_000).toISOString())
    mocks.refresh.mockResolvedValue(row())
    const body = await (await get()).json()
    expect(body.available).toBe(false)
    expect(body.site).toMatchObject({ name: "physio-clinic-x7k2" })
  })

  it("says unavailable when AppxPrompt's address isn't public, as starting does", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000")
    mocks.refresh.mockResolvedValue(null)
    expect((await (await get()).json()).available).toBe(false)
  })

  it("answers unavailable with no site, and looks nothing up, without the sites team", async () => {
    vi.stubEnv("SITES_VERCEL_TOKEN", "")
    vi.stubEnv("VERCEL_TOKEN", "")
    const response = await get()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ available: false, site: null })
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it("500s siteCheckFailed when the look fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.refresh.mockRejectedValue(new Error("db down"))
    await expectKey(await get(), 500, "siteCheckFailed")
    log.mockRestore()
  })
})

describe("POST /publish/site", () => {
  it("starts a publish for a Free owner", async () => {
    mocks.start.mockResolvedValue(row({ status: "deploying", step: "checking", attemptId: "a1", startedAt: new Date() }))
    const response = await post()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(mocks.start).toHaveBeenCalledWith(mocks.project, FREE_USER)
    expect((await response.json()).site).toMatchObject({ status: "deploying", step: "checking", address: LIVE, url: null })
  })

  it("answers 409 with the running message", async () => {
    mocks.start.mockRejectedValue(new PublishBlockedError("sitePublishRunning", undefined, 409))
    const response = await post()
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: "This site is already being published. Wait for it to finish." })
  })

  it("passes a refusal's code and status along", async () => {
    mocks.start.mockRejectedValue(new PublishBlockedError("sitePublishLimit", undefined, 429))
    const response = await post()
    expect(response.status).toBe(429)
    expect((await response.json()).error).toBe("You've reached today's limit for publishing websites. Try again tomorrow.")
  })

  it("500s sitePublishStartFailed for anything else", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.start.mockRejectedValue(new Error("boom"))
    await expectKey(await post(), 500, "sitePublishStartFailed")
    log.mockRestore()
  })

  it("has no long time budget: the work runs through Jobs", () => {
    expect(readFileSync(ROUTES[0], "utf8")).not.toMatch(/maxDuration|after\(/)
  })
})

describe("who may use the publish routes", () => {
  const calls: [string, (projectId?: string) => Promise<Response>][] = [
    ["GET", (id) => get(id)],
    ["POST", (id) => post(id)],
    ["PUT name", (id) => putName({ name: "physio" }, id)],
    ["PUT badge", (id) => putBadge({ show: true }, id)],
  ]

  it.each(calls)("%s: 401s a signed-out visitor", async (_label, call) => {
    mocks.user = null
    await expectKey(await call(), 401, "signInRequired")
    expectNothingRan()
  })

  it.each(calls)("%s: 409s webNotYet when WEB_PROJECTS is off", async (_label, call) => {
    vi.stubEnv("WEB_PROJECTS", "")
    await expectKey(await call(), 409, "webNotYet")
    expectNothingRan()
  })

  it.each(
    calls.flatMap(([label, call]) => [
      [label, "a viewer", (): void => void (mocks.project = { ...SITE_PROJECT, userId: 99 }), call],
      [label, "a stranger", (): void => void (mocks.project = null), call],
      [label, "a mobile project", (): void => void (mocks.project = { ...SITE_PROJECT, platform: "ios-android" }), call],
    ] as const),
  )("%s: 404s %s", async (_label, _who, arrange, call) => {
    arrange()
    await expectKey(await call(), 404, "projectNotFound")
    expectNothingRan()
  })

  it.each(calls)("%s: 404s a project id that isn't a UUID", async (_label, call) => {
    await expectKey(await call("nope"), 404, "projectNotFound")
    expectNothingRan()
  })

  it("asks for the site's owner in every handler", () => {
    for (const file of ROUTES) {
      const source = readFileSync(file, "utf8")
      const handlers = source.match(/export async function (?:GET|POST|PUT|PATCH|DELETE)\b/g) ?? []
      expect(source.match(/requireSiteOwner\(/g)?.length ?? 0, file).toBe(handlers.length)
    }
  })
})

describe("PUT /publish/site/name", () => {
  it("passes the raw name to renameSite and maps its errors", async () => {
    mocks.rename.mockImplementation(async (_project: unknown, _user: unknown, raw: string) => {
      if (raw === "www") throw new PublishBlockedError("siteNameReserved", undefined, 400)
      if (raw === "taken") throw new PublishBlockedError("siteNameTaken", undefined, 409)
      return row({ name: "physio-clinic" })
    })

    const ok = await putName({ name: "Physio-Clinic" })
    expect(ok.status).toBe(200)
    expect(ok.headers.get("cache-control")).toBe("no-store")
    expect((await ok.json()).site).toMatchObject({ name: "physio-clinic", address: "https://physio-clinic.appxprompt.com" })
    expect(mocks.rename).toHaveBeenCalledWith(mocks.project, FREE_USER, "Physio-Clinic")

    const reserved = await putName({ name: "www" })
    expect(reserved.status).toBe(400)
    expect(await reserved.json()).toEqual({ error: "That address is reserved. Choose another." })

    const taken = await putName({ name: "taken" })
    expect(taken.status).toBe(409)
    expect(await taken.json()).toEqual({ error: "Another site already uses that address. Choose another." })
  })

  it.each([
    ["a body that isn't JSON", "{name"],
    ["no name", {}],
    ["a name that isn't a string", { name: 3 }],
    ["JSON null", null],
    ["an array", ["physio"]],
    ["another field", { name: "physio", badge: false }],
  ])("refuses %s with 400 invalidRequest", async (_label, body) => {
    await expectKey(await putName(body), 400, "invalidRequest")
    expect(mocks.rename).not.toHaveBeenCalled()
  })

  it("500s saveEditFailed for anything else", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.rename.mockRejectedValue(new Error("boom"))
    await expectKey(await putName({ name: "physio" }), 500, "saveEditFailed")
    log.mockRestore()
  })
})

describe("PUT /publish/site/badge", () => {
  it("PUT badge off on Free → 403 remove-badge; on Pro → 200", async () => {
    mocks.setBadge.mockImplementation(async (_project: unknown, user: SessionUser, show: boolean) => {
      if (!show && user.plan === "free") throw new PublishBlockedError("siteBadgeLocked", "remove-badge", 403)
      return row({ badge: show })
    })

    const locked = await putBadge({ show: false })
    expect(locked.status).toBe(403)
    expect(await locked.json()).toEqual({ error: "Removing the badge is part of Pro.", code: "remove-badge" })
    expect(mocks.setBadge).toHaveBeenCalledWith(mocks.project, FREE_USER, false)

    mocks.user = PRO_USER
    mocks.project = { ...SITE_PROJECT, userId: PRO_USER.id }
    const ok = await putBadge({ show: false })
    expect(ok.status).toBe(200)
    expect(ok.headers.get("cache-control")).toBe("no-store")
    expect((await ok.json()).site).toMatchObject({ badge: false, canRemoveBadge: true })
    expect(mocks.setBadge).toHaveBeenLastCalledWith(mocks.project, PRO_USER, false)
  })

  it.each([
    ["a body that isn't JSON", "show"],
    ["no show", {}],
    ["a show that isn't a boolean", { show: "false" }],
    ["JSON null", null],
    ["another field", { show: true, name: "x" }],
  ])("refuses %s with 400 invalidRequest", async (_label, body) => {
    await expectKey(await putBadge(body), 400, "invalidRequest")
    expect(mocks.setBadge).not.toHaveBeenCalled()
  })

  it("500s saveEditFailed for anything else", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.setBadge.mockRejectedValue(new Error("boom"))
    await expectKey(await putBadge({ show: true }), 500, "saveEditFailed")
    log.mockRestore()
  })
})
