// Source checks over the site template's section library (site-template/components/sections), shared by Tasks 9–11:
// the entries loop over SECTION_LIBRARY, and the folder checks cover every file in it, helpers included. Rendering is
// tested inside the template by site-template/appx/tests/sections-*.test.tsx.

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { DIRECTION_SHELL } from "@/lib/generated-site/directions"
import { isAllowedSiteImport } from "@/lib/generated-site/packages"
import { SECTION_LIBRARY } from "@/lib/generated-site/sections"
import { bannedLookProblems, literalColorProblems, physicalClassProblems } from "@/lib/generated-site/token-check"

import { exportedNames, importSpecifiers, jsxClassLists, jsxElements, jsxTextLiterals, typeSourceText } from "./source"

const DIR = "site-template/components/sections"
const files = readdirSync(DIR)
  .filter((name) => /\.tsx?$/.test(name))
  .sort()
const read = (name: string) => readFileSync(join(DIR, name), "utf8")
const isClient = (code: string) => code.startsWith('"use client"')

/** Files in the folder that aren't sections themselves: shared types, the header's and the forms' client parts. */
const HELPERS = ["types.ts", "nav-links.tsx", "mobile-nav.tsx", "form-parts.tsx"]
const CLIENT_HELPERS = ["nav-links.tsx", "mobile-nav.tsx", "form-parts.tsx"]

const BREAKPOINTS = ["", "sm:", "md:", "lg:", "xl:", "2xl:"]

/**
 * Where a grid item loses its column. Tailwind 4's `col-span-N` is `grid-column: span N / span N`, which resets the
 * start too, so a `lg:col-span-7` after `md:col-start-1` drops the item back into auto-placement from lg up (it once
 * pushed HeroMedia's panel into a new column beside its photo). A span at a breakpoint needs its start restated there.
 */
function lostColumnStarts(classes: string[]): string[] {
  const at = (token: string, utility: string) => BREAKPOINTS.findIndex((bp) => token.startsWith(`${bp}${utility}-`))
  const starts = classes.map((c) => at(c, "col-start")).filter((i) => i >= 0)
  return classes.filter((c) => {
    const span = at(c, "col-span")
    if (span <= 0 || /col-span-full$/.test(c)) return false
    return starts.some((s) => s < span) && !starts.includes(span)
  })
}

const importAllowed = (spec: string) =>
  spec.startsWith("./") || spec === "@/lib/utils" || spec.startsWith("@/components/") || isAllowedSiteImport(spec)

describe("SECTION_LIBRARY", () => {
  it.each(SECTION_LIBRARY.map((entry) => [entry.name, entry] as const))("%s matches its file", (_, entry) => {
    const path = `site-template/${entry.file}`
    expect(existsSync(path), path).toBe(true)
    const code = readFileSync(path, "utf8")
    expect(exportedNames(path, { types: true })).toEqual(expect.arrayContaining([entry.name, `${entry.name}Props`]))
    // No drift between the index and the code.
    expect(entry.props).toBe(typeSourceText(path, `${entry.name}Props`))
    expect(literalColorProblems(code)).toEqual([])
    expect(physicalClassProblems(code)).toEqual([])
    expect(bannedLookProblems(code)).toEqual([])
    if (!entry.name.startsWith("Hero")) expect(code).not.toMatch(/<h1\b|level=\{?1\}?/)
    for (const el of jsxElements(path, ["img", "Image"])) expect(el.attributes, `line ${el.line}`).toContain("alt")
    for (const spec of importSpecifiers(code)) expect(importAllowed(spec), spec).toBe(true)
    expect(entry.client ?? false).toBe(isClient(code))
    expect(entry.purpose.length, entry.name).toBeGreaterThan(30)
  })

  it("has four heroes, a header and a footer, and a call-to-action band", () => {
    expect(SECTION_LIBRARY.filter((e) => e.name.startsWith("Hero"))).toHaveLength(4)
    expect(SECTION_LIBRARY.map((e) => e.name)).toEqual(
      expect.arrayContaining(["SiteHeader", "SiteFooter", "HeroSplit", "HeroEditorial", "HeroStatement", "HeroMedia", "CtaBand"]),
    )
    expect(new Set(SECTION_LIBRARY.map((e) => e.name)).size).toBe(SECTION_LIBRARY.length)
  })

  const CONTENT = ["FeatureGrid", "ServiceList", "Testimonials", "Pricing", "Faq", "Team", "Gallery"]

  it.each(CONTENT)("has the %s content section, with an anchor and a heading level", (name) => {
    const entry = SECTION_LIBRARY.find((e) => e.name === name)
    expect(entry, name).toBeDefined()
    expect(entry!.props).toMatch(/^\{ id\?: string; /)
    expect(entry!.props).toMatch(/; headingLevel\?: HeadingLevel \}$/)
    expect(readFileSync(`site-template/${entry!.file}`, "utf8")).toMatch(/headingLevel = 2/)
  })

  it("gives the content sections more than one layout where pages would otherwise repeat", () => {
    const props = (name: string) => SECTION_LIBRARY.find((e) => e.name === name)!.props
    expect(props("FeatureGrid")).toContain('variant?: "cards" | "list" | "numbered"')
    expect(props("Testimonials")).toContain('variant?: "feature" | "grid"')
    expect(props("Gallery")).toContain('variant?: "grid" | "masonry"')
  })

  it("builds the FAQ on the kit's Accordion and marks the highlighted plan with the kit's Badge", () => {
    expect(read("faq.tsx")).toMatch(/from "@\/components\/ui\/accordion"/)
    expect(read("faq.tsx")).toMatch(/<AccordionTrigger level=\{/)
    expect(read("pricing.tsx")).toMatch(/from "@\/components\/ui\/badge"/)
    expect(SECTION_LIBRARY.find((e) => e.name === "Pricing")!.purpose).toContain(
      "highlightLabel is required whenever a tier is highlighted",
    )
    // The badge's words come only from highlightLabel, never from a stand-in such as the tier's name.
    expect(read("pricing.tsx")).toMatch(/tier\.highlighted && highlightLabel \?/)
    expect(read("pricing.tsx")).not.toMatch(/highlightLabel \?\?/)
  })

  it("keeps ServiceList's name and price on one row at md and splits it 4 / 5 / 3 from lg", () => {
    // In the markup's order: the name, the description (laid out last until lg), then the price.
    expect(read("service-list.tsx")).toMatch(/md:col-span-8[\s\S]*md:order-last md:col-span-12[\s\S]*md:col-span-4/)
    expect(read("service-list.tsx")).toMatch(/lg:col-span-4[\s\S]*lg:order-none lg:col-span-5[\s\S]*lg:col-span-3/)
    expect(read("service-list.tsx")).not.toMatch(/md:col-span-[35]\b/)
  })

  it("lets masonry photos keep their own shape", () => {
    const masonry = /variant === "masonry"[\s\S]*?<\/section>/.exec(read("gallery.tsx"))?.[0] ?? ""
    expect(masonry).toMatch(/columns-\d/)
    expect(masonry).not.toMatch(/aspect-|object-cover/)
  })

  it("puts the header and footer where the generated layout imports them", () => {
    expect(SECTION_LIBRARY.find((e) => e.name === "SiteHeader")?.file).toBe("components/sections/site-header.tsx")
    expect(SECTION_LIBRARY.find((e) => e.name === "SiteFooter")?.file).toBe("components/sections/site-footer.tsx")
  })

  it("offers every header and footer layout a direction defaults to", () => {
    const header = SECTION_LIBRARY.find((e) => e.name === "SiteHeader")!.props
    const footer = SECTION_LIBRARY.find((e) => e.name === "SiteFooter")!.props
    expect(header).toContain('variant?: "bar" | "centered" | "split"')
    expect(footer).toContain('variant?: "columns" | "minimal"')
    for (const shell of Object.values(DIRECTION_SHELL)) {
      expect(header).toContain(`"${shell.header}"`)
      expect(footer).toContain(`"${shell.footer}"`)
    }
  })
})

describe("the section library's folder", () => {
  it("holds only library sections and their helpers", () => {
    const sections = SECTION_LIBRARY.map((e) => e.file.slice("components/sections/".length))
    expect(files.filter((name) => !HELPERS.includes(name)).sort()).toEqual([...new Set(sections)].sort())
    for (const helper of HELPERS) expect(files, helper).toContain(helper)
  })

  it.each(files)("%s uses only tokens, logical sides and allowed imports", (name) => {
    const code = read(name)
    expect(literalColorProblems(code)).toEqual([])
    expect(physicalClassProblems(code)).toEqual([])
    expect(bannedLookProblems(code)).toEqual([])
    for (const spec of importSpecifiers(code)) expect(importAllowed(spec), spec).toBe(true)
  })

  it("finds a grid span that drops the column start set below it", () => {
    expect(lostColumnStarts("md:col-span-8 md:col-start-1 lg:col-span-7".split(" "))).toEqual(["lg:col-span-7"])
    expect(lostColumnStarts("md:col-span-7 md:col-start-4 lg:col-span-6 lg:col-start-4".split(" "))).toEqual([])
    expect(lostColumnStarts("col-start-2 md:col-span-full".split(" "))).toEqual([])
    expect(lostColumnStarts("md:col-span-4 lg:col-span-3".split(" "))).toEqual([])
    expect(lostColumnStarts("col-start-1 sm:col-span-2".split(" "))).toEqual(["sm:col-span-2"])
  })

  it.each(files)("%s restates a grid item's column start wherever it changes the span", (name) => {
    const lost = jsxClassLists(read(name)).flatMap(({ line, classes }) =>
      lostColumnStarts(classes).map((token) => `${line}: ${token}`),
    )
    expect(lost).toEqual([])
  })

  it.each(files)("%s sets resting text at full strength, where its contrast was checked", (name) => {
    // Contrast is checked for each colour as it is; text-primary-foreground/85 on a CTA band fell to 4.1:1.
    const faded = [...read(name).matchAll(/(?<=^|[\s"'`])(\S*?)text-[a-z-]+\/\d+\b/g)]
      .filter((match) => !/(?:hover|active|focus|focus-visible|disabled|placeholder):/.test(match[1]))
      .map((match) => match[0])
    expect(faded).toEqual([])
  })

  it.each(files)("%s sizes big type only from md: up and uses weights every Arabic face has", (name) => {
    const code = read(name)
    expect(code).not.toMatch(/(?<![\w:-])text-(?:[4-9]xl)\b/)
    expect(code).not.toMatch(/(?<![\w-])(?!md:|lg:)[a-z0-9-]+:text-(?:[4-9]xl)\b/)
    expect(code).not.toMatch(/\bfont-(?:thin|extralight|light|semibold|extrabold|black)\b/)
  })

  it.each(files)("%s times motion with tokens and keeps targets and line heights roomy", (name) => {
    const code = read(name)
    expect(code).not.toMatch(/(?<![\w-])duration-\d+\b|(?<![\w-])ease-(?:linear|in|out|in-out)\b/)
    expect(code).not.toMatch(/(?<!motion-safe:)active:-?(?:translate|scale)/)
    expect(code).not.toMatch(/\bh-(8|9|10)\b/)
    expect(code).not.toMatch(/\bleading-none\b/)
  })

  it.each(files)("%s takes all its copy through props", (name) => {
    expect(jsxTextLiterals(read(name))).toEqual([])
    expect(read(name)).not.toMatch(/className="[^"]*\bsr-only\b[^"]*"[^>]*>\s*\p{L}/u)
  })

  it.each(files)("%s leaves the page's h1 to the heroes and sets headings that can wrap", (name) => {
    const code = read(name)
    if (!name.startsWith("hero-")) expect(code).not.toMatch(/<h1\b|level=\{?1\}?/)
    for (const heading of code.matchAll(/<h1\b[^>]*>/g)) {
      expect(heading[0]).toContain("text-display")
      expect(heading[0]).toContain("min-w-0")
    }
  })

  it.each(files)("%s shows photos with next/image and their alt text", (name) => {
    const path = join(DIR, name)
    expect(jsxElements(path, ["img"])).toEqual([])
    for (const el of jsxElements(path, ["Image"])) {
      expect(el.attributes, `line ${el.line}`).toEqual(expect.arrayContaining(["alt", "width", "height", "sizes"]))
    }
    if (jsxElements(path, ["Image"]).length > 0) expect(read(name)).toMatch(/import Image from "next\/image"/)
  })

  it.each(files)("%s mirrors icons that point a way", (name) => {
    for (const icon of read(name).matchAll(/<(?:Arrow|Chevron)(?:Right|Left)(?:Icon)?\b[^>]*>/g))
      expect(icon[0]).toContain("rtl:-scale-x-100")
  })

  it("marks exactly the files that need the client", () => {
    const client = files.filter((name) => isClient(read(name)))
    const libraryClient = SECTION_LIBRARY.filter((e) => e.client).map((e) => e.file.slice("components/sections/".length))
    expect(client.sort()).toEqual([...new Set([...CLIENT_HELPERS, ...libraryClient])].sort())
  })

  it("builds the mobile menu on the kit's Sheet, its close button named in the site's language", () => {
    const code = read("mobile-nav.tsx")
    expect(code).toMatch(/from "@\/components\/ui\/sheet"/)
    expect(code).toMatch(/<SheetContent\b[^>]*closeLabel=\{/)
    // The button hides from the header layout's breakpoint, unless the desktop navigation can't hold every link.
    expect(code).toMatch(/from\?:\s*"md"\s*\|\s*"lg"/)
    expect(code).toContain('"md:hidden"')
    expect(code).toContain('"lg:hidden"')
    expect(code).toMatch(/always\s*\?\s*undefined/)
    // Widening the window past the breakpoint closes the menu, and the listener is removed on unmount.
    expect(code).toMatch(/matchMedia\(/)
    expect(code).toMatch(/removeEventListener\("change"/)
  })

  it("caps each header layout's desktop links, and says so in the library", () => {
    const limits = /export const HEADER_NAV_LIMITS = \{\s*bar: (\d+),\s*centered: (\d+),\s*split: (\d+),?\s*\}/.exec(
      read("site-header.tsx"),
    )
    expect(limits?.slice(1).map(Number)).toEqual([7, 7, 5])
    const purpose = SECTION_LIBRARY.find((e) => e.name === "SiteHeader")!.purpose
    expect(purpose).toContain('at most 7 links ("bar", "centered") or 5 ("split")')
    expect(purpose).toContain("HEADER_NAV_LIMITS")
  })

  it("promises a footer contact block only when contact is passed", () => {
    const purpose = SECTION_LIBRARY.find((e) => e.name === "SiteFooter")!.purpose
    expect(purpose).toMatch(/only when contact is passed/)
  })

  it("marks the current page in the navigation", () => {
    const code = read("nav-links.tsx")
    expect(code).toMatch(/usePathname\(\)/)
    expect(code).toMatch(/aria-current=/)
  })

  it("builds the forms on the kit, with the calendar's direction from the page and a hidden honeypot", () => {
    const booking = read("booking-widget.tsx")
    const contact = read("contact-section.tsx")
    for (const code of [booking, contact]) {
      expect(code).toMatch(/from "@\/components\/ui\/field"/)
      expect(code).toMatch(/<FormStatus\b/)
      expect(code).toMatch(/<SubmitButton\b/)
    }
    expect(booking).toMatch(/from "@\/components\/ui\/calendar"/)
    expect(booking).toMatch(/dir=\{locale\.dir\}/)
    expect(booking).toMatch(/crypto\.randomUUID\(\)/)
    expect(booking).toMatch(/aria-pressed=\{/)
    expect(read("form-parts.tsx")).toMatch(/document\.documentElement/)
    expect(read("form-parts.tsx")).toMatch(/role="status"/)
    const trap = /<input\b[^>]*name="website"[^>]*>/.exec(contact)?.[0] ?? ""
    for (const attribute of ["tabIndex={-1}", 'autoComplete="off"', 'aria-hidden="true"']) expect(trap).toContain(attribute)
  })

  it("checks both forms with the shared validation, under noValidate", () => {
    const parts = read("form-parts.tsx")
    expect(parts).toMatch(/validity\.typeMismatch/)
    expect(parts).toMatch(/\.trim\(\)/)
    for (const name of ["booking-widget.tsx", "contact-section.tsx"]) {
      const code = read(name)
      expect(code, name).toMatch(/<form\b[^>]*\bnoValidate\b/)
      expect(code, name).toMatch(/textFieldProblems\(/)
      expect(code, name).toMatch(/showProblems\(/)
      // Focus moving to the first problem announces it; an alert per field would talk over it. Only a field that
      // can't take focus, or already has it, speaks up as an alert.
      expect(code, name).toMatch(/announce=\{announced === "email"\}/)
      expect(code, name).not.toMatch(/role="alert"|announce=\{true\}/)
      // Nothing can be sent before hydration, and a form without JavaScript never puts the details in the URL.
      expect(code, name).toMatch(/<form\b[^>]*\bmethod="post"/)
      expect(code, name).not.toMatch(/<form\b[^>]*\baction=/)
      expect(code, name).toMatch(/ready=\{mounted\}/)
    }
    expect(parts).toMatch(/flushSync\(/)
    expect(parts).toMatch(/document\.activeElement/)
    for (const name of ["BookingWidget", "ContactSection"]) {
      const props = SECTION_LIBRARY.find((e) => e.name === name)!.props
      expect(props, name).toContain("required: string; invalidEmail: string")
    }
  })

  it("reads the business's clock for today, and frames the calendar only from sm up", () => {
    const code = read("booking-widget.tsx")
    expect(code).toMatch(/hourCycle: "h23"/)
    expect(code).toMatch(/formatToParts\(/)
    expect(SECTION_LIBRARY.find((e) => e.name === "BookingWidget")!.props).toContain(
      "closedWeekdays?: number[]; now?: Date; timeZone?: string;",
    )
    const frame = /<div\b[^>]*data-slot="booking-calendar"[^>]*>/.exec(code)?.[0] ?? ""
    expect(frame).toMatch(/sm:rounded-lg sm:border sm:border-border sm:bg-surface sm:p-2/)
    expect(frame).not.toMatch(/(?<![\w:-])(?:p-\d|border|rounded-lg)(?![\w-])/)
    // 40 px days with no padding below sm (7 × 40 = 280 px), the kit's 44 px days and p-1 from sm.
    expect(code).toContain('className="p-0 [--cell-size:--spacing(10)] sm:p-1 sm:[--cell-size:--spacing(11)]"')
    expect(code).toContain('className="h-85 w-70 max-w-full sm:h-94 sm:w-79"')
    expect(readFileSync("site-template/components/ui/calendar.tsx", "utf8")).toContain("[--cell-size:--spacing(11)]")
  })

  it("puts the date error on the focused day, through the kit's own day button", () => {
    expect(exportedNames("site-template/components/ui/calendar.tsx")).toEqual(
      expect.arrayContaining(["Calendar", "CalendarDayButton"]),
    )
    const code = read("booking-widget.tsx")
    expect(code).toMatch(/<CalendarDayButton \{\.\.\.props\} aria-describedby=\{/)
    expect(code).toMatch(/button\[data-day\]\[tabindex="0"\]/)
  })

  it("tells the model the server refuses a reused idempotency key with different details", () => {
    const purpose = SECTION_LIBRARY.find((e) => e.name === "BookingWidget")!.purpose
    expect(purpose).toContain(
      "the server must refuse a repeated idempotencyKey whose details differ (409 conflict); only an identical repeat returns the original booking.",
    )
    expect(read("booking-widget.tsx")).toMatch(/409/)
  })

  it("starts-aligns the heroes, centring only the statement hero and only from md: up", () => {
    for (const name of files.filter((n) => n.startsWith("hero-"))) {
      const code = read(name)
      expect(code, name).not.toMatch(/(?<![\w:-])text-center\b/)
      if (name !== "hero-statement.tsx") expect(code, name).not.toMatch(/md:text-center/)
    }
    expect(read("hero-statement.tsx")).toMatch(/md:text-center/)
  })
})
