import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePublish } from "@/db/schema"
import { BADGE_PATH } from "@/lib/publish/site/bundle"
import { REPUBLISH_STATUSES, republishForPlanChange, republishEligible, type RepublishDeps } from "@/lib/publish/site/republish"
import type { PlanId } from "@/lib/plans"

import { blankSitePublish } from "./fakes"
import { FREE_USER, SITE_PROJECT } from "./fixtures"
import { HOST, ID, publisherHarness } from "./harness"

/** A live Pro site, badge off, with a custom domain, on its own Vercel project. */
function livePro(c: ReturnType<typeof publisherHarness>, values: Partial<SitePublish> = {}) {
  c.seed({ status: "ready", name: "physio-clinic-x7k2", liveUrl: `https://${HOST}`, vercelProjectId: "prj_1", customDomain: "physio.com", badge: false, ...values })
  c.vercel.projects.set(`site-${ID}`, "prj_1")
  c.vercel.domains.set("prj_1", [HOST, "physio.com"])
}

let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  errorLog.mockRestore()
})

describe("startSystemPublish", () => {
  it("republishes a live site: begins and queues an attempt, uncounted, even while the agent is busy", async () => {
    const c = publisherHarness({ agentBusy: async () => true, builtPages: async () => 0 })
    livePro(c)
    const row = await c.publisher.startSystemPublish(ID)
    expect(row).toMatchObject({ status: "deploying", step: "checking", name: "physio-clinic-x7k2", liveUrl: `https://${HOST}` })
    expect(c.jobs.queue).toEqual([{ projectId: ID, attemptId: row!.attemptId, delayMs: 0 }])
    expect(c.store.usage.size).toBe(0)
  })

  it("after a downgrade, the next deployment carries the badge and going live drops the custom domain", async () => {
    const c = publisherHarness({ ownerPlan: async () => "free" })
    livePro(c)
    await c.publisher.startSystemPublish(ID)
    await c.settle()
    expect(c.vercel.calls.createDeployment[0].files.map((file) => file.file)).toContain(BADGE_PATH)
    c.vercel.state((await c.store.get(ID))!.deploymentId!, "ready")
    c.clock.advance(15_000)
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "ready", liveUrl: `https://${HOST}` })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
  })

  it("after a Pro → Free downgrade, going live removes the domain and its www, then forgets the domain (P8-R1)", async () => {
    const c = publisherHarness({ ownerPlan: async () => "free" })
    livePro(c, { customDomainStatus: "connected", pendingDomain: "book.physio.co.uk" })
    c.vercel.domains.set("prj_1", [HOST, "physio.com", "www.physio.com", "book.physio.co.uk"])
    c.vercel.redirects.set("prj_1 www.physio.com", "physio.com")
    await c.publisher.startSystemPublish(ID)
    await c.settle()
    // Not before going live: the deployment that drops them must be READY first.
    expect((await c.store.get(ID))!).toMatchObject({ customDomain: "physio.com", customDomainStatus: "connected", pendingDomain: "book.physio.co.uk" })
    c.vercel.state((await c.store.get(ID))!.deploymentId!, "ready")
    c.clock.advance(15_000)
    const live = (await c.publisher.refresh(ID))!
    expect(live).toMatchObject({ status: "ready", liveUrl: `https://${HOST}`, customDomain: null, customDomainStatus: null, pendingDomain: null })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
    // The www redirects to the apex, so it comes off first.
    expect(c.vercel.calls.removeDomain).toEqual([
      ["prj_1", "www.physio.com"],
      ["prj_1", "physio.com"],
      ["prj_1", "book.physio.co.uk"],
    ])
  })

  it("on Pro, going live keeps the domain, its www and its status", async () => {
    const c = publisherHarness({ ownerPlan: async () => "pro" })
    livePro(c, { customDomainStatus: "connected" })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.state((await c.store.get(ID))!.deploymentId!, "ready")
    c.clock.advance(15_000)
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "ready", customDomain: "physio.com", customDomainStatus: "connected" })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])
  })

  it("on Pro, going live adds a missing companion or pending domain only with AppxPrompt's ownership record", async () => {
    const c = publisherHarness({ ownerPlan: async () => "pro" })
    livePro(c, { customDomainStatus: "connected", pendingDomain: "book.physio.co.uk", pendingDomainStatus: "pending" })
    c.ownership.answer = "missing"
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.state((await c.store.get(ID))!.deploymentId!, "ready")
    c.clock.advance(15_000)
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "ready", customDomain: "physio.com", pendingDomain: "book.physio.co.uk" })
    // The attached apex stays; nothing new is added.
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com"])
    expect(c.ownership.asked).toEqual([
      [ID, "physio.com"],
      [ID, "book.physio.co.uk"],
    ])
  })

  it("republishes a live site whose last update failed", async () => {
    const c = publisherHarness({ ownerPlan: async () => "free" })
    livePro(c, { status: "failed" })
    expect(await c.publisher.startSystemPublish(ID)).toMatchObject({ status: "deploying", liveUrl: `https://${HOST}` })
  })

  it("refuses a suspended site", async () => {
    const c = publisherHarness()
    livePro(c, { status: "suspended" })
    expect(await c.publisher.startSystemPublish(ID)).toBeNull()
    expect(c.jobs.queue).toEqual([])
    expect((await c.store.get(ID))!.status).toBe("suspended")
  })

  it("does nothing while a publish runs", async () => {
    const c = publisherHarness()
    livePro(c)
    const running = await c.publisher.start(SITE_PROJECT, FREE_USER)
    c.jobs.queue.length = 0
    expect(await c.publisher.startSystemPublish(ID)).toBeNull()
    expect(c.jobs.queue).toEqual([])
    expect((await c.store.get(ID))!.attemptId).toBe(running.attemptId)
  })

  it("does nothing while publishing is off, without the sites team, or for a site with no name", async () => {
    for (const over of [{ publishingAvailable: () => false }, { sites: () => null }]) {
      const c = publisherHarness(over)
      livePro(c)
      expect(await c.publisher.startSystemPublish(ID)).toBeNull()
      expect((await c.store.get(ID))!.status).toBe("ready")
    }
    const c = publisherHarness()
    livePro(c, { name: null })
    expect(await c.publisher.startSystemPublish(ID)).toBeNull()
    expect(c.jobs.queue).toEqual([])
  })

  it("does nothing for a site that now needs a backend it doesn't have", async () => {
    const c = publisherHarness({ loadProject: async () => ({ ...SITE_PROJECT, plan: { ...SITE_PROJECT.plan, backend: null } }) as typeof SITE_PROJECT })
    livePro(c)
    expect(await c.publisher.startSystemPublish(ID)).toBeNull()
    expect(c.jobs.queue).toEqual([])
  })
})

describe("republishEligible", () => {
  const live = (values: Partial<SitePublish>): SitePublish => ({ ...blankSitePublish(ID), status: "ready", liveUrl: `https://${HOST}`, ...values })

  it("is a live, ready site that hides the badge or has a custom domain the plan no longer allows", () => {
    expect(republishEligible(live({ badge: false }), "free")).toBe(true)
    expect(republishEligible(live({ customDomain: "physio.com" }), "free")).toBe(true)
    expect(republishEligible(live({ badge: false, customDomain: "physio.com" }), "free")).toBe(true)
    expect(republishEligible(live({ pendingDomain: "physio.com" }), "free")).toBe(true)
    expect(republishEligible(live({ pendingDomain: "physio.com" }), "pro")).toBe(false)
  })

  it("is a live site whose last update failed, since the live version is still the one without the badge", () => {
    expect(REPUBLISH_STATUSES).toEqual(["ready", "failed"])
    expect(republishEligible(live({ status: "failed", badge: false }), "free")).toBe(true)
    expect(republishEligible(live({ status: "failed", customDomain: "physio.com" }), "free")).toBe(true)
    expect(republishEligible(live({ status: "failed", badge: false, liveUrl: null }), "free")).toBe(false)
  })

  it("isn't a site that already shows the badge and has no custom domain, one that isn't live, or one on Pro", () => {
    expect(republishEligible(live({ badge: true }), "free")).toBe(false)
    expect(republishEligible(live({ badge: false, liveUrl: null }), "free")).toBe(false)
    for (const status of ["idle", "deploying", "suspended"] as const) expect(republishEligible(live({ badge: false, status }), "free")).toBe(false)
    expect(republishEligible(live({ badge: false, customDomain: "physio.com" }), "pro")).toBe(false)
  })
})

describe("republishForPlanChange", () => {
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
  const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
  const site = (projectId: string, values: Partial<SitePublish>): SitePublish => ({
    ...blankSitePublish(projectId),
    status: "ready",
    liveUrl: `https://${projectId}.appxprompt.com`,
    ...values,
  })

  function deps(
    plan: PlanId | null,
    sites: SitePublish[],
    start = vi.fn(async (projectId: string): Promise<SitePublish | null> => site(projectId, { status: "deploying" })),
  ): RepublishDeps & { startSystemPublish: typeof start } {
    return { ownerPlan: vi.fn(async () => plan), sites: vi.fn(async () => sites), startSystemPublish: start }
  }

  it("republishes each of the person's eligible sites, and none of the others", async () => {
    const d = deps("free", [
      site(A, { badge: false }),
      site(B, { customDomain: "b.com" }),
      site(C, { badge: true }),
      site(D, { badge: false, status: "failed" }),
      site("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", { badge: false, status: "failed", liveUrl: null }),
    ])
    expect(await republishForPlanChange(7, d)).toEqual([A, B, D])
    expect(d.sites).toHaveBeenCalledWith(7)
    expect(d.startSystemPublish.mock.calls).toEqual([[A], [B], [D]])
  })

  it("does nothing on a plan that keeps both, or for someone who's gone", async () => {
    for (const plan of ["pro", null] as const) {
      const d = deps(plan, [site(A, { badge: false })])
      expect(await republishForPlanChange(7, d)).toEqual([])
      expect(d.startSystemPublish).not.toHaveBeenCalled()
    }
  })

  it("goes on past a site that fails, logging only the error's name", async () => {
    const start = vi.fn(async (projectId: string) => {
      if (projectId === A) throw new Error("secret detail")
      return site(projectId, { status: "deploying" })
    })
    const d = deps("free", [site(A, { badge: false }), site(B, { badge: false })], start)
    expect(await republishForPlanChange(7, d)).toEqual([B])
    const logged = errorLog.mock.calls.flat().map(String).join("\n")
    expect(logged).toContain("Error")
    expect(logged).not.toContain("secret detail")
  })

  it("leaves out a site whose republish did nothing", async () => {
    const d = deps("free", [site(A, { badge: false })], vi.fn(async () => null))
    expect(await republishForPlanChange(7, d)).toEqual([])
  })
})
