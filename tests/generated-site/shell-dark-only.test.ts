// No shipped dark theme is unpaired, so this file unpairs Ink (editorial) to reach the root layout's dark-only branch.

import { describe, expect, it, vi } from "vitest"

import { resolveSiteTheme } from "@/lib/generated-site/directions"
import { siteConfigFile, siteShellFiles } from "@/lib/generated-site/generate/shell"
import type { SitePlan } from "@/lib/site-protocol"

import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

vi.mock("@/lib/generated-site/palettes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/generated-site/palettes")>()
  return {
    ...actual,
    THEME_PAIRS: { ...actual.THEME_PAIRS, editorial: actual.THEME_PAIRS.editorial.filter(([, dark]) => dark !== "ink") },
  }
})

const plan: SitePlan = { ...SITE_PLAN_FIXTURE, design: { direction: "editorial", themeId: "ink", mode: "dark" } }

describe("app/layout.tsx for a dark-only theme", () => {
  it("is an unpaired dark theme", () => {
    expect(resolveSiteTheme(plan.design)).toMatchObject({ light: null, dark: { id: "ink" }, defaultMode: "dark", paired: false })
  })

  it("puts the dark class on html, with no theme provider or toggle", () => {
    const layout = siteShellFiles(plan).find((file) => file.path === "app/layout.tsx")!.content
    expect(layout).toContain('<html lang="en" dir="ltr" className={cn(fonts, "dark")} data-direction="editorial">')
    expect(layout).not.toContain("ThemeProvider")
    expect(layout).not.toContain("suppressHydrationWarning")
    expect(siteConfigFile(plan)).toContain('"themeToggle": false')
  })
})
