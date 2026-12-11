import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { type SitePlan, siteComponentPath, siteFileOwner } from "@/lib/site-protocol"

import { sitePlanFixture } from "../agent/web/fixtures"

function plan(): SitePlan {
  const base = sitePlanFixture()
  return {
    ...base,
    pages: [...base.pages, { id: "about", name: "About", path: "/about", purpose: "Who we are", keyElements: [], kind: "marketing", access: "public" }],
    components: [
      { name: "ServiceCard", purpose: "One treatment" },
      { name: "BookingForm", feature: "booking", purpose: "Book a visit" },
    ],
  }
}

describe("siteFileOwner", () => {
  it("finds a page by its file", () => {
    expect(siteFileOwner(plan(), "app/(marketing)/about/page.tsx")).toMatchObject({ kind: "page", page: { id: "about" } })
    expect(siteFileOwner(plan(), "app/(marketing)/page.tsx")).toMatchObject({ kind: "page", page: { id: "home" } })
    expect(siteFileOwner(plan(), "app/(admin)/admin/page.tsx")).toMatchObject({ kind: "page", page: { id: "admin" } })
  })

  it("finds a component by its file", () => {
    expect(siteFileOwner(plan(), siteComponentPath({ name: "ServiceCard" }))).toEqual({ kind: "component", name: "ServiceCard" })
    expect(siteFileOwner(plan(), "components/booking/booking-form.tsx")).toEqual({ kind: "component", name: "BookingForm" })
  })

  it("is null for generated files, the shell, template files and anything else", () => {
    for (const p of [
      "lib/env.ts",
      "app/layout.tsx",
      "app/(marketing)/layout.tsx",
      "lib/site-config.ts",
      "app/(marketing)/error.tsx",
      "components/ui/button.tsx",
      "components/sections/site-header.tsx",
      "proxy.ts",
      "app/(marketing)/services/page.ts",
      "app/(app)/about/page.tsx",
      "components/shared/booking-form.tsx",
      "",
    ]) {
      expect(siteFileOwner(plan(), p), p).toBeNull()
    }
  })

  it("never names a component in the template's own folders", () => {
    const odd = { ...plan(), components: [{ name: "Button", feature: "ui", purpose: "x" }, { name: "SiteHeader", feature: "sections", purpose: "x" }] }
    expect(siteFileOwner(odd, "components/ui/button.tsx")).toBeNull()
    expect(siteFileOwner(odd, "components/sections/site-header.tsx")).toBeNull()
  })

  it("skips a page whose path can't be a file", () => {
    const broken = { ...plan(), pages: [{ ...plan().pages[0], path: "no slash" }, ...plan().pages] }
    expect(siteFileOwner(broken, "app/(marketing)/about/page.tsx")).toMatchObject({ kind: "page", page: { id: "about" } })
  })
})

describe("the site template's Biome config", () => {
  it("sorts the classes inside clsx, cva, cn and tw calls", () => {
    const config = JSON.parse(readFileSync("site-template/biome.json", "utf8"))
    expect(config.linter.rules.nursery.useSortedClasses.options.functions).toEqual(["clsx", "cva", "cn", "tw"])
  })
})
