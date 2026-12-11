import { describe, expect, it } from "vitest"

import type { PlannedPage } from "@/lib/site-protocol"
import { PLANS, buildCost, buildCostParts } from "@/lib/plans"

const page = (id: string): PlannedPage => ({ id, name: id, path: `/${id}`, purpose: "", keyElements: [], kind: "marketing", access: "public" })

describe("build cost of a site plan", () => {
  const plan = { pages: [page("home"), page("book")], serverRoutes: [], pendingChanges: undefined }

  it("charges each page with no code like a screen", () => {
    expect(buildCostParts(plan, [{ slug: "home", code: "x" }])).toEqual({ screens: 10, serverRoutes: 0, edit: 0 })
    expect(buildCost(plan, [])).toBe(20)
  })

  it("doesn't charge a page whose row has code", () => {
    expect(buildCost(plan, [{ slug: "home", code: "x" }, { slug: "book", code: "y" }])).toBe(0)
  })

  it("charges a page whose row has no code", () => {
    expect(buildCost(plan, [{ slug: "home", code: null }, { slug: "book", code: "y" }])).toBe(10)
  })

  it("charges a round of changes", () => {
    const edits = { ...plan, pendingChanges: { edits: { home: "tweak" }, added: [], updated: ["home"], removed: [] } }
    expect(buildCostParts(edits, [{ slug: "home", code: "x" }, { slug: "book", code: "y" }])).toEqual({ screens: 0, serverRoutes: 0, edit: 5 })
  })
})

describe("site build allowance", () => {
  it("is an hour a day on Free and four on Pro", () => {
    expect(PLANS.free.siteBuildDailyMs).toBe(3_600_000)
    expect(PLANS.pro.siteBuildDailyMs).toBe(4 * 3_600_000)
  })
})
