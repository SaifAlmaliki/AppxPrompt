import { describe, expect, it } from "vitest"

import { ARABIC_FONTS, DESIGN_DIRECTIONS, resolveSiteTheme } from "@/lib/generated-site/directions"
import { framedPreviewUrl, withPreviewPath } from "@/lib/site-preview-protocol"
import { planCardView } from "@/lib/site-plan-view"
import { sitePlanFixture } from "../agent/web/fixtures"

const plan = sitePlanFixture()

describe("planCardView", () => {
  it("names the direction and its fonts", () => {
    const view = planCardView(plan)
    expect(view.directionName).toBe(DESIGN_DIRECTIONS[plan.design.direction].name)
    expect(view.fonts).toEqual({
      display: DESIGN_DIRECTIONS[plan.design.direction].fonts.display.family,
      text: DESIGN_DIRECTIONS[plan.design.direction].fonts.text.family,
    })
  })

  it("names the Arabic fonts an Arabic site ships", () => {
    const view = planCardView({ ...plan, locale: "ar" })
    expect(view.fonts).toEqual({
      display: ARABIC_FONTS[plan.design.direction].display.family,
      text: ARABIC_FONTS[plan.design.direction].text.family,
    })
  })

  it("shows five swatches of the active theme", () => {
    const view = planCardView(plan)
    expect(view.swatches).toHaveLength(5)
    const theme = resolveSiteTheme(plan.design)
    const active = (theme.defaultMode === "dark" ? theme.dark : theme.light)!
    expect(view.swatches).toEqual([
      active.colors.background,
      active.colors.surface,
      active.colors.foreground,
      active.colors.primary,
      active.colors.accent,
    ])
  })

  it("lists the pages with their access and kind, and the navigation", () => {
    const view = planCardView(plan)
    expect(view.pages.map((p) => p.path)).toEqual(["/", "/services", "/admin"])
    expect(view.pages.find((p) => p.path === "/admin")!.access).toBe("owner")
    expect(view.pages.find((p) => p.path === "/admin")!.kind).toBe("admin")
    expect(view.pages[0]).toEqual({ id: "home", name: "Home", path: "/", purpose: "Introduce the clinic", access: "public", kind: "marketing" })
    expect(view.header).toEqual(plan.navigation.header)
    expect(view.footer).toEqual(plan.navigation.footer)
    expect(view.signIn).toBe(false)
    expect(planCardView({ ...plan, navigation: { ...plan.navigation, signIn: true } }).signIn).toBe(true)
  })
})

describe("withPreviewPath", () => {
  it("sends the frame to a page's path", () => {
    expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x&to=%2F", "/services")).toBe("https://a.vercel.run/appx-enter?t=x&to=%2Fservices")
    expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x&to=%2F", "/a/b-c")).toBe("https://a.vercel.run/appx-enter?t=x&to=%2Fa%2Fb-c")
  })

  it("keeps the frame at / for any path that isn't a page's", () => {
    expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x&to=%2F", "//evil.com")).toContain("to=%2F")
    expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x&to=%2F", "//evil.com")).not.toContain("evil")
    expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x&to=%2Fold", "https://evil.com")).toBe("https://a.vercel.run/appx-enter?t=x&to=%2F")
    expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x", "/")).toBe("https://a.vercel.run/appx-enter?t=x&to=%2F")
  })
})

describe("framedPreviewUrl", () => {
  it("frames only a running preview on a safe origin", () => {
    const running = { state: "running", url: "https://a.vercel.run/appx-enter?t=x&to=%2F" } as const
    expect(framedPreviewUrl(running, "https://appxprompt.com")).toBe(running.url)
    expect(framedPreviewUrl({ state: "starting" }, "https://appxprompt.com")).toBeNull()
    expect(framedPreviewUrl(null, "https://appxprompt.com")).toBeNull()
    expect(framedPreviewUrl({ state: "running", url: "javascript:alert(1)" }, "https://appxprompt.com")).toBeNull()
    expect(framedPreviewUrl({ state: "running", url: "https://appxprompt.com/x" }, "https://appxprompt.com")).toBeNull()
  })
})
