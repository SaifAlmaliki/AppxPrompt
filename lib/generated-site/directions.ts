// The design directions a generated website is built in.
// Client-safe: no Node-only imports.

import { DIRECTION_THEMES, THEME_PAIRS } from "@/lib/generated-site/palettes"
import type { SiteDesign } from "@/lib/site-protocol"
import { contrastRatio, HEX_COLOR } from "@/lib/themes"

export { contrastRatio }

export const DIRECTION_IDS = ["editorial", "warm-organic", "refined-luxury", "bold-modern", "calm-clinical", "playful"] as const
export type DirectionId = (typeof DIRECTION_IDS)[number]

export const SITE_COLOR_TOKENS = [
  "background",
  "surface",
  "surface-muted",
  "border",
  "foreground",
  "muted-foreground",
  "primary",
  "primary-foreground",
  "accent",
  "accent-foreground",
  "success",
  "warning",
  "danger",
] as const
export type SiteColorToken = (typeof SITE_COLOR_TOKENS)[number]

/** shadcn colour names, mapped onto the site's tokens. */
export const SITE_COLOR_ALIASES = {
  card: "surface",
  "card-foreground": "foreground",
  popover: "surface",
  "popover-foreground": "foreground",
  secondary: "surface-muted",
  "secondary-foreground": "foreground",
  muted: "surface-muted",
  destructive: "danger",
  input: "muted-foreground",
  ring: "primary",
} as const satisfies Record<string, SiteColorToken>

export type SiteTheme = { id: string; name: string; mode: "light" | "dark"; colors: Record<SiteColorToken, string> }

/** Empty `weights` means a variable font, loaded without `weight`. */
export type SiteFont = { family: string; nextFontName: string; weights: number[] }

export type DesignDirection = {
  id: DirectionId
  name: string
  description: string
  suitedTo: string[]
  fonts: { display: SiteFont; text: SiteFont }
  typeScale: number
  radius: string
  shadow: string
  motion: { fastMs: number; slowMs: number; easing: string }
  themes: SiteTheme[]
}

/** Text (or graphics) and the colour it sits on. Accent is for graphics only, so it needs 3:1. */
export const CONTRAST_PAIRS: readonly { text: SiteColorToken; on: SiteColorToken; min: 4.5 | 3 }[] = [
  { text: "foreground", on: "background", min: 4.5 },
  { text: "foreground", on: "surface", min: 4.5 },
  { text: "foreground", on: "surface-muted", min: 4.5 },
  { text: "muted-foreground", on: "background", min: 4.5 },
  { text: "muted-foreground", on: "surface", min: 4.5 },
  { text: "muted-foreground", on: "surface-muted", min: 4.5 },
  { text: "primary", on: "background", min: 4.5 },
  { text: "primary", on: "surface", min: 4.5 },
  { text: "primary", on: "surface-muted", min: 4.5 },
  { text: "primary-foreground", on: "primary", min: 4.5 },
  { text: "accent-foreground", on: "accent", min: 4.5 },
  { text: "accent", on: "background", min: 3 },
  { text: "accent", on: "surface", min: 3 },
  { text: "accent", on: "surface-muted", min: 3 },
  { text: "success", on: "background", min: 4.5 },
  { text: "success", on: "surface", min: 4.5 },
  { text: "success", on: "surface-muted", min: 4.5 },
  { text: "warning", on: "background", min: 4.5 },
  { text: "warning", on: "surface", min: 4.5 },
  { text: "warning", on: "surface-muted", min: 4.5 },
  { text: "danger", on: "background", min: 4.5 },
  { text: "danger", on: "surface", min: 4.5 },
  { text: "danger", on: "surface-muted", min: 4.5 },
]

/** One line per colour that isn't #rrggbb and per pair below its minimum; [] when the theme is WCAG AA. */
export function themeContrastProblems(theme: SiteTheme): string[] {
  const problems: string[] = []
  const valid = (token: SiteColorToken) => typeof theme.colors[token] === "string" && HEX_COLOR.test(theme.colors[token])
  for (const token of SITE_COLOR_TOKENS) if (!valid(token)) problems.push(`${token} is not #rrggbb`)
  for (const { text, on, min } of CONTRAST_PAIRS) {
    if (!valid(text) || !valid(on)) continue
    const ratio = contrastRatio(theme.colors[text], theme.colors[on])
    if (ratio < min) problems.push(`${text} on ${on}: ${ratio.toFixed(2)} < ${min}`)
  }
  return problems
}

function font(family: string, weights: number[] = []): SiteFont {
  return { family, nextFontName: family.replaceAll(" ", "_"), weights }
}

const SNAPPY = "cubic-bezier(0.2, 0, 0, 1)"

export const DESIGN_DIRECTIONS: Record<DirectionId, DesignDirection> = {
  editorial: {
    id: "editorial",
    name: "Editorial",
    description: "A considered serif, ruled lines and generous margins, like a well-set publication.",
    suitedTo: ["law firm", "consultancy", "architect", "publisher", "accountant"],
    fonts: { display: font("Newsreader"), text: font("Libre Franklin") },
    typeScale: 1.333,
    radius: "0.125rem",
    shadow: "none",
    motion: { fastMs: 150, slowMs: 250, easing: SNAPPY },
    themes: DIRECTION_THEMES.editorial,
  },
  "warm-organic": {
    id: "warm-organic",
    name: "Warm & organic",
    description: "Soft serif headings, rounded corners and earthy tones that feel handmade and welcoming.",
    suitedTo: ["bakery", "café", "florist", "yoga studio", "farm shop"],
    fonts: { display: font("Fraunces"), text: font("Nunito Sans") },
    typeScale: 1.25,
    radius: "0.875rem",
    shadow:
      "0 1px 2px color-mix(in oklab, var(--foreground) 6%, transparent), 0 8px 24px color-mix(in oklab, var(--foreground) 6%, transparent)",
    motion: { fastMs: 150, slowMs: 250, easing: SNAPPY },
    themes: DIRECTION_THEMES["warm-organic"],
  },
  "refined-luxury": {
    id: "refined-luxury",
    name: "Refined luxury",
    description: "High-contrast display serif, wide letterspacing, sharp edges and quiet, slow motion.",
    suitedTo: ["jeweller", "boutique hotel", "salon", "interior designer", "fine dining"],
    fonts: { display: font("Cormorant"), text: font("Jost") },
    typeScale: 1.333,
    radius: "0rem",
    shadow: "0 24px 48px -24px color-mix(in oklab, var(--foreground) 18%, transparent)",
    motion: { fastMs: 200, slowMs: 300, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
    themes: DIRECTION_THEMES["refined-luxury"],
  },
  "bold-modern": {
    id: "bold-modern",
    name: "Bold modern",
    description: "Heavy grotesque headlines, hard offset shadows and loud accents with plenty of energy.",
    suitedTo: ["gym", "agency", "barber", "tech startup", "music venue"],
    fonts: { display: font("Bricolage Grotesque"), text: font("DM Sans") },
    typeScale: 1.414,
    radius: "0.375rem",
    shadow: "4px 4px 0 var(--foreground)",
    motion: { fastMs: 120, slowMs: 200, easing: SNAPPY },
    themes: DIRECTION_THEMES["bold-modern"],
  },
  "calm-clinical": {
    id: "calm-clinical",
    name: "Calm clinical",
    description: "Clear, highly legible type, soft surfaces and restrained colour that put people at ease.",
    suitedTo: ["physiotherapy", "dental clinic", "therapist", "pharmacy", "veterinary"],
    fonts: { display: font("Manrope"), text: font("Atkinson Hyperlegible Next") },
    typeScale: 1.2,
    radius: "0.75rem",
    shadow: "0 1px 3px color-mix(in oklab, var(--foreground) 8%, transparent)",
    motion: { fastMs: 150, slowMs: 250, easing: SNAPPY },
    themes: DIRECTION_THEMES["calm-clinical"],
  },
  playful: {
    id: "playful",
    name: "Playful",
    description: "Rounded, friendly type, big soft corners and bright colour with a little bounce.",
    suitedTo: ["kids' party venue", "toy shop", "ice-cream parlour", "tutoring", "pet groomer"],
    fonts: { display: font("Fredoka"), text: font("Figtree") },
    typeScale: 1.25,
    radius: "1.25rem",
    shadow: "0 6px 0 color-mix(in oklab, var(--foreground) 12%, transparent)",
    motion: { fastMs: 120, slowMs: 220, easing: "cubic-bezier(0.3, 1.2, 0.6, 1)" },
    themes: DIRECTION_THEMES.playful,
  },
}

export const ARABIC_FONTS: Record<DirectionId, { display: SiteFont; text: SiteFont }> = {
  editorial: { display: font("Noto Naskh Arabic"), text: font("IBM Plex Sans Arabic", [400, 500, 600, 700]) },
  "warm-organic": { display: font("El Messiri"), text: font("Almarai", [400, 700]) },
  "refined-luxury": { display: font("Amiri", [400, 700]), text: font("Markazi Text") },
  "bold-modern": { display: font("Alexandria"), text: font("Readex Pro") },
  "calm-clinical": { display: font("Noto Kufi Arabic"), text: font("IBM Plex Sans Arabic", [400, 500, 600, 700]) },
  playful: { display: font("Baloo Bhaijaan 2"), text: font("Tajawal", [400, 500, 700]) },
}

export const DIRECTION_TYPOGRAPHY: Record<
  DirectionId,
  { headingWeight: number; headingTracking: string; eyebrowCase: "uppercase" | "none"; eyebrowTracking: string }
> = {
  editorial: { headingWeight: 500, headingTracking: "-0.01em", eyebrowCase: "uppercase", eyebrowTracking: "0.12em" },
  "warm-organic": { headingWeight: 600, headingTracking: "-0.01em", eyebrowCase: "none", eyebrowTracking: "0" },
  "refined-luxury": { headingWeight: 400, headingTracking: "0.01em", eyebrowCase: "uppercase", eyebrowTracking: "0.24em" },
  "bold-modern": { headingWeight: 800, headingTracking: "-0.03em", eyebrowCase: "uppercase", eyebrowTracking: "0.08em" },
  "calm-clinical": { headingWeight: 600, headingTracking: "-0.015em", eyebrowCase: "none", eyebrowTracking: "0" },
  playful: { headingWeight: 600, headingTracking: "-0.01em", eyebrowCase: "none", eyebrowTracking: "0" },
}

export const DIRECTION_SHELL: Record<DirectionId, { header: "bar" | "centered" | "split"; footer: "columns" | "minimal" }> = {
  editorial: { header: "centered", footer: "columns" },
  "warm-organic": { header: "bar", footer: "columns" },
  "refined-luxury": { header: "centered", footer: "minimal" },
  "bold-modern": { header: "bar", footer: "minimal" },
  "calm-clinical": { header: "bar", footer: "columns" },
  playful: { header: "split", footer: "columns" },
}

/** Fonts that make a site look generic; never a direction's primary face. */
export const BANNED_PRIMARY_FONT = /^(inter|roboto|arial|helvetica|space grotesk|system-ui|-apple-system|segoe ui)\b/i

export const DEFAULT_SITE_DESIGN: SiteDesign = { direction: "editorial", themeId: "newsprint", mode: "light" }

function isDirectionId(value: unknown): value is DirectionId {
  return typeof value === "string" && (DIRECTION_IDS as readonly string[]).includes(value)
}

function pairFor(direction: DirectionId, themeId: string) {
  return THEME_PAIRS[direction].find((pair) => pair.includes(themeId)) ?? null
}

/** A valid design: unknown directions fall back to the default, unknown themes to the direction's first. */
export function normalizeSiteDesign(design: unknown): SiteDesign {
  if (typeof design !== "object" || design === null) return { ...DEFAULT_SITE_DESIGN }
  const { direction, themeId, mode } = design as Record<string, unknown>
  if (!isDirectionId(direction)) return { ...DEFAULT_SITE_DESIGN }
  const themes = DESIGN_DIRECTIONS[direction].themes
  const theme = themes.find((t) => t.id === themeId) ?? themes[0]
  const paired = pairFor(direction, theme.id) !== null
  return { direction, themeId: theme.id, mode: paired && (mode === "light" || mode === "dark") ? mode : theme.mode }
}

/** The light and dark themes a site ships. A paired theme ships both; an unpaired one only its own mode. */
export function resolveSiteTheme(design: SiteDesign): {
  light: SiteTheme | null
  dark: SiteTheme | null
  defaultMode: "light" | "dark"
  paired: boolean
} {
  const { direction, themeId, mode } = normalizeSiteDesign(design)
  const themes = DESIGN_DIRECTIONS[direction].themes
  const byId = (id: string) => themes.find((t) => t.id === id) ?? null
  const pair = pairFor(direction, themeId)
  if (pair) return { light: byId(pair[0]), dark: byId(pair[1]), defaultMode: mode, paired: true }
  const theme = byId(themeId)!
  return {
    light: theme.mode === "light" ? theme : null,
    dark: theme.mode === "dark" ? theme : null,
    defaultMode: theme.mode,
    paired: false,
  }
}
