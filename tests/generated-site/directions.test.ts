import { existsSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import {
  ARABIC_FONTS,
  BANNED_PRIMARY_FONT,
  CONTRAST_PAIRS,
  contrastRatio,
  DEFAULT_SITE_DESIGN,
  DESIGN_DIRECTIONS,
  DIRECTION_IDS,
  DIRECTION_SHELL,
  DIRECTION_TYPOGRAPHY,
  normalizeSiteDesign,
  resolveSiteTheme,
  SITE_COLOR_ALIASES,
  SITE_COLOR_TOKENS,
  themeContrastProblems,
} from "@/lib/generated-site/directions"
import { DIRECTION_THEMES, THEME_PAIRS } from "@/lib/generated-site/palettes"

// The template's own Next (the one that loads the fonts), not the root's.
const FONT_DATA = "site-template/node_modules/next/dist/compiled/@next/font/dist/google/font-data.json"
const fontData = existsSync(FONT_DATA) ? JSON.parse(readFileSync(FONT_DATA, "utf8")) : null

function googleFonts() {
  if (!fontData) throw new Error(`${FONT_DATA} not found: run npm install in site-template first`)
  return fontData
}

const anyTheme = DESIGN_DIRECTIONS.editorial.themes[0]

describe("contrast helpers", () => {
  it("measures WCAG 2 contrast", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1)
    expect(contrastRatio("#777777", "#777777")).toBe(1)
  })

  it("starts from a light theme", () => {
    expect(anyTheme.mode).toBe("light")
  })

  it("reports a failing pair with its ratio", () => {
    expect(
      themeContrastProblems({ ...anyTheme, colors: { ...anyTheme.colors, "muted-foreground": "#bbbbbb" } }),
    ).toContainEqual(expect.stringMatching(/^muted-foreground on background: \d+\.\d\d < 4\.5$/))
  })

  it("reports a colour that isn't #rrggbb", () => {
    expect(themeContrastProblems({ ...anyTheme, colors: { ...anyTheme.colors, primary: "red" } })).toContain(
      "primary is not #rrggbb",
    )
  })

  it("holds accent to 3:1 and everything else to 4.5:1", () => {
    for (const pair of CONTRAST_PAIRS) {
      expect(pair.min).toBe(pair.text === "accent" ? 3 : 4.5)
    }
    expect(CONTRAST_PAIRS).toHaveLength(23)
  })

  it("checks every colour that sits on surface-muted", () => {
    const onMuted = CONTRAST_PAIRS.filter((pair) => pair.on === "surface-muted").map((pair) => pair.text)
    expect(onMuted.sort()).toEqual(
      ["accent", "danger", "foreground", "muted-foreground", "primary", "success", "warning"].sort(),
    )
  })

  it("aliases shadcn names to real tokens", () => {
    for (const token of Object.values(SITE_COLOR_ALIASES)) expect(SITE_COLOR_TOKENS).toContain(token)
  })
})

describe("design directions", () => {
  it("has one direction per id", () => {
    expect(Object.keys(DESIGN_DIRECTIONS).sort()).toEqual([...DIRECTION_IDS].sort())
    for (const id of DIRECTION_IDS) {
      expect(DESIGN_DIRECTIONS[id].id).toBe(id)
      expect(DESIGN_DIRECTIONS[id].themes).toBe(DIRECTION_THEMES[id])
      expect(DIRECTION_TYPOGRAPHY[id]).toBeDefined()
      expect(DIRECTION_SHELL[id]).toBeDefined()
      expect(DESIGN_DIRECTIONS[id].suitedTo.length).toBeGreaterThan(0)
    }
  })

  for (const direction of Object.values(DESIGN_DIRECTIONS)) {
    it(`${direction.id} follows the rules`, () => {
      expect(direction.themes).toHaveLength(5)
      expect(new Set(direction.themes.map((t) => t.id)).size).toBe(5)
      expect(direction.themes.some((t) => t.mode === "light") && direction.themes.some((t) => t.mode === "dark")).toBe(
        true,
      )
      for (const theme of direction.themes) {
        expect(themeContrastProblems(theme)).toEqual([])
        expect(Object.keys(theme.colors).sort()).toEqual([...SITE_COLOR_TOKENS].sort())
      }
      const fontData = googleFonts()
      for (const font of [
        direction.fonts.display,
        direction.fonts.text,
        ARABIC_FONTS[direction.id].display,
        ARABIC_FONTS[direction.id].text,
      ]) {
        expect(font.family).not.toMatch(BANNED_PRIMARY_FONT)
        expect(font.nextFontName).toBe(font.family.replaceAll(" ", "_"))
        const data = fontData[font.family]
        expect(data).toBeDefined()
        if (font.weights.length === 0) expect(data.weights).toContain("variable")
        else for (const w of font.weights) expect(data.weights).toContain(String(w))
      }
      for (const font of Object.values(ARABIC_FONTS[direction.id])) expect(fontData[font.family].subsets).toContain("arabic")
      expect(direction.fonts.display.family).not.toBe(direction.fonts.text.family)
      expect(direction.motion.fastMs).toBeGreaterThanOrEqual(100)
      expect(direction.motion.slowMs).toBeLessThanOrEqual(300)
      expect(direction.motion.fastMs).toBeLessThan(direction.motion.slowMs)
      expect(direction.typeScale).toBeGreaterThanOrEqual(1.125)
      expect(direction.typeScale).toBeLessThanOrEqual(1.5)
      expect(direction.motion.easing).toMatch(/^cubic-bezier\(/)
      for (const [light, dark] of THEME_PAIRS[direction.id]) {
        expect(direction.themes.find((t) => t.id === light)!.mode).toBe("light")
        expect(direction.themes.find((t) => t.id === dark)!.mode).toBe("dark")
      }
    })
  }

  it("bans generic primary fonts", () => {
    for (const family of ["Inter", "Roboto", "Arial", "Helvetica Neue", "Space Grotesk", "system-ui", "-apple-system", "Segoe UI"])
      expect(family).toMatch(BANNED_PRIMARY_FONT)
    expect("Newsreader").not.toMatch(BANNED_PRIMARY_FONT)
  })
})

describe("site design", () => {
  it("resolves light/dark pairs", () => {
    expect(resolveSiteTheme({ direction: "editorial", themeId: "newsprint", mode: "dark" })).toMatchObject({
      paired: true,
      defaultMode: "dark",
      light: { id: "newsprint" },
      dark: { id: "night-edition" },
    })
    expect(resolveSiteTheme({ direction: "editorial", themeId: "night-edition", mode: "dark" })).toMatchObject({
      paired: true,
      light: { id: "newsprint" },
    })
    expect(resolveSiteTheme({ direction: "editorial", themeId: "gazette", mode: "dark" })).toMatchObject({
      paired: false,
      defaultMode: "light",
      dark: null,
    })
  })

  it("normalizes unknown or partial designs", () => {
    expect(normalizeSiteDesign({ direction: "neon", themeId: "x", mode: "light" })).toEqual(DEFAULT_SITE_DESIGN)
    // sherbet is paired
    expect(normalizeSiteDesign({ direction: "playful", themeId: "nope", mode: "dark" })).toEqual({
      direction: "playful",
      themeId: "sherbet",
      mode: "dark",
    })
    // lemonade is an unpaired light theme
    expect(normalizeSiteDesign({ direction: "playful", themeId: "lemonade", mode: "dark" })).toEqual({
      direction: "playful",
      themeId: "lemonade",
      mode: "light",
    })
    expect(normalizeSiteDesign({ direction: "playful", themeId: "sherbet", mode: "sepia" })).toEqual({
      direction: "playful",
      themeId: "sherbet",
      mode: "light",
    })
    expect(normalizeSiteDesign(null)).toEqual(DEFAULT_SITE_DESIGN)
    expect(DEFAULT_SITE_DESIGN).toEqual({ direction: "editorial", themeId: "newsprint", mode: "light" })
  })
})
