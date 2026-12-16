import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number) => Response.json({ key }, { status }),
}))

import { mobileOnly } from "@/lib/web-projects/guard"

const EXPORT_ROUTE = "app/api/projects/[projectId]/export/route.ts"

// Phase 1 guards every route here. A later phase that gives one of them a web branch removes it from this list.
const MOBILE_ONLY_ROUTES = [
  "app/api/projects/[projectId]/files/route.ts",
  "app/api/projects/[projectId]/preview/route.ts",
  "app/api/projects/[projectId]/publish/route.ts",
  "app/api/projects/[projectId]/publish/web/route.ts",
  "app/api/projects/[projectId]/theme/route.ts",
  "app/api/projects/[projectId]/duplicate/route.ts",
  "app/api/projects/[projectId]/session/route.ts",
  "app/api/projects/[projectId]/sandbox-token/route.ts",
]

// Routes with a web branch of their own, which took them off the list above.
const PLATFORM_BRANCHED_ROUTES = [
  EXPORT_ROUTE,
  "app/api/projects/[projectId]/github/route.ts",
  "app/api/projects/[projectId]/agent/route.ts",
  "app/api/jobs/build-step/route.ts",
  "app/api/projects/[projectId]/images/route.ts",
  "app/api/projects/[projectId]/backend/connect/route.ts",
  "app/api/projects/[projectId]/backend/route.ts",
  "app/api/projects/[projectId]/route.ts",
  "app/api/projects/[projectId]/server-key/route.ts",
  "app/api/projects/[projectId]/services/[slug]/route.ts",
]

// Routes only a website's owner may use.
const SITE_OWNER_ROUTES = [
  "app/api/projects/[projectId]/site-files/route.ts",
  "app/api/projects/[projectId]/site-theme/route.ts",
  "app/api/projects/[projectId]/site-admin-link/route.ts",
  "app/api/projects/[projectId]/publish/site/route.ts",
  "app/api/projects/[projectId]/publish/site/name/route.ts",
  "app/api/projects/[projectId]/publish/site/badge/route.ts",
  "app/api/projects/[projectId]/publish/site/domain/route.ts",
]

describe("mobileOnly", () => {
  it("lets mobile projects through", async () => {
    expect(await mobileOnly({ platform: "ios-android" })).toBeNull()
    expect(await mobileOnly({ platform: "ios" })).toBeNull()
    expect(await mobileOnly({ platform: "android" })).toBeNull()
  })

  it("refuses websites with webNotYet", async () => {
    const response = await mobileOnly({ platform: "web" })
    expect(response!.status).toBe(409)
    expect((await response!.json()).key).toBe("webNotYet")
  })

  it("every mobile-only route calls mobileOnly", () => {
    for (const file of MOBILE_ONLY_ROUTES) expect(readFileSync(file, "utf8"), file).toContain("mobileOnly(")
  })

  it("every route with a web branch checks the platform", () => {
    for (const file of PLATFORM_BRANCHED_ROUTES) expect(readFileSync(file, "utf8"), file).toContain("isWebPlatform(")
  })

  it("the export route branches to loadSiteExport", () => {
    const source = readFileSync(EXPORT_ROUTE, "utf8")
    expect(source).toMatch(/isWebPlatform\([\s\S]*loadSiteExport/)
    expect(source).toContain("loadProjectExport")
    expect(source).toMatch(/webProjectsEnabled\(\)[\s\S]*webNotYet/)
    expect(source).not.toContain("mobileOnly(")
  })

  it("every website-only route asks for the site's owner in each handler", () => {
    for (const file of SITE_OWNER_ROUTES) {
      const source = readFileSync(file, "utf8")
      const handlers = source.match(/export async function (?:GET|POST|PUT|PATCH|DELETE)\b/g) ?? []
      expect(handlers.length, file).toBeGreaterThan(0)
      expect(source.match(/requireSiteOwner\(/g)?.length ?? 0, file).toBe(handlers.length)
    }
  })
})
