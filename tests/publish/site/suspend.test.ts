import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePublishDeps } from "@/lib/publish/site/publish"
import { isSiteAdmin } from "@/lib/publish/site/admins"
import { suspendSite, unsuspendSite } from "@/lib/publish/site/suspend"
import { DomainInUseError, VercelError } from "@/lib/publish/site/vercel"
import type { SessionUser } from "@/lib/session"

import { FREE_USER, PRO_USER, SITE_PROJECT } from "./fixtures"
import { HOST, ID, publisherHarness, START } from "./harness"

const mocks = vi.hoisted(() => ({
  user: null as SessionUser | null,
  project: null as Record<string, unknown> | null,
  deps: null as SitePublishDeps | null,
}))

vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session")>()),
  getCurrentUser: async () => mocks.user,
}))
vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  db: { select: () => ({ from: () => ({ where: async () => (mocks.project ? [mocks.project] : []) }) }) },
}))
vi.mock("@/lib/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/i18n/server")>()
  return {
    ...actual,
    errorResponse: async (key: string, status: number, extra: Record<string, unknown> = {}) => Response.json({ key, ...extra }, { status }),
  }
})
vi.mock("@/lib/publish/site/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/publish/site/publish")>()),
  productionSiteDeps: () => mocks.deps,
}))

import { POST } from "@/app/api/admin/sites/[projectId]/suspend/route"

const ADMIN: SessionUser = { ...FREE_USER, id: 3, name: "Admin", email: "admin@example.com" }
const BY = { by: ADMIN.id, reason: "phishing" }

/** A live Pro site with its own host and a custom domain, with its companion when it has one, on its Vercel project. */
function liveSite(c: ReturnType<typeof publisherHarness>, customDomain = "physio.com") {
  c.seed({ status: "ready", name: "physio-clinic-x7k2", liveUrl: `https://${HOST}`, vercelProjectId: "prj_1", customDomain, customDomainStatus: "connected", badge: false })
  const companion = customDomain === "physio.com" ? "www.physio.com" : customDomain === "www.physio.com" ? "physio.com" : null
  c.vercel.domains.set("prj_1", [HOST, customDomain, ...(companion ? [companion] : [])])
  if (companion) c.vercel.redirects.set(`prj_1 ${companion}`, customDomain)
}

/** Every store and Vercel call in order. */
function recordOrder(c: ReturnType<typeof publisherHarness>) {
  const order: unknown[][] = []
  const suspend = c.store.suspend
  c.store.suspend = async (...args) => {
    order.push(["suspend", args[0]])
    return suspend(...args)
  }
  for (const method of ["listDomains", "addDomain", "removeDomain"] as const) {
    const original = c.vercel.vercel[method] as (...args: string[]) => Promise<unknown>
    ;(c.vercel.vercel[method] as unknown) = async (...args: string[]) => {
      if (method !== "listDomains") order.push([method, ...args])
      return original(...args)
    }
  }
  return order
}

let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("SITE_ADMIN_USERS", "3")
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  errorLog.mockRestore()
})

describe("isSiteAdmin", () => {
  it("allows nobody when SITE_ADMIN_USERS is unset or blank", () => {
    expect(isSiteAdmin(7, {})).toBe(false)
    expect(isSiteAdmin(7, { SITE_ADMIN_USERS: "" })).toBe(false)
    expect(isSiteAdmin(7, { SITE_ADMIN_USERS: "  " })).toBe(false)
  })

  it("allows only the listed ids", () => {
    expect(isSiteAdmin(7, { SITE_ADMIN_USERS: "3, 7" })).toBe(true)
    expect(isSiteAdmin(3, { SITE_ADMIN_USERS: "3, 7" })).toBe(true)
    expect(isSiteAdmin(8, { SITE_ADMIN_USERS: "3, 7" })).toBe(false)
    expect(isSiteAdmin(7, { SITE_ADMIN_USERS: "37, x7, 7x" })).toBe(false)
  })

  it("reads process.env by default", () => {
    expect(isSiteAdmin(3)).toBe(true)
    expect(isSiteAdmin(7)).toBe(false)
  })
})

describe("suspendSite", () => {
  it("suspends: the row first, then removes every domain, and parks the custom domain and its www on the holding project", async () => {
    const c = publisherHarness()
    liveSite(c)
    const order = recordOrder(c)
    const row = await suspendSite(c.deps, ID, BY)
    // The www redirects to the apex, so it comes off first.
    expect(order).toEqual([
      ["suspend", ID],
      ["removeDomain", "prj_1", HOST],
      ["removeDomain", "prj_1", "www.physio.com"],
      ["removeDomain", "prj_1", "physio.com"],
      ["addDomain", "prj_holding", "physio.com"],
      ["addDomain", "prj_holding", "www.physio.com"],
    ])
    expect(row).toMatchObject({ status: "suspended", suspendedBy: ADMIN.id, suspendedReason: "phishing", liveUrl: `https://${HOST}` })
    expect(row.suspendedAt).toEqual(new Date(START))
    expect(c.vercel.domains.get("prj_1")).toEqual([])
    expect(c.vercel.domains.get("prj_holding")).toEqual(["physio.com", "www.physio.com"])
    // Parked plainly: nothing on the holding project redirects.
    expect(c.vercel.redirects.size).toBe(0)
  })

  it("parks the apex too when the owner chose the www, and a subdomain alone", async () => {
    const www = publisherHarness()
    liveSite(www, "www.physio.com")
    await suspendSite(www.deps, ID, BY)
    expect(www.vercel.domains.get("prj_holding")).toEqual(["www.physio.com", "physio.com"])

    // The apex redirects to the www on the site's project, so it comes off there first.
    expect(www.vercel.calls.removeDomain.filter(([project]) => project === "prj_1").map(([, domain]) => domain)).toEqual([HOST, "physio.com", "www.physio.com"])

    const sub = publisherHarness()
    liveSite(sub, "book.physio.com")
    await suspendSite(sub.deps, ID, BY)
    expect(sub.vercel.domains.get("prj_holding")).toEqual(["book.physio.com"])
  })

  it("parks and unparks a pending replacement's pair too (D4)", async () => {
    const c = publisherHarness({ ownerPlan: async () => "pro" })
    liveSite(c)
    c.store.rows.set(ID, { ...c.store.rows.get(ID)!, pendingDomain: "book.physio.co.uk", pendingDomainStatus: "pending" })
    c.vercel.domains.set("prj_1", [...c.vercel.domains.get("prj_1")!, "book.physio.co.uk"])
    await suspendSite(c.deps, ID, BY)
    expect(c.vercel.domains.get("prj_1")).toEqual([])
    expect(c.vercel.domains.get("prj_holding")).toEqual(["physio.com", "www.physio.com", "book.physio.co.uk"])
    await unsuspendSite(c.deps, ID)
    expect(c.vercel.domains.get("prj_holding")).toEqual([])
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com", "book.physio.co.uk"])
  })

  it("parks a pair only when it was on the site's project or its ownership record matches", async () => {
    const c = publisherHarness({ ownerPlan: async () => "pro" })
    liveSite(c)
    // A replacement the owner typed but never proved: nothing of it is on the project.
    c.store.rows.set(ID, { ...c.store.rows.get(ID)!, pendingDomain: "book.physio.co.uk" })
    c.ownership.answer = "missing"
    await suspendSite(c.deps, ID, BY)
    expect(c.vercel.domains.get("prj_holding")).toEqual(["physio.com", "www.physio.com"])
    expect(c.ownership.asked).toEqual([[ID, "book.physio.co.uk"]])
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("physio")

    const proved = publisherHarness({ ownerPlan: async () => "pro" })
    proved.seed({ status: "ready", name: "physio-clinic-x7k2", liveUrl: `https://${HOST}`, vercelProjectId: "prj_1", customDomain: "physio.com" })
    proved.vercel.domains.set("prj_1", [HOST])
    await suspendSite(proved.deps, ID, BY)
    expect(proved.vercel.domains.get("prj_holding")).toEqual(["physio.com", "www.physio.com"])
  })

  it("parks what it can when another project holds the companion, and logs no domain", async () => {
    const c = publisherHarness()
    liveSite(c)
    const add = c.vercel.vercel.addDomain
    c.vercel.vercel.addDomain = async (id, domain, redirect) => {
      if (domain === "www.physio.com") throw new DomainInUseError("POST", "/v10/projects/:project/domains", 409, "domain_taken")
      return add(id, domain, redirect)
    }
    expect((await suspendSite(c.deps, ID, BY)).status).toBe("suspended")
    expect(c.vercel.domains.get("prj_holding")).toEqual(["physio.com"])
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("physio.com")
  })

  it("a publish after suspending is refused", async () => {
    const c = publisherHarness()
    liveSite(c)
    await suspendSite(c.deps, ID, BY)
    await expect(c.publisher.start(SITE_PROJECT, FREE_USER)).rejects.toMatchObject({ key: "siteSuspended", status: 403 })
    expect(c.jobs.queue).toEqual([])
  })

  it("finishes a suspension that failed half way when called again", async () => {
    const c = publisherHarness()
    liveSite(c)
    c.vercel.failNext("removeDomain", new VercelError("DELETE", "/v9/projects/prj_1/domains/x", 500, null, null))
    await expect(suspendSite(c.deps, ID, BY)).rejects.toBeInstanceOf(VercelError)
    expect((await c.store.get(ID))!.status).toBe("suspended")
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])

    const row = await suspendSite(c.deps, ID, BY)
    expect(row.status).toBe("suspended")
    expect(c.vercel.domains.get("prj_1")).toEqual([])
    expect(c.vercel.domains.get("prj_holding")).toEqual(["physio.com", "www.physio.com"])
  })

  it("suspends a project that was never published", async () => {
    const c = publisherHarness()
    const row = await suspendSite(c.deps, ID, { by: ADMIN.id, reason: null })
    expect(row).toMatchObject({ projectId: ID, status: "suspended", name: null, vercelProjectId: null, suspendedReason: null })
    expect(c.vercel.vercelCalls()).toBe(0)
    await expect(c.publisher.start(SITE_PROJECT, FREE_USER)).rejects.toMatchObject({ key: "siteSuspended" })
  })

  it("stops a publish that's building, and a later look never puts its domains back", async () => {
    const c = publisherHarness()
    await c.goLive()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const building = (await c.store.get(ID))!
    expect(building).toMatchObject({ status: "deploying", step: "building" })

    await suspendSite(c.deps, ID, BY)
    expect(c.vercel.domains.get("prj_1")).toEqual([])
    c.vercel.state(building.deploymentId!, "ready")
    const added = c.vercel.calls.addDomain.length
    for (let i = 0; i < 3; i++) {
      c.clock.advance(60_000)
      expect((await c.publisher.refresh(ID))!.status).toBe("suspended")
    }
    expect(c.vercel.calls.addDomain).toHaveLength(added)
    expect(c.vercel.domains.get("prj_1")).toEqual([])
  })

  it("a publish that was moving the domains when the site was suspended takes them off again", async () => {
    const c = publisherHarness()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.state((await c.store.get(ID))!.deploymentId!, "ready")
    const addDomain = c.vercel.vercel.addDomain
    let suspended = false
    c.vercel.vercel.addDomain = async (projectId, domain) => {
      if (!suspended) {
        suspended = true
        await suspendSite(c.deps, ID, BY)
      }
      return addDomain(projectId, domain)
    }
    c.clock.advance(15_000)
    const row = (await c.publisher.refresh(ID))!
    expect(row.status).toBe("suspended")
    expect(row.liveUrl).toBeNull()
    expect(c.vercel.domains.get("prj_1")).toEqual([])
  })

  it("without the sites team, suspends the row and then throws", async () => {
    const c = publisherHarness({ sites: () => null })
    liveSite(c)
    await expect(suspendSite(c.deps, ID, BY)).rejects.toThrow()
    expect((await c.store.get(ID))!.status).toBe("suspended")
  })
})

describe("unsuspendSite", () => {
  it("unsuspends a live site back to ready and restores its address", async () => {
    const c = publisherHarness({ ownerPlan: async () => "pro" })
    liveSite(c)
    await suspendSite(c.deps, ID, BY)
    const order = recordOrder(c)
    const row = await unsuspendSite(c.deps, ID)
    expect(row).toMatchObject({ status: "ready", liveUrl: `https://${HOST}`, suspendedAt: null, suspendedBy: null, suspendedReason: null })
    expect(order.slice(0, 2)).toEqual([
      ["removeDomain", "prj_holding", "www.physio.com"],
      ["removeDomain", "prj_holding", "physio.com"],
    ])
    expect(c.vercel.domains.get("prj_holding")).toEqual([])
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])
    expect(c.vercel.redirects.get("prj_1 www.physio.com")).toBe("physio.com")
  })

  it("unparks a www-primary pair and a subdomain alone", async () => {
    for (const [domain, wanted] of [
      ["www.physio.com", ["www.physio.com", "physio.com"]],
      ["book.physio.com", ["book.physio.com"]],
    ] as const) {
      const c = publisherHarness({ ownerPlan: async () => "pro" })
      liveSite(c, domain)
      await suspendSite(c.deps, ID, BY)
      await unsuspendSite(c.deps, ID)
      expect(c.vercel.domains.get("prj_holding")).toEqual([])
      expect(c.vercel.domains.get("prj_1")).toEqual([HOST, ...wanted])
    }
  })

  it("adds the custom domains back only once AppxPrompt's ownership record matches again", async () => {
    const c = publisherHarness({ ownerPlan: async () => "pro" })
    liveSite(c)
    await suspendSite(c.deps, ID, BY)
    c.ownership.answer = "missing"
    await unsuspendSite(c.deps, ID)
    expect(c.vercel.domains.get("prj_holding")).toEqual([])
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
    expect(c.ownership.asked.at(-1)).toEqual([ID, "physio.com"])
  })

  it("restores only the site's own host on a plan without custom domains", async () => {
    const c = publisherHarness()
    liveSite(c)
    await suspendSite(c.deps, ID, BY)
    await unsuspendSite(c.deps, ID)
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
    expect(c.vercel.domains.get("prj_holding")).toEqual([])
  })

  it("a site that was never live goes back to idle without touching Vercel's domains", async () => {
    const c = publisherHarness()
    await suspendSite(c.deps, ID, { by: ADMIN.id, reason: null })
    const row = await unsuspendSite(c.deps, ID)
    expect(row).toMatchObject({ status: "idle" })
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("is null for a project with no row, and a second call finishes restoring the address", async () => {
    const c = publisherHarness()
    expect(await unsuspendSite(c.deps, ID)).toBeNull()

    liveSite(c)
    await suspendSite(c.deps, ID, BY)
    c.vercel.failNext("addDomain", new VercelError("POST", "/v10/projects/prj_1/domains", 500, null, null))
    await expect(unsuspendSite(c.deps, ID)).rejects.toBeInstanceOf(VercelError)
    expect(c.vercel.domains.get("prj_1")).toEqual([])
    const row = await unsuspendSite(c.deps, ID)
    expect(row!.status).toBe("ready")
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
  })

  it("without the sites team, changes nothing and throws", async () => {
    const c = publisherHarness({ sites: () => null })
    c.seed({ status: "suspended", liveUrl: `https://${HOST}`, customDomain: "physio.com" })
    await expect(unsuspendSite(c.deps, ID)).rejects.toThrow()
    expect((await c.store.get(ID))!.status).toBe("suspended")
  })
})

describe("POST /api/admin/sites/[projectId]/suspend", () => {
  const URL_PATH = `https://appxprompt.com/api/admin/sites/${ID}/suspend`
  const post = (body: unknown, projectId = ID) =>
    POST(
      new Request(URL_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }),
      { params: Promise.resolve({ projectId }) },
    )
  let c: ReturnType<typeof publisherHarness>

  beforeEach(() => {
    c = publisherHarness()
    mocks.deps = c.deps
    mocks.user = ADMIN
    mocks.project = { ...SITE_PROJECT }
  })

  it("the route 404s a non-admin and answers an admin", async () => {
    liveSite(c)
    mocks.user = PRO_USER
    const refused = await post({ suspended: true })
    expect(refused.status).toBe(404)
    expect((await c.store.get(ID))!.status).toBe("ready")

    mocks.user = ADMIN
    const response = await post({ suspended: true, reason: "  phishing  " })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ site: { status: "suspended" } })
    expect(await c.store.get(ID)).toMatchObject({ status: "suspended", suspendedBy: ADMIN.id, suspendedReason: "phishing" })

    const back = await post({ suspended: false })
    expect(back.status).toBe(200)
    expect(await back.json()).toEqual({ site: { status: "ready" } })
  })

  it("401s when signed out", async () => {
    mocks.user = null
    expect((await post({ suspended: true })).status).toBe(401)
  })

  it("404s everyone when SITE_ADMIN_USERS is unset", async () => {
    vi.stubEnv("SITE_ADMIN_USERS", "")
    expect((await post({ suspended: true })).status).toBe(404)
  })

  it("404s a project id that isn't a UUID or a project", async () => {
    expect((await post({ suspended: true }, "nope")).status).toBe(404)
    mocks.project = null
    expect((await post({ suspended: true })).status).toBe(404)
    expect(c.store.rows.size).toBe(0)
  })

  it("404s a project that isn't a website, as if it were missing", async () => {
    for (const platform of ["ios-android", "ios", "android"]) {
      mocks.project = { ...SITE_PROJECT, platform }
      const response = await post({ suspended: true })
      expect(response.status, platform).toBe(404)
      expect((await response.json()).key).toBe("projectNotFound")
    }
    expect(c.store.rows.size).toBe(0)
  })

  it("400s a bad body", async () => {
    for (const body of ["{", {}, { suspended: "yes" }, { suspended: true, extra: 1 }, { suspended: true, reason: 3 }, { suspended: true, reason: "x".repeat(501) }]) {
      const response = await post(body)
      expect(response.status, JSON.stringify(body)).toBe(400)
      expect((await response.json()).key).toBe("invalidRequest")
    }
    expect(c.store.rows.size).toBe(0)
  })

  it("keeps a 500-character reason, and saves a blank one as none", async () => {
    expect((await post({ suspended: true, reason: ` ${"x".repeat(500)} ` })).status).toBe(200)
    expect((await c.store.get(ID))!.suspendedReason).toBe("x".repeat(500))
    expect((await post({ suspended: true, reason: "   " })).status).toBe(200)
    expect((await c.store.get(ID))!.suspendedReason).toBeNull()
  })

  it("answers 502 on a Vercel error, keeps the row suspended, and never logs the reason", async () => {
    liveSite(c)
    c.vercel.failNext("removeDomain", new VercelError("DELETE", "/v9/projects/prj_1/domains/x", 500, "internal", "secret detail"))
    const response = await post({ suspended: true, reason: "reported by a bank" })
    expect(response.status).toBe(502)
    expect((await response.json()).key).toBe("siteCheckFailed")
    expect((await c.store.get(ID))!.status).toBe("suspended")
    const logged = errorLog.mock.calls.flat().map(String).join("\n")
    expect(logged).toContain("VercelError 500")
    expect(logged).not.toContain("reported by a bank")
    expect(logged).not.toContain("secret detail")
  })

  it("answers 502 without the sites team", async () => {
    mocks.deps = publisherHarness({ sites: () => null }).deps
    const response = await post({ suspended: false })
    expect(response.status).toBe(502)
    expect((await response.json()).key).toBe("siteCheckFailed")
  })
})
