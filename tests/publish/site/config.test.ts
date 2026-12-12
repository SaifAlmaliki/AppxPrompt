import { afterEach, describe, expect, it, vi } from "vitest"

import { appOriginReady, siteHost, siteProjectName, sitePublishingAvailable, sitesConfig } from "@/lib/publish/site/config"

const BASE = { SITES_VERCEL_TOKEN: "t", SITES_VERCEL_TEAM_ID: "team", SITES_HOLDING_PROJECT: "prj_h" }
const NOW = Date.parse("2026-12-12T00:00:00Z")

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("sitesConfig", () => {
  it("defaults the domain to appxprompt.com", () => {
    expect(sitesConfig(BASE)!.domain).toBe("appxprompt.com")
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "" })!.domain).toBe("appxprompt.com")
    expect(sitesConfig(BASE)).toEqual({ token: "t", teamId: "team", domain: "appxprompt.com", holdingProject: "prj_h" })
  })

  it("is null unless the token, team and holding project are all set", () => {
    expect(sitesConfig({ SITES_VERCEL_TOKEN: "t" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_VERCEL_TOKEN: "" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_VERCEL_TEAM_ID: undefined })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_HOLDING_PROJECT: " " })).toBeNull()
  })

  it("lowercases the domain and refuses one that isn't a domain", () => {
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "Sites.Example.COM" })!.domain).toBe("sites.example.com")
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "localhost" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "example.com/path" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "*.example.com" })).toBeNull()
  })

  it("never reads the main Vercel credentials", () => {
    expect(sitesConfig({ VERCEL_TOKEN: "main", VERCEL_TEAM_ID: "team_main", SITES_HOLDING_PROJECT: "prj_h" })).toBeNull()
  })
})

describe("sitePublishingAvailable", () => {
  const ready = { ...BASE, CLOUDHIKE_ENCRYPTION_KEY: "key" }

  it("needs the sites config and the encryption key", () => {
    vi.stubEnv("NODE_ENV", "production")
    expect(sitePublishingAvailable(ready, NOW)).toBe(true)
    expect(sitePublishingAvailable(BASE, NOW)).toBe(false)
    expect(sitePublishingAvailable({ CLOUDHIKE_ENCRYPTION_KEY: "key" }, NOW)).toBe(false)
  })

  it("is false while legacySessionAccepted is true", () => {
    vi.stubEnv("NODE_ENV", "production")
    const env = { ...ready, SESSION_COOKIE_LEGACY_UNTIL: "2026-12-20T00:00:00Z" }
    expect(sitePublishingAvailable(env, NOW)).toBe(false)
    expect(sitePublishingAvailable(env, Date.parse("2026-12-20T00:00:01Z"))).toBe(true)
  })
})

describe("appOriginReady", () => {
  it("needs AppxPrompt's public https address", () => {
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: "https://appxprompt.com" })).toBe(true)
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: " https://app.example.com/ " })).toBe(true)
    expect(appOriginReady({})).toBe(false)
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: "" })).toBe(false)
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: "http://appxprompt.com" })).toBe(false)
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: "https://localhost:3000" })).toBe(false)
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: "https://127.0.0.1" })).toBe(false)
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: "https://app.localhost" })).toBe(false)
    expect(appOriginReady({ NEXT_PUBLIC_APP_URL: "not a url" })).toBe(false)
  })
})

describe("names", () => {
  it("names the Vercel project and the host", () => {
    expect(siteProjectName("abc123")).toBe("site-abc123")
    expect(siteHost("physio-x7k2", sitesConfig(BASE)!)).toBe("physio-x7k2.appxprompt.com")
  })
})
