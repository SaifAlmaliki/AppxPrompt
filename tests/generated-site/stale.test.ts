import { describe, expect, it } from "vitest"

import { TEMPLATE_OWNED } from "@/lib/generated-site/files"
import { samplePlan, sampleSiteFiles } from "@/lib/generated-site/sample-site"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { staleSitePaths, unbuiltPagePaths } from "@/lib/generated-site/stale"
import type { SitePlan } from "@/lib/site-protocol"

import { rowsFrom, sitePlanFixture } from "../agent/web/fixtures"

const plan: SitePlan = {
  ...sitePlanFixture(),
  components: [{ name: "ServiceCard", purpose: "One treatment at a glance", feature: "services" }],
}

// Phase 2's sample plus a Phase 1 leftover.
const stored = [...sampleSiteFiles("X"), { path: "components/site-header.tsx", content: "" }]

describe("staleSitePaths", () => {
  it("finds the sample's unplanned pages and components and Phase 1's header", () => {
    expect(staleSitePaths(stored, plan)).toEqual(
      expect.arrayContaining([
        "app/(marketing)/about/page.tsx",
        "app/(marketing)/book/page.tsx",
        "components/booking/booking-form.tsx",
        "components/site-header.tsx",
      ]),
    )
    for (const kept of ["app/layout.tsx", "app/(marketing)/page.tsx", "app/(marketing)/services/page.tsx", "lib/site-config.ts"])
      expect(staleSitePaths(stored, plan)).not.toContain(kept)
  })

  it("keeps the planned server routes' files and the helpers, and drops a route the plan no longer has", () => {
    const book = { id: "book", path: "app/api/book/route.ts", purpose: "Books", services: [], access: "public" as const, kind: "function" as const }
    const withRoute = { ...plan, serverRoutes: [book] }
    const files = ["app/api/book/route.ts", "app/api/old/route.ts", "server/availability.ts", "server/availability.test.ts"].map((path) => ({ path, content: "" }))
    expect(staleSitePaths(files, withRoute)).toEqual(["app/api/old/route.ts"])
  })

  it("never returns a file under public/", () => {
    expect(staleSitePaths([{ path: "public/logo.svg", content: "<svg/>" }], plan)).toEqual([])
    expect(staleSitePaths([{ path: "public/images/hero.svg", content: "<svg/>" }], plan)).toEqual([])
  })

  it("drops generated paths this plan no longer produces, such as the sample's schemas", () => {
    const stale = staleSitePaths(stored, plan)
    expect(stale).toContain("lib/schemas/bookings.ts")
    expect(stale).toContain("lib/schemas/enquiries.ts")
    expect(staleSitePaths([{ path: "lib/backend/old-thing.ts", content: "" }], plan)).toEqual(["lib/backend/old-thing.ts"])
  })

  it("keeps every file the plan generates, whatever its stored content", () => {
    const generated = generatedSiteFiles(plan).map((file) => ({ ...file, content: "stale" }))
    expect(staleSitePaths(generated, plan)).toEqual([])
  })

  it("keeps a stored lib/site-hosts.json, which the preview rewrites at every start", () => {
    const hosts = { path: "lib/site-hosts.json", content: '{"connect":["https://old.example"],"frameAncestors":[],"images":[]}\n' }
    expect(staleSitePaths([hosts], plan)).toEqual([])
    expect(staleSitePaths([hosts], { ...plan, collections: [], components: [], pages: [] })).toEqual([])
  })

  it("keeps planned pages and components, wherever their feature puts them", () => {
    const files = [
      { path: "app/(admin)/admin/page.tsx", content: "" },
      { path: "components/services/service-card.tsx", content: "" },
      { path: "components/shared/service-card.tsx", content: "" },
    ]
    expect(staleSitePaths(files, plan)).toEqual(["components/shared/service-card.tsx"])
  })

  it("never returns a template-owned path", () => {
    const owned = TEMPLATE_OWNED.map((path) => ({ path: path.endsWith("/") ? `${path}thing.tsx` : path, content: "" }))
    expect(staleSitePaths(owned, plan)).toEqual([])
  })

  it("returns each path once, sorted", () => {
    const files = [
      { path: "lib/zeta.ts", content: "" },
      { path: "components/site-footer.tsx", content: "" },
      { path: "lib/zeta.ts", content: "again" },
      { path: "app/(marketing)/about/page.tsx", content: "" },
    ]
    expect(staleSitePaths(files, plan)).toEqual(["app/(marketing)/about/page.tsx", "components/site-footer.tsx", "lib/zeta.ts"])
  })

  it("keeps the whole sample site for the sample plan", () => {
    for (const locale of ["en", "ar"] as const)
      expect(staleSitePaths(sampleSiteFiles("X", { locale }), samplePlan("X", { locale }))).toEqual([])
  })
})

describe("unbuiltPagePaths", () => {
  it("lists every planned page whose row isn't done, including one with no row", () => {
    const rows = rowsFrom(plan).map((row) => (row.pageId === "home" ? { ...row, status: "done" as const } : row))
    expect(unbuiltPagePaths(plan, rows)).toEqual(["app/(admin)/admin/page.tsx", "app/(marketing)/services/page.tsx"])
    const withoutServices = rows.filter((row) => row.pageId !== "services")
    expect(unbuiltPagePaths(plan, withoutServices)).toEqual(["app/(admin)/admin/page.tsx", "app/(marketing)/services/page.tsx"])
  })

  it("treats failed and generating rows as unbuilt, and ignores rows for unplanned pages", () => {
    const rows = [
      { pageId: "home", status: "failed" as const },
      { pageId: "services", status: "generating" as const },
      { pageId: "admin", status: "done" as const },
      { pageId: "about", status: "pending" as const },
    ]
    expect(unbuiltPagePaths(plan, rows)).toEqual(["app/(marketing)/page.tsx", "app/(marketing)/services/page.tsx"])
  })

  it("is empty when every page is done", () => {
    expect(unbuiltPagePaths(plan, rowsFrom(plan).map((row) => ({ ...row, status: "done" as const })))).toEqual([])
  })
})
