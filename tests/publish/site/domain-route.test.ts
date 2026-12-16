import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SessionUser } from "@/lib/session"
import type { SiteDomainState } from "@/lib/site-domain-protocol"
import ar from "@/messages/ar.json"
import en from "@/messages/en.json"

import { FREE_USER, PRO_USER, SITE_PROJECT } from "./fixtures"

const mocks = vi.hoisted(() => ({
  user: null as SessionUser | null,
  /** The stored project. The owner guard only finds it for its owner. */
  project: null as Record<string, unknown> | null,
  deps: { ready: true } as object | null,
  connect: vi.fn(),
  check: vi.fn(),
  remove: vi.fn(),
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
vi.mock("@/lib/publish/site/domain-service", () => ({
  productionDomainDeps: () => mocks.deps,
  connectSiteDomain: mocks.connect,
  checkSiteDomain: mocks.check,
  removeSiteDomain: mocks.remove,
}))

import { DELETE, GET, PUT } from "@/app/api/projects/[projectId]/publish/site/domain/route"

const ID = SITE_PROJECT.id
const URL = `https://appxprompt.com/api/projects/${ID}/publish/site/domain`
const ORIGIN = "https://appxprompt.com"
const DEPS = mocks.deps

const CONNECTED: SiteDomainState = {
  state: "connected",
  domain: "physioclinic.com",
  companion: "www.physioclinic.com",
  url: "https://physioclinic.com",
  records: [],
  checkedAt: "2026-12-16T10:00:00.000Z",
  removeOnNextPublish: false,
  replaces: null,
}

const params = (projectId = ID) => ({ params: Promise.resolve({ projectId }) })
const bodyOf = (body: unknown) => (typeof body === "string" ? body : JSON.stringify(body))

function get(projectId?: string) {
  return GET(new Request(URL), params(projectId))
}

function put(body: unknown, projectId = ID, headers: Record<string, string> = {}) {
  return PUT(
    new Request(URL, {
      method: "PUT",
      headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
      body: bodyOf(body),
    }),
    params(projectId),
  )
}

function del(projectId = ID, headers: Record<string, string> = {}) {
  return DELETE(new Request(URL, { method: "DELETE", headers: { origin: ORIGIN, ...headers } }), params(projectId))
}

async function expectKey(response: Response, status: number, key: string) {
  expect(response.status).toBe(status)
  expect((await response.json()).key).toBe(key)
}

function expectServiceUntouched() {
  expect(mocks.connect).not.toHaveBeenCalled()
  expect(mocks.check).not.toHaveBeenCalled()
  expect(mocks.remove).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN)
  vi.stubEnv("VERCEL_ENV", "production")
  vi.stubEnv("APP_EXTRA_ORIGINS", "")
  mocks.user = PRO_USER
  mocks.project = { ...SITE_PROJECT, userId: PRO_USER.id }
  mocks.deps = DEPS
  mocks.connect.mockReset()
  mocks.check.mockReset()
  mocks.remove.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("PUT /publish/site/domain", () => {
  it("connects for the owner of a web project", async () => {
    mocks.connect.mockResolvedValue(CONNECTED)
    const response = await put({ domain: "physioclinic.com" })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual(CONNECTED)
    expect(mocks.connect).toHaveBeenCalledWith(DEPS, { projectId: ID, plan: "pro", input: "physioclinic.com" })
  })

  it("passes the domain through as typed", async () => {
    mocks.connect.mockResolvedValue({ state: "none" })
    await put({ domain: "https://PhysioClinic.com/book" })
    expect(mocks.connect).toHaveBeenCalledWith(DEPS, { projectId: ID, plan: "pro", input: "https://PhysioClinic.com/book" })
  })

  it("answers 403 with code custom-domain for a Free owner", async () => {
    mocks.user = FREE_USER
    mocks.project = { ...SITE_PROJECT }
    mocks.connect.mockResolvedValue({ error: "domainLocked" })
    const response = await put({ domain: "physioclinic.com" })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ key: "domainLocked", code: "custom-domain" })
    expect(mocks.connect).toHaveBeenCalledWith(DEPS, { projectId: ID, plan: "free", input: "physioclinic.com" })
  })

  it.each([
    ["domainInvalid", 400],
    ["domainReserved", 400],
    ["domainInUse", 400],
    ["domainPublishFirst", 409],
    ["domainSuspended", 409],
    ["sitePublishRunning", 409],
  ] as const)("maps %s to %i", async (error, status) => {
    mocks.connect.mockResolvedValue({ error })
    const response = await put({ domain: "physioclinic.com" })
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ key: error })
  })

  it("answers 429 with Retry-After when the day's changes are used up", async () => {
    mocks.connect.mockResolvedValue({ error: "domainTooManyChanges", retryAfterSeconds: 50_400 })
    const response = await put({ domain: "physioclinic.com" })
    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBe("50400")
    expect(await response.json()).toEqual({ key: "domainTooManyChanges" })
  })

  it("refuses a cross-origin PUT", async () => {
    const response = await put("{", ID, { origin: "https://evil.example" })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ code: "cross-origin" })
    expectServiceUntouched()
  })

  it.each([
    ["a body that isn't JSON", "{"],
    ["no domain", {}],
    ["a domain that isn't a string", { domain: 3 }],
    ["JSON null", null],
    ["an array", ["physioclinic.com"]],
    ["another field", { domain: "physioclinic.com", extra: true }],
  ])("refuses %s with 400 invalidRequest", async (_label, body) => {
    await expectKey(await put(body), 400, "invalidRequest")
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  it("logs a 500 as domainFailed without the domain, the body, or a DNS value", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.connect.mockRejectedValue(new Error("TXT _appxprompt.physioclinic.com = appxprompt-token"))
    const response = await put({ domain: "physioclinic.com" })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ key: "domainFailed" })
    const text = log.mock.calls.map((args) => args.map(String).join(" ")).join("\n")
    expect(text).toContain("domainFailed")
    expect(text).not.toContain("physioclinic.com")
    expect(text).not.toContain("appxprompt-token")
    expect(text).not.toContain("TXT")
    log.mockRestore()
  })
})

describe("GET /publish/site/domain", () => {
  it("checks again", async () => {
    mocks.check.mockResolvedValue(CONNECTED)
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual(CONNECTED)
    expect(mocks.check).toHaveBeenCalledWith(DEPS, { projectId: ID, plan: "pro" })
  })

  it("maps domainInUse to 400", async () => {
    mocks.check.mockResolvedValue({ error: "domainInUse" })
    const response = await get()
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ key: "domainInUse" })
    expect(mocks.check).toHaveBeenCalledWith(DEPS, { projectId: ID, plan: "pro" })
  })
})

describe("DELETE /publish/site/domain", () => {
  it("removes the domain on any plan", async () => {
    mocks.user = FREE_USER
    mocks.project = { ...SITE_PROJECT }
    mocks.remove.mockResolvedValue({ state: "none" })
    const response = await del()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ state: "none" })
    expect(mocks.remove).toHaveBeenCalledWith(DEPS, { projectId: ID, plan: "free" })
  })

  it("returns the connected domain a pending replacement leaves behind", async () => {
    mocks.remove.mockResolvedValue(CONNECTED)
    const response = await del()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual(CONNECTED)
    expect(mocks.remove).toHaveBeenCalledWith(DEPS, { projectId: ID, plan: "pro" })
  })

  it("maps a refusal the same way PUT does", async () => {
    mocks.remove.mockResolvedValue({ error: "domainSuspended" })
    await expectKey(await del(), 409, "domainSuspended")
    mocks.remove.mockResolvedValue({ error: "domainTooManyChanges", retryAfterSeconds: 50_400 })
    const limited = await del()
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("50400")
    expect(await limited.json()).toEqual({ key: "domainTooManyChanges" })
  })

  it("refuses a cross-origin DELETE", async () => {
    const response = await del(ID, { origin: "https://evil.example" })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ code: "cross-origin" })
    expectServiceUntouched()
  })
})

describe("who may use the domain route", () => {
  const calls: [string, (projectId?: string) => Promise<Response>][] = [
    ["GET", (id) => get(id)],
    ["PUT", (id) => put({ domain: "physioclinic.com" }, id)],
    ["DELETE", (id) => del(id)],
  ]

  it.each(calls)("%s: 401s a signed-out visitor", async (_label, call) => {
    mocks.user = null
    await expectKey(await call(), 401, "signInRequired")
    expectServiceUntouched()
  })

  it.each(calls)("%s: 409s webNotYet when the flag is off", async (_label, call) => {
    vi.stubEnv("WEB_PROJECTS", "")
    await expectKey(await call(), 409, "webNotYet")
    expectServiceUntouched()
  })

  it.each(
    calls.flatMap(([label, call]) => [
      [label, "a viewer", (): void => void (mocks.project = { ...SITE_PROJECT, userId: 99 }), call],
      [label, "a stranger", (): void => void (mocks.project = null), call],
      [label, "a mobile project", (): void => void (mocks.project = { ...SITE_PROJECT, userId: PRO_USER.id, platform: "ios-android" }), call],
    ] as const),
  )("%s: 404s %s", async (_label, _who, arrange, call) => {
    arrange()
    await expectKey(await call(), 404, "projectNotFound")
    expectServiceUntouched()
  })

  it.each(calls)("%s: 404s a project id that isn't a UUID", async (_label, call) => {
    await expectKey(await call("nope"), 404, "projectNotFound")
    expectServiceUntouched()
  })

  it.each(calls)("%s: answers sitePublishUnavailable and does not call the service when this server has no sites team", async (_label, call) => {
    mocks.deps = null
    await expectKey(await call(), 400, "sitePublishUnavailable")
    expectServiceUntouched()
  })
})

describe("domain error copy", () => {
  it("words the new domain errors in English and Arabic", () => {
    expect(en.errors.domainLocked).toBe("Your own domain is part of Pro.")
    expect(en.errors.domainPublishFirst).toBe("Publish your site first, then connect your domain.")
    expect(en.errors.domainSuspended).toBe("This site is unavailable, so its domain can't be changed.")
    expect(en.errors.domainInvalid).toBe("That doesn't look like a domain. Type it like physioclinic.com.")
    expect(en.errors.domainReserved).toBe("That address belongs to AppxPrompt or Vercel. Use a domain you own.")
    expect(en.errors.domainInUse).toBe("That domain is already connected to another site.")
    expect(en.errors.domainFailed).toBe("We couldn't reach the domain service. Please try again.")

    expect(ar.errors.domainLocked).toBe("نطاقك الخاص جزء من خطة Pro.")
    expect(ar.errors.domainPublishFirst).toBe("انشر موقعك أولًا، ثم اربط نطاقك.")
    expect(ar.errors.domainSuspended).toBe("هذا الموقع غير متاح، لذا لا يمكن تغيير نطاقه.")
    expect(ar.errors.domainInvalid).toBe("هذا لا يبدو نطاقًا. أدخله مثل physioclinic.com.")
    expect(ar.errors.domainReserved).toBe("هذا العنوان يخص AppxPrompt أو Vercel. استخدم نطاقًا تملكه.")
    expect(ar.errors.domainInUse).toBe("هذا النطاق مربوط بموقع آخر بالفعل.")
    expect(ar.errors.domainFailed).toBe("تعذّر الوصول إلى خدمة النطاق. حاول مرة أخرى.")
  })
})
