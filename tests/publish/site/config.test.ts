import { afterEach, describe, expect, it, vi } from "vitest"

import { appOriginReady, siteHost, siteProjectName, sitePublishingAvailable, sitePublishOpen, sitesConfig } from "@/lib/publish/site/config"

const BASE = { SITES_VERCEL_TOKEN: "t", SITES_VERCEL_TEAM_ID: "team", SITES_HOLDING_PROJECT: "prj_h" }
const NOW = Date.parse("2026-12-12T00:00:00Z")

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("sitesConfig", () => {
  it("defaults the domain to appxprompt.com", () => {
    expect(sitesConfig(BASE)!.domain).toBe("appxprompt.com")
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "" })!.domain).toBe("appxprompt.com")
    expect(sitesConfig(BASE)).toEqual({
      token: "t",
      teamId: "team",
      domain: "appxprompt.com",
      holdingProject: "prj_h",
      shared: false,
      protectedProjects: new Set(),
    })
  })

  it("is null unless the token, team and holding project are all set", () => {
    expect(sitesConfig({ SITES_VERCEL_TOKEN: "t" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_VERCEL_TOKEN: "" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_VERCEL_TEAM_ID: undefined })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_HOLDING_PROJECT: " " })).toBeNull()
  })

  it("falls back to the main Vercel token and team when the sites ones are unset or empty", () => {
    const main = { VERCEL_TOKEN: " main_tok ", VERCEL_TEAM_ID: " team_main ", SITES_HOLDING_PROJECT: "prj_h" }
    expect(sitesConfig(main)).toMatchObject({ token: "main_tok", teamId: "team_main", shared: true })
    expect(sitesConfig({ ...main, SITES_VERCEL_TOKEN: "", SITES_VERCEL_TEAM_ID: "  " })).toMatchObject({
      token: "main_tok",
      teamId: "team_main",
      shared: true,
    })
    expect(sitesConfig({ ...main, SITES_VERCEL_TOKEN: "sites_tok" })).toMatchObject({ token: "sites_tok", teamId: "team_main", shared: true })
  })

  it("prefers explicit SITES_* values over the main ones", () => {
    const env = { VERCEL_TOKEN: "main_tok", VERCEL_TEAM_ID: "team_main", SITES_VERCEL_TOKEN: "sites_tok", SITES_VERCEL_TEAM_ID: "team_sites", SITES_HOLDING_PROJECT: "prj_h" }
    expect(sitesConfig(env)).toMatchObject({ token: "sites_tok", teamId: "team_sites", shared: false })
  })

  it("is shared only when the resolved team is VERCEL_TEAM_ID", () => {
    expect(sitesConfig({ ...BASE, VERCEL_TEAM_ID: "team" })!.shared).toBe(true)
    expect(sitesConfig({ ...BASE, VERCEL_TEAM_ID: " team " })!.shared).toBe(true)
    expect(sitesConfig({ ...BASE, VERCEL_TEAM_ID: "team_main" })!.shared).toBe(false)
    expect(sitesConfig(BASE)!.shared).toBe(false)
  })

  it("is still null without the holding project, even with the main credentials", () => {
    expect(sitesConfig({ VERCEL_TOKEN: "main", VERCEL_TEAM_ID: "team_main" })).toBeNull()
    expect(sitesConfig({ VERCEL_TOKEN: "main", VERCEL_TEAM_ID: "team_main", SITES_HOLDING_PROJECT: " " })).toBeNull()
  })

  it("protects VERCEL_PROJECT_ID and every APPXPROMPT_VERCEL_PROJECTS entry", () => {
    const config = sitesConfig({ ...BASE, VERCEL_PROJECT_ID: " prj_preview ", APPXPROMPT_VERCEL_PROJECTS: "prj_prod, AppxPrompt ,, " })
    expect(config!.protectedProjects).toEqual(new Set(["prj_preview", "prj_prod", "appxprompt"]))
    expect(sitesConfig({ ...BASE, VERCEL_PROJECT_ID: "", APPXPROMPT_VERCEL_PROJECTS: "" })!.protectedProjects).toEqual(new Set())
  })

  it("lowercases the domain and refuses one that isn't a domain", () => {
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "Sites.Example.COM" })!.domain).toBe("sites.example.com")
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "localhost" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "example.com/path" })).toBeNull()
    expect(sitesConfig({ ...BASE, SITES_DOMAIN: "*.example.com" })).toBeNull()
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

describe("the legacy cookie window", () => {
  const ready = { ...BASE, CLOUDHIKE_ENCRYPTION_KEY: "key" }
  const DAY = 24 * 60 * 60 * 1000

  async function freshConfig() {
    vi.resetModules()
    return import("@/lib/publish/site/config")
  }

  it("warns once per process, without the date, when it ends more than 14 days away", async () => {
    vi.stubEnv("NODE_ENV", "production")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const config = await freshConfig()
      const until = new Date(NOW + 15 * DAY).toISOString()
      const env = { ...ready, SESSION_COOKIE_LEGACY_UNTIL: until }
      expect(config.sitePublishingAvailable(env, NOW)).toBe(false)
      config.sitePublishingAvailable(env, NOW)
      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0][0])
      expect(message).toContain("more than 14 days away")
      expect(message).not.toContain(until)
      expect(message).not.toContain(until.slice(0, 10))
    } finally {
      warn.mockRestore()
    }
  })

  it("says nothing when it ends within 14 days, has ended, or isn't set", async () => {
    vi.stubEnv("NODE_ENV", "production")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const config = await freshConfig()
      for (const until of [new Date(NOW + 13 * DAY).toISOString(), new Date(NOW - DAY).toISOString(), "", "soon"]) {
        config.sitePublishingAvailable({ ...ready, SESSION_COOKIE_LEGACY_UNTIL: until }, NOW)
      }
      config.sitePublishingAvailable(ready, NOW)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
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

describe("sitePublishOpen", () => {
  const ready = { ...BASE, CLOUDHIKE_ENCRYPTION_KEY: "key", NEXT_PUBLIC_APP_URL: "https://appxprompt.com" }

  it("needs publishing available and AppxPrompt's public address", () => {
    vi.stubEnv("NODE_ENV", "production")
    expect(sitePublishOpen(ready, NOW)).toBe(true)
    expect(sitePublishOpen({ ...ready, NEXT_PUBLIC_APP_URL: "http://localhost:3000" }, NOW)).toBe(false)
    expect(sitePublishOpen({ ...ready, CLOUDHIKE_ENCRYPTION_KEY: "" }, NOW)).toBe(false)
    expect(sitePublishOpen({ ...ready, SESSION_COOKIE_LEGACY_UNTIL: "2026-12-20T00:00:00Z" }, NOW)).toBe(false)
  })
})

describe("names", () => {
  it("names the Vercel project and the host", () => {
    expect(siteProjectName("abc123")).toBe("site-abc123")
    expect(siteHost("physio-x7k2", sitesConfig(BASE)!)).toBe("physio-x7k2.appxprompt.com")
  })
})
