import { createElement, type ReactNode } from "react"
import * as React from "react"
import * as jsxRuntime from "react/jsx-runtime"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_BACKEND_COPY } from "@/lib/generated-site/generate/backend"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteOwnerFiles } from "@/lib/generated-site/owner-files"
import { GENERATED_SITE_FORMAT_IGNORES, GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import { adminPathFor } from "@/lib/site-sandbox/admin-link"
import { createSiteOwnerToken, createSitePreviewToken, siteOwnerSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import type { SitePlan } from "@/lib/site-protocol"
import { upstreamHeaders } from "@/site-template/appx/front-gate.mjs"

import { loadSiteModule } from "./load"
import { SITE_HTTP_EXTERNALS } from "./site-http"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const NOW = 1_800_000_000_000
const NOW_S = NOW / 1000
const COPY = SITE_BACKEND_COPY.en
const SITE = "https://site.test"

const plan: SitePlan = SITE_PLAN_FIXTURE

let env: Record<string, string | undefined> = {}
let jar: Record<string, string> = {}

const nextHeaders = {
  cookies: async () => ({ get: (name: string) => (Object.hasOwn(jar, name) ? { name, value: jar[name] } : undefined) }),
}

function load(path: string, p: SitePlan = plan) {
  return loadSiteModule(generatedSiteFiles(p), path, { "server-only": {}, "@/lib/env": { env }, "next/headers": nextHeaders, ...SITE_HTTP_EXTERNALS })
}

const owner = () => load("server/owner.ts")
const route = (p?: SitePlan) => load("app/api/appx/owner/route.ts", p)

function file(files: SiteFile[], path: string): string {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

function enter(query: Record<string, string>) {
  return new Request(`${SITE}/api/appx/owner?${new URLSearchParams(query)}`)
}

/** The owner cookie's value from a route answer's set-cookie. */
function sessionOf(response: Response): string {
  const header = response.headers.get("set-cookie") ?? ""
  return header.slice(header.indexOf("=") + 1, header.indexOf(";"))
}

async function sessionCookie() {
  const response = await route().GET(enter({ t: createSiteOwnerToken(A, 7, "preview", NOW), to: "/admin" }))
  return sessionOf(response)
}

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  env = { APPX_PROJECT_ID: A, APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") }
  jar = {}
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("verifySiteToken", () => {
  it("checks AppxPrompt's owner links by purpose, project and expiry", async () => {
    const o = owner()
    const link = createSiteOwnerToken(A, 7, "preview", NOW)
    expect(await o.verifySiteToken(link, A, siteOwnerSecret(A, "preview"), NOW_S, "owner-link")).toBe(true)
    expect(await o.verifySiteToken(link, A, siteOwnerSecret(A, "preview"), NOW_S + 301, "owner-link")).toBe(false) // expired
    expect(await o.verifySiteToken(link, B, siteOwnerSecret(B, "preview"), NOW_S, "owner-link")).toBe(false) // other site
    expect(await o.verifySiteToken(link, A, siteOwnerSecret(A, "preview"), NOW_S, "owner-session")).toBe(false) // a link isn't a session
    expect(await o.verifySiteToken(link, A, siteOwnerSecret(A, "preview"), NOW_S)).toBe(false) // nor a preview token
  })

  it("never takes a preview link with the live site's secret", async () => {
    const o = owner()
    const link = createSiteOwnerToken(A, 7, "preview", NOW)
    expect(await o.verifySiteToken(link, A, siteOwnerSecret(A, "live"), NOW_S, "owner-link")).toBe(false)
    const live = createSiteOwnerToken(A, 7, "live", NOW)
    expect(await o.verifySiteToken(live, A, siteOwnerSecret(A, "preview"), NOW_S, "owner-link")).toBe(false)
    expect(await o.verifySiteToken(live, A, siteOwnerSecret(A, "live"), NOW_S, "owner-link")).toBe(true)
  })

  it("reads Phase 1's preview tokens without a purpose", async () => {
    const o = owner()
    expect(await o.verifySiteToken(createSitePreviewToken(A, 7, NOW), A, sitePreviewSecret(A), NOW_S)).toBe(true)
    expect(await o.verifySiteToken(createSitePreviewToken(A, 7, NOW), A, sitePreviewSecret(A), NOW_S, "owner-link")).toBe(false)
  })

  it("verifies what signSiteToken signs, and nothing tampered with", async () => {
    const o = owner()
    const secret = siteOwnerSecret(A, "preview")
    const token: string = await o.signSiteToken(A, "7", NOW_S + 60, secret, "owner-session")
    expect(token.split(".").slice(0, 3)).toEqual([A, "7", String(NOW_S + 60)])
    expect(await o.verifySiteToken(token, A, secret, NOW_S, "owner-session")).toBe(true)
    const [p, , exp, sig] = token.split(".")
    expect(await o.verifySiteToken(`${p}.8.${exp}.${sig}`, A, secret, NOW_S, "owner-session")).toBe(false)
    expect(await o.verifySiteToken(`${p}.7.${Number(exp) + 1}.${sig}`, A, secret, NOW_S, "owner-session")).toBe(false)
    expect(await o.verifySiteToken(`${token.slice(0, -2)}xx`, A, secret, NOW_S, "owner-session")).toBe(false)
  })

  it("never throws on malformed input", async () => {
    const o = owner()
    const secret = siteOwnerSecret(A, "preview")
    for (const bad of ["", "garbage", "a.b.c.d", `${A}.7.x.sig`, `${A}.7.9999999999.`, `${A}..9999999999.s`, `${A}.7.99999999999999999999.s`]) {
      expect(await o.verifySiteToken(bad, A, secret, NOW_S, "owner-link")).toBe(false)
    }
    expect(await o.verifySiteToken(undefined, A, secret, NOW_S)).toBe(false)
    expect(await o.verifySiteToken(createSiteOwnerToken(A, 7, "preview", NOW), A, "", NOW_S, "owner-link")).toBe(false)
    expect(await o.verifySiteToken(createSiteOwnerToken(A, 7, "preview", NOW), "", secret, NOW_S, "owner-link")).toBe(false)
  })
})

describe("safeAdminPath", () => {
  it.each(["//evil.com", "https://evil.com", "/\\evil.com", "/.//evil.com", "/%2e//evil.com", "/ok\r\nx", "/ok\u0000x", "", "admin"])(
    "falls back for %j",
    (to) => expect(owner().safeAdminPath(to, "/admin")).toBe("/admin"),
  )

  it("keeps a same-site path, resolved", () => {
    const o = owner()
    expect(o.safeAdminPath("/admin/bookings?x=1", "/admin")).toBe("/admin/bookings?x=1")
    expect(o.safeAdminPath("/admin/../admin/x", "/admin")).toBe("/admin/x")
    expect(o.safeAdminPath(null, "/admin")).toBe("/admin")
  })
})

describe("the owner route", () => {
  it("sets the owner cookie and redirects to the admin path", async () => {
    const response = await route().GET(enter({ t: createSiteOwnerToken(A, 7, "preview", NOW), to: "/admin" }))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/admin")
    const cookie: string = response.headers.get("set-cookie") ?? ""
    expect(cookie.startsWith("__Host-appx_owner=")).toBe(true)
    const attributes = cookie.split(";").slice(1).map((part) => part.trim())
    expect(attributes).toEqual(expect.arrayContaining(["Path=/", "Max-Age=43200", "HttpOnly", "Secure", "SameSite=Lax"]))
    expect(cookie).not.toMatch(/domain=/i)
    expect(response.headers.get("referrer-policy")).toBe("no-referrer")
    expect(response.headers.get("cache-control")).toBe("no-store")
    const o = owner()
    expect(await o.verifySiteToken(sessionOf(response), A, siteOwnerSecret(A, "preview"), NOW_S + 43_199, "owner-session")).toBe(true)
    expect(await o.verifySiteToken(sessionOf(response), A, siteOwnerSecret(A, "preview"), NOW_S + 43_200, "owner-session")).toBe(false)
  })

  it("goes to the admin page asked for, or the plan's admin path", async () => {
    const t = createSiteOwnerToken(A, 7, "preview", NOW)
    expect((await route().GET(enter({ t, to: "/admin/bookings" }))).headers.get("location")).toBe("/admin/bookings")
    expect((await route().GET(enter({ t }))).headers.get("location")).toBe("/admin")
    const elsewhere: SitePlan = {
      ...plan,
      pages: plan.pages.map((page) => (page.id === "admin" ? { ...page, path: "/admin/enquiries" } : page)),
    }
    expect((await route(elsewhere).GET(enter({ t }))).headers.get("location")).toBe("/admin/enquiries")
  })

  it("redirects with a relative location, never next dev's internal address", async () => {
    // Under next dev in the VM, a route handler's request.url is the internal address the front gate proxies to.
    const t = createSiteOwnerToken(A, 7, "preview", NOW)
    const request = new Request(`http://127.0.0.1:41234/api/appx/owner?${new URLSearchParams({ t, to: "/admin" })}`, {
      headers: { host: "sb-x.vercel.run" },
    })
    const response = await route().GET(request)
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/admin")
    expect(response.headers.get("location")).not.toContain("127.0.0.1")
    expect(file(siteOwnerFiles(plan), "app/api/appx/owner/route.ts")).not.toMatch(/new URL\([^)]*,\s*request\.url\)/)
  })

  it("never names the cookie without its prefix", () => {
    for (const f of generatedSiteFiles(plan)) expect(f.content, f.path).not.toMatch(/["']appx_owner["']/)
    expect(file(generatedSiteFiles(plan), "server/owner.ts")).toContain('"__Host-appx_owner"')
  })

  it.each(["//evil.com", "https://evil.com", "/\\evil.com"])("redirects to /admin for to=%s", async (to) => {
    const response = await route().GET(enter({ t: createSiteOwnerToken(A, 7, "preview", NOW), to }))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/admin")
  })

  it("answers 401 for an expired or foreign link and sets no cookie", async () => {
    const links = [
      createSiteOwnerToken(A, 7, "preview", NOW - 301_000),
      createSiteOwnerToken(B, 7, "preview", NOW),
      createSiteOwnerToken(A, 7, "live", NOW),
      createSitePreviewToken(A, 7, NOW),
      "garbage",
    ]
    for (const t of links) {
      const response = await route().GET(enter({ t, to: "/admin" }))
      expect(response.status, t).toBe(401)
      expect(await response.text()).toBe(COPY.linkExpired)
      expect(response.headers.get("content-type")).toContain("text/plain")
      expect(response.headers.get("set-cookie")).toBeNull()
    }
    const none = await route().GET(new Request(`${SITE}/api/appx/owner`))
    expect(none.status).toBe(401)
    expect(none.headers.get("set-cookie")).toBeNull()
  })

  it("answers 503 on a site AppxPrompt hasn't set up", async () => {
    const t = createSiteOwnerToken(A, 7, "preview", NOW)
    env = { APPX_PROJECT_ID: A }
    expect((await route().GET(enter({ t }))).status).toBe(503)
    env = { APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") }
    const response = await route().GET(enter({ t }))
    expect(response.status).toBe(503)
    expect(response.headers.get("set-cookie")).toBeNull()
  })

  it("speaks the site's language", async () => {
    const response = await route({ ...plan, locale: "ar" }).GET(enter({ t: "garbage" }))
    expect(await response.text()).toBe(SITE_BACKEND_COPY.ar.linkExpired)
  })
})

describe("requireOwner", () => {
  const get = (cookie?: string) => new Request(`${SITE}/api/appx/admin/bookings`, { headers: cookie ? { cookie, host: "site.test" } : { host: "site.test" } })

  it("accepts the session cookie it set", async () => {
    const session = await sessionCookie()
    expect(await owner().requireOwner(get(`other=1; __Host-appx_owner=${session}`))).toBeNull()
  })

  it("refuses an owner link used as the cookie, or a cookie for another site", async () => {
    const o = owner()
    const link = createSiteOwnerToken(A, 7, "preview", NOW)
    expect((await o.requireOwner(get(`__Host-appx_owner=${link}`)))?.status).toBe(401)
    const foreign = await o.signSiteToken(B, "7", NOW_S + 60, siteOwnerSecret(B, "preview"), "owner-session")
    expect((await o.requireOwner(get(`__Host-appx_owner=${foreign}`)))?.status).toBe(401)
    const live = await o.signSiteToken(A, "7", NOW_S + 60, siteOwnerSecret(A, "live"), "owner-session")
    expect((await o.requireOwner(get(`__Host-appx_owner=${live}`)))?.status).toBe(401)
  })

  it("refuses the unprefixed cookie name", async () => {
    const session = await sessionCookie()
    expect((await owner().requireOwner(get(`appx_owner=${session}`)))?.status).toBe(401)
  })

  it("refuses an expired session", async () => {
    const session = await sessionCookie()
    vi.setSystemTime(NOW + 43_200_000)
    expect((await owner().requireOwner(get(`__Host-appx_owner=${session}`)))?.status).toBe(401)
  })

  it("accepts the preview cookie only when the preview secret is set", async () => {
    const preview = `appx_preview=${createSitePreviewToken(A, 7, NOW)}`
    expect((await owner().requireOwner(get(preview)))?.status).toBe(401)
    env = { ...env, APPX_PREVIEW_SECRET: sitePreviewSecret(A) }
    expect(await owner().requireOwner(get(preview))).toBeNull()
    expect((await owner().requireOwner(get(`appx_preview=${createSitePreviewToken(B, 7, NOW)}`)))?.status).toBe(401)
  })

  it("refuses a cross-site POST with the owner cookie", async () => {
    const session = await sessionCookie()
    const response = await owner().requireOwner(
      new Request(`${SITE}/api/appx/admin/bookings`, {
        method: "POST",
        headers: { cookie: `__Host-appx_owner=${session}`, origin: "https://evil.com", host: "site.test" },
      }),
    )
    expect(response?.status).toBe(403)
    const body = await response?.json()
    expect(body.error).toEqual({ code: "forbidden", message: COPY.forbidden })
  })

  it.each(["PATCH", "DELETE", "PUT"])("refuses a cross-site %s", async (method) => {
    const session = await sessionCookie()
    const response = await owner().requireOwner(
      new Request(`${SITE}/api/appx/admin/bookings/1`, {
        method,
        headers: { cookie: `__Host-appx_owner=${session}`, origin: "https://site.test.evil.com", host: "site.test" },
      }),
    )
    expect(response?.status).toBe(403)
  })

  it("refuses a POST without Origin, or with an Origin of null", async () => {
    const session = await sessionCookie()
    const cases: Record<string, string>[] = [
      { cookie: `__Host-appx_owner=${session}`, host: "site.test" },
      { cookie: `__Host-appx_owner=${session}`, host: "site.test", origin: "null" },
    ]
    for (const headers of cases) {
      const response = await owner().requireOwner(new Request(`${SITE}/api/appx/admin/bookings`, { method: "POST", headers }))
      expect(response?.status).toBe(403)
    }
  })

  it("allows a same-site POST", async () => {
    const session = await sessionCookie()
    const response = await owner().requireOwner(
      new Request(`${SITE}/api/appx/admin/bookings`, {
        method: "POST",
        headers: { cookie: `__Host-appx_owner=${session}`, origin: "https://site.test", "x-forwarded-host": "site.test" },
      }),
    )
    expect(response).toBeNull()
  })

  it("compares with x-forwarded-host when it's set, as Next's own server actions do", async () => {
    const session = await sessionCookie()
    const response = await owner().requireOwner(
      new Request(`http://127.0.0.1:41234/api/appx/admin/bookings`, {
        method: "POST",
        headers: { cookie: `__Host-appx_owner=${session}`, origin: "https://site.test", host: "127.0.0.1:41234", "x-forwarded-host": "site.test" },
      }),
    )
    expect(response).toBeNull()
  })

  it("allows a same-site POST through the preview VM's front gate, as next dev sees it", async () => {
    const preview = `appx_preview=${createSitePreviewToken(A, 7, NOW)}`
    env = { ...env, APPX_PREVIEW_SECRET: sitePreviewSecret(A) }
    const host = "sb-abc123.vercel.run"
    const requestOf = (origin: string) => {
      // The front gate keeps Host and leaves Origin alone off next's dev resources; next then fills x-forwarded-host.
      const headers = upstreamHeaders(
        { host, origin, cookie: preview, "content-type": "application/json", connection: "keep-alive" },
        { rawUrl: "/api/appx/admin/bookings", internalOrigin: "http://127.0.0.1:41234" },
      ) as Record<string, string>
      headers["x-forwarded-host"] ??= headers.host
      return new Request("http://127.0.0.1:41234/api/appx/admin/bookings", { method: "POST", headers })
    }
    expect(await owner().requireOwner(requestOf(`https://${host}`))).toBeNull()
    expect((await owner().requireOwner(requestOf("https://evil.com")))?.status).toBe(403)
  })

  it("lets GET, HEAD and OPTIONS through without Origin", async () => {
    const session = await sessionCookie()
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      const request = new Request(`${SITE}/api/appx/admin/bookings`, { method, headers: { cookie: `__Host-appx_owner=${session}` } })
      expect(await owner().requireOwner(request), method).toBeNull()
    }
  })

  it("answers 401 owner_required with no cookie", async () => {
    const response = await owner().requireOwner(get())
    expect(response?.status).toBe(401)
    const body = await response?.json()
    expect(body.error.code).toBe("owner_required")
    expect(body.error.message).toBe(COPY.ownerRequired)
  })

  it("refuses everyone on a site AppxPrompt hasn't set up", async () => {
    const session = await sessionCookie()
    env = { APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") }
    expect((await owner().requireOwner(get(`__Host-appx_owner=${session}`)))?.status).toBe(401)
  })
})

describe("isOwnerSession", () => {
  it("reads the request's cookies through next/headers", async () => {
    const session = await sessionCookie()
    expect(await owner().isOwnerSession()).toBe(false)
    jar = { "__Host-appx_owner": session }
    expect(await owner().isOwnerSession()).toBe(true)
    jar = { appx_preview: createSitePreviewToken(A, 7, NOW) }
    expect(await owner().isOwnerSession()).toBe(false)
    env = { ...env, APPX_PREVIEW_SECRET: sitePreviewSecret(A) }
    expect(await owner().isOwnerSession()).toBe(true)
  })
})

function LinkStub(props: { href: string; className?: string; children?: ReactNode }) {
  return createElement("a", { href: props.href, className: props.className }, props.children)
}

/** As React writes text into HTML. */
const escaped = (text: string) => text.replaceAll("'", "&#x27;")

async function renderLayout(isOwner: boolean, p: SitePlan = plan) {
  const exports = loadSiteModule(generatedSiteFiles(p), "app/(admin)/layout.tsx", {
    react: React,
    "react/jsx-runtime": jsxRuntime,
    "next/link": { __esModule: true, default: LinkStub },
    "@/server/owner": { isOwnerSession: async () => isOwner },
  })
  return { html: renderToStaticMarkup(await exports.default({ children: "ADMIN" })), exports }
}

describe("the admin layout", () => {
  it("gates the admin layout and keeps it out of search", async () => {
    const source = file(generatedSiteFiles(plan), "app/(admin)/layout.tsx")
    expect(source).toContain("isOwnerSession")
    expect(source).toContain('from "@/server/owner"')
    expect(source).toContain("robots: { index: false, follow: false }")
    expect(source).toMatch(/presentation/i)
    const { exports } = await renderLayout(true)
    expect(exports.metadata).toEqual({ robots: { index: false, follow: false } })
  })

  it("shows the owner their admin page", async () => {
    const { html } = await renderLayout(true)
    expect(html).toContain("ADMIN")
    expect(html).toContain("Harbour Physio")
    expect(html).not.toContain(escaped(COPY.ownerOnlyTitle))
  })

  it("shows anyone else the owner-only notice instead, inside the slim bar", async () => {
    const { html } = await renderLayout(false)
    expect(html).not.toContain("ADMIN")
    expect(html).toContain("Harbour Physio")
    expect(html).toContain(escaped(COPY.ownerOnlyTitle))
    expect(html).toContain(escaped(COPY.ownerOnlyBody))
    expect(html).toContain('<main id="main"')
    const ar = await renderLayout(false, { ...plan, locale: "ar" })
    expect(ar.html).toContain(SITE_BACKEND_COPY.ar.ownerOnlyTitle)
  })
})

describe("the owner files", () => {
  it("are generated paths, outside the formatter", () => {
    for (const f of siteOwnerFiles(plan)) {
      expect(GENERATED_SITE_PATHS(f.path), f.path).toBe(true)
      expect(generatedSiteFiles(plan).map((g) => g.path)).toContain(f.path)
    }
    expect(siteOwnerFiles(plan).map((f) => f.path).sort()).toEqual([
      "app/api/appx/admin/[collection]/[id]/route.ts",
      "app/api/appx/admin/[collection]/route.ts",
      "app/api/appx/owner/route.ts",
      "lib/backend/admin.ts",
      "server/owner.ts",
    ])
    for (const path of ["server/owner.ts", "app/api/appx/admin/bookings/route.ts", "lib/backend/admin.ts"])
      expect(GENERATED_SITE_PATHS(path), path).toBe(true)
    expect(GENERATED_SITE_PATHS("app/api/bookings/route.ts")).toBe(false)
    expect(GENERATED_SITE_PATHS("app/api/appxish/route.ts")).toBe(false)
    expect(GENERATED_SITE_FORMAT_IGNORES).toEqual(expect.arrayContaining(["server/owner.ts", "app/api/appx/**"]))
  })

  it("keep the owner secret on the server and use only Web Crypto", () => {
    const source = file(siteOwnerFiles(plan), "server/owner.ts")
    expect(source.startsWith('import "server-only";')).toBe(true)
    expect(source).not.toMatch(/node:crypto|process\.env/)
    expect(source).toContain("crypto.subtle")
    expect(file(siteOwnerFiles(plan), "app/api/appx/owner/route.ts")).not.toMatch(/process\.env/)
  })

  it("has the owner copy in both languages", () => {
    for (const key of ["linkExpired", "ownerOnlyTitle", "ownerOnlyBody", "ownerRequired", "forbidden"] as const) {
      expect(SITE_BACKEND_COPY.en[key].trim()).not.toBe("")
      expect(SITE_BACKEND_COPY.ar[key].trim()).not.toBe("")
    }
    expect(SITE_BACKEND_COPY.en.linkExpired).toBe("This admin link has expired. Open the admin again from AppxPrompt.")
    expect(SITE_BACKEND_COPY.ar.ownerOnlyBody).toBe("افتحها من مساحة عملك في AppxPrompt عبر «فتح لوحة الإدارة».")
  })
})

describe("adminPathFor", () => {
  const withPages = (pages: SitePlan["pages"]): SitePlan => ({ ...plan, pages })
  const page = (id: string, path: string, kind: "admin" | "app" | "marketing" = "admin", access: "owner" | "public" = "owner") => ({
    id,
    name: id,
    path,
    purpose: "",
    keyElements: [],
    kind,
    access,
  })

  it("is /admin when the plan has it", () => {
    expect(adminPathFor(plan)).toBe("/admin")
    expect(adminPathFor(withPages([page("b", "/admin/bookings"), page("a", "/admin")]))).toBe("/admin")
  })

  it("is the first owner page otherwise, and /admin with none", () => {
    expect(adminPathFor(withPages([page("home", "/", "marketing", "public"), page("e", "/admin/enquiries"), page("b", "/admin/bookings")]))).toBe(
      "/admin/enquiries",
    )
    expect(adminPathFor(withPages([page("home", "/", "marketing", "public")]))).toBe("/admin")
    expect(adminPathFor(withPages([page("x", "/admin/[bookingId]")]))).toBe("/admin")
    expect(adminPathFor({ ...plan, pages: undefined as unknown as SitePlan["pages"] })).toBe("/admin")
  })
})
