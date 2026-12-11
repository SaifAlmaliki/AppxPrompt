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

/** Each kind's English name, which the agent is given; the owner sees it in their own language. */
export const SITE_ELEMENT_KIND_NAMES: Readonly<Record<SiteElementKind, string>> = {
  heading: "Heading",
  text: "Text",
  link: "Link",
  button: "Button",
  image: "Image",
  input: "Field",
  icon: "Icon",
  section: "Section",
  container: "Container",
}

/** The kind an English name sent to the agent stands for, or null for anything else, such as a component's name. */
export function siteElementKindNamed(name: string): SiteElementKind | null {
  return SITE_ELEMENT_KINDS.find((kind) => SITE_ELEMENT_KIND_NAMES[kind] === name) ?? null
}

/** A call site of one of the site's components, such as `<HeroSplit … />`, rather than an element. */
export function isSiteComponentTag(tag: string): boolean {
  return /^[A-Z]/.test(tag) && siteElementKind(tag) === "container"
}
