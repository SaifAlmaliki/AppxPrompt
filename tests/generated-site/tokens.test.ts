import { describe, expect, it } from "vitest"

import {
  DEFAULT_SITE_DESIGN,
  DESIGN_DIRECTIONS,
  DIRECTION_IDS,
  SITE_COLOR_ALIASES,
  SITE_COLOR_TOKENS,
} from "@/lib/generated-site/directions"
import { siteGlobalsCss, siteThemeCssVariables } from "@/lib/generated-site/generate/tokens"
import { SITE_LOCALES } from "@/lib/site-protocol"

function block(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {\n`)
  expect(start).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf("\n}", start + 1))
}

describe("siteGlobalsCss", () => {
  const css = siteGlobalsCss({ direction: "editorial", themeId: "newsprint", mode: "light" }, "en")

  it("maps every token and alias into Tailwind colours", () => {
    for (const token of SITE_COLOR_TOKENS) {
      expect(css).toContain(`--color-${token}: var(--${token});`)
      expect(css).toContain(`--${token}: #`)
    }
    for (const [alias, token] of Object.entries(SITE_COLOR_ALIASES)) {
      expect(css).toContain(`--color-${alias}: var(--${token});`)
    }
    expect(css).toContain("--color-card: var(--surface);")
  })

  it("writes the spacing, type scale and motion tokens", () => {
    expect(css).toContain("--spacing: 0.25rem;")
    expect(css).toContain("--text-base: 1rem;")
    expect(css).toContain("--text-lg: 1.333rem;")
    expect(css).toContain("--text-xs: 0.75rem;")
    expect(css).toContain("--text-sm: 0.875rem;")
    expect(css).toContain("--text-5xl: 5.6102rem;")
    expect(css).toContain("--text-9xl: 17.7134rem;")
    expect(css).toContain("--text-9xl--line-height: 1;")
    expect(css).toContain("--text-lg--line-height: 1.6;")
    expect(css).toContain("--text-2xl--line-height: 1.3;")
    expect(css).toContain("--text-3xl--line-height: 1.1;")
    expect(css).toContain("--text-display: clamp(min(3.1573rem, 2.5rem), calc(1.7769rem + 2.5vw), 7.4784rem);")
    expect(css).toContain("--text-display--line-height: 1.1;")
    expect(css).toContain("--text-title: clamp(min(2.3686rem, 2rem), calc(1.333rem + 1.5vw), 4.2087rem);")
    expect(css).toContain("--text-title--line-height: 1.1;")
    expect(css).toContain("--default-transition-duration: 150ms;")
    expect(css).toContain("--default-transition-timing-function: cubic-bezier(0.2, 0, 0, 1);")
    expect(css).toContain("--ease-standard: cubic-bezier(0.2, 0, 0, 1);")
    expect(css).toContain("--duration-slow: 250ms;")
  })

  it("writes the fonts, radius and shadow", () => {
    expect(css).toContain("--font-display: var(--appx-font-display), serif;")
    expect(css).toContain("--font-sans: var(--appx-font-text), sans-serif;")
    expect(css).toContain("--radius-sm: calc(var(--radius) - 4px);")
    expect(css).toContain("--radius-xl: calc(var(--radius) + 4px);")
    expect(block(css, "@theme inline")).toContain("--shadow-card: var(--appx-shadow-card);")
    expect(block(css, ":root")).toContain("--radius: 0.125rem;")
    expect(block(css, ":root")).toContain("--appx-shadow-card: none;")
    const bold = siteGlobalsCss({ direction: "bold-modern", themeId: "signal", mode: "light" }, "en")
    expect(bold).toContain("--font-display: var(--appx-font-display), sans-serif;")
    expect(block(bold, ":root")).toContain("--appx-shadow-card: 4px 4px 0 var(--foreground);")
  })

  it("names the shadow's raw variable apart from the token that reads it", () => {
    const out = siteGlobalsCss(DEFAULT_SITE_DESIGN, "en")
    expect(out).toContain("--shadow-card: var(--appx-shadow-card)")
    expect(out).toMatch(/--appx-shadow-card: [^;]+;/)
    expect(out).not.toMatch(/--shadow-card: var\(--shadow-card\)/)
    // Only the @theme inline token is called --shadow-card; :root holds the raw value.
    expect(block(out, ":root")).not.toMatch(/(^|\s)--shadow-card:/)
  })

  it("puts the light theme in :root and its pair in .dark", () => {
    expect(block(css, ":root")).toContain("--background: #f7f5f0;")
    expect(css).toMatch(/\.dark \{[^}]*--background: #121210;/)
    expect(css).not.toMatch(/\b(?:rgb|hsl|oklch)\(/)
  })

  it("ships one theme in :root when the theme is unpaired", () => {
    expect(siteGlobalsCss({ direction: "editorial", themeId: "gazette", mode: "light" }, "en")).not.toContain(".dark {")
    const ink = siteGlobalsCss({ direction: "editorial", themeId: "ink", mode: "dark" }, "en")
    expect(ink).toContain(".dark {")
    const volt = siteGlobalsCss({ direction: "bold-modern", themeId: "volt", mode: "dark" }, "en")
    expect(block(volt, ":root")).toContain("--background: #f4f5ef;")
  })

  it("writes the base layer, utilities and reduced motion", () => {
    expect(css).toContain("@apply border-border outline-ring/50;")
    expect(css).toContain("@apply bg-background text-foreground font-sans antialiased;")
    expect(css).toContain("h1,\n  h2,\n  h3,\n  h4 {")
    expect(css).toContain("@apply font-display text-balance;")
    expect(css).toContain("outline: 2px solid var(--primary);")
    expect(css).toContain("outline-offset: 2px;")
    expect(css).toContain("@utility eyebrow {")
    expect(css).toContain("@apply mx-auto w-full max-w-6xl px-5 md:px-8;")
    expect(css).toMatch(/prefers-reduced-motion: reduce/)
    expect(css).toContain("transition-duration: 0.01ms !important;")
    expect(css.startsWith('@import "tailwindcss";\n@import "tw-animate-css";\n')).toBe(true)
    expect(css).toContain("@custom-variant dark (&:is(.dark *));")
  })

  it("keeps the sections in order", () => {
    const order = ["@import", "@theme inline {", "@theme {", ":root {", ".dark {", "@layer base {", "@utility eyebrow", "@utility container", "@media (prefers-reduced-motion"]
    const positions = order.map((marker) => css.indexOf(marker))
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  })

  it("writes the direction's typography, and none of the Latin tracking or capitals for Arabic", () => {
    expect(block(css, ":root")).toContain("--heading-weight: 500;")
    expect(block(css, ":root")).toContain("--heading-tracking: -0.01em;")
    expect(block(css, ":root")).toContain("--eyebrow-case: uppercase;")
    expect(block(css, ":root")).toContain("--eyebrow-tracking: 0.12em;")
    const ar = siteGlobalsCss(DEFAULT_SITE_DESIGN, "ar")
    expect(ar).toContain("--heading-tracking: 0;")
    expect(ar).toContain("--eyebrow-tracking: 0;")
    expect(ar).toContain("--eyebrow-case: none;")
  })

  const STEPS = ["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl"]
  const sizes = (out: string) =>
    STEPS.map((step) => Number(out.match(new RegExp(`--text-${step}: ([\\d.]+)rem;`))?.[1] ?? Number.NaN))

  it("keeps small text readable in every direction", () => {
    for (const id of DIRECTION_IDS) {
      const [xs, sm, base] = sizes(siteGlobalsCss({ direction: id, themeId: DESIGN_DIRECTIONS[id].themes[0].id, mode: "light" }, "en"))
      expect(xs, id).toBeGreaterThanOrEqual(0.75)
      expect(sm, id).toBeGreaterThanOrEqual(0.875)
      expect(xs, id).toBeLessThanOrEqual(sm)
      expect(sm, id).toBeLessThanOrEqual(base)
    }
  })

  it("grows strictly from xs to 9xl in every direction", () => {
    for (const id of DIRECTION_IDS) {
      const values = sizes(siteGlobalsCss({ direction: id, themeId: DESIGN_DIRECTIONS[id].themes[0].id, mode: "light" }, "en"))
      expect(values.every(Number.isFinite), id).toBe(true)
      for (let i = 1; i < values.length; i++) expect(values[i], `${id} ${STEPS[i]}`).toBeGreaterThan(values[i - 1])
    }
  })

  /** px of `--<name>: clamp(min(Arem, Brem), calc(Crem + Dvw), Erem)` on a viewport `width` px wide (1rem = 16px). */
  function fluidPx(out: string, name: string, width: number): number {
    const match = out.match(
      new RegExp(`--${name}: clamp\\(min\\(([\\d.]+)rem, ([\\d.]+)rem\\), calc\\(([\\d.]+)rem \\+ ([\\d.]+)vw\\), ([\\d.]+)rem\\);`),
    )
    expect(match, name).not.toBeNull()
    const [lo1, lo2, rem, vw, hi] = match!.slice(1).map(Number)
    return Math.min(Math.max(Math.min(lo1, lo2) * 16, rem * 16 + (vw * width) / 100), hi * 16)
  }

  it("keeps display and title headings small enough for a phone and large on a desktop", () => {
    for (const id of DIRECTION_IDS) {
      const out = siteGlobalsCss({ direction: id, themeId: DESIGN_DIRECTIONS[id].themes[0].id, mode: "light" }, "en")
      const threeXl = sizes(out)[STEPS.indexOf("3xl")] * 16
      // bold-modern's r² + 2.5vw is 40.99px at 360px
      expect(fluidPx(out, "text-display", 360), id).toBeLessThanOrEqual(41)
      expect(fluidPx(out, "text-display", 1280), id).toBeGreaterThanOrEqual(threeXl)
      expect(fluidPx(out, "text-title", 360), id).toBeLessThanOrEqual(32.5)
      expect(fluidPx(out, "text-title", 1280), id).toBeGreaterThan(fluidPx(out, "text-title", 360))
    }
  })

  it("lets long heading words wrap", () => {
    const base = css.slice(css.indexOf("@layer base {"), css.indexOf("@utility eyebrow"))
    const headings = base.slice(base.indexOf("h4 {"), base.indexOf("}", base.indexOf("h4 {")))
    expect(headings).toContain("overflow-wrap: break-word;")
    expect(headings).toContain("hyphens: auto;")
  })

  it("falls back to the default design for an unknown one", () => {
    expect(siteGlobalsCss({ direction: "neon" as never, themeId: "x", mode: "light" }, "en")).toBe(
      siteGlobalsCss(DEFAULT_SITE_DESIGN, "en"),
    )
  })

  it("is deterministic and only uses theme hex colours for every theme", () => {
    for (const id of DIRECTION_IDS)
      for (const theme of DESIGN_DIRECTIONS[id].themes)
        for (const locale of SITE_LOCALES) {
          const design = { direction: id, themeId: theme.id, mode: theme.mode }
          const out = siteGlobalsCss(design, locale)
          expect(out).toBe(siteGlobalsCss({ ...design }, locale))
          expect(out).not.toMatch(/\b(?:rgb|hsl|oklch)\(/)
          expect(out).toContain(`--background: ${theme.colors.background};`)
          expect(out).not.toContain("undefined")
          expect(out.endsWith("\n")).toBe(true)
        }
  })
})

describe("siteThemeCssVariables", () => {
  it("has one variable per colour token", () => {
    const theme = DESIGN_DIRECTIONS.playful.themes[0]
    const vars = siteThemeCssVariables(theme)
    expect(vars["--primary"]).toBe("#bb4313")
    expect(Object.keys(vars)).toEqual(SITE_COLOR_TOKENS.map((t) => `--${t}`))
    for (const token of SITE_COLOR_TOKENS) expect(vars[`--${token}`]).toBe(theme.colors[token])
  })
})
