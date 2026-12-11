// What the website editor can set by hand: Tailwind classes sorted into groups of one CSS property each (so setting a
// group swaps its class rather than adding a second one that fights it), the props of a section that hold copy, and
// the image sources it accepts. Pure and client-safe.

import { SITE_COLOR_ALIASES, SITE_COLOR_TOKENS } from "@/lib/generated-site/directions"
import { SECTION_LIBRARY, UI_KIT } from "@/lib/generated-site/sections"

export type SiteClassGroup =
  | "px"
  | "py"
  | "pt"
  | "pb"
  | "ps"
  | "pe"
  | "mt"
  | "mb"
  | "gap"
  | "font-size"
  | "text-color"
  | "bg-color"
  | "border-color"
  | "text-align"
  | "items"
  | "justify"

export type SiteElementKind = "heading" | "text" | "link" | "button" | "image" | "input" | "icon" | "section" | "container"

const SPACING = ["0", "0.5", "1", "1.5", "2", "3", "4", "5", "6", "8", "10", "12", "16", "20", "24"] as const
const OFFERED_FONT_SIZES = ["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl"] as const
/** Every size the site's globals.css defines, offered or not: lib/generated-site/generate/tokens.ts's steps and its two fluid sizes. */
const FONT_SIZES = [...OFFERED_FONT_SIZES, "8xl", "9xl", "display", "title"]

/** Tailwind's palette, which a site shouldn't use but may: an edit removes it like any other colour. */
const PALETTE = [
  "slate", "gray", "zinc", "neutral", "stone", "taupe", "mauve", "mist", "olive",
  "red", "orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose",
]
const COLOR_NAMES = [...SITE_COLOR_TOKENS, ...Object.keys(SITE_COLOR_ALIASES), "white", "black", "transparent", "current", "inherit"]

// `/80`, `/[0.8]`, `/(--x)`: an opacity on a colour, a line height on a size.
const MODIFIER = String.raw`(?:/(?:[\w.]+|\[[^\]\s]+\]|\([^)\s]+\)))?`
const NAMED_COLOR = `(?:${COLOR_NAMES.join("|")}|(?:${PALETTE.join("|")})-(?:50|[1-9]00|950))`
const ARBITRARY_COLOR = String.raw`(?:\[(?:color:[^\]\s]+|#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color|color-mix|light-dark|var)\([^\s]*\))\]|\((?:color:)?--[\w-]+\))`
const COLOR = `(?:${NAMED_COLOR}|${ARBITRARY_COLOR})${MODIFIER}`
const LENGTH = String.raw`(?:[\d.]+(?:px|r?em|%|vw|vh|svh|lvh|dvh|vmin|vmax|ch|ex|lh|rlh|pt|cqw|cqh)?|(?:clamp|calc|min|max)\([^\s]*\))`
const ARBITRARY_SIZE = String.raw`(?:\[(?:length:[^\]\s]+|${LENGTH})\]|\(length:--[\w-]+\))`
const FONT_SIZE = `(?:${FONT_SIZES.join("|")}|${ARBITRARY_SIZE})${MODIFIER}`
const ANY_VALUE = String.raw`[^\s:]+`

/** A family matches a whole class, `!` for important included, so a variant (`md:…`) never matches. */
const family = (body: string) => new RegExp(`^!?(?:${body})!?$`)

const spacing = (prefix: string, negative = false) => ({
  family: family(`${negative ? "-?" : ""}${prefix}-${ANY_VALUE}`),
  values: SPACING.map((value) => `${prefix}-${value}`),
})

export const SITE_CLASS_GROUPS: Record<SiteClassGroup, { family: RegExp; values: readonly string[] }> = {
  px: spacing("px"),
  py: spacing("py"),
  pt: spacing("pt"),
  pb: spacing("pb"),
  ps: spacing("ps"),
  pe: spacing("pe"),
  mt: spacing("mt", true),
  mb: spacing("mb", true),
  // gap-x and gap-y set one axis each, so they're not this group.
  gap: { family: family(`gap-(?![xy]-)${ANY_VALUE}`), values: SPACING.map((value) => `gap-${value}`) },
  "font-size": { family: family(`text-${FONT_SIZE}`), values: OFFERED_FONT_SIZES.map((size) => `text-${size}`) },
  "text-color": { family: family(`text-${COLOR}`), values: SITE_COLOR_TOKENS.map((token) => `text-${token}`) },
  "bg-color": { family: family(`bg-${COLOR}`), values: SITE_COLOR_TOKENS.map((token) => `bg-${token}`) },
  "border-color": { family: family(`border-${COLOR}`), values: SITE_COLOR_TOKENS.map((token) => `border-${token}`) },
  "text-align": { family: family("text-(?:left|center|right|justify|start|end)"), values: ["text-start", "text-center", "text-end"] },
  items: {
    family: family("items-(?:start|end|center|baseline|stretch|baseline-last|center-safe|end-safe)"),
    values: ["items-start", "items-center", "items-end", "items-stretch"],
  },
  // justify-items and justify-self are other properties.
  justify: {
    family: family("justify-(?:normal|start|end|center|between|around|evenly|stretch|baseline|center-safe|end-safe)"),
    values: ["justify-start", "justify-center", "justify-end", "justify-between"],
  },
}

const GROUPS = Object.keys(SITE_CLASS_GROUPS) as SiteClassGroup[]

/** `md:hover:px-4` → `["md", "hover"]` and `px-4`; colons inside brackets and parentheses belong to the value. */
export function splitVariants(token: string): { variants: string[]; base: string } {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < token.length; i++) {
    const char = token[i]
    if (char === "[" || char === "(") depth++
    else if ((char === "]" || char === ")") && depth > 0) depth--
    else if (char === ":" && depth === 0) {
      parts.push(token.slice(start, i))
      start = i + 1
    }
  }
  return { variants: parts, base: token.slice(start) }
}

/** The group an unprefixed class belongs to, or null for any other class and any `x:` variant. */
export function classGroupOf(token: string): SiteClassGroup | null {
  if (splitVariants(token).variants.length > 0) return null
  return GROUPS.find((group) => SITE_CLASS_GROUPS[group].family.test(token)) ?? null
}

const BREAKPOINT = /^(?:sm|md|lg|xl|2xl|max-.+|min-.+|@.+)$/

/** The group of a class that only applies from (or up to) a screen size, such as `md:px-8`. */
export function responsiveGroupOf(token: string): SiteClassGroup | null {
  const { variants, base } = splitVariants(token)
  if (!variants.some((variant) => BREAKPOINT.test(variant))) return null
  return classGroupOf(base)
}

const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"])
const TEXTS = new Set(["p", "span", "li", "blockquote", "label"])
const SECTIONS = new Set(["section", "header", "footer", "nav", "main", "article", "aside"])

export function siteElementKind(tag: string): SiteElementKind {
  if (HEADINGS.has(tag)) return "heading"
  if (TEXTS.has(tag)) return "text"
  if (tag === "a" || tag === "Link") return "link"
  if (tag === "button" || tag === "Button") return "button"
  if (tag === "img" || tag === "Image") return "image"
  if (tag === "input" || tag === "textarea") return "input"
  if (tag.endsWith("Icon")) return "icon"
  if (SECTIONS.has(tag)) return "section"
  return "container"
}

const FIELDS: Record<SiteElementKind, readonly ("text" | "image" | SiteClassGroup)[]> = {
  heading: ["text", "font-size", "text-color", "text-align", "mt", "mb"],
  text: ["text", "font-size", "text-color", "text-align", "mt", "mb"],
  link: ["text", "font-size", "text-color", "mt", "mb"],
  button: ["text", "font-size", "text-color", "bg-color", "border-color", "px", "py", "mt", "mb"],
  image: ["image", "mt", "mb"],
  input: ["font-size", "text-color", "bg-color", "border-color", "px", "py", "mt", "mb"],
  icon: ["text-color", "mt", "mb"],
  section: ["bg-color", "text-color", "text-align", "pt", "pb", "py", "px", "gap"],
  container: ["bg-color", "text-color", "border-color", "text-align", "px", "py", "pt", "pb", "ps", "pe", "mt", "mb", "gap", "items", "justify"],
}

/** What the editor offers for an element of this kind. */
export function fieldsForKind(kind: SiteElementKind): ("text" | "image" | SiteClassGroup)[] {
  return [...FIELDS[kind]]
}

// ---------- Copy props ----------

/** The props of a component that hold copy: `text` its string props, `image` whether it takes an `image={{ src, alt }}`. */
export type SiteCopyProps = { text: readonly string[]; image: boolean }

/** Strings that identify, link or configure rather than say something, though typed string. */
const NOT_COPY_STRINGS = new Set(["id", "href", "className", "name", "value", "today", "timeZone"])

/** A library entry's top-level props, from its hand-written `props` summary: `{ a?: string; b: { … } }` or `a: string (note); …`. */
function topLevelProps(summary: string): { name: string; type: string }[] {
  let body = summary.trim()
  if (body.startsWith("{") && body.endsWith("}")) body = body.slice(1, -1)
  const parts: string[] = []
  let depth = 0
  let quoted = false
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const char = body[i]
    if (char === '"') quoted = !quoted
    else if (quoted) continue
    else if ("{[(".includes(char)) depth++
    else if ("}])".includes(char)) depth--
    else if (char === ";" && depth === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
  }
  parts.push(body.slice(start))
  return parts.flatMap((part) => {
    const match = part.trim().match(/^([A-Za-z][\w-]*)\??:\s*([\s\S]*)$/)
    // A note in parentheses after the type, e.g. `closeLabel: string (the close button's name)`.
    return match ? [{ name: match[1], type: match[2].replace(/\s+\([\s\S]*\)$/, "").trim() }] : []
  })
}

/** Every kit part and section, by name: worked out from lib/generated-site/sections.ts, so it can't fall out of step. */
export const SITE_COPY_PROPS: Readonly<Record<string, SiteCopyProps>> = Object.fromEntries(
  [...SECTION_LIBRARY, ...UI_KIT].map((entry) => {
    const props = topLevelProps(entry.props)
    return [
      entry.name,
      {
        text: props.filter(({ name, type }) => type === "string" && !NOT_COPY_STRINGS.has(name)).map(({ name }) => name),
        image: props.some(({ name, type }) => name === "image" && type === "SectionImage"),
      },
    ]
  }),
)

/** The props taken as copy on a component outside the library, which the agent wrote. */
export const COPY_PROP_NAMES: readonly string[] = [
  "title",
  "eyebrow",
  "lede",
  "text",
  "caption",
  "note",
  "label",
  "tagline",
  "description",
  "placeholder",
  "highlightLabel",
  "siteName",
  "aria-label",
]

const FALLBACK_COPY_PROPS: SiteCopyProps = { text: COPY_PROP_NAMES, image: true }

export function copyPropsOf(component: string): SiteCopyProps {
  return Object.hasOwn(SITE_COPY_PROPS, component) ? SITE_COPY_PROPS[component] : FALLBACK_COPY_PROPS
}

// ---------- Image sources ----------

/** An image source the owner may set: an https URL with a host, nothing else (no javascript:, data: or //host). */
export function isSiteImageSrc(src: unknown): src is string {
  if (typeof src !== "string" || !/^https:\/\/[^\s/?#]/i.test(src) || /[\s\u0000-\u001f\u007f]/.test(src)) return false
  try {
    const url = new URL(src)
    return url.protocol === "https:" && url.hostname !== ""
  } catch {
    return false
  }
}
