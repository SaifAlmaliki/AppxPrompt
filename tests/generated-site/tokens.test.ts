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
    expect(css).toContain("--text-display: clamp(3.1573rem, calc(2.3686rem + 3vw), 7.4784rem);")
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
    expect(css).toContain("--shadow-card: var(--shadow-card);")
    expect(block(css, ":root")).toContain("--radius: 0.125rem;")
    expect(block(css, ":root")).toContain("--shadow-card: none;")
    const bold = siteGlobalsCss({ direction: "bold-modern", themeId: "signal", mode: "light" }, "en")
    expect(bold).toContain("--font-display: var(--appx-font-display), sans-serif;")
    expect(bold).toContain("--shadow-card: 4px 4px 0 var(--foreground);")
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
    expect(vars["--primary"]).toBe("#c2410c")
    expect(Object.keys(vars)).toEqual(SITE_COLOR_TOKENS.map((t) => `--${t}`))
    for (const token of SITE_COLOR_TOKENS) expect(vars[`--${token}`]).toBe(theme.colors[token])
  })
})
