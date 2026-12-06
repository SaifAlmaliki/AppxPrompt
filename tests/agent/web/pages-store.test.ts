import { describe, expect, it, vi } from "vitest"

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: {} }))

import { pageRowsFor, pagesMatchPlan, preparedPageRows, toProjectPage } from "@/lib/agent/web/pages-store"
import { mobilePlanOf } from "@/lib/projects"
import { siteComponentPath, siteComponentStreamId } from "@/lib/site-protocol"
import { MOBILE_PLAN } from "../../mobile-guard/fixtures"
import { rowsFrom, sitePlanFixture } from "./fixtures"

describe("site pages", () => {
  it("makes one row per planned page, in plan order", () => {
    const plan = sitePlanFixture()
    expect(pageRowsFor("p1", plan).map((r) => [r.pageId, r.position, r.kind, r.access])).toEqual([
      ["home", 0, "marketing", "public"],
      ["services", 1, "marketing", "public"],
      ["admin", 2, "admin", "owner"],
    ])
    expect(pageRowsFor("p1", plan).every((r) => r.projectId === "p1" && r.status === "pending" && r.stage === "write")).toBe(true)
  })

  it("matches rows to the plan only when ids, names, paths, kinds and access agree in order", () => {
    const plan = sitePlanFixture()
    expect(pagesMatchPlan(rowsFrom(plan), plan)).toBe(true)
    expect(
      pagesMatchPlan(rowsFrom(plan), { ...plan, pages: plan.pages.map((p) => (p.id === "services" ? { ...p, path: "/what-we-do" } : p)) }),
    ).toBe(false)
    expect(pagesMatchPlan(rowsFrom(plan), { ...plan, pages: [plan.pages[1], plan.pages[0], plan.pages[2]] })).toBe(false)
    expect(pagesMatchPlan(rowsFrom(plan), { ...plan, pages: plan.pages.slice(0, 2) })).toBe(false)
    expect(pagesMatchPlan(rowsFrom(plan), { ...plan, pages: plan.pages.map((p) => (p.id === "admin" ? { ...p, access: "signed-in" } : p)) })).toBe(
      false,
    )
    expect(pagesMatchPlan(rowsFrom(plan), { ...plan, pages: plan.pages.map((p) => (p.id === "home" ? { ...p, name: "Start" } : p)) })).toBe(false)
  })

  it("keeps done pages that didn't change and sends every other page back to the start", () => {
    const plan = sitePlanFixture()
    const [home, services, admin] = rowsFrom(plan)
    const rows = [
      { ...home, status: "done" as const, stage: "done" as const, reviewNotes: "Tightened the hero" },
      { ...services, status: "done" as const, stage: "done" as const },
      { ...admin, status: "failed" as const, stage: "check" as const, fixRounds: 2 },
    ]
    const changed = { ...plan, pages: plan.pages.map((p) => (p.id === "services" ? { ...p, path: "/what-we-do" } : p)) }
    expect(preparedPageRows("p1", rows, changed).map((r) => [r.pageId, r.path, r.position, r.status, r.stage, r.fixRounds, r.reviewNotes])).toEqual([
      ["home", "/", 0, "done", "done", 0, "Tightened the hero"],
      ["services", "/what-we-do", 1, "pending", "write", 0, null],
      ["admin", "/admin", 2, "pending", "write", 0, null],
    ])
  })

  it("follows a moved page to its new position", () => {
    const plan = sitePlanFixture()
    const rows = rowsFrom(plan).map((r) => ({ ...r, status: "done" as const, stage: "done" as const }))
    const reordered = { ...plan, pages: [plan.pages[0], plan.pages[2], plan.pages[1]] }
    expect(preparedPageRows("p1", rows, reordered).map((r) => [r.pageId, r.position, r.status])).toEqual([
      ["home", 0, "done"],
      ["admin", 1, "done"],
      ["services", 2, "done"],
    ])
  })

  it("gives a page its file path in its kind's route group", () => {
    const plan = sitePlanFixture()
    const page = toProjectPage(rowsFrom(plan)[2], null)
    expect(page.filePath).toBe("app/(admin)/admin/page.tsx")
    expect(page).toEqual({
      id: "admin",
      name: "Admin",
      path: "/admin",
      position: 2,
      kind: "admin",
      access: "owner",
      status: "pending",
      filePath: "app/(admin)/admin/page.tsx",
      code: null,
    })
  })
})

describe("site components", () => {
  it("puts a component in its feature folder, or in shared", () => {
    expect(siteComponentPath({ name: "BookingForm", feature: "booking" })).toBe("components/booking/booking-form.tsx")
    expect(siteComponentPath({ name: "PriceTag" })).toBe("components/shared/price-tag.tsx")
  })

  it("streams a component under an id no page can have", () => {
    expect(siteComponentStreamId("BookingForm")).toBe("component:BookingForm")
  })
})

describe("mobilePlanOf", () => {
  it("gives mobile code the app plan of a mobile project only", () => {
    expect(mobilePlanOf({ platform: "ios", plan: MOBILE_PLAN })).toBe(MOBILE_PLAN)
    expect(mobilePlanOf({ platform: "ios-android", plan: null })).toBeNull()
    expect(mobilePlanOf({ platform: "web", plan: sitePlanFixture() })).toBeNull()
  })
})
