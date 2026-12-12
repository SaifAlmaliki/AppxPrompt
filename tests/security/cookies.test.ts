import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

import { hostCookieDeletion, hostCookieName, hostCookieOptions, secureCookies } from "@/lib/cookies"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { OAUTH_STATE_COOKIE as SERVICE_OAUTH_STATE } from "@/lib/services/oauth"
import {
  OAUTH_STATE_COOKIE as SOCIAL_OAUTH_STATE,
  legacySessionAccepted,
  readSessionToken,
  sessionCookieName,
} from "@/lib/session"
import { localeCookieName } from "@/i18n/config"

import { SITE_PLAN } from "../publish/site/fixtures"

const ROOT = path.resolve(__dirname, "../..")
const UNTIL = "2026-12-20T00:00:00Z"
const BEFORE = Date.parse("2026-12-19T23:59:59Z")
const AFTER = Date.parse("2026-12-20T00:00:01Z")

const jar = (c: Record<string, string>) => ({ get: (n: string) => (n in c ? { value: c[n] } : undefined) })

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("host-only cookie names and options", () => {
  it("prefixes the name with __Host- only when the cookie is Secure", () => {
    expect(hostCookieName("appxprompt_session", true)).toBe("__Host-appxprompt_session")
    expect(hostCookieName("appxprompt_session", false)).toBe("appxprompt_session")
  })

  it("is HttpOnly, Lax, Path=/ and never has a Domain", () => {
    expect(hostCookieOptions(60, true)).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 60 })
    expect(hostCookieOptions(60, false)).toEqual({ httpOnly: true, secure: false, sameSite: "lax", path: "/", maxAge: 60 })
  })

  it("is Secure in production only", () => {
    vi.stubEnv("NODE_ENV", "production")
    expect(secureCookies()).toBe(true)
    expect(sessionCookieName()).toBe("__Host-appxprompt_session")
    vi.stubEnv("NODE_ENV", "development")
    expect(secureCookies()).toBe(false)
    expect(sessionCookieName()).toBe("appxprompt_session")
  })

  it("deletes with the same Path and Secure, and no Domain", () => {
    expect(hostCookieDeletion("__Host-a", true)).toEqual({ name: "__Host-a", path: "/", secure: true })
    // A __Host- cookie can only be removed by a Secure Set-Cookie, whatever the environment.
    expect(hostCookieDeletion("__Host-a", false)).toEqual({ name: "__Host-a", path: "/", secure: true })
    expect(hostCookieDeletion("a", false)).toEqual({ name: "a", path: "/", secure: false })
  })

  it("names the locale cookie the same way", () => {
    expect(localeCookieName(true)).toBe("__Host-appxprompt-locale")
    expect(localeCookieName(false)).toBe("appxprompt-locale")
  })
})

describe("reading the session token", () => {
  it("prefers the __Host- cookie and accepts the legacy one only during the window", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", UNTIL)
    expect(readSessionToken(jar({ "__Host-appxprompt_session": "new", appxprompt_session: "old" }), BEFORE)).toEqual({ token: "new", legacy: false })
    expect(readSessionToken(jar({ "__Host-appxprompt_session": "new" }), AFTER)).toEqual({ token: "new", legacy: false })
    expect(readSessionToken(jar({ appxprompt_session: "old" }), BEFORE)).toEqual({ token: "old", legacy: true })
    expect(readSessionToken(jar({ appxprompt_session: "old" }), AFTER)).toBeNull()
    expect(readSessionToken(jar({}), BEFORE)).toBeNull()
  })

  it("accepts no legacy cookie when the window is unset or invalid", () => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", "")
    expect(readSessionToken(jar({ appxprompt_session: "old" }), BEFORE)).toBeNull()
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", "soon")
    expect(readSessionToken(jar({ appxprompt_session: "old" }), BEFORE)).toBeNull()
    expect(legacySessionAccepted(BEFORE, {})).toBe(false)
    expect(legacySessionAccepted(BEFORE, { SESSION_COOKIE_LEGACY_UNTIL: UNTIL })).toBe(true)
    expect(legacySessionAccepted(AFTER, { SESSION_COOKIE_LEGACY_UNTIL: UNTIL })).toBe(false)
  })

  it("reads the plain name in development, where there is nothing to migrate", () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", UNTIL)
    expect(legacySessionAccepted(BEFORE)).toBe(false)
    expect(readSessionToken(jar({ appxprompt_session: "dev" }), AFTER)).toEqual({ token: "dev", legacy: false })
    expect(readSessionToken(jar({ "__Host-appxprompt_session": "x" }), BEFORE)).toBeNull()
  })
})

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

const COOKIE_SETTERS = [
  "lib/session.ts",
  "app/api/auth/social/[provider]/route.ts",
  "app/api/auth/social/complete/route.ts",
  "app/api/projects/[projectId]/services/[slug]/oauth/start/route.ts",
  "app/api/oauth/callback/route.ts",
  "app/api/projects/[projectId]/github/connect/route.ts",
  "app/api/github/callback/route.ts",
  "app/api/projects/[projectId]/backend/connect/route.ts",
  "app/api/cloudhike/callback/route.ts",
  "components/language-toggle.tsx",
]

describe("every AppxPrompt cookie", () => {
  it("sets no cookie with a Domain anywhere", () => {
    const offenders: string[] = []
    for (const dir of ["app", "lib", "components", "i18n", "hooks"]) {
      for (const file of sourceFiles(path.join(ROOT, dir))) {
        const source = readFileSync(file, "utf8")
        for (const match of source.matchAll(/cookies\.set\(|store\.set\(|document\.cookie\s*=/g)) {
          if (/domain/i.test(source.slice(match.index, match.index + 300))) offenders.push(path.relative(ROOT, file))
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it("names every cookie through hostCookieName", () => {
    for (const file of COOKIE_SETTERS) {
      const source = readFileSync(path.join(ROOT, file), "utf8")
      expect(source, file).toMatch(/hostCookieName\(|sessionCookieName\(|localeCookieName\(/)
    }
  })

  it("deletes every state cookie at Path=/ and Secure through hostCookieDeletion", () => {
    for (const file of COOKIE_SETTERS.filter((f) => /callback|complete/.test(f))) {
      const source = readFileSync(path.join(ROOT, file), "utf8")
      expect(source, file).toContain("hostCookieDeletion(")
      expect(source, file).not.toMatch(/path:\s*"\/api/)
    }
  })

  it("gives the service and social sign-in state cookies different names, now that both use Path=/", () => {
    expect(SERVICE_OAUTH_STATE).toBe("appxprompt_service_oauth_state")
    expect(SERVICE_OAUTH_STATE).not.toBe(SOCIAL_OAUTH_STATE)
  })

  it("makes the generated site's owner cookie host-only", () => {
    const files = generatedSiteFiles(SITE_PLAN)
    const all = files.map((f) => f.content).join("\n")
    expect(all).toContain('"__Host-appx_owner"')
    expect(all).not.toMatch(/["']appx_owner["']/)
    expect(files.find((f) => f.path === "app/api/appx/owner/route.ts")!.content).not.toMatch(/domain\s*[:=]/i)
  })
})
