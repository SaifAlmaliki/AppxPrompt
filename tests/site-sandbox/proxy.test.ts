import { NextRequest } from "next/server"
// The same helper Next's proxy adapter uses to turn a same-host Location into a relative one.
import { getRelativeURL } from "next/dist/shared/lib/router/utils/relativize-url"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createSitePreviewToken, siteInternalSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { config, proxy } from "@/site-template/proxy"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const ORIGIN = "https://sb-1.vercel.run"
const SELFCHECK = JSON.stringify({ ok: true, checks: ["build"] })

const request = (path: string, headers: Record<string, string> = {}) => new NextRequest(`${ORIGIN}${path}`, { headers })
const passes = (response: Response) => response.headers.get("x-middleware-next") === "1"

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.stubEnv("APPX_PROJECT_ID", A)
  vi.stubEnv("APPX_PREVIEW_SECRET", sitePreviewSecret(A))
  vi.stubEnv("APPX_INTERNAL_SECRET", siteInternalSecret(A))
  vi.stubEnv("APPX_SELFCHECK", SELFCHECK)
})

afterEach(() => vi.unstubAllEnvs())

describe("site template proxy", () => {
  it("runs on every path", () => {
    expect(config).toEqual({ matcher: "/:path*" })
  })

  it("enters with a valid token: 303 to the return path and a partitioned cross-site cookie", async () => {
    const t = createSitePreviewToken(A, 7)
    const response = await proxy(request(`/appx-enter?t=${t}&to=${encodeURIComponent("/about")}`))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toMatch(/\/about$/)
    expect(new URL(response.headers.get("location")!).origin).toBe(ORIGIN)
    const cookie = response.headers.get("set-cookie") ?? ""
    expect(cookie).toContain(`appx_preview=${t}`)
    for (const attr of ["Partitioned", "SameSite=None", "HttpOnly", "Secure", "Path=/"]) expect(cookie).toContain(attr)
    const maxAge = Number(/Max-Age=(\d+)/i.exec(cookie)?.[1])
    expect(maxAge).toBeGreaterThan(3500)
    expect(maxAge).toBeLessThanOrEqual(3600)
  })

  it("never redirects off-site from the enter path", async () => {
    const t = createSitePreviewToken(A, 7)
    const response = await proxy(request(`/appx-enter?t=${t}&to=${encodeURIComponent("//evil.com/x")}`))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`)
  })

  it.each(["/.//evil.com", "/a/..//evil.com", "/%2e%2e//evil.com", "/%2e//evil.com", "//evil.com/x"])(
    "keeps %j on-site after Next relativizes the Location",
    async (to) => {
      const t = createSitePreviewToken(A, 7)
      const url = `${ORIGIN}/appx-enter?t=${t}&to=${encodeURIComponent(to)}`
      const response = await proxy(new NextRequest(url))
      expect(response.status).toBe(303)
      const relative = getRelativeURL(response.headers.get("location")!, url)
      expect(relative).toBe("/")
      expect(new URL(relative, url).origin).toBe(ORIGIN)
    },
  )

  it("refuses another project's token, a missing token, and a missing preview secret", async () => {
    expect((await proxy(request(`/appx-enter?t=${createSitePreviewToken(B, 7)}&to=/`))).status).toBe(401)
    expect((await proxy(request(`/appx-enter?to=/`))).status).toBe(401)
    vi.stubEnv("APPX_PREVIEW_SECRET", "")
    expect((await proxy(request(`/appx-enter?t=${createSitePreviewToken(A, 7)}&to=/`))).status).toBe(401)
  })

  it("gates every other path on the preview cookie", async () => {
    const blocked = await proxy(request("/"))
    expect(blocked.status).toBe(401)
    expect(passes(blocked)).toBe(false)
    expect((await blocked.text()).length).toBeGreaterThan(0)

    const t = createSitePreviewToken(A, 7)
    expect(passes(await proxy(request("/", { cookie: `appx_preview=${t}` })))).toBe(true)
    expect((await proxy(request("/", { cookie: `appx_preview=${createSitePreviewToken(B, 7)}` }))).status).toBe(401)
  })

  it("lets AppxPrompt's own requests through on the internal header", async () => {
    expect(passes(await proxy(request("/about", { "x-appxprompt-internal": siteInternalSecret(A) })))).toBe(true)
    expect((await proxy(request("/about", { "x-appxprompt-internal": "wrong" }))).status).toBe(401)
    expect((await proxy(request("/about", { "x-appxprompt-internal": sitePreviewSecret(A) }))).status).toBe(401)
  })

  it("never accepts an empty internal header when the internal secret is unset", async () => {
    vi.stubEnv("APPX_INTERNAL_SECRET", "")
    expect((await proxy(request("/about", { "x-appxprompt-internal": "" }))).status).toBe(401)
    expect((await proxy(request("/appx-internal/health", { "x-appxprompt-internal": "" }))).status).toBe(401)
    delete process.env.APPX_INTERNAL_SECRET
    expect((await proxy(request("/about", { "x-appxprompt-internal": "" }))).status).toBe(401)
  })

  it("serves health and selfcheck only to the internal header", async () => {
    expect((await proxy(request("/appx-internal/selfcheck"))).status).toBe(401)
    expect((await proxy(request("/appx-internal/health"))).status).toBe(401)
    const t = createSitePreviewToken(A, 7)
    expect((await proxy(request("/appx-internal/selfcheck", { cookie: `appx_preview=${t}` }))).status).toBe(401)

    const internal = { "x-appxprompt-internal": siteInternalSecret(A) }
    const health = await proxy(request("/appx-internal/health", internal))
    expect(health.status).toBe(200)
    expect(await health.text()).toBe("ok")
    const selfcheck = await proxy(request("/appx-internal/selfcheck", internal))
    expect(selfcheck.status).toBe(200)
    expect(selfcheck.headers.get("content-type")).toContain("application/json")
    expect(await selfcheck.text()).toBe(SELFCHECK)
  })
})
