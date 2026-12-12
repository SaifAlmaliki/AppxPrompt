import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { appOrigins, assertSameOrigin, originCheckApplies } from "@/lib/same-origin"
import { config, proxy } from "@/proxy"

const post = (headers: Record<string, string>, path = "/api/projects") =>
  new Request(`https://appxprompt.com${path}`, { method: "POST", headers })

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("VERCEL_ENV", "production")
  vi.stubEnv("APP_EXTRA_ORIGINS", "")
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("assertSameOrigin", () => {
  it("allows AppxPrompt's own origin", () => {
    expect(assertSameOrigin(post({ origin: "https://appxprompt.com" }))).toBeNull()
  })

  it.each(["https://physio-x7k2.appxprompt.com", "https://appxprompt.com.evil.com", "http://appxprompt.com", "null", "https://evil.example"])(
    "refuses Origin %s",
    async (origin) => {
      const refused = assertSameOrigin(post({ origin }))!
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual({ code: "cross-origin" })
    },
  )

  it("refuses a sibling site even when Sec-Fetch-Site says same-origin", () => {
    expect(assertSameOrigin(post({ origin: "https://evil.appxprompt.com", "sec-fetch-site": "same-origin" }))!.status).toBe(403)
  })

  it("allows a request with neither Origin nor Sec-Fetch-Site, as curl and servers send", () => {
    expect(assertSameOrigin(post({}))).toBeNull()
  })

  it("without Origin, allows same-origin and refuses every other Sec-Fetch-Site", () => {
    expect(assertSameOrigin(post({ "sec-fetch-site": "same-origin" }))).toBeNull()
    expect(assertSameOrigin(post({ "sec-fetch-site": "same-site" }))!.status).toBe(403)
    expect(assertSameOrigin(post({ "sec-fetch-site": "cross-site" }))!.status).toBe(403)
    expect(assertSameOrigin(post({ "sec-fetch-site": "none" }))!.status).toBe(403)
  })

  it("leaves reads alone", () => {
    const get = new Request("https://appxprompt.com/api/projects", { headers: { origin: "https://evil.appxprompt.com" } })
    expect(assertSameOrigin(get)).toBeNull()
    const head = new Request("https://appxprompt.com/api/projects", { method: "HEAD", headers: { origin: "https://evil.example" } })
    expect(assertSameOrigin(head)).toBeNull()
    const options = new Request("https://appxprompt.com/api/projects", { method: "OPTIONS", headers: { origin: "https://evil.example" } })
    expect(assertSameOrigin(options)).toBeNull()
  })

  it("checks PUT, PATCH and DELETE too", () => {
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const request = new Request("https://appxprompt.com/api/projects/p1", { method, headers: { origin: "https://evil.example" } })
      expect(assertSameOrigin(request)!.status, method).toBe(403)
    }
  })

  it("leaves the exempt routes alone", () => {
    expect(assertSameOrigin(post({ origin: "https://evil.example" }, "/api/apps/p1/data/x"))).toBeNull()
    expect(assertSameOrigin(post({ origin: "https://evil.example" }, "/api/jobs/build-step"))).toBeNull()
    expect(assertSameOrigin(post({ origin: "https://evil.example" }, "/api/billing/webhook"))).toBeNull()
  })

  it("accepts a preview deployment's own origin outside production", () => {
    vi.stubEnv("VERCEL_ENV", "preview")
    const request = new Request("https://appxprompt-git-x.vercel.app/api/projects", {
      method: "POST",
      headers: { origin: "https://appxprompt-git-x.vercel.app" },
    })
    expect(assertSameOrigin(request)).toBeNull()
  })

  it("accepts the request's own origin in production only when it is the app's URL", () => {
    const request = new Request("https://appxprompt-git-x.vercel.app/api/projects", {
      method: "POST",
      headers: { origin: "https://appxprompt-git-x.vercel.app" },
    })
    expect(assertSameOrigin(request)!.status).toBe(403)
  })
})

describe("appOrigins", () => {
  const request = new Request("https://preview.example/api/projects", { method: "POST" })

  it("is the app's URL in production, and adds the request's origin elsewhere", () => {
    expect(appOrigins(request, { NEXT_PUBLIC_APP_URL: "https://appxprompt.com/some/path", VERCEL_ENV: "production" })).toEqual(["https://appxprompt.com"])
    expect(appOrigins(request, { NEXT_PUBLIC_APP_URL: "https://appxprompt.com", VERCEL_ENV: "preview" })).toEqual(["https://appxprompt.com", "https://preview.example"])
    expect(appOrigins(request, { NEXT_PUBLIC_APP_URL: "https://appxprompt.com" })).toEqual(["https://appxprompt.com", "https://preview.example"])
  })

  it("is the request's origin only when the app's URL is unset", () => {
    expect(appOrigins(request, { VERCEL_ENV: "production" })).toEqual(["https://preview.example"])
    expect(appOrigins(request, {})).toEqual(["https://preview.example"])
  })

  it("adds valid https APP_EXTRA_ORIGINS and ignores the rest, logging once without the values", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const env = {
      NEXT_PUBLIC_APP_URL: "https://appxprompt.com",
      VERCEL_ENV: "production",
      APP_EXTRA_ORIGINS: " https://www.appxprompt.com , http://plain.example, https://with.path/x, not a url, *.appxprompt.com, ,https://ok.example:8443",
    }
    expect(appOrigins(request, env)).toEqual(["https://appxprompt.com", "https://www.appxprompt.com", "https://ok.example:8443"])
    appOrigins(request, env)
    expect(warn).toHaveBeenCalledTimes(1)
    const logged = warn.mock.calls.flat().join(" ")
    for (const value of ["plain.example", "with.path", "not a url", "*.appxprompt.com"]) expect(logged).not.toContain(value)
  })
})

describe("originCheckApplies", () => {
  it("applies to state-changing methods under /api/ outside the exemptions", () => {
    expect(originCheckApplies("POST", "/api/projects")).toBe(true)
    expect(originCheckApplies("delete", "/api/projects/p1")).toBe(true)
    expect(originCheckApplies("GET", "/api/projects")).toBe(false)
    expect(originCheckApplies("POST", "/dashboard")).toBe(false)
    expect(originCheckApplies("POST", "/api/apps/p1/collections/x")).toBe(false)
    expect(originCheckApplies("POST", "/api/billing/webhook")).toBe(false)
  })

  it("does not stretch an exemption over a longer path", () => {
    expect(originCheckApplies("POST", "/api/billing")).toBe(true)
    expect(originCheckApplies("POST", "/api/billing/webhooks")).toBe(true)
    expect(originCheckApplies("POST", "/api/appsx")).toBe(true)
    expect(originCheckApplies("POST", "/api/jobsx/x")).toBe(true)
  })
})

describe("proxy", () => {
  it("matches the API only", () => {
    expect(config).toEqual({ matcher: "/api/:path*" })
  })

  it("refuses a cross-origin request with 403 and passes an allowed one on", async () => {
    const refused = proxy(new NextRequest("https://appxprompt.com/api/projects", { method: "POST", headers: { origin: "https://evil.example" } }))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ code: "cross-origin" })

    const allowed = proxy(new NextRequest("https://appxprompt.com/api/projects", { method: "POST", headers: { origin: "https://appxprompt.com" } }))
    expect(allowed.headers.get("x-middleware-next")).toBe("1")
  })
})
