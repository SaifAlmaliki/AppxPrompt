import { describe, expect, it, vi } from "vitest"

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: {} }))

import { pageRowsFor, pagesMatchPlan, preparedPageRows, previousCodeRewrites, sitePageCosts, toProjectPage } from "@/lib/agent/web/pages-store"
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

  it("keeps done pages, even moved or renamed ones, and sends every other page back to the start", () => {
    const plan = sitePlanFixture()
    const [home, services, admin] = rowsFrom(plan)
    const rows = [
      { ...home, status: "done" as const, stage: "done" as const, reviewNotes: "Tightened the hero" },
      { ...services, status: "done" as const, stage: "done" as const },
      { ...admin, status: "failed" as const, stage: "check" as const, fixRounds: 2 },
    ]
    // The page's file moved with it when the changes were saved, so it isn't rebuilt.
    const changed = {
      ...plan,
      pages: plan.pages.map((p) => (p.id === "services" ? { ...p, path: "/what-we-do", name: "What we do", kind: "app" as const } : p)),
    }
    expect(
      preparedPageRows("p1", rows, changed).map((r) => [r.pageId, r.name, r.path, r.kind, r.position, r.status, r.stage, r.fixRounds, r.reviewNotes]),
    ).toEqual([
      ["home", "Home", "/", "marketing", 0, "done", "done", 0, "Tightened the hero"],
      ["services", "What we do", "/what-we-do", "app", 1, "done", "done", 0, null],
      ["admin", "Admin", "/admin", "admin", 2, "pending", "write", 0, null],
    ])
  })

  it("sends an edited done page back to writing and keeps its code to restore, and a new page starts pending", () => {
    const plan = sitePlanFixture()
    const rows = rowsFrom(plan).map((r) => ({ ...r, status: "done" as const, stage: "done" as const, reviewNotes: "Fixed contrast" }))
    const faq = { ...plan.pages[1], id: "faq", name: "FAQ", path: "/faq" }
    const changed = {
      ...plan,
      pages: [...plan.pages, faq],
      pendingChanges: { edits: { services: "Add the prices" }, added: ["FAQ"], updated: ["Treatments"], removed: [] },
    }
    const code = new Map([["services", "export default function Services() {}"]])
    expect(preparedPageRows("p1", rows, changed, code).map((r) => [r.pageId, r.status, r.stage, r.reviewNotes, r.previousCode ?? null])).toEqual([
      ["home", "done", "done", "Fixed contrast", null],
      ["services", "pending", "write", null, "export default function Services() {}"],
      ["admin", "done", "done", "Fixed contrast", null],
      ["faq", "pending", "write", null, null],
    ])
  })

  it("keeps the code an edited page had before a rebuild that didn't finish, when it's prepared again", () => {
    const plan = sitePlanFixture()
    const rows = rowsFrom(plan).map((r) =>
      r.pageId === "services" ? { ...r, status: "failed" as const, stage: "check" as const, previousCode: "the old services" } : { ...r, status: "done" as const, stage: "done" as const },
    )
    const changed = { ...plan, pendingChanges: { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [] } }
    const code = new Map([["services", "half of the new services"]])
    const services = preparedPageRows("p1", rows, changed, code).find((r) => r.pageId === "services")!
    expect([services.status, services.stage, services.previousCode]).toEqual(["pending", "write", "the old services"])
  })

  it("rewrites only the code kept to restore that changes", () => {
    const rows = [
      { pageId: "about", previousCode: `href="/services"` },
      { pageId: "home", previousCode: `href="/"` },
    ]
    expect(previousCodeRewrites(rows, (code) => code.replace("/services", "/care"))).toEqual([{ pageId: "about", previousCode: `href="/care"` }])
  })

  it("counts an edited page that has code to restore as built, so it's charged and refunded as an edit", () => {
    const plan = sitePlanFixture()
    const [home, services, admin] = rowsFrom(plan)
    const rows = [
      { ...home, status: "done" as const },
      { ...services, status: "failed" as const, previousCode: "the old services" },
      { ...admin, status: "pending" as const },
    ]
    const content = new Map([
      ["app/(marketing)/page.tsx", "home code"],
      ["app/(marketing)/services/page.tsx", "half-written services"],
    ])
    expect(sitePageCosts(rows, content)).toEqual([
      { slug: "home", code: "home code" },
      { slug: "services", code: "the old services" },
      { slug: "admin", code: null },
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
