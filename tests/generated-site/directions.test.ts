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

/** OKLCH chroma and hue (degrees) of a #rrggbb colour. */
function oklch(hex: string) {
  const value = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { chroma: Math.hypot(a, bb), hue: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360 }
}

// A light/dark pair is one brand in two modes: primary and accent may change lightness, not hue.
// Below this OKLCH chroma a colour is neutral (ink, off-white) and has no hue to keep.
const NEUTRAL_CHROMA = 0.03
const PAIR_HUE_TOLERANCE = 25

/** Why two colours aren't the same hue family, or null when they are. */
function hueMismatch(light: string, dark: string) {
  const [a, b] = [oklch(light), oklch(dark)]
  const neutral = [a.chroma < NEUTRAL_CHROMA, b.chroma < NEUTRAL_CHROMA]
  if (neutral[0] && neutral[1]) return null
  if (neutral[0] !== neutral[1]) return `${light} vs ${dark}: one is neutral, the other isn't`
  const distance = Math.abs(a.hue - b.hue) % 360
  const degrees = Math.min(distance, 360 - distance)
  return degrees <= PAIR_HUE_TOLERANCE ? null : `${light} vs ${dark}: ${degrees.toFixed(0)}° apart`
}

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

  it("keeps accent and primary hues across each light/dark pair", () => {
    expect(hueMismatch("#4d7c0f", "#ff3d2e")).toMatch(/° apart$/)
    expect(hueMismatch("#1a1a17", "#c6f432")).toMatch(/neutral/)
    for (const id of DIRECTION_IDS) {
      for (const [lightId, darkId] of THEME_PAIRS[id]) {
        const [light, dark] = [lightId, darkId].map((themeId) => DIRECTION_THEMES[id].find((t) => t.id === themeId)!)
        for (const token of ["accent", "primary"] as const)
          expect(hueMismatch(light.colors[token], dark.colors[token]), `${lightId}/${darkId} ${token}`).toBeNull()
      }
    }
  })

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
