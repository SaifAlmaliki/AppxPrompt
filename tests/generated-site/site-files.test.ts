import { parse } from "@babel/parser"
import { describe, expect, it } from "vitest"

import { SITE_UI_COPY } from "@/lib/generated-site/copy"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { siteFontsFile } from "@/lib/generated-site/generate/fonts"
import { siteGlobalsCss } from "@/lib/generated-site/generate/tokens"
import { GENERATED_SITE_FORMAT_IGNORES, GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import { bannedLookProblems, literalColorProblems, physicalClassProblems } from "@/lib/generated-site/token-check"

import { loadSiteModule } from "./load"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const plan = SITE_PLAN_FIXTURE

function file(files: SiteFile[], path: string): string {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

function parses(content: string) {
  return parse(content, { sourceType: "module", plugins: ["typescript", "jsx"] })
}

function flatten(value: object, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[prefix + key] = entry
    else Object.assign(out, flatten(entry as object, `${prefix}${key}.`))
  }
  return out
}

const COLOR_EXEMPT = ["app/globals.css", "app/opengraph-image.tsx", "app/icon.svg"]

describe("generatedSiteFiles", () => {
  const files = generatedSiteFiles(plan)

  it("is deterministic, sorted by path, and only writes generated paths", () => {
    expect(generatedSiteFiles(structuredClone(plan))).toEqual(files)
    expect(files.map((f) => f.path)).toEqual([...files.map((f) => f.path)].sort())
    for (const f of files) {
      expect(isSafeSitePath(f.path), f.path).toBe(true)
      expect(GENERATED_SITE_PATHS(f.path), f.path).toBe(true)
    }
    expect(new Set(files.map((f) => f.path)).size).toBe(files.length)
  })

  it("writes every part of the site's generated code", () => {
    const paths = files.map((f) => f.path)
    for (const path of [
      "app/globals.css",
      "lib/fonts.ts",
      "lib/site-config.ts",
      "lib/types.ts",
      "lib/schemas/index.ts",
      "lib/schemas/services.ts",
      "lib/schemas/bookings.ts",
      "lib/backend/index.ts",
      "lib/env.ts",
      "server/http.ts",
      "lib/site-hosts.json",
      "app/layout.tsx",
      "app/not-found.tsx",
      "app/sitemap.ts",
      "app/robots.ts",
      "app/opengraph-image.tsx",
      "app/icon.svg",
    ])
      expect(paths).toContain(path)
    for (const group of ["(marketing)", "(app)", "(admin)"])
      for (const name of ["layout", "loading", "error", "not-found"])
        expect(paths).toContain(`app/${group}/${name}.tsx`)
    expect(file(files, "app/globals.css")).toBe(siteGlobalsCss(plan.design, "en"))
    expect(file(files, "lib/fonts.ts")).toBe(siteFontsFile("calm-clinical", "en"))
  })

  it("points lib/site-hosts.json and lib/backend/config.ts at the plan's backend", () => {
    const backend = { apiPath: "/api/apps/p1", authUrl: "https://auth.cloudhike.test/api/auth", authKey: "ck_pub", services: [] }
    const connected = generatedSiteFiles({ ...plan, backend })
    expect(JSON.parse(file(connected, "lib/site-hosts.json")).connect).toContain("https://auth.cloudhike.test")
    expect(JSON.parse(file(files, "lib/site-hosts.json")).connect).not.toContain("https://auth.cloudhike.test")
    expect(file(connected, "lib/backend/config.ts")).toContain('"provider": "cloudhike"')
    expect(file(files, "lib/backend/config.ts")).toContain('"provider": "local"')
    expect(file(generatedSiteFiles({ ...plan, locale: "ar" }), "lib/backend/local.ts")).toContain("تحتاج هذه الميزة")
  })

  it("normalizes the design first", () => {
    const unknown = generatedSiteFiles({ ...plan, design: { direction: "calm-clinical", themeId: "nope", mode: "dark" } })
    const first = generatedSiteFiles({ ...plan, design: { direction: "calm-clinical", themeId: "linen", mode: "dark" } })
    expect(file(unknown, "app/globals.css")).toBe(file(first, "app/globals.css"))
    expect(file(unknown, "app/layout.tsx")).toBe(file(first, "app/layout.tsx"))
  })

  it("parses as TypeScript", () => {
    for (const f of files.filter((f) => /\.tsx?$/.test(f.path))) expect(() => parses(f.content), f.path).not.toThrow()
  })

  it("treats only generated files as generated", () => {
    for (const p of [
      "app/(marketing)/page.tsx",
      "app/(marketing)/about/loading.tsx",
      "components/booking/form.tsx",
      "server/stripe.ts",
      "lib/utils.ts",
      "app/(shop)/layout.tsx",
      "lib/backendish.ts",
      "components/appxish/x.tsx",
      "app/layout.ts",
    ])
      expect(GENERATED_SITE_PATHS(p), p).toBe(false)
    for (const p of ["lib/backend/anything.ts", "lib/schemas/x/y.ts", "app/(admin)/not-found.tsx", "app/icon.svg", "components/appx/signed-in-only.tsx", "components/appx/x.tsx"])
      expect(GENERATED_SITE_PATHS(p), p).toBe(true)
  })

  it("lists the Biome globs for the generated files", () => {
    expect(GENERATED_SITE_FORMAT_IGNORES).toContain("lib/backend/**")
    expect(GENERATED_SITE_FORMAT_IGNORES).toContain("lib/schemas/**")
    // Written as Biome formats it (template-compile.test.ts checks), so it needs no override in the template.
    expect(GENERATED_SITE_FORMAT_IGNORES).not.toContain("components/appx/**")
    expect(GENERATED_SITE_FORMAT_IGNORES.filter((g) => /^app\/\((marketing|app|admin)\)\//.test(g))).toHaveLength(12)
    expect(GENERATED_SITE_FORMAT_IGNORES).toContain("app/api/appx/**")
    const folders = ["lib/backend/", "lib/schemas/", "components/appx/", "app/api/appx/"]
    for (const f of files)
      if (!folders.some((folder) => f.path.startsWith(folder))) expect(GENERATED_SITE_FORMAT_IGNORES, f.path).toContain(f.path)
  })

  it("puts each route-group boundary in place", () => {
    const error = file(files, "app/(marketing)/error.tsx")
    expect(error.startsWith('"use client";')).toBe(true)
    expect(error).toContain("retry()")
    expect(error).not.toMatch(/error\.message|\breset\b/)
    expect(file(files, "app/sitemap.ts")).not.toContain("/account")
    expect(file(files, "app/robots.ts")).toContain('"/admin"')
    expect(file(files, "app/layout.tsx")).toContain('lang="en"')
  })

  it("follows the locale and the theme", () => {
    const ar = generatedSiteFiles({ ...plan, locale: "ar" })
    expect(file(ar, "app/layout.tsx")).toMatch(/lang="ar"[^>]*dir="rtl"|dir="rtl"[^>]*lang="ar"/)
    expect(file(ar, "lib/fonts.ts")).toBe(siteFontsFile("calm-clinical", "ar"))
    expect(
      file(generatedSiteFiles({ ...plan, design: { direction: "editorial", themeId: "gazette", mode: "light" } }), "app/layout.tsx"),
    ).not.toContain("ThemeProvider")
    expect(file(files, "app/layout.tsx")).toContain("ThemeProvider")
  })

  it("keeps hostile site text literal", () => {
    const name = 'Bo\'s "Café" `${x}` </script> <&>\nnew'
    const hostile = generatedSiteFiles({
      ...plan,
      siteName: name,
      tagline: "</text><script>alert(1)</script> ${y}",
      navigation: { ...plan.navigation, header: [{ label: "A`${b}`\"", path: "/" }], footer: [{ label: "\u2028x\\", path: "/" }] },
    })
    for (const f of hostile.filter((f) => /\.tsx?$/.test(f.path))) expect(() => parses(f.content), f.path).not.toThrow()
    const config = loadSiteModule(hostile, "lib/site-config.ts", {}).siteConfig
    expect(config.name).toBe(name)
    expect(config.tagline).toBe("</text><script>alert(1)</script> ${y}")
    expect(config.navigation.header[0].label).toBe("A`${b}`\"")
    expect(config.navigation.footer[0].label).toBe("\u2028x\\")
    expect(file(generatedSiteFiles({ ...plan, siteName: "<b>" }), "app/icon.svg")).toContain(">&lt;</text>")
    expect(file(generatedSiteFiles({ ...plan, siteName: "&co" }), "app/icon.svg")).toContain(">&amp;</text>")
    for (const f of hostile.filter((f) => f.path !== "lib/site-config.ts")) expect(f.content, f.path).not.toContain("</script> <&>")
  })

  it("has the same interface copy in English and Arabic", () => {
    expect(Object.keys(flatten(SITE_UI_COPY.ar)).sort()).toEqual(Object.keys(flatten(SITE_UI_COPY.en)).sort())
    for (const v of Object.values(flatten(SITE_UI_COPY.ar))) expect(v.trim()).not.toBe("")
    for (const v of Object.values(flatten(SITE_UI_COPY.en))) expect(v.trim()).not.toBe("")
  })

  it("has every label the booking and contact sections take", () => {
    for (const locale of ["en", "ar"] as const) {
      const { booking, contact } = SITE_UI_COPY[locale]
      expect(Object.keys(booking)).toEqual(expect.arrayContaining(["required", "invalidEmail", "noTimes", "taken"]))
      expect(Object.keys(contact)).toEqual(expect.arrayContaining(["required", "invalidEmail"]))
    }
    // The booking widget reads `required` after each required group's name, as well as under a missing answer.
    expect(SITE_UI_COPY.en.booking.required).toBe("Required")
  })

  it("uses tokens and logical sides only", () => {
    const ar = generatedSiteFiles({ ...plan, locale: "ar" })
    const dark = generatedSiteFiles({ ...plan, design: { direction: "bold-modern", themeId: "volt", mode: "dark" } })
    for (const f of [...files, ...ar, ...dark]) {
      expect(physicalClassProblems(f.content), f.path).toEqual([])
      expect(bannedLookProblems(f.content), f.path).toEqual([])
      if (!COLOR_EXEMPT.includes(f.path)) expect(literalColorProblems(f.content), f.path).toEqual([])
    }
  })
})
