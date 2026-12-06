import { describe, expect, it } from "vitest"

import {
  isSitePlan,
  type PageKind,
  pageFilePath,
  ROUTE_GROUPS,
  SITE_LOCALES,
  SITE_PAGE_PATH,
  type SitePlan,
} from "@/lib/site-protocol"

const SAMPLE_SITE_PLAN: SitePlan = {
  siteName: "Olive & Thyme",
  tagline: "Seasonal plates, booked in a minute",
  summary: "A small restaurant's site with a menu and table bookings.",
  targetUsers: "Locals and visitors looking for a dinner table",
  design: { direction: "warm-organic", themeId: "olive-grove", mode: "light" },
  pages: [
    {
      id: "home",
      name: "Home",
      path: "/",
      purpose: "Introduce the restaurant",
      keyElements: ["hero", "menu highlights"],
      kind: "marketing",
      access: "public",
    },
    {
      id: "booking",
      name: "Booking",
      path: "/bookings/[bookingId]",
      purpose: "Show one booking",
      keyElements: ["booking details"],
      kind: "app",
      access: "signed-in",
    },
  ],
  navigation: { header: [{ label: "Home", path: "/" }], footer: [], signIn: true },
  collections: [
    {
      name: "bookings",
      typeName: "Booking",
      fields: [{ name: "guests", type: "number" }],
      items: [{ id: "b1", guests: 2 }],
    },
  ],
  components: [{ name: "BookingCard", purpose: "One booking at a glance", feature: "bookings" }],
  serverRoutes: [],
  locale: "en",
}

describe("pageFilePath", () => {
  it("puts each page in its kind's route group", () => {
    expect(pageFilePath({ path: "/", kind: "marketing" })).toBe("app/(marketing)/page.tsx")
    expect(pageFilePath({ path: "/about", kind: "marketing" })).toBe("app/(marketing)/about/page.tsx")
    expect(pageFilePath({ path: "/account/bookings", kind: "app" })).toBe("app/(app)/account/bookings/page.tsx")
    expect(pageFilePath({ path: "/admin", kind: "admin" })).toBe("app/(admin)/admin/page.tsx")
    expect(pageFilePath({ path: "/bookings/[bookingId]", kind: "app" })).toBe("app/(app)/bookings/[bookingId]/page.tsx")
  })

  it.each(["", "about", "/About", "/a//b", "/../x", "/a/", "/a b", "/[x-y]", "/a\\b"])("refuses %j", (path) => {
    expect(() => pageFilePath({ path, kind: "marketing" })).toThrow(`Invalid page path: ${path}`)
    expect(SITE_PAGE_PATH.test(path)).toBe(false)
  })

  it("maps every kind to a route group", () => {
    expect(ROUTE_GROUPS).toEqual({ marketing: "(marketing)", app: "(app)", admin: "(admin)" })
  })

  it.each(["", "page", "Marketing", "toString", "constructor", "__proto__"])("refuses the kind %j", (kind) => {
    expect(() => pageFilePath({ path: "/about", kind: kind as PageKind })).toThrow(`Invalid page kind: ${kind}`)
  })
})

describe("isSitePlan", () => {
  it("accepts a site plan", () => {
    expect(isSitePlan(SAMPLE_SITE_PLAN)).toBe(true)
  })

  it("refuses an app plan and anything else", () => {
    expect(isSitePlan({ appName: "x", screens: [] })).toBe(false)
    expect(isSitePlan(null)).toBe(false)
    expect(isSitePlan("plan")).toBe(false)
  })

  it("refuses an unknown direction or locale", () => {
    expect(isSitePlan({ ...SAMPLE_SITE_PLAN, design: { ...SAMPLE_SITE_PLAN.design, direction: "neon" } })).toBe(false)
    expect(isSitePlan({ ...SAMPLE_SITE_PLAN, locale: "fr" })).toBe(false)
    expect(SITE_LOCALES).toEqual(["en", "ar"])
  })

  it("refuses missing lists", () => {
    for (const key of ["pages", "collections", "components", "serverRoutes"] as const) {
      expect(isSitePlan({ ...SAMPLE_SITE_PLAN, [key]: undefined })).toBe(false)
    }
    expect(isSitePlan({ ...SAMPLE_SITE_PLAN, navigation: { footer: [], signIn: false } })).toBe(false)
  })
})
