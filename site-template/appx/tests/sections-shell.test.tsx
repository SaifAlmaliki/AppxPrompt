import { Window as HappyWindow } from "happy-dom"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { CtaBand } from "@/components/sections/cta-band"
import { HeroEditorial } from "@/components/sections/hero-editorial"
import { HeroMedia } from "@/components/sections/hero-media"
import { HeroSplit } from "@/components/sections/hero-split"
import { HeroStatement } from "@/components/sections/hero-statement"
import { closeWhenWide } from "@/components/sections/mobile-nav"
import { SiteFooter } from "@/components/sections/site-footer"
import { barNavFrom, HEADER_NAV_LIMITS, SiteHeader } from "@/components/sections/site-header"

vi.mock("next/navigation", () => ({ usePathname: () => "/services" }))

const html = (node: ReactNode) => renderToStaticMarkup(node)
const count = (text: string, part: string) => text.split(part).length - 1
/** The opening tags of every link to `href`, whatever order its attributes are in. */
const anchors = (markup: string, href: string) =>
  [...markup.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]).filter((a) => a.includes(`href="${href}"`))

const link = { label: "Book a visit", href: "/book" }
const heroProps = {
  eyebrow: "Physiotherapy in Leith",
  title: "Move without pain again",
  lede: "Assessment, treatment and a plan you can follow at home.",
  primary: link,
  secondary: { label: "See treatments", href: "/services" },
}
const photo = { src: "https://ik.imagekit.io/x.jpg", alt: "Treatment room", width: 1200, height: 900 }
const labels = { menu: "Menu", closeMenu: "Close menu", primaryNav: "Main navigation", theme: "Dark mode" }
const navLinks = [
  { label: "Home", href: "/" },
  { label: "Services", href: "/services" },
]

describe("the heroes", () => {
  it.each([
    ["HeroSplit", HeroSplit],
    ["HeroEditorial", HeroEditorial],
    ["HeroStatement", HeroStatement],
    ["HeroMedia", HeroMedia],
  ] as const)("%s renders the page's one h1", (_, Hero) => {
    const out = html(<Hero {...heroProps} />)
    expect(count(out, "<h1")).toBe(1)
    expect(out).toMatch(/<h1[^>]*class="[^"]*\btext-display\b/)
    expect(out).toContain('href="/book"')
  })

  it.each([
    ["HeroSplit", HeroSplit],
    ["HeroEditorial", HeroEditorial],
    ["HeroMedia", HeroMedia],
  ] as const)("%s shows its photo with the alt text, or a placeholder without one", (_, Hero) => {
    const withPhoto = html(<Hero {...heroProps} image={photo} />)
    expect(withPhoto).toContain('alt="Treatment room"')
    expect(withPhoto).toMatch(/<img[^>]*width="1200"[^>]*height="900"|<img[^>]*height="900"[^>]*width="1200"/)
    expect(withPhoto).not.toContain('data-slot="image-placeholder"')
    const without = html(<Hero {...heroProps} />)
    expect(without).not.toContain("<img")
    expect(without).toContain('data-slot="image-placeholder"')
  })

  it("asks for HeroSplit's photo at its column's width", () => {
    expect(html(<HeroSplit {...heroProps} image={photo} />)).toContain(
      'sizes="(min-width: 72rem) 26rem, (min-width: 48rem) 36vw, 100vw"',
    )
  })

  it("HeroSplit draws the accent slab only behind a real photo", () => {
    /** The photo's column: the section's second child. */
    const media = (node: ReactNode) => {
      const doc = new HappyWindow().document
      doc.body.innerHTML = html(node)
      return doc.querySelector("section > div:nth-child(2)")!
    }
    const offset = ["me-3", "mb-3", "md:me-5", "md:mb-5"]
    const classes = (el: { getAttribute(name: string): string | null }) => (el.getAttribute("class") ?? "").split(/\s+/)

    const withPhoto = media(<HeroSplit {...heroProps} image={photo} />)
    const slabs = [...withPhoto.querySelectorAll(".bg-accent")]
    expect(slabs).toHaveLength(1)
    expect(slabs[0].getAttribute("aria-hidden")).toBe("true")
    expect(classes(slabs[0])).toEqual(expect.arrayContaining(["absolute", "-end-3", "-bottom-3", "md:-end-5", "md:-bottom-5"]))
    expect(classes(withPhoto)).toEqual(expect.arrayContaining(offset))
    expect(withPhoto.querySelector("img")).not.toBeNull()

    // No photo, or the placeholder a build leaves when an image couldn't be made: flush in its column, no slab.
    const placeholder = { ...photo, src: "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E" }
    for (const without of [media(<HeroSplit {...heroProps} />), media(<HeroSplit {...heroProps} image={placeholder} />)]) {
      expect(without.querySelectorAll(".bg-accent")).toHaveLength(0)
      expect(classes(without).filter((c) => offset.includes(c))).toEqual([])
      expect(without.querySelector("img")).toBeNull()
      expect(without.querySelector('[data-slot="image-placeholder"]')).not.toBeNull()
    }
    // The column still takes its side.
    expect(classes(media(<HeroSplit {...heroProps} imageSide="start" />))).toEqual(
      expect.arrayContaining(["md:col-span-5", "md:order-first"]),
    )
  })

  it("puts HeroSplit's photo on the side asked for, from md: up", () => {
    expect(html(<HeroSplit {...heroProps} image={photo} imageSide="start" />)).toContain("md:order-first")
    expect(html(<HeroSplit {...heroProps} image={photo} />)).not.toContain("md:order-first")
  })

  it("gives HeroEditorial's photo its caption", () => {
    expect(html(<HeroEditorial {...heroProps} image={photo} caption="The Leith clinic" />)).toMatch(
      /<figure[\s\S]*<figcaption[^>]*>The Leith clinic<\/figcaption>/,
    )
  })

  it("lists HeroStatement's details as facts", () => {
    const out = html(
      <HeroStatement
        {...heroProps}
        details={[
          { label: "Open", value: "Mon–Sat, 8–8" },
          { label: "Where", value: "12 Shore, Leith" },
        ]}
      />,
    )
    expect(out).toMatch(/<dl[\s\S]*<dt[^>]*>Open<\/dt>[\s\S]*<dd[^>]*>Mon–Sat, 8–8<\/dd>/)
    expect(count(out, "<dt")).toBe(2)
  })

  it("leaves out what isn't given", () => {
    const out = html(<HeroStatement title="Move without pain again" />)
    expect(out).not.toContain("<a")
    expect(out).not.toContain("<dl")
    expect(out).not.toContain("<p")
  })
})

describe("SiteHeader", () => {
  const header = html(<SiteHeader siteName="Physio" links={navLinks} labels={labels} />)

  it("names its navigation and marks the current page", () => {
    expect(header).toMatch(/<nav[^>]*aria-label="Main navigation"/)
    const services = anchors(header, "/services")
    expect(services).toHaveLength(1)
    expect(services[0]).toContain('aria-current="page"')
    expect(anchors(header, "/").some((a) => a.includes("aria-current"))).toBe(false)
  })

  it("opens the menu from a labelled button below the layout's breakpoint", () => {
    expect(header).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls=/)
    expect(header).toMatch(/<button[^>]*class="[^"]*\blg:hidden\b[^"]*"[^>]*>[\s\S]*?Menu/)
    const centered = html(<SiteHeader siteName="Physio" links={navLinks} variant="centered" labels={labels} />)
    expect(centered).toMatch(/<button[^>]*class="[^"]*\bmd:hidden\b[^"]*"[^>]*>[\s\S]*?Menu/)
  })

  it("links the site's name home", () => {
    expect(header).toMatch(/<a[^>]*href="\/"[^>]*>Physio<\/a>|<a[^>]*>Physio<\/a>/)
    expect(anchors(header, "/").length).toBeGreaterThanOrEqual(2)
  })

  it.each(["bar", "centered", "split"] as const)("renders the %s layout", (variant) => {
    const out = html(
      <SiteHeader
        siteName="Physio"
        links={navLinks}
        cta={link}
        signIn={{ label: "Sign in", href: "/sign-in" }}
        variant={variant}
        themeToggle
        labels={labels}
      />,
    )
    expect(out).toMatch(new RegExp(`<header[^>]*data-variant="${variant}"`))
    expect(out).toContain('href="/book"')
    expect(out).toContain('href="/sign-in"')
    expect(out).toContain('aria-label="Dark mode"')
    expect(count(out, "<h1")).toBe(0)
  })

  const many = Array.from({ length: 8 }, (_, i) => ({ label: `Page ${i + 1}`, href: `/page-${i + 1}` }))
  const menuButton = (markup: string) => /<button[^>]*aria-haspopup="dialog"[^>]*>/.exec(markup)?.[0] ?? ""
  const desktopNav = (markup: string) => /<nav\b[^>]*>[\s\S]*?<\/nav>/.exec(markup)?.[0] ?? ""
  const classOf = (tag: string) => /class="([^"]*)"/.exec(tag)?.[1].split(" ") ?? []

  it("shows the split layout's links from lg up, with the menu button until then", () => {
    const out = html(<SiteHeader siteName="Physio" links={navLinks} variant="split" labels={labels} />)
    const nav = classOf(/<nav\b[^>]*>/.exec(out)![0])
    expect(nav).toEqual(expect.arrayContaining(["hidden", "lg:flex"]))
    expect(nav.some((c) => c.startsWith("md:"))).toBe(false)
    expect(classOf(menuButton(out))).toContain("lg:hidden")
    expect(classOf(menuButton(out))).not.toContain("md:hidden")
  })

  it.each([
    ["bar", 7],
    ["centered", 7],
    ["split", 5],
  ] as const)("caps the %s layout's desktop links at %i and keeps the menu at every width past that", (variant, limit) => {
    expect(HEADER_NAV_LIMITS[variant]).toBe(limit)
    const crowded = html(<SiteHeader siteName="Physio" links={many} variant={variant} labels={labels} />)
    expect(count(desktopNav(crowded), "<a")).toBe(limit)
    expect(desktopNav(crowded)).not.toContain(`href="/page-${limit + 1}"`)
    const button = classOf(menuButton(crowded))
    expect(button.length).toBeGreaterThan(0)
    expect(button.filter((c) => /^(?:sm|md|lg|xl):hidden$|^hidden$/.test(c))).toEqual([])

    const fits = html(<SiteHeader siteName="Physio" links={many.slice(0, limit)} variant={variant} labels={labels} />)
    expect(count(desktopNav(fits), "<a")).toBe(limit)
    expect(classOf(menuButton(fits))).toContain({ bar: "xl:hidden", centered: "md:hidden", split: "lg:hidden" }[variant])
  })

  it.each([
    [3, "lg"],
    [5, "lg"],
    [6, "xl"],
    [7, "xl"],
  ] as const)("sets bar's %i links beside the name from %s up, the name kept to one line there", (links, from) => {
    expect(barNavFrom(links)).toBe(from)
    const out = html(<SiteHeader siteName="Physio" links={many.slice(0, links)} cta={link} themeToggle labels={labels} />)
    expect(classOf(/<nav\b[^>]*>/.exec(out)![0])).toEqual(["hidden", "min-w-0", `${from}:block`])
    expect(classOf(menuButton(out))).toContain(`${from}:hidden`)
    expect(classOf(menuButton(out)).some((c) => c.startsWith("md:"))).toBe(false)
    const brand = /<a[^>]*href="\/"[^>]*>Physio<\/a>/.exec(out)![0]
    expect(classOf(brand)).toEqual(expect.arrayContaining([`${from}:max-w-2/5`, `${from}:shrink-0`]))
  })

  it("leaves out the theme toggle, call to action and sign-in unless asked", () => {
    expect(header).not.toContain('aria-label="Dark mode"')
    expect(header).not.toContain('href="/book"')
    expect(header).not.toContain('href="/sign-in"')
  })
})

describe("closeWhenWide", () => {
  function fakeWindow() {
    const listeners = new Set<(event: { matches: boolean }) => void>()
    const queries: string[] = []
    const win = {
      matchMedia: (query: string) => {
        queries.push(query)
        return {
          addEventListener: (_: string, fn: (event: { matches: boolean }) => void) => listeners.add(fn),
          removeEventListener: (_: string, fn: (event: { matches: boolean }) => void) => listeners.delete(fn),
        }
      },
    } as unknown as Pick<Window, "matchMedia">
    const fire = (matches: boolean) => {
      for (const fn of listeners) fn({ matches })
    }
    return { win, listeners, queries, fire }
  }

  it("closes the menu when the window grows past the breakpoint, not when it shrinks", () => {
    const { win, queries, fire } = fakeWindow()
    const close = vi.fn()
    closeWhenWide(win, "(min-width: 64rem)", close)
    expect(queries).toEqual(["(min-width: 64rem)"])
    fire(false)
    expect(close).not.toHaveBeenCalled()
    fire(true)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it("stops listening when cleaned up", () => {
    const { win, listeners, fire } = fakeWindow()
    const close = vi.fn()
    const cleanup = closeWhenWide(win, "(min-width: 48rem)", close)
    expect(listeners.size).toBe(1)
    cleanup()
    expect(listeners.size).toBe(0)
    fire(true)
    expect(close).not.toHaveBeenCalled()
  })
})

describe("SiteFooter", () => {
  const contact = {
    address: "12 Shore, Leith",
    phone: "+44 131 555 0100",
    email: "hello@harbour.example",
    hours: ["Mon–Fri 8–8"],
  }

  it.each(["columns", "minimal"] as const)("names its navigation in the %s layout", (variant) => {
    const out = html(
      <SiteFooter
        siteName="Physio"
        tagline="Sports physio"
        links={navLinks}
        contact={contact}
        variant={variant}
        labels={{ footerNav: "Footer navigation" }}
      />,
    )
    expect(out).toMatch(/<footer[^>]*data-variant/)
    expect(out).toMatch(/<nav[^>]*aria-label="Footer navigation"/)
    expect(out).toContain('href="/services"')
    expect(count(out, "<h1")).toBe(0)
  })

  it("links the phone and email, written left to right", () => {
    const out = html(<SiteFooter siteName="Physio" links={[]} contact={contact} labels={{ footerNav: "Footer navigation" }} />)
    expect(anchors(out, "tel:+441315550100")[0]).toContain('dir="ltr"')
    expect(anchors(out, "mailto:hello@harbour.example")[0]).toContain('dir="ltr"')
    expect(out).toContain("<address")
    expect(out).toContain("Mon–Fri 8–8")
  })
})

describe("CtaBand", () => {
  it("sets its heading at the level asked for, h2 by default", () => {
    expect(html(<CtaBand title="Book" primary={link} headingLevel={3} />)).toContain("<h3")
    expect(html(<CtaBand title="Book" primary={link} />)).toContain("<h2")
  })

  it.each(["solid", "split", "quiet"] as const)("renders the %s layout", (variant) => {
    const out = html(
      <CtaBand
        title="Book"
        text="Same-week appointments"
        primary={link}
        secondary={{ label: "Call", href: "tel:+441315550100" }}
        variant={variant}
      />,
    )
    expect(out).toMatch(new RegExp(`data-variant="${variant}"`))
    expect(out).toContain('href="/book"')
    expect(out).toContain('href="tel:+441315550100"')
    expect(out).toContain("Same-week appointments")
    expect(count(out, "<h1")).toBe(0)
  })
})
