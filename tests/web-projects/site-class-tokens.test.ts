import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { SITE_COLOR_ALIASES, SITE_COLOR_TOKENS } from "@/lib/generated-site/directions"
import { siteGlobalsCss } from "@/lib/generated-site/generate/tokens"
import { SECTION_LIBRARY, UI_KIT } from "@/lib/generated-site/sections"
import {
  COPY_PROP_NAMES,
  classGroupOf,
  copyListFieldsOf,
  copyPropsOf,
  fieldsForKind,
  isSiteImageSrc,
  listCopyFields,
  SITE_CLASS_GROUPS,
  SITE_COPY_LIST_FIELDS,
  SITE_COPY_PROPS,
  type SiteClassGroup,
  siteElementKind,
} from "@/lib/site-class-tokens"

const GROUPS = Object.keys(SITE_CLASS_GROUPS) as SiteClassGroup[]
const matching = (token: string) => GROUPS.filter((group) => SITE_CLASS_GROUPS[group].family.test(token))

/** The font sizes a globals.css defines: `--text-<name>`, less the line heights. */
const fontSizesIn = (css: string) => [...css.matchAll(/--text-([\w-]+?):/g)].map((match) => match[1]).filter((name) => !name.endsWith("--line-height"))

describe("site class groups", () => {
  it("has the groups the editor offers, in order", () => {
    expect(GROUPS).toEqual(["px", "py", "pt", "pb", "ps", "pe", "mt", "mb", "gap", "font-size", "text-color", "bg-color", "border-color", "text-align", "items", "justify"])
  })

  it("sorts tokens into their group", () => {
    expect(classGroupOf("text-lg")).toBe("font-size")
    expect(classGroupOf("text-primary")).toBe("text-color")
    expect(classGroupOf("text-center")).toBe("text-align")
    expect(classGroupOf("md:px-4")).toBeNull()
    expect(classGroupOf("hover:text-primary")).toBeNull()
    expect(classGroupOf("[&>p]:px-4")).toBeNull()
    expect(classGroupOf("px-[13px]")).toBe("px")
    expect(classGroupOf("text-lg/7")).toBe("font-size")
    expect(classGroupOf("text-primary/80")).toBe("text-color")
    expect(classGroupOf("-mt-4")).toBe("mt")
    expect(classGroupOf("gap-x-4")).toBeNull()
    expect(classGroupOf("justify-items-center")).toBeNull()
    expect(classGroupOf("justify-between")).toBe("justify")
    expect(classGroupOf("items-stretch")).toBe("items")
    expect(classGroupOf("text-balance")).toBeNull()
    expect(classGroupOf("bg-[url(/a.png)]")).toBeNull()
    expect(classGroupOf("border-2")).toBeNull()
    expect(classGroupOf("border-x-primary")).toBeNull()
    expect(classGroupOf("p-4")).toBeNull()
  })

  it("never puts a text- token in two groups", () => {
    const cases: [string, SiteClassGroup][] = [
      ["text-lg", "font-size"],
      ["text-primary", "text-color"],
      ["text-center", "text-align"],
      ["text-display", "font-size"],
      ["text-title", "font-size"],
      ["text-8xl", "font-size"],
      ["text-9xl", "font-size"],
      ["text-muted-foreground", "text-color"],
      ["text-muted", "text-color"],
      ["text-primary/80", "text-color"],
      ["text-primary-foreground", "text-color"],
      ["text-lg/[1.4]", "font-size"],
      ["text-[14px]", "font-size"],
      ["text-[length:var(--x)]", "font-size"],
      ["text-(length:--x)", "font-size"],
      ["text-[#fff]", "text-color"],
      ["text-[color:var(--x)]", "text-color"],
      ["text-(--brand)", "text-color"],
      ["text-white", "text-color"],
      ["text-blue-500", "text-color"],
      ["text-start", "text-align"],
      ["text-justify", "text-align"],
      ["bg-[#123456]", "bg-color"],
      ["bg-blue-500/50", "bg-color"],
      ["bg-card", "bg-color"],
      ["border-border", "border-color"],
      ["border-destructive", "border-color"],
    ]
    for (const [token, group] of cases) expect([token, matching(token)]).toEqual([token, [group]])
  })

  it("counts every font size the template and the generated tokens define", () => {
    const template = readFileSync(join(process.cwd(), "site-template/app/globals.css"), "utf8")
    const generated = siteGlobalsCss({ direction: "editorial" } as never, "en")
    const sizes = new Set([...fontSizesIn(template), ...fontSizesIn(generated)])
    expect(sizes).toEqual(expect.objectContaining({ size: 15 }))
    for (const size of sizes) expect(matching(`text-${size}`)).toEqual(["font-size"])
  })

  it("counts every site colour and alias in the colour groups, and offers only the tokens", () => {
    for (const prefix of ["text", "bg", "border"] as const) {
      const group = `${prefix}-color` as SiteClassGroup
      for (const name of [...SITE_COLOR_TOKENS, ...Object.keys(SITE_COLOR_ALIASES)]) expect(matching(`${prefix}-${name}`)).toEqual([group])
      expect(SITE_CLASS_GROUPS[group].values).toEqual(SITE_COLOR_TOKENS.map((token) => `${prefix}-${token}`))
    }
    expect(SITE_CLASS_GROUPS["text-color"].values).not.toContain("text-white")
  })

  it("offers the brief's values", () => {
    expect(SITE_CLASS_GROUPS.px.values).toEqual(["0", "0.5", "1", "1.5", "2", "3", "4", "5", "6", "8", "10", "12", "16", "20", "24"].map((v) => `px-${v}`))
    expect(SITE_CLASS_GROUPS["font-size"].values).toEqual(["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl"].map((v) => `text-${v}`))
    expect(SITE_CLASS_GROUPS["text-align"].values).toEqual(["text-start", "text-center", "text-end"])
    expect(SITE_CLASS_GROUPS.items.values).toEqual(["items-start", "items-center", "items-end", "items-stretch"])
    expect(SITE_CLASS_GROUPS.justify.values).toEqual(["justify-start", "justify-center", "justify-end", "justify-between"])
    for (const group of GROUPS) for (const value of SITE_CLASS_GROUPS[group].values) expect(classGroupOf(value)).toBe(group)
  })
})

describe("copy props", () => {
  // Written out by hand from lib/generated-site/sections.ts, so a change to the library shows here.
  const EXPECTED: Record<string, string[]> = {
    SiteHeader: ["siteName"],
    SiteFooter: ["siteName", "tagline"],
    HeroSplit: ["eyebrow", "title", "lede"],
    HeroEditorial: ["eyebrow", "title", "lede", "caption"],
    HeroStatement: ["eyebrow", "title", "lede"],
    HeroMedia: ["title", "lede"],
    CtaBand: ["title", "text"],
    FeatureGrid: ["eyebrow", "title", "lede"],
    ServiceList: ["eyebrow", "title", "lede"],
    Testimonials: ["title"],
    Pricing: ["eyebrow", "title", "lede", "note", "highlightLabel"],
    Faq: ["title"],
    Team: ["eyebrow", "title", "lede"],
    Gallery: ["title"],
    BookingWidget: ["title"],
    ContactSection: ["title", "lede"],
    DialogContent: ["closeLabel"],
    SheetContent: ["closeLabel"],
    ImagePlaceholder: ["label"],
    ThemeToggle: ["label"],
  }

  it("takes a library component's top-level props typed exactly string, less ids, links and settings", () => {
    for (const entry of [...SECTION_LIBRARY, ...UI_KIT]) {
      expect([entry.name, SITE_COPY_PROPS[entry.name]?.text]).toEqual([entry.name, EXPECTED[entry.name] ?? []])
    }
    expect(Object.keys(SITE_COPY_PROPS).sort()).toEqual([...SECTION_LIBRARY, ...UI_KIT].map((entry) => entry.name).sort())
  })

  it("never takes a prop the library types as anything but string", () => {
    for (const entry of [...SECTION_LIBRARY, ...UI_KIT]) {
      for (const name of SITE_COPY_PROPS[entry.name].text) {
        // `name: string` or `name?: string`, then the end of the prop or a comment in parentheses.
        expect([entry.name, name, new RegExp(`(?:^|[{;]\\s*)${name}\\??: string(?:$|;| \\(| })`).test(entry.props)]).toEqual([entry.name, name, true])
      }
    }
    for (const name of ["Field", "Checkbox", "AccordionItem", "Skeleton", "SkipLink", "Accordion", "Input", "Label", "ThemeProvider", "Button", "SectionHeading"]) {
      expect([name, SITE_COPY_PROPS[name].text]).toEqual([name, []])
    }
  })

  it("takes an image object only where the library types one", () => {
    expect(Object.keys(SITE_COPY_PROPS).filter((name) => SITE_COPY_PROPS[name].image).sort()).toEqual(["HeroEditorial", "HeroMedia", "HeroSplit"])
  })

  it("falls back to a few copy names for other components", () => {
    expect(copyPropsOf("PromoCard")).toEqual({ text: COPY_PROP_NAMES, image: true })
    expect(COPY_PROP_NAMES).toEqual(["title", "eyebrow", "lede", "text", "caption", "note", "label", "tagline", "description", "placeholder", "highlightLabel", "siteName", "aria-label"])
    expect(copyPropsOf("HeroSplit")).toBe(SITE_COPY_PROPS.HeroSplit)
  })
})

describe("copy in list props", () => {
  // Written out by hand from lib/generated-site/sections.ts, so a change to the library shows here.
  const EXPECTED: Record<string, Record<string, string[]>> = {
    HeroStatement: { details: ["label", "value"] },
    FeatureGrid: { items: ["title", "text"] },
    ServiceList: { services: ["name", "description", "price", "duration"] },
    Testimonials: { items: ["quote", "name", "detail"] },
    Pricing: { tiers: ["name", "price", "period", "description"] },
    Faq: { items: ["question", "answer"] },
    Team: { members: ["name", "role", "bio"] },
    BookingWidget: { services: ["name", "duration", "price"] },
  }

  it("takes the fields typed exactly string of a library component's lists of objects, less ids and links", () => {
    expect(SITE_COPY_LIST_FIELDS).toEqual(EXPECTED)
  })

  it("never takes a field the library types as anything but string", () => {
    for (const entry of [...SECTION_LIBRARY, ...UI_KIT]) {
      for (const [prop, fields] of Object.entries(SITE_COPY_LIST_FIELDS[entry.name] ?? {})) {
        // The list prop is an array of an object type, written in the entry's summary.
        const list = entry.props.match(new RegExp(`(?:^|[{;]\\s*)${prop}\\??: \\{([^{}]*)\\}\\[\\]`))
        expect([entry.name, prop, Boolean(list)]).toEqual([entry.name, prop, true])
        for (const field of fields) {
          expect([entry.name, prop, field, new RegExp(`(?:^|;)\\s*${field}\\??: string\\s*(?:;|$)`).test(list![1])]).toEqual([entry.name, prop, field, true])
        }
      }
    }
    const offered = Object.values(SITE_COPY_LIST_FIELDS).flatMap((lists) => Object.values(lists).flat())
    for (const never of ["id", "href", "icon", "image", "highlighted", "features", "cta"]) expect([never, offered.includes(never)]).toEqual([never, false])
  })

  it("reads a list typed any way TypeScript writes an array, and only of one object type", () => {
    expect(listCopyFields("{ a: { q: string; n?: string; k: \"x\" | \"y\"; m: string | null }[]; b: readonly { q: string }[] }")).toEqual({ a: ["q", "n"], b: ["q"] })
    expect(listCopyFields("a: Array<{ q: string; nested: { t: string } }>; b: ReadonlyArray<{ q: string }>")).toEqual({ a: ["q"], b: ["q"] })
    expect(listCopyFields("{ a: { q: string } | { r: string }[]; b: { id: string; href: string; className: string }[]; c: string[]; d: NavLink[]; e: { q: number }[] }")).toEqual({})
  })

  it("has no lists for a component outside the library", () => {
    expect(copyListFieldsOf("PromoCard")).toEqual({})
    expect(copyListFieldsOf("Faq")).toBe(SITE_COPY_LIST_FIELDS.Faq)
  })
})

describe("isSiteImageSrc", () => {
  it("takes https URLs only", () => {
    expect(isSiteImageSrc("https://ik.imagekit.io/x/y.jpg")).toBe(true)
    expect(isSiteImageSrc("HTTPS://ik.imagekit.io/x/y.jpg?w=1&h=2")).toBe(true)
    for (const bad of ["javascript:alert(1)", "data:image/png;base64,xx", "//evil.example/x.jpg", "http://a/x.jpg", "/a.jpg", "https:evil", "https://", " https://a/x.jpg", "https://a/x y.jpg", "https://a/\u0000.jpg", 3, null, undefined]) {
      expect([bad, isSiteImageSrc(bad)]).toEqual([bad, false])
    }
  })
})

describe("site element kinds", () => {
  it("names each tag's kind", () => {
    expect(["h1", "h6"].map(siteElementKind)).toEqual(["heading", "heading"])
    expect(["p", "span", "li", "blockquote", "label"].map(siteElementKind)).toEqual(Array(5).fill("text"))
    expect(["a", "Link"].map(siteElementKind)).toEqual(["link", "link"])
    expect(["button", "Button"].map(siteElementKind)).toEqual(["button", "button"])
    expect(["img", "Image"].map(siteElementKind)).toEqual(["image", "image"])
    expect(["input", "textarea"].map(siteElementKind)).toEqual(["input", "input"])
    expect(siteElementKind("ArrowRightIcon")).toBe("icon")
    expect(["section", "header", "footer", "nav", "main", "article", "aside"].map(siteElementKind)).toEqual(Array(7).fill("section"))
    expect(["div", "HeroSplit", "ul"].map(siteElementKind)).toEqual(["container", "container", "container"])
  })

  it("offers each kind its fields", () => {
    expect(fieldsForKind(siteElementKind("Image"))).toEqual(expect.arrayContaining(["image"]))
    expect(fieldsForKind(siteElementKind("h2"))).toEqual(expect.arrayContaining(["text", "font-size", "text-color", "text-align"]))
    expect(fieldsForKind(siteElementKind("section"))).not.toContain("text")
    expect(fieldsForKind(siteElementKind("div"))).not.toContain("text")
  })
})
