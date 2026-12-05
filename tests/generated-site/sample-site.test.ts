import { parse } from "@babel/parser"
import { describe, expect, it } from "vitest"

import { DIRECTION_IDS } from "@/lib/generated-site/directions"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { SAMPLE_COPY } from "@/lib/generated-site/sample-copy"
import { newProjectSeed, samplePlan, sampleSiteFiles } from "@/lib/generated-site/sample-site"
import { GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import { bannedLookProblems, literalColorProblems, physicalClassProblems } from "@/lib/generated-site/token-check"
import { PLANS } from "@/lib/plans"
import { pageFilePath } from "@/lib/site-protocol"

import { importSpecifiers, jsxTextLiterals } from "./source"

function file(files: SiteFile[], path: string): string {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

const parses = (code: string) => parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] })

const COMPONENTS = ["components/booking/booking-form.tsx", "components/contact/contact-form.tsx"]

describe("samplePlan", () => {
  it("plans a five-page physiotherapy clinic on the free plan's page limit", () => {
    const plan = samplePlan("Physio Clinic")
    expect(plan.siteName).toBe("Physio Clinic")
    expect(plan.pages.map((p) => p.path)).toEqual(["/", "/services", "/about", "/book", "/contact"])
    expect(plan.pages).toHaveLength(PLANS.free.maxScreens)
    expect(plan.pages.every((p) => p.kind === "marketing" && p.access === "public")).toBe(true)
    expect(plan.navigation.header.map((l) => l.path)).toEqual(["/", "/services", "/about", "/book", "/contact"])
    expect(plan.navigation.footer.map((l) => l.path)).toEqual(["/services", "/about", "/contact"])
    expect(plan.navigation.signIn).toBe(false)
    expect(plan.design.direction).toBe("calm-clinical")
    expect(plan.locale).toBe("en")
  })

  it("keeps bookings and enquiries", () => {
    const fields = (name: string) =>
      samplePlan("Physio Clinic")
        .collections.find((c) => c.name === name)
        ?.fields.map((f) => f.name)
    expect(fields("bookings")).toEqual(["serviceId", "date", "time", "name", "email", "phone", "notes", "idempotencyKey"])
    expect(fields("enquiries")).toEqual(["name", "email", "message"])
  })

  it("follows the direction, theme, mode and locale it's given", () => {
    const plan = samplePlan("Physio Clinic", { direction: "bold-modern", mode: "dark", locale: "ar" })
    expect(plan.design.direction).toBe("bold-modern")
    expect(plan.locale).toBe("ar")
    for (const label of [...plan.navigation.header, ...plan.navigation.footer].map((l) => l.label))
      expect(label).toMatch(/\p{Script=Arabic}/u)
    expect(samplePlan("Physio Clinic", { direction: "editorial", themeId: "no-such-theme" }).design.direction).toBe("editorial")
  })
})

describe("sampleSiteFiles", () => {
  it.each(DIRECTION_IDS)("adds hand-written pages to the generated files for %s", (direction) => {
    const files = sampleSiteFiles("Physio Clinic", { direction })
    expect(files.every((f) => isSafeSitePath(f.path))).toBe(true)
    for (const g of generatedSiteFiles(samplePlan("Physio Clinic", { direction }))) expect(files).toContainEqual(g)
    for (const f of files.filter((f) => /\.tsx?$/.test(f.path))) expect(() => parses(f.content), f.path).not.toThrow()
    expect(new Set(files.map((f) => f.path)).size).toBe(files.length)
  })

  it("replaces Phase 1's header and footer with the library's", () => {
    const files = sampleSiteFiles("Physio Clinic")
    for (const legacy of ["app/page.tsx", "components/site-header.tsx", "components/site-footer.tsx"])
      expect(files.some((f) => f.path === legacy)).toBe(false)
    for (const path of COMPONENTS) expect(files.map((f) => f.path)).toContain(path)
  })

  it.each(["en", "ar"] as const)("writes each %s page from library sections, with metadata and real copy", (locale) => {
    const files = sampleSiteFiles("Physio Clinic", { locale })
    const heroes = new Set<string>()
    for (const page of samplePlan("Physio Clinic", { locale }).pages) {
      const code = file(files, pageFilePath(page))
      const hero = code.match(/<Hero[A-Z]\w*\b/g)
      expect(hero, page.path).toHaveLength(1) // exactly one h1 source per page
      heroes.add(hero![0])
      expect(code).not.toMatch(/<h[1-6]\b/)
      expect(code).toMatch(/export const metadata: Metadata = \{\n {2}title: /)
      expect(code).toMatch(/\n {2}description: /)
      expect(code).toMatch(/\n {2}openGraph: \{/)
      expect(code).toContain(locale === "ar" ? '"ar_AR"' : '"en_US"')
      // A page's openGraph replaces the layout's whole, file-based share image included, so it names that image again.
      expect(code).toMatch(/images: \[\n {6}\{\n {8}url: "\/opengraph-image",\n {8}width: 1200,\n {8}height: 630,/)
      expect(literalColorProblems(code)).toEqual([])
      expect(physicalClassProblems(code)).toEqual([])
      expect(bannedLookProblems(code)).toEqual([])
      expect(jsxTextLiterals(code)).toEqual([])
      expect(code).not.toMatch(/lorem|ipsum|unlock your potential|elevate your|welcome to our website|\d+\s?%|\p{Extended_Pictographic}/iu)
      for (const spec of importSpecifiers(code))
        expect(spec, page.path).toMatch(/^(?:next|@\/components\/sections\/[a-z-]+|@\/components\/(?:booking|contact)\/[a-z-]+|@\/lib\/site-config)$/)
    }
    expect(heroes).toEqual(new Set(["<HeroSplit", "<HeroStatement", "<HeroEditorial", "<HeroMedia"]))
  })

  it("composes each page from the sections the brief lists", () => {
    const files = sampleSiteFiles("Physio Clinic")
    const uses = (path: string) => [...file(files, path).matchAll(/<([A-Z]\w*)/g)].map((m) => m[1])
    expect(uses("app/(marketing)/page.tsx")).toEqual(["HeroSplit", "FeatureGrid", "Testimonials", "CtaBand"])
    expect(file(files, "app/(marketing)/page.tsx")).toMatch(/<FeatureGrid [^>]*variant="numbered"/)
    expect(file(files, "app/(marketing)/page.tsx")).toMatch(/<Testimonials [^>]*variant="feature"/)
    expect(uses("app/(marketing)/services/page.tsx")).toEqual(["HeroStatement", "ServiceList", "Pricing", "Faq"])
    expect(uses("app/(marketing)/about/page.tsx")).toEqual(["HeroEditorial", "Team", "Gallery"])
    expect(uses("app/(marketing)/book/page.tsx")).toEqual(["HeroMedia", "BookingForm"])
    expect(uses("app/(marketing)/contact/page.tsx")).toEqual(["HeroStatement", "ContactForm"])
  })

  it("labels the highlighted package, and shows photos still to come as placeholders", () => {
    for (const locale of ["en", "ar"] as const) {
      const files = sampleSiteFiles("Physio Clinic", { locale })
      const services = file(files, "app/(marketing)/services/page.tsx")
      expect(services).toMatch(/highlighted: true/)
      expect(services).toMatch(/highlightLabel: "[^"]+"/)
      const about = file(files, "app/(marketing)/about/page.tsx")
      expect(about).toMatch(/images: \[\]/)
      expect(about).toMatch(/placeholders: \[/)
      for (const f of files) expect(f.content, f.path).not.toMatch(/\bsrc:/)
    }
  })

  it("connects the booking and contact widgets to their collections, with labels from siteConfig.ui", () => {
    const files = sampleSiteFiles("Physio Clinic")
    const booking = file(files, "components/booking/booking-form.tsx")
    const contact = file(files, "components/contact/contact-form.tsx")
    for (const code of [booking, contact]) {
      expect(code.startsWith('"use client";\n')).toBe(true)
      expect(jsxTextLiterals(code)).toEqual([])
      expect(literalColorProblems(code)).toEqual([])
    }
    expect(booking).toContain('useCollection("bookings")')
    expect(booking).toContain("labels={siteConfig.ui.booking}")
    expect(booking).toMatch(/taken=\{taken\}/)
    expect(booking).toMatch(/await add\(/)
    expect(booking).toMatch(/idempotencyKey/)
    expect(contact).toContain('useCollection("enquiries")')
    expect(contact).toContain("labels={siteConfig.ui.contact}")
    expect(contact).toMatch(/if \(message\.website !== ""\) return;/)
    const book = file(files, "app/(marketing)/book/page.tsx")
    expect(book).toMatch(/timeZone: "[A-Za-z]+\/[A-Za-z_]+"/)
    expect(book).toMatch(/closedWeekdays: \[/)
  })

  it("keeps the name in lib/site-config.ts only, never hard-coded in pages", () => {
    const files = sampleSiteFiles("Physio Clinic")
    expect(file(files, "app/(marketing)/page.tsx")).not.toContain("Physio Clinic")
    expect(file(files, "lib/site-config.ts")).toContain('"name": "Physio Clinic"')
    const name = 'Bob\'s "Best" </h1>{alert(1)}`${x}` \\ \u2028'
    const hostile = sampleSiteFiles(name)
    for (const f of hostile.filter((f) => /\.tsx?$/.test(f.path))) expect(() => parses(f.content), f.path).not.toThrow()
    for (const f of hostile.filter((f) => !GENERATED_SITE_PATHS(f.path))) expect(f.content, f.path).not.toContain("alert(1)")
  })

  it("writes Arabic copy for an Arabic site", () => {
    const files = sampleSiteFiles("Physio Clinic", { locale: "ar" })
    for (const path of ["app/(marketing)/page.tsx", "app/(marketing)/contact/page.tsx"]) {
      const strings = [...file(files, path).matchAll(/^\s+(?:title|lede|description): "([^"]+)"/gm)].map((m) => m[1])
      expect(strings.length).toBeGreaterThan(2)
      for (const s of strings) expect(s, path).toMatch(/\p{Script=Arabic}/u)
    }
    expect(file(files, "lib/site-config.ts")).toContain('"dir": "rtl"')
  })

  it.each(["en", "ar"] as const)("marks every %s page's copy as stand-in content in a source comment", (locale) => {
    const files = sampleSiteFiles("Physio Clinic", { locale })
    for (const page of samplePlan("Physio Clinic", { locale }).pages) {
      const code = file(files, pageFilePath(page))
      const comment = /\n\n((?:\/\/[^\n]*\n)+)const copy = \{\n/.exec(code)?.[1] ?? ""
      expect(comment, page.path).toMatch(/^\/\/ Sample content: /)
      expect(comment.replace(/\n\/\/ /g, " ")).toContain("Never publish invented quotes or reviews.")
      for (const line of comment.split("\n").filter(Boolean)) expect(line.length).toBeLessThanOrEqual(80)
    }
  })

  it("is the same every time", () => {
    expect(sampleSiteFiles("Physio Clinic")).toEqual(sampleSiteFiles("Physio Clinic"))
  })
})

describe("the sample copy", () => {
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}’']+/gu) ?? []
  const phrases = (text: string, n: number) => {
    const w = words(text)
    return w.slice(0, Math.max(0, w.length - n + 1)).map((_, i) => w.slice(i, i + n).join(" "))
  }

  it.each(["en", "ar"] as const)("gives the %s clinic an obviously invented address", (locale) => {
    const { contact } = SAMPLE_COPY[locale]
    const where = [contact.contact.details.address, ...contact.hero.details.map((d) => d.value)].join("\n")
    expect(where).not.toMatch(/Bernard|Shore|التحلية|السليمانية/)
    expect(contact.contact.details.address).toMatch(locale === "en" ? /Example Lane/ : /شارع المثال/)
    expect(contact.contact.details.address).toMatch(locale === "en" ? /\bEX0 0EX\b/ : /\b00000\b/)
    expect(contact.contact.details.email).toBe("hello@example.com")
  })

  it.each(["en", "ar"] as const)("never repeats the %s home hero's words in a quote", (locale) => {
    const { home } = SAMPLE_COPY[locale]
    const quotes = home.testimonials.items.map((item) => item.quote).join(" ")
    for (const phrase of phrases(home.hero.title, 2)) expect(phrases(quotes, 2), phrase).not.toContain(phrase)
    expect(quotes).not.toMatch(/without thinking|دون تفكير|دون أن تفكر/)
  })

  it.each(["en", "ar"] as const)("asks %s visitors to book in the band whose button books", (locale) => {
    const { cta } = SAMPLE_COPY[locale].home
    expect(cta.primary.href).toBe("/book")
    expect(cta.text).toMatch(locale === "en" ? /\bBook\b/ : /احجز/)
  })

  it.each(["en", "ar"] as const)("shows three or four %s gallery placeholders", (locale) => {
    const { placeholders } = SAMPLE_COPY[locale].about.gallery
    expect(placeholders.length).toBeGreaterThanOrEqual(3)
    expect(placeholders.length).toBeLessThanOrEqual(4)
  })
})

describe("newProjectSeed", () => {
  it("seeds a website with the sample site and a mobile app with nothing", () => {
    expect(newProjectSeed("ios-android", "Habit Tracker")).toEqual([])
    expect(newProjectSeed("web", "Physio Clinic").map((f) => f.path)).toContain("app/(marketing)/page.tsx")
    expect(newProjectSeed("web", "Physio Clinic")).toEqual(sampleSiteFiles("Physio Clinic"))
  })
})
