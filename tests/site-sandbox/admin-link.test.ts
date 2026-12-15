import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { adminPathFor, siteAdminUrl, siteLiveAdminUrl } from "@/lib/site-sandbox/admin-link"
import { createSiteOwnerToken, siteOwnerSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import type { SitePlan } from "@/lib/site-protocol"
import { safeReturnPath, verifyPreviewToken } from "@/site-template/appx/preview-auth"

import { loadSiteModule } from "../generated-site/load"
import { SITE_HTTP_EXTERNALS } from "../generated-site/site-http"
import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const NOW = 1_800_000_000_000
const NOW_S = NOW / 1000
const DOMAIN = "https://abc.vercel.run"

let env: Record<string, string | undefined> = {}

/** The generated site's own owner module, which checks the link inside the VM. */
function siteOwner() {
  return loadSiteModule(generatedSiteFiles(SITE_PLAN_FIXTURE), "server/owner.ts", {
    "server-only": {},
    "@/lib/env": { env },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    ...SITE_HTTP_EXTERNALS,
  })
}

function siteOwnerRoute() {
  return loadSiteModule(generatedSiteFiles(SITE_PLAN_FIXTURE), "app/api/appx/owner/route.ts", {
    "server-only": {},
    "@/lib/env": { env },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    ...SITE_HTTP_EXTERNALS,
  })
}

const link = (adminPath = "/admin", projectId = A) =>
  new URL(siteAdminUrl({ projectId, userId: 7, adminPath, previewDomain: DOMAIN, now: NOW }))

/** The owner route's address inside the link, as the preview gate sends the browser on to it. */
const ownerStep = (url: URL) => new URL(url.searchParams.get("to")!, DOMAIN)

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  env = { APPX_PROJECT_ID: A, APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("siteAdminUrl", () => {
  it("enters the preview with a preview token, then goes to the owner route", async () => {
    const url = link()
    expect(url.origin + url.pathname).toBe(`${DOMAIN}/appx-enter`)
    expect(await verifyPreviewToken(url.searchParams.get("t")!, A, sitePreviewSecret(A), NOW_S)).toBe(true)
    const to = ownerStep(url)
    expect(to.origin).toBe(DOMAIN)
    expect(to.pathname).toBe("/api/appx/owner")
    expect(to.searchParams.get("to")).toBe("/admin")
  })

  it("passes the preview gate's return-path check unchanged", () => {
    const to = link("/admin/bookings").searchParams.get("to")
    expect(safeReturnPath(to)).toBe(to)
    expect(ownerStep(link("/admin/bookings")).searchParams.get("to")).toBe("/admin/bookings")
  })

  it("signs the owner link with the preview's owner secret, never the live site's", async () => {
    const t = ownerStep(link()).searchParams.get("t")!
    const o = siteOwner()
    expect(await o.verifySiteToken(t, A, siteOwnerSecret(A, "preview"), NOW_S, "owner-link")).toBe(true)
    expect(await o.verifySiteToken(t, A, siteOwnerSecret(A, "live"), NOW_S, "owner-link")).toBe(false)
    expect(await o.verifySiteToken(t, B, siteOwnerSecret(B, "preview"), NOW_S, "owner-link")).toBe(false)
  })

  it("is an owner link for five minutes; the preview token keeps Phase 1's hour", async () => {
    const url = link()
    const t = ownerStep(url).searchParams.get("t")!
    const o = siteOwner()
    expect(await o.verifySiteToken(t, A, siteOwnerSecret(A, "preview"), NOW_S + 299, "owner-link")).toBe(true)
    expect(await o.verifySiteToken(t, A, siteOwnerSecret(A, "preview"), NOW_S + 300, "owner-link")).toBe(false)
    expect(await verifyPreviewToken(url.searchParams.get("t")!, A, sitePreviewSecret(A), NOW_S + 3599)).toBe(true)
    expect(await verifyPreviewToken(url.searchParams.get("t")!, A, sitePreviewSecret(A), NOW_S + 3600)).toBe(false)
  })

  it("signs the owner in on the preview's owner route", async () => {
    const response = await siteOwnerRoute().GET(new Request(ownerStep(link())))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/admin")
    expect(response.headers.get("set-cookie")).toContain("__Host-appx_owner=")
  })

  it("is refused by a live site's owner route, and once stale, by the preview's", async () => {
    const live = { ...env, APPX_OWNER_SECRET: siteOwnerSecret(A, "live") }
    env = live
    const refused = await siteOwnerRoute().GET(new Request(ownerStep(link())))
    expect(refused.status).toBe(401)
    expect(refused.headers.get("set-cookie")).toBeNull()

    env = { APPX_PROJECT_ID: A, APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") }
    const stale = ownerStep(link())
    vi.setSystemTime(NOW + 300_000)
    const expired = await siteOwnerRoute().GET(new Request(stale))
    expect(expired.status).toBe(401)
    expect(expired.headers.get("set-cookie")).toBeNull()
  })
})

describe("siteLiveAdminUrl", () => {
  const LIVE = "https://physio-clinic-x7k2.appxprompt.com"
  const live = (adminPath = "/admin") => new URL(siteLiveAdminUrl({ projectId: A, userId: 7, adminPath, liveUrl: LIVE, now: NOW }))

  it("goes straight to the live site's owner route, with no preview gate", () => {
    const url = live("/admin/bookings")
    expect(url.origin + url.pathname).toBe(`${LIVE}/api/appx/owner`)
    expect(url.searchParams.get("to")).toBe("/admin/bookings")
    expect(url.href).toBe(`${LIVE}/api/appx/owner?t=${createSiteOwnerToken(A, 7, "live", NOW)}&to=${encodeURIComponent("/admin/bookings")}`)
  })

  it("signs the owner link with the live site's owner secret, never the preview's", async () => {
    const t = live().searchParams.get("t")!
    const o = siteOwner()
    expect(await o.verifySiteToken(t, A, siteOwnerSecret(A, "live"), NOW_S, "owner-link")).toBe(true)
    expect(await o.verifySiteToken(t, A, siteOwnerSecret(A, "preview"), NOW_S, "owner-link")).toBe(false)
    expect(await o.verifySiteToken(t, A, siteOwnerSecret(A, "live"), NOW_S + 300, "owner-link")).toBe(false)
  })

  it("signs the owner in on the live site's owner route, and the preview's refuses it", async () => {
    env = { APPX_PROJECT_ID: A, APPX_OWNER_SECRET: siteOwnerSecret(A, "live") }
    const response = await siteOwnerRoute().GET(new Request(live()))
    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBe("/admin")

    env = { APPX_PROJECT_ID: A, APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") }
    expect((await siteOwnerRoute().GET(new Request(live()))).status).toBe(401)
  })
})

describe("adminPathFor", () => {
  const planWith = (pages: SitePlan["pages"]): SitePlan => ({ ...SITE_PLAN_FIXTURE, pages })
  const ownerPage = (path: string) => ({ id: path, name: path, path, purpose: "", keyElements: [], kind: "admin" as const, access: "owner" as const })

  it("is the plan's owner page, or /admin without one", () => {
    expect(adminPathFor(SITE_PLAN_FIXTURE)).toBe("/admin")
    expect(adminPathFor(planWith([ownerPage("/admin/enquiries")]))).toBe("/admin/enquiries")
    expect(adminPathFor(planWith([]))).toBe("/admin")
  })
})
