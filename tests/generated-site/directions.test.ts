import { readFileSync } from "node:fs"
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

import { templateDependency } from "./template-deps"

// The template's own Next (the one that loads the fonts), not the root's.
let fontData: Record<string, { weights: string[]; subsets: string[] }> | null = null

function googleFonts(): Record<string, { weights: string[]; subsets: string[] }> {
  return (fontData ??= JSON.parse(
    readFileSync(templateDependency("next/dist/compiled/@next/font/dist/google/font-data.json"), "utf8"),
  ))
}

const anyTheme = DESIGN_DIRECTIONS.editorial.themes[0]

/** Tailwind v3's 300–700 shades, which make a palette look like every other Tailwind site. */
const TAILWIND_STOCK = new Set(
  (
    "cbd5e1 94a3b8 64748b 475569 334155 d1d5db 9ca3af 6b7280 4b5563 374151 d4d4d8 a1a1aa 71717a 52525b 3f3f46 d4d4d4 " +
    "a3a3a3 737373 525252 404040 d6d3d1 a8a29e 78716c 57534e 44403c fca5a5 f87171 ef4444 dc2626 b91c1c fdba74 fb923c " +
    "f97316 ea580c c2410c fcd34d fbbf24 f59e0b d97706 b45309 fde047 facc15 eab308 ca8a04 a16207 bef264 a3e635 84cc16 " +
    "65a30d 4d7c0f 86efac 4ade80 22c55e 16a34a 15803d 6ee7b7 34d399 10b981 059669 047857 5eead4 2dd4bf 14b8a6 0d9488 " +
    "0f766e 67e8f9 22d3ee 06b6d4 0891b2 0e7490 7dd3fc 38bdf8 0ea5e9 0284c7 0369a1 93c5fd 60a5fa 3b82f6 2563eb 1d4ed8 " +
    "a5b4fc 818cf8 6366f1 4f46e5 4338ca c4b5fd a78bfa 8b5cf6 7c3aed 6d28d9 d8b4fe c084fc a855f7 9333ea 7e22ce f0abfc " +
    "e879f9 d946ef c026d3 a21caf f9a8d4 f472b6 ec4899 db2777 be185d fda4af fb7185 f43f5e e11d48 be123c"
  ).split(" "),
)

/** OKLCH lightness, chroma and hue (degrees) of a #rrggbb colour. */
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
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  return { lightness, chroma: Math.hypot(a, bb), hue: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360 }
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

  it("tells primary from accent by lightness or by colour", () => {
    // Two soft colours at one lightness (Velvet's rose and tan once) read as one: the button doesn't lead.
    for (const theme of Object.values(DIRECTION_THEMES).flat()) {
      const [primary, accent] = [oklch(theme.colors.primary), oklch(theme.colors.accent)]
      const apart = Math.abs(primary.lightness - accent.lightness) >= 0.15 || Math.max(primary.chroma, accent.chroma) >= 0.09
      expect(apart, theme.id).toBe(true)
    }
  })

  it("uses no stock Tailwind 300–700 shade", () => {
    for (const theme of Object.values(DIRECTION_THEMES).flat())
      for (const [token, colour] of Object.entries(theme.colors))
        expect(TAILWIND_STOCK.has(colour.slice(1).toLowerCase()), `${theme.id} ${token} ${colour}`).toBe(false)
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
