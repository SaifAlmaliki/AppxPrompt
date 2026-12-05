import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { parse } from "@babel/parser"
import { describe, expect, it } from "vitest"

import { ARABIC_FONTS, DESIGN_DIRECTIONS, DIRECTION_IDS } from "@/lib/generated-site/directions"
import { siteFontsFile, siteFontsFor } from "@/lib/generated-site/generate/fonts"
import { SITE_LOCALES } from "@/lib/site-protocol"

const require = createRequire(import.meta.url)
const fontData = JSON.parse(
  readFileSync(require.resolve("next/dist/compiled/@next/font/dist/google/font-data.json"), "utf8"),
) as Record<string, { weights: string[]; subsets: string[] }>

describe("siteFontsFor", () => {
  it("uses the direction's fonts, or its Arabic pairing for ar", () => {
    for (const id of DIRECTION_IDS) {
      expect(siteFontsFor(id, "en")).toEqual(DESIGN_DIRECTIONS[id].fonts)
      expect(siteFontsFor(id, "ar")).toEqual(ARABIC_FONTS[id])
    }
  })
})

describe("siteFontsFile", () => {
  it("is a valid next/font/google loader for every direction and locale", () => {
    for (const id of DIRECTION_IDS)
      for (const locale of SITE_LOCALES) {
        const code = siteFontsFile(id, locale)
        expect(() => parse(code, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
        expect(code.match(/from "next\/font\/google"/g)).toHaveLength(1)
        expect(code).not.toMatch(/\b(Inter|Roboto|Arial|Space_Grotesk)\b/)
        expect(code).toContain('variable: "--appx-font-display"')
        expect(code).toContain('variable: "--appx-font-text"')
        expect(code).toContain('display: "swap"')
        expect(code).toContain("export const fonts = [display.variable, text.variable];")
        expect(code).toBe(siteFontsFile(id, locale))
      }
  })

  it("only asks next/font for subsets and weights the font has", () => {
    for (const id of DIRECTION_IDS)
      for (const locale of SITE_LOCALES)
        for (const font of Object.values(siteFontsFor(id, locale))) {
          const data = fontData[font.family]
          expect(data, font.family).toBeDefined()
          for (const subset of locale === "ar" ? ["arabic", "latin"] : ["latin"]) expect(data.subsets).toContain(subset)
          if (font.weights.length === 0) expect(data.weights, font.family).toContain("variable")
          for (const weight of font.weights) expect(data.weights).toContain(String(weight))
        }
  })

  it("writes subsets and weights", () => {
    expect(siteFontsFile("editorial", "ar")).toContain('subsets: ["arabic", "latin"]')
    expect(siteFontsFile("editorial", "en")).toContain('subsets: ["latin"]')
    expect(siteFontsFile("refined-luxury", "ar")).toContain('weight: ["400", "700"]')
    expect(siteFontsFile("editorial", "en")).not.toContain("weight:")
    expect(siteFontsFile("editorial", "en")).toContain('import { Newsreader, Libre_Franklin } from "next/font/google";')
    expect(siteFontsFile("editorial", "en")).toContain("const display = Newsreader({")
    expect(siteFontsFile("editorial", "en")).toContain("const text = Libre_Franklin({")
  })
})
