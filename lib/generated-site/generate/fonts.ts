// Writes a generated site's lib/fonts.ts: the direction's display and text faces via next/font/google.

import { ARABIC_FONTS, DESIGN_DIRECTIONS, type DirectionId, type SiteFont } from "@/lib/generated-site/directions"
import type { SiteLocale } from "@/lib/site-protocol"

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Faces next/font has no fallback metrics for (next/dist/server/capsize-font-metrics.json), with the generic family
 * to fall back to. Without metrics it can't size a fallback and logs "Failed to find font override values" on every
 * compile. Turbopack only skips the lookup when `fallback` is given, and webpack's loader when `adjustFontFallback`
 * is false, so these faces get both.
 */
export const FONTS_WITHOUT_FALLBACK_METRICS: ReadonlyMap<string, "serif" | "sans-serif"> = new Map([
  ["Atkinson Hyperlegible Next", "sans-serif"],
])

export function siteFontsFor(direction: DirectionId, locale: SiteLocale): { display: SiteFont; text: SiteFont } {
  return locale === "ar" ? ARABIC_FONTS[direction] : DESIGN_DIRECTIONS[direction].fonts
}

function list(values: string[]): string {
  return `[${values.map((value) => JSON.stringify(value)).join(", ")}]`
}

function loader(name: "display" | "text", font: SiteFont, subsets: string[]): string {
  const fallback = FONTS_WITHOUT_FALLBACK_METRICS.get(font.family)
  const options = [
    `  subsets: ${list(subsets)},`,
    `  variable: ${JSON.stringify(`--appx-font-${name}`)},`,
    `  display: "swap",`,
    ...(font.weights.length > 0 ? [`  weight: ${list(font.weights.map(String))},`] : []),
    ...(fallback ? ["  adjustFontFallback: false,", `  fallback: [${JSON.stringify(fallback)}],`] : []),
  ]
  return `const ${name} = ${font.nextFontName}({\n${options.join("\n")}\n});\n`
}

export function siteFontsFile(direction: DirectionId, locale: SiteLocale): string {
  const { display, text } = siteFontsFor(direction, locale)
  for (const font of [display, text])
    if (!IDENTIFIER.test(font.nextFontName)) throw new Error(`Not a next/font name: ${font.nextFontName}`)
  const subsets = locale === "ar" ? ["arabic", "latin"] : ["latin"]
  const imports = [...new Set([display.nextFontName, text.nextFontName])]
  return [
    `import { ${imports.join(", ")} } from "next/font/google";\n`,
    loader("display", display, subsets),
    loader("text", text, subsets),
    "export const fonts = [display.variable, text.variable];\n",
  ].join("\n")
}
