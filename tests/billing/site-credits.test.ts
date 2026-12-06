import { beforeEach, describe, expect, it, vi } from "vitest"

import type { AppPlan } from "@/lib/agent-protocol"
import type { PlannedPage, SitePlan } from "@/lib/site-protocol"

type Entry = { reference: string; amount: number; reason: string }

const state = vi.hoisted(() => ({
  selects: [] as unknown[][],
  ledger: [] as { reference: string; amount: number; reason: string }[],
  user: { credits: 0, monthlyCredits: 100 },
}))

function thenable(rows: unknown[]) {
  const chain: Record<string, unknown> = {}
  for (const name of ["from", "where", "innerJoin", "for"]) chain[name] = () => chain
  chain.then = (resolve: (value: unknown[]) => unknown) => resolve(rows)
  return chain
}

// The ledger's `reference` is unique, and an insert that clashes does nothing, as in the real table.
function insertInto(values: Entry | Entry[]) {
  const list = Array.isArray(values) ? values : [values]
  const fresh = list.filter((entry) => !state.ledger.some((saved) => saved.reference === entry.reference))
  state.ledger.push(...fresh)
  const result = Promise.resolve(undefined) as Promise<undefined> & { onConflictDoNothing: () => unknown }
  result.onConflictDoNothing = () => ({ returning: async () => fresh.map((_, id) => ({ id })) })
  return result
}

const tx = {
  select: () => thenable([state.user]),
  update: () => ({
    set: () => ({
      where: () => ({ returning: async () => [state.user], then: (resolve: (value: unknown) => unknown) => resolve(undefined) }),
    }),
  }),
  insert: () => ({ values: insertInto }),
}

vi.mock("@/db", () => ({
  db: {
    select: () => thenable(state.selects.shift() ?? []),
    transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  },
  builds: {},
  creditTransactions: {},
  projects: {},
  screens: {},
  users: {},
}))

const sitePageCostRows = vi.hoisted(() => vi.fn(async (): Promise<{ slug: string; code: string | null }[]> => []))
vi.mock("@/lib/agent/web/pages-store", () => ({ sitePageCostRows }))
vi.mock("@/lib/server-routes/store", () => ({ listServerRoutes: vi.fn(async () => []) }))

import { PlanLimitError, chargeForBuild, pageLimitMessage, refundUnfinishedBuild } from "@/lib/billing/credits"
import { translatorFor } from "@/lib/i18n/server"

const t = translatorFor("en", "errors")

const page = (id: string): PlannedPage => ({ id, name: id, path: `/${id}`, purpose: "", keyElements: [], kind: "marketing", access: "public" })

function sitePlan(ids: string[]): SitePlan {
  return {
    siteName: "Olive",
    tagline: "",
    summary: "",
    targetUsers: "",
    design: { direction: "warm-organic", themeId: "olive-grove", mode: "light" },
    pages: ids.map(page),
    navigation: { header: [], footer: [], signIn: false },
    collections: [],
    components: [],
    serverRoutes: [],
    locale: "en",
  }
}

const project = { id: "p1", userId: 1 }

beforeEach(() => {
  vi.stubEnv("APP_INTEGRATIONS", "")
  state.selects = []
  state.ledger = []
  state.user = { credits: 0, monthlyCredits: 100 }
  sitePageCostRows.mockReset()
  sitePageCostRows.mockResolvedValue([])
})

describe("chargeForBuild for a site plan", () => {
  it("charges 10 per unbuilt page of a site plan", async () => {
    const charge = await chargeForBuild(project, sitePlan(["home", "book"]), "free", t)
    expect(sitePageCostRows).toHaveBeenCalledWith("p1")
    expect(charge.credits).toBe(20)
    expect(state.ledger[0]).toMatchObject({ amount: -20, reason: "build", reference: `build:${charge.id}` })
  })

  it("doesn't charge a page that's done", async () => {
    sitePageCostRows.mockResolvedValue([{ slug: "home", code: "x" }])
    const charge = await chargeForBuild(project, sitePlan(["home", "book"]), "free", t)
    expect(charge.credits).toBe(10)
  })

  it("refuses a 6-page site on Free with the page limit", async () => {
    const attempt = chargeForBuild(project, sitePlan(["a", "b", "c", "d", "e", "f"]), "free", t)
    await expect(attempt).rejects.toBeInstanceOf(PlanLimitError)
    await expect(attempt).rejects.toMatchObject({
      reason: "screens",
      message: "The Free plan allows 5 pages per website. Upgrade to Pro to build this one, or remove some pages.",
    })
    expect(state.ledger).toEqual([])
  })

  it("lets a 6-page site through on Pro", async () => {
    const charge = await chargeForBuild(project, sitePlan(["a", "b", "c", "d", "e", "f"]), "pro", t)
    expect(charge.credits).toBe(60)
  })

  it("keeps the mobile path off site pages", async () => {
    const app = { screens: [{ id: "home" }], serverRoutes: [] } as unknown as AppPlan
    state.selects = [[]]
    const charge = await chargeForBuild(project, app, "free", t)
    expect(charge.credits).toBe(10)
    expect(sitePageCostRows).not.toHaveBeenCalled()
  })
})

describe("pageLimitMessage", () => {
  it("names the plan and its page count", () => {
    expect(pageLimitMessage("free")).toBe("The Free plan allows 5 pages per website.")
    expect(pageLimitMessage("pro", t)).toBe("The Pro plan allows 10 pages per website.")
  })

  it("names the plan and its page count in Arabic, with Western digits", () => {
    const ar = translatorFor("ar", "errors")
    const free = pageLimitMessage("free", ar)
    expect(free).toContain("الخطة المجانية")
    expect(free).toContain("5 صفحات")
    expect(free).not.toMatch(/[٠-٩]/)
    const pro = pageLimitMessage("pro", ar)
    expect(pro).toContain("خطة Pro")
    expect(pro).toContain("10 صفحات")
    expect(pro).not.toMatch(/[٠-٩]/)
  })

  it("puts the limit in front of the Arabic upgrade sentence", () => {
    const ar = translatorFor("ar", "errors")
    expect(ar("pageLimitUpgrade", { limit: pageLimitMessage("free", ar) })).toBe(
      "تسمح الخطة المجانية بما يصل إلى 5 صفحات لكل موقع. انضم إلى Pro لبناء هذا الموقع، أو أزل بعض الصفحات."
    )
  })
})

describe("refundUnfinishedBuild for a web build", () => {
  const webBuild = (charged: number) => [{ charged, project: { id: "p1", userId: 1, platform: "web", plan: sitePlan(["home", "book"]) } }]

  it("refunds failed pages of a web build from site pages", async () => {
    state.selects = [webBuild(20)]
    sitePageCostRows.mockResolvedValue([{ slug: "home", code: "x" }, { slug: "book", code: null }])
    expect(await refundUnfinishedBuild("b1")).toBe(10)
    expect(sitePageCostRows).toHaveBeenCalledWith("p1")
    expect(state.ledger).toEqual([expect.objectContaining({ reference: "refund:b1", amount: 10, reason: "refund" })])
  })

  it("refunds the whole charge with all: true, once", async () => {
    sitePageCostRows.mockResolvedValue([{ slug: "home", code: "x" }, { slug: "book", code: "y" }])
    state.selects = [webBuild(20), webBuild(20)]
    expect(await refundUnfinishedBuild("b1", { all: true })).toBe(20)
    expect(await refundUnfinishedBuild("b1", { all: true })).toBe(0)
    expect(state.ledger).toHaveLength(1)
  })

  it("pays nothing for all: true after a partial refund", async () => {
    sitePageCostRows.mockResolvedValue([{ slug: "home", code: "x" }, { slug: "book", code: null }])
    state.selects = [webBuild(20), webBuild(20)]
    expect(await refundUnfinishedBuild("b1")).toBe(10)
    expect(await refundUnfinishedBuild("b1", { all: true })).toBe(0)
    expect(state.ledger.map((entry) => entry.amount)).toEqual([10])
  })

  it("pays nothing for a partial refund after all: true", async () => {
    sitePageCostRows.mockResolvedValue([{ slug: "home", code: null }, { slug: "book", code: null }])
    state.selects = [webBuild(20), webBuild(20)]
    expect(await refundUnfinishedBuild("b1", { all: true })).toBe(20)
    expect(await refundUnfinishedBuild("b1")).toBe(0)
    expect(state.ledger.map((entry) => entry.amount)).toEqual([20])
  })

  it("pays the whole charge with all: true after a partial refund that found nothing unfinished", async () => {
    sitePageCostRows.mockResolvedValue([{ slug: "home", code: "x" }, { slug: "book", code: "y" }])
    state.selects = [webBuild(20), webBuild(20)]
    expect(await refundUnfinishedBuild("b1")).toBe(0)
    expect(state.ledger).toEqual([])
    expect(await refundUnfinishedBuild("b1", { all: true })).toBe(20)
    expect(state.ledger).toEqual([expect.objectContaining({ reference: "refund:b1", amount: 20, reason: "refund" })])
  })

  it("refunds nothing for a build that charged nothing", async () => {
    state.selects = [webBuild(0)]
    expect(await refundUnfinishedBuild("b1", { all: true })).toBe(0)
    expect(state.ledger).toEqual([])
  })
})
