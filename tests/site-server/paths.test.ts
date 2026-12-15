import { describe, expect, it } from "vitest"

import {
  isReservedSiteRouteId,
  normalizeSiteServerRoutes,
  SITE_API_ROUTE_FILE,
  SITE_SERVER_HELPER_FILE,
  SITE_SYSTEM_SERVER_FILES,
  siteApiRouteUrl,
  siteServerRoutePath,
} from "@/lib/site-server/paths"

const route = (fields: Record<string, unknown>) => ({ id: "book", purpose: "p", services: [], access: "public", kind: "function", ...fields })

describe("website route paths", () => {
  it("derives a route's file and URL from its id", () => {
    expect(siteServerRoutePath("contact")).toBe("app/api/contact/route.ts")
    expect(siteApiRouteUrl("app/api/book-slot/route.ts")).toBe("/api/book-slot")
    expect(SITE_API_ROUTE_FILE.test(siteServerRoutePath("book-slot"))).toBe(true)
  })

  it("matches only one-folder route files and server helpers", () => {
    expect(SITE_API_ROUTE_FILE.test("app/api/a/b/route.ts")).toBe(false)
    expect(SITE_API_ROUTE_FILE.test("app/api/[id]/route.ts")).toBe(false)
    expect(SITE_API_ROUTE_FILE.test("app/api/book+api.ts")).toBe(false)
    expect(SITE_SERVER_HELPER_FILE.test("server/google.ts")).toBe(true)
    expect(SITE_SERVER_HELPER_FILE.test("server/google.test.ts")).toBe(true)
    expect(SITE_SERVER_HELPER_FILE.test("server/a/b.ts")).toBe(false)
    expect(SITE_SYSTEM_SERVER_FILES).toEqual(["server/http.ts", "server/data.ts", "server/auth.ts", "server/owner.ts"])
  })

  it("keeps appx and appx-* for the site itself", () => {
    expect(isReservedSiteRouteId("appx")).toBe(true)
    expect(isReservedSiteRouteId("appx-owner")).toBe(true)
    expect(isReservedSiteRouteId("appxy")).toBe(false)
    expect(isReservedSiteRouteId("book")).toBe(false)
  })
})

describe("normalizeSiteServerRoutes", () => {
  it.each(["appx", "appx-owner", "Book", "a".repeat(41), "x/y", "", 7])("refuses the id %s", (id) =>
    expect(typeof normalizeSiteServerRoutes([{ id, purpose: "p", services: [], access: "public", kind: "function" }])).toBe("string"),
  )

  it("always derives the path from the id", () => {
    expect(
      normalizeSiteServerRoutes([{ id: "book", path: "app/api/../../x", purpose: "p", services: ["backend"], access: "owner", kind: "function" }]),
    ).toEqual([{ id: "book", path: "app/api/book/route.ts", purpose: "p", services: ["backend"], access: "owner", kind: "function" }])
  })

  it("refuses agent routes", () => {
    expect(typeof normalizeSiteServerRoutes([{ id: "chat", purpose: "p", services: [], access: "public", kind: "agent" }])).toBe("string")
  })

  it("takes the page access values", () => {
    for (const access of ["public", "signed-in", "owner"]) {
      expect(normalizeSiteServerRoutes([route({ access })])).toEqual([{ ...route({ access }), path: "app/api/book/route.ts" }])
    }
    for (const access of ["signed_in", "admin", undefined]) {
      expect(typeof normalizeSiteServerRoutes([route({ access })]), String(access)).toBe("string")
    }
  })

  it("takes only service slugs, once each", () => {
    expect(normalizeSiteServerRoutes([route({ services: ["openai", "openai", "google-calendar"] })])).toEqual([
      { ...route({ services: ["openai", "google-calendar"] }), path: "app/api/book/route.ts" },
    ])
    for (const services of [["OpenAI"], ["a"], [3], "openai", ["x/y"]]) {
      expect(typeof normalizeSiteServerRoutes([route({ services })]), JSON.stringify(services)).toBe("string")
    }
  })

  it("refuses a repeated id, a missing purpose and anything that isn't a route", () => {
    expect(typeof normalizeSiteServerRoutes([route({}), route({ purpose: "q" })])).toBe("string")
    expect(typeof normalizeSiteServerRoutes([route({ purpose: "  " })])).toBe("string")
    expect(typeof normalizeSiteServerRoutes([route({ purpose: 4 })])).toBe("string")
    expect(typeof normalizeSiteServerRoutes([null])).toBe("string")
    expect(typeof normalizeSiteServerRoutes(["book"])).toBe("string")
  })

  it("trims the purpose and keeps only the route's fields", () => {
    expect(normalizeSiteServerRoutes([route({ purpose: "  Books a slot. ", extra: true })])).toEqual([
      { id: "book", path: "app/api/book/route.ts", purpose: "Books a slot.", services: [], access: "public", kind: "function" },
    ])
    expect(normalizeSiteServerRoutes([])).toEqual([])
  })

  it("keeps webhook only when it's true, and only on a public route", () => {
    const saved = { id: "book", path: "app/api/book/route.ts", purpose: "p", services: [], access: "public", kind: "function" }
    expect(normalizeSiteServerRoutes([route({ webhook: true })])).toEqual([{ ...saved, webhook: true }])
    expect(normalizeSiteServerRoutes([route({ webhook: false })])).toEqual([saved])
    expect(typeof normalizeSiteServerRoutes([route({ webhook: "yes" })])).toBe("string")
    expect(typeof normalizeSiteServerRoutes([route({ webhook: true, access: "owner" })])).toBe("string")
  })
})
