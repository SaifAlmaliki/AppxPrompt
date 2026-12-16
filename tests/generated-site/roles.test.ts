import { describe, expect, it } from "vitest"

import { isSiteServerFile, siteFilesForRole } from "@/lib/generated-site/roles"
import { sampleSiteFiles } from "@/lib/generated-site/sample-site"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"

import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const f = (path: string) => ({ path, content: "" })

describe("isSiteServerFile", () => {
  it("is true for the site's routes and server code", () => {
    expect(isSiteServerFile("app/api/availability/route.ts")).toBe(true)
    expect(isSiteServerFile("app/api/availability/helper.ts")).toBe(true)
    expect(isSiteServerFile("server/http.ts")).toBe(true)
    expect(isSiteServerFile("server/bookings/notify.ts")).toBe(true)
  })

  it("covers the generated server plumbing", () => {
    for (const path of ["server/http.ts", "server/data.ts", "server/auth.ts", "server/owner.ts", "app/api/appx/owner/route.ts"]) {
      expect(isSiteServerFile(path), path).toBe(true)
    }
  })

  it("is true for any route handler under app, not only app/api", () => {
    expect(isSiteServerFile("app/(admin)/export/route.ts")).toBe(true)
    expect(isSiteServerFile("app/route.ts")).toBe(true)
    expect(isSiteServerFile("app/(marketing)/book/route.ts")).toBe(true)
  })

  it("is false for pages, components and the rest", () => {
    expect(isSiteServerFile("app/(marketing)/page.tsx")).toBe(false)
    expect(isSiteServerFile("app/layout.tsx")).toBe(false)
    expect(isSiteServerFile("components/booking/booking-form.tsx")).toBe(false)
    expect(isSiteServerFile("lib/env.ts")).toBe(false)
    expect(isSiteServerFile("lib/backend/index.ts")).toBe(false)
    expect(isSiteServerFile("app/api-docs/page.tsx")).toBe(false)
    expect(isSiteServerFile("lib/server/helpers.ts")).toBe(false)
  })
})

describe("siteFilesForRole", () => {
  it("gives a viewer no server files, and the owner everything", () => {
    expect(siteFilesForRole([f("server/http.ts"), f("app/(marketing)/page.tsx")], "viewer").map((x) => x.path)).toEqual([
      "app/(marketing)/page.tsx",
    ])
    expect(siteFilesForRole([f("server/http.ts")], "owner")).toHaveLength(1)
  })

  it("gives a viewer no route, helper or env code, the agent's or generated, and the owner all of it", () => {
    const files = [
      f("app/api/book/route.ts"),
      f("app/api/availability/helper.ts"),
      f("server/bookings/notify.ts"),
      f("server/http.ts"),
      f("lib/env.ts"),
      f("app/(marketing)/page.tsx"),
      f("lib/api.ts"),
    ]
    expect(siteFilesForRole(files, "viewer").map((x) => x.path)).toEqual(["app/(marketing)/page.tsx", "lib/api.ts"])
    expect(siteFilesForRole(files, "owner")).toEqual(files)
  })

  it("drops every generated server path for a viewer", () => {
    const files = [...generatedSiteFiles(SITE_PLAN_FIXTURE), ...sampleSiteFiles("Clinic"), f("app/api/availability/route.ts")]
    const server = files.filter((file) => file.path.startsWith("server/") || file.path.startsWith("app/api/") || file.path === "lib/env.ts")
    expect(server.map((file) => file.path)).toContain("server/http.ts")
    const viewer = siteFilesForRole(files, "viewer")
    expect(viewer.some((file) => server.includes(file))).toBe(false)
    expect(viewer).toHaveLength(files.length - server.length)
    expect(siteFilesForRole(files, "owner")).toEqual(files)
  })
})
