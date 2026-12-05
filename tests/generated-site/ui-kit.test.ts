// Source checks over the site template's UI kit (site-template/components/ui). Its rendering is tested inside the
// template by site-template/appx/tests/kit.test.tsx.

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { isAllowedSiteImport } from "@/lib/generated-site/packages"
import { SECTION_LIBRARY, UI_KIT } from "@/lib/generated-site/sections"
import { bannedLookProblems, literalColorProblems, physicalClassProblems } from "@/lib/generated-site/token-check"

import { exportedNames, importSpecifiers } from "./source"

const KIT = "site-template/components/ui"
const kitFiles = readdirSync(KIT)
  .filter((name) => name.endsWith(".tsx"))
  .map((name) => join(KIT, name))

function read(name: string): string {
  return readFileSync(join(KIT, name), "utf8")
}

const isClient = (code: string) => /^\s*["']use client["'];?/.test(code)

const FOCUS_RING = [
  "focus-visible:ring-2",
  "focus-visible:ring-ring",
  "focus-visible:ring-offset-2",
  "focus-visible:ring-offset-background",
]

describe("the UI kit's source", () => {
  it("has every file the brief lists", () => {
    const names = kitFiles.map((file) => file.slice(KIT.length + 1)).sort()
    expect(names).toEqual(
      [
        "accordion.tsx",
        "badge.tsx",
        "button.tsx",
        "calendar.tsx",
        "card.tsx",
        "checkbox.tsx",
        "dialog.tsx",
        "field.tsx",
        "image-placeholder.tsx",
        "input.tsx",
        "label.tsx",
        "native-select.tsx",
        "section-heading.tsx",
        "separator.tsx",
        "sheet.tsx",
        "skeleton.tsx",
        "skip-link.tsx",
        "textarea.tsx",
        "theme-provider.tsx",
        "theme-toggle.tsx",
      ].sort(),
    )
  })

  it.each(kitFiles)("%s uses only tokens, logical sides and allowed imports", (file) => {
    const code = readFileSync(file, "utf8")
    expect(literalColorProblems(code)).toEqual([])
    expect(physicalClassProblems(code)).toEqual([])
    expect(bannedLookProblems(code)).toEqual([])
    expect(code).not.toMatch(/hover:bg-accent\b/)
    expect(code).not.toMatch(/\bbg-destructive\b|\btext-destructive\b/)
    for (const spec of importSpecifiers(code))
      expect(
        spec.startsWith("./") || spec === "@/lib/utils" || spec.startsWith("@/components/ui/") || isAllowedSiteImport(spec),
        spec,
      ).toBe(true)
  })

  it.each(kitFiles)("%s sizes big type only from md: up and uses weights every Arabic face has", (file) => {
    const code = readFileSync(file, "utf8")
    expect(code).not.toMatch(/(?<![\w:-])text-(?:[4-9]xl)\b/)
    expect(code).not.toMatch(/\bfont-(?:thin|extralight|light|semibold|extrabold|black)\b/)
  })

  it.each(kitFiles)("%s times motion with the direction's tokens and keeps targets and line heights roomy", (file) => {
    const code = readFileSync(file, "utf8")
    // Durations and easings come from the motion tokens (--default-transition-duration, --duration-slow, ease-standard).
    expect(code).not.toMatch(/(?<![\w-])duration-\d+\b|(?<![\w-])ease-(?:linear|in|out|in-out)\b/)
    // A pressed-state transform must be skipped for people who ask for reduced motion.
    expect(code).not.toMatch(/(?<!motion-safe:)active:-?(?:translate|scale)/)
    expect(code).not.toMatch(/\bh-(8|9|10)\b/)
    // leading-none clips Arabic ascenders and descenders.
    expect(code).not.toMatch(/\bleading-none\b/)
  })

  it.each(kitFiles)("%s has no hard-coded screen-reader text", (file) => {
    const code = readFileSync(file, "utf8")
    expect(code).not.toMatch(/className="[^"]*\bsr-only\b[^"]*"[^>]*>\s*\p{L}/u)
    expect(code).not.toMatch(/aria-label="[^"]*\p{L}/u)
  })

  it("keeps every button target at least 44 px, with no small size", () => {
    const button = read("button.tsx")
    expect(button).not.toMatch(/\bh-(8|9|10)\b|\bsize-(8|9|10)\b|\bsm\s*:\s*["']/)
    expect(button).toMatch(/default:\s*"[^"]*\bh-11\b[^"]*\bpx-5\b/)
    expect(button).toMatch(/lg:\s*"[^"]*\bh-12\b[^"]*\bpx-7\b/)
    expect(button).toMatch(/icon:\s*"[^"]*\bsize-11\b/)
    expect(button).toMatch(/destructive:\s*"[^"]*\bbg-danger\b[^"]*\btext-background\b/)
    expect(button).toContain('type = "button"')
  })

  it("gives every button variant a pressed state, on the direction's motion tokens", () => {
    const button = read("button.tsx")
    for (const variant of ["default", "outline", "ghost", "link", "destructive"])
      expect(button, variant).toMatch(new RegExp(`\\b${variant}:\\s*"[^"]*\\bactive:`))
    expect(button).toContain("motion-safe:active:translate-y-px")
    expect(button).toContain("duration-(--default-transition-duration)")
    expect(button).toContain("ease-standard")
    // Selected calendar days darken when pressed too; other days get the ghost variant's pressed state.
    expect(read("calendar.tsx")).toMatch(/data-\[selected-single=true\]:active:bg-primary\/80/)
  })

  it("presses outline and ghost buttons visibly past their hover, in dark themes too", () => {
    // Hover is surface-muted; border at 60% over a dark background came out the same colour.
    const button = read("button.tsx")
    for (const variant of ["outline", "ghost"]) {
      expect(button, variant).toMatch(new RegExp(`\\b${variant}:\\s*"[^"]*\\bhover:bg-surface-muted\\b[^"]*\\bactive:bg-border"`))
    }
    // A day inside a range already rests on surface-muted, so it hovers and presses on the border colour.
    const calendar = read("calendar.tsx")
    expect(calendar).toContain("data-[range-middle=true]:hover:bg-border/60")
    expect(calendar).toContain("data-[range-middle=true]:active:bg-border")
    // So does the theme toggle in dark mode, where dark:bg-surface-muted outranked ghost's hover and press.
    const toggle = read("theme-toggle.tsx")
    expect(toggle).toContain("dark:bg-surface-muted")
    expect(toggle).toContain("dark:hover:bg-border/60")
    expect(toggle).toContain("dark:active:bg-border")
  })

  it("keeps badges static", () => {
    expect(read("badge.tsx")).not.toMatch(/asChild|radix-ui/)
    expect(UI_KIT.find((entry) => entry.name === "Badge")?.props).not.toContain("asChild")
  })

  it("lets an accordion question sit at the right heading level", () => {
    expect(read("accordion.tsx")).toMatch(/level\?:\s*2\s*\|\s*3\s*\|\s*4/)
    expect(UI_KIT.find((entry) => entry.name === "AccordionTrigger")?.props).toContain("level?: 2 | 3 | 4")
  })

  it("gives form controls a 44 px minimum and a 3:1 boundary", () => {
    for (const name of ["input.tsx", "textarea.tsx", "native-select.tsx"]) {
      expect(read(name), name).toContain("min-h-11")
      expect(read(name), name).toContain("border-input")
    }
    expect(read("checkbox.tsx")).toContain("border-input")
    // The box is small, but its pseudo-element hit area is 20 px + 2 × 12 px.
    expect(read("checkbox.tsx")).toMatch(/\bsize-5\b[\s\S]*after:-inset-3/)
  })

  it.each([
    "button.tsx",
    "input.tsx",
    "textarea.tsx",
    "native-select.tsx",
    "checkbox.tsx",
    "accordion.tsx",
    "dialog.tsx",
    "sheet.tsx",
    "skip-link.tsx",
    "calendar.tsx",
  ])("%s shows a visible focus ring", (name) => {
    for (const cls of FOCUS_RING) expect(read(name)).toContain(cls)
  })

  it("opens sheets from the start or end, mirrored for right-to-left", () => {
    const sheet = read("sheet.tsx")
    expect(sheet).toMatch(/side\?:\s*"start"\s*\|\s*"end"/)
    expect(sheet).not.toMatch(/side\s*===\s*"(left|right|top|bottom)"/)
    expect(sheet).toMatch(/ltr:data-\[state=open\]:slide-in-from-left/)
    expect(sheet).toMatch(/rtl:data-\[state=open\]:slide-in-from-right/)
    expect(sheet).toMatch(/rtl:data-\[state=open\]:slide-in-from-left/)
  })

  it("passes the reading direction to the calendar", () => {
    const calendar = read("calendar.tsx")
    expect(calendar).toMatch(/dir:\s*"ltr"\s*\|\s*"rtl"/)
    expect(calendar).toMatch(/dir=\{dir\}/)
  })

  it("sets section headings in the title size and lets them wrap", () => {
    expect(read("section-heading.tsx")).toMatch(/min-w-0[^"]*text-title|text-title[^"]*min-w-0/)
  })

  it("marks exactly the kit files that need the client", () => {
    const client = kitFiles.filter((file) => isClient(readFileSync(file, "utf8"))).map((file) => file.slice(KIT.length + 1))
    expect(client.sort()).toEqual(
      ["accordion.tsx", "calendar.tsx", "checkbox.tsx", "dialog.tsx", "sheet.tsx", "theme-provider.tsx", "theme-toggle.tsx"].sort(),
    )
    // A render-prop component can't cross the client boundary.
    expect(isClient(read("field.tsx"))).toBe(false)
  })
})

describe("UI_KIT", () => {
  it("describes each kit component that exists", () => {
    for (const entry of UI_KIT) {
      expect(existsSync(`site-template/${entry.file}`), entry.file).toBe(true)
      expect(exportedNames(`site-template/${entry.file}`), entry.file).toContain(entry.name)
      expect(entry.purpose.length, entry.name).toBeGreaterThan(10)
      expect(entry.props.length, entry.name).toBeGreaterThan(0)
      expect(Boolean(entry.client), entry.name).toBe(isClient(readFileSync(`site-template/${entry.file}`, "utf8")))
    }
  })

  it("has one entry per exported component", () => {
    const exported = kitFiles.flatMap((file) =>
      exportedNames(file)
        .filter((name) => /^[A-Z]/.test(name))
        .map((name) => `${file.slice("site-template/".length).replaceAll("\\", "/")}#${name}`),
    )
    expect(UI_KIT.map((entry) => `${entry.file}#${entry.name}`).sort()).toEqual(exported.sort())
  })

  it("summarises Button's props", () => {
    expect(UI_KIT.find((entry) => entry.name === "Button")?.props).toBe(
      'variant?: "default" | "outline" | "ghost" | "link" | "destructive"; size?: "default" | "lg" | "icon"; asChild?: boolean',
    )
  })

  it("keeps the kit and the section library apart", () => {
    for (const entry of SECTION_LIBRARY) expect(entry.file, entry.name).toMatch(/^components\/sections\/[a-z-]+\.tsx$/)
    const sections = new Set(SECTION_LIBRARY.map((entry) => entry.name))
    for (const entry of UI_KIT) expect(sections.has(entry.name), entry.name).toBe(false)
  })
})
