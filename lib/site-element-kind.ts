// What kind of element a preview stamp's tag is, which names it to the owner. Kept apart from
// lib/site-class-tokens.ts, which pulls in the whole section library, so the workspace can label elements without it.

export type SiteElementKind = "heading" | "text" | "link" | "button" | "image" | "input" | "icon" | "section" | "container"

export const SITE_ELEMENT_KINDS: readonly SiteElementKind[] = ["heading", "text", "link", "button", "image", "input", "icon", "section", "container"]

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

/** A call site of one of the site's components, such as `<HeroSplit … />`, rather than an element. */
export function isSiteComponentTag(tag: string): boolean {
  return /^[A-Z]/.test(tag) && siteElementKind(tag) === "container"
}
