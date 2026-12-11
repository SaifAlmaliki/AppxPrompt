// Writes a generated site's app/globals.css: Tailwind 4 tokens for its direction and themes.

import {
  DESIGN_DIRECTIONS,
  DIRECTION_TYPOGRAPHY,
  normalizeSiteDesign,
  resolveSiteTheme,
  SITE_COLOR_ALIASES,
  SITE_COLOR_TOKENS,
  type SiteTheme,
} from "@/lib/generated-site/directions"
import { siteFontsFor } from "@/lib/generated-site/generate/fonts"
import type { SiteDesign, SiteLocale } from "@/lib/site-protocol"

/** Display faces that fall back to a serif. */
const SERIF_FAMILIES = new Set(["Newsreader", "Fraunces", "Cormorant", "Noto Naskh Arabic", "Amiri"])

/** ratio^n rem, never below `min` rem so small text stays readable. Runs through 9xl so no Tailwind default is left out of order. */
const TEXT_STEPS: readonly { name: string; n: number; lineHeight: string; min?: number }[] = [
  { name: "xs", n: -2, lineHeight: "1.6", min: 0.75 },
  { name: "sm", n: -1, lineHeight: "1.6", min: 0.875 },
  { name: "base", n: 0, lineHeight: "1.6" },
  { name: "lg", n: 1, lineHeight: "1.6" },
  { name: "xl", n: 2, lineHeight: "1.3" },
  { name: "2xl", n: 3, lineHeight: "1.3" },
  { name: "3xl", n: 4, lineHeight: "1.1" },
  { name: "4xl", n: 5, lineHeight: "1.1" },
  { name: "5xl", n: 6, lineHeight: "1.1" },
  { name: "6xl", n: 7, lineHeight: "1" },
  { name: "7xl", n: 8, lineHeight: "1" },
  { name: "8xl", n: 9, lineHeight: "1" },
  { name: "9xl", n: 10, lineHeight: "1" },
]

/** The theme's colours as CSS variables, one per token. */
export function siteThemeCssVariables(theme: SiteTheme): Record<string, string> {
  return Object.fromEntries(SITE_COLOR_TOKENS.map((token) => [`--${token}`, theme.colors[token]]))
}

function rem(ratio: number, n: number, min = 0): string {
  return `${Math.max(Math.round(ratio ** n * 10000) / 10000, min)}rem`
}

/** Fluid heading size, capped low enough at the bottom that long words fit on a phone whatever the ratio. */
function fluid(ratio: number, floor: { n: number; max: string }, preferred: { n: number; vw: string }, top: number): string {
  return `clamp(min(${rem(ratio, floor.n)}, ${floor.max}), calc(${rem(ratio, preferred.n)} + ${preferred.vw}), ${rem(ratio, top)})`
}

function rule(selector: string, declarations: [string, string][]): string {
  return `${selector} {\n${declarations.map(([name, value]) => `  ${name}: ${value};`).join("\n")}\n}\n`
}

export function siteGlobalsCss(design: SiteDesign, locale: SiteLocale): string {
  const normalized = normalizeSiteDesign(design)
  const direction = DESIGN_DIRECTIONS[normalized.direction]
  const typography = DIRECTION_TYPOGRAPHY[normalized.direction]
  const { light, dark } = resolveSiteTheme(normalized)
  const arabic = locale === "ar"
  const display = siteFontsFor(normalized.direction, locale).display
  const ratio = direction.typeScale
  const colors = (theme: SiteTheme) => Object.entries(siteThemeCssVariables(theme))

  const themeInline: [string, string][] = [
    ...SITE_COLOR_TOKENS.map((token): [string, string] => [`--color-${token}`, `var(--${token})`]),
    ...Object.entries(SITE_COLOR_ALIASES).map(([alias, token]): [string, string] => [`--color-${alias}`, `var(--${token})`]),
    ["--font-display", `var(--appx-font-display), ${SERIF_FAMILIES.has(display.family) ? "serif" : "sans-serif"}`],
    ["--font-sans", "var(--appx-font-text), sans-serif"],
    ["--radius-sm", "calc(var(--radius) - 4px)"],
    ["--radius-md", "calc(var(--radius) - 2px)"],
    ["--radius-lg", "var(--radius)"],
    ["--radius-xl", "calc(var(--radius) + 4px)"],
    // The raw value has a name of its own, so the token never names itself.
    ["--shadow-card", "var(--appx-shadow-card)"],
  ]

  const theme: [string, string][] = [
    ["--spacing", "0.25rem"],
    ...TEXT_STEPS.flatMap(({ name, n, lineHeight, min }): [string, string][] => [
      [`--text-${name}`, rem(ratio, n, min)],
      [`--text-${name}--line-height`, lineHeight],
    ]),
    ["--text-display", fluid(ratio, { n: 4, max: "2.5rem" }, { n: 2, vw: "2.5vw" }, 7)],
    ["--text-display--line-height", "1.1"],
    ["--text-title", fluid(ratio, { n: 3, max: "2rem" }, { n: 1, vw: "1.5vw" }, 5)],
    ["--text-title--line-height", "1.1"],
    ["--default-transition-duration", `${direction.motion.fastMs}ms`],
    ["--default-transition-timing-function", direction.motion.easing],
    ["--ease-standard", direction.motion.easing],
  ]

  const root: [string, string][] = [
    ...colors((light ?? dark)!),
    ["--radius", direction.radius],
    ["--appx-shadow-card", direction.shadow],
    ["--heading-weight", String(typography.headingWeight)],
    ["--heading-tracking", arabic ? "0" : typography.headingTracking],
    ["--eyebrow-case", arabic ? "none" : typography.eyebrowCase],
    ["--eyebrow-tracking", arabic ? "0" : typography.eyebrowTracking],
    ["--duration-slow", `${direction.motion.slowMs}ms`],
  ]

  return [
    '@import "tailwindcss";\n@import "tw-animate-css";\n',
    "@custom-variant dark (&:is(.dark *));\n",
    rule("@theme inline", themeInline),
    rule("@theme", theme),
    rule(":root", root),
    ...(light && dark ? [rule(".dark", colors(dark))] : []),
    `@layer base {
  * {
    @apply border-border outline-ring/50;
  }
  body {
    @apply bg-background text-foreground font-sans antialiased;
  }
  h1,
  h2,
  h3,
  h4 {
    @apply font-display text-balance;
    font-weight: var(--heading-weight);
    letter-spacing: var(--heading-tracking);
    overflow-wrap: break-word;
    hyphens: auto;
  }
  :focus-visible {
    outline: 2px solid var(--primary);
    outline-offset: 2px;
  }
}
`,
    `@utility eyebrow {
  @apply text-sm;
  text-transform: var(--eyebrow-case);
  letter-spacing: var(--eyebrow-tracking);
}
`,
    `@utility container {
  @apply mx-auto w-full max-w-6xl px-5 md:px-8;
}
`,
    `@media (prefers-reduced-motion: reduce) {
  *,
  ::before,
  ::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`,
  ].join("\n")
}
