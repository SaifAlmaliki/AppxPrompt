// In the preview, a page's elements carry their source stamps (data-af-source, data-af-version), the kit's and the
// sections' among them. Each passes them on to its root element, where the inspector picks it, and nothing else.

import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { BookingWidget } from "@/components/sections/booking-widget"
import { ContactSection } from "@/components/sections/contact-section"
import { CtaBand } from "@/components/sections/cta-band"
import { Faq } from "@/components/sections/faq"
import { FeatureGrid } from "@/components/sections/feature-grid"
import { FormStatus, SubmitButton } from "@/components/sections/form-parts"
import { Gallery } from "@/components/sections/gallery"
import { HeroEditorial } from "@/components/sections/hero-editorial"
import { HeroMedia } from "@/components/sections/hero-media"
import { HeroSplit } from "@/components/sections/hero-split"
import { HeroStatement } from "@/components/sections/hero-statement"
import { MobileNav } from "@/components/sections/mobile-nav"
import { NavLinks } from "@/components/sections/nav-links"
import { Pricing } from "@/components/sections/pricing"
import { ServiceList } from "@/components/sections/service-list"
import { SiteFooter } from "@/components/sections/site-footer"
import { SiteHeader } from "@/components/sections/site-header"
import { Team } from "@/components/sections/team"
import { Testimonials } from "@/components/sections/testimonials"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Field } from "@/components/ui/field"
import { ImagePlaceholder } from "@/components/ui/image-placeholder"
import { SectionHeading } from "@/components/ui/section-heading"
import { Separator } from "@/components/ui/separator"
import { SkipLink } from "@/components/ui/skip-link"
import { ThemeToggle } from "@/components/ui/theme-toggle"
import { stampProps } from "@/lib/utils"

vi.mock("next/navigation", () => ({ usePathname: () => "/" }))

const SOURCE = "app/(marketing)/page.tsx:12:Section"
const stamp = { "data-af-source": SOURCE, "data-af-version": "0123abcd" }
// What the stamp is passed with, which never reaches the page.
const other = { "data-other": "x" }

const link = { label: "Book", href: "/book" }
const image = { src: "https://ik.imagekit.io/a.jpg", alt: "The room", width: 1200, height: 800 }
const navLabels = { menu: "Menu", closeMenu: "Close menu", primaryNav: "Main navigation", theme: "Dark mode" }
const submit = async () => {}
const bookingLabels = {
  service: "Treatment",
  date: "Day",
  time: "Time",
  name: "Name",
  email: "Email",
  phone: "Phone",
  notes: "Notes",
  submit: "Book",
  submitting: "Booking",
  success: "Booked",
  error: "Failed",
  taken: "Taken",
  required: "Required",
  invalidEmail: "Not an email",
  noTimes: "No times",
}
const contactLabels = {
  name: "Name",
  email: "Email",
  message: "Message",
  submit: "Send",
  submitting: "Sending",
  success: "Sent",
  error: "Failed",
  required: "Required",
  invalidEmail: "Not an email",
}

/** Each component with the stamp, and the element its markup must open with. */
const STAMPED: [string, ReactElement, string][] = [
  ["HeroSplit", <HeroSplit key="" {...stamp} {...other} title="T" lede="L" primary={link} image={image} />, "section"],
  ["HeroEditorial", <HeroEditorial key="" {...stamp} {...other} title="T" lede="L" />, "section"],
  ["HeroStatement", <HeroStatement key="" {...stamp} {...other} title="T" />, "section"],
  ["HeroMedia", <HeroMedia key="" {...stamp} {...other} title="T" lede="L" primary={link} />, "section"],
  ...(["solid", "split", "quiet"] as const).map((variant): [string, ReactElement, string] => [
    `CtaBand ${variant}`,
    <CtaBand key="" {...stamp} {...other} title="T" primary={link} variant={variant} />,
    "section",
  ]),
  ...(["cards", "list", "numbered"] as const).map((variant): [string, ReactElement, string] => [
    `FeatureGrid ${variant}`,
    <FeatureGrid key="" {...stamp} {...other} title="T" items={[{ title: "A", text: "B" }]} variant={variant} />,
    "section",
  ]),
  ["ServiceList", <ServiceList key="" {...stamp} {...other} title="T" services={[{ name: "A", description: "B" }]} />, "section"],
  ...(["feature", "grid"] as const).map((variant): [string, ReactElement, string] => [
    `Testimonials ${variant}`,
    <Testimonials key="" {...stamp} {...other} title="T" items={[{ quote: "Q", name: "N" }]} variant={variant} />,
    "section",
  ]),
  [
    "Pricing",
    <Pricing
      key=""
      {...stamp}
      {...other}
      title="T"
      tiers={[{ name: "A", price: "£1", description: "D", features: ["F"], cta: link }]}
    />,
    "section",
  ],
  ["Faq", <Faq key="" {...stamp} {...other} title="T" items={[{ question: "Q", answer: "A" }]} />, "section"],
  ["Team", <Team key="" {...stamp} {...other} title="T" members={[{ name: "N", role: "R" }]} />, "section"],
  ...(["grid", "masonry"] as const).map((variant): [string, ReactElement, string] => [
    `Gallery ${variant}`,
    <Gallery key="" {...stamp} {...other} title="T" images={[image]} variant={variant} />,
    "section",
  ]),
  [
    "BookingWidget",
    <BookingWidget
      key=""
      {...stamp}
      {...other}
      title="T"
      services={[{ id: "a", name: "A" }]}
      times={["09:00"]}
      onSubmit={submit}
      labels={bookingLabels}
    />,
    "section",
  ],
  [
    "ContactSection",
    <ContactSection key="" {...stamp} {...other} title="T" onSubmit={submit} labels={contactLabels} />,
    "section",
  ],
  ...(["bar", "centered", "split"] as const).map((variant): [string, ReactElement, string] => [
    `SiteHeader ${variant}`,
    <SiteHeader key="" {...stamp} {...other} siteName="S" links={[link]} variant={variant} labels={navLabels} />,
    "header",
  ]),
  ...(["columns", "minimal"] as const).map((variant): [string, ReactElement, string] => [
    `SiteFooter ${variant}`,
    <SiteFooter key="" {...stamp} {...other} siteName="S" links={[link]} variant={variant} labels={{ footerNav: "Footer" }} />,
    "footer",
  ]),
  ["NavLinks", <NavLinks key="" {...stamp} {...other} links={[link]} label="Main" />, "nav"],
  ["MobileNav", <MobileNav key="" {...stamp} {...other} siteName="S" links={[link]} labels={navLabels} />, "button"],
  [
    "SubmitButton",
    <SubmitButton key="" {...stamp} {...other} state="idle" ready label="Send" pendingLabel="Sending" />,
    "button",
  ],
  [
    "FormStatus",
    <FormStatus key="" {...stamp} {...other} state="idle" messages={{ sending: "S", sent: "D", failed: "F" }} />,
    "div",
  ],
  ["SectionHeading", <SectionHeading key="" {...stamp} {...other} title="T" />, "div"],
  ["ImagePlaceholder", <ImagePlaceholder key="" {...stamp} {...other} ratio="4/3" />, "div"],
  ["Separator", <Separator key="" {...stamp} {...other} />, "div"],
  ["Separator, not decorative", <Separator key="" {...stamp} {...other} decorative={false} />, "hr"],
  [
    "SkipLink",
    <SkipLink key="" {...stamp} {...other} href="#main">
      Skip
    </SkipLink>,
    "a",
  ],
  ["ThemeToggle", <ThemeToggle key="" {...stamp} {...other} label="Dark mode" />, "button"],
  [
    "Field",
    <Field key="" {...stamp} {...other} id="f" label="Name">
      {(control) => <input {...control} />}
    </Field>,
    "div",
  ],
]

/** The kit parts that already pass on every prop they're given. */
const SPREAD: [string, ReactElement, string][] = [
  [
    "Button",
    <Button key="" {...stamp}>
      Go
    </Button>,
    "button",
  ],
  ["Card", <Card key="" {...stamp} />, "div"],
  [
    "Badge",
    <Badge key="" {...stamp}>
      New
    </Badge>,
    "span",
  ],
]

// After any <link rel="preload"> React puts first for an eager image.
const opening = (markup: string) => /^(?:<link\b[^>]*>)*(<([a-z]+)\b[^>]*>)/.exec(markup)

describe("the stamp reaches the root element", () => {
  it.each([...STAMPED, ...SPREAD])("of %s", (_, element, tag) => {
    const root = opening(renderToStaticMarkup(element))
    expect(root?.[2]).toBe(tag)
    expect(root?.[1]).toContain(`data-af-source="${SOURCE}"`)
    expect(root?.[1]).toContain('data-af-version="0123abcd"')
  })

  it.each(STAMPED)("and nothing else of %s's", (_, element) => {
    expect(renderToStaticMarkup(element)).not.toContain("data-other")
  })
})

describe("stampProps", () => {
  it("keeps only the data-af- attributes that hold text", () => {
    expect(stampProps({ ...stamp, ...other, "data-af-type": 1, className: "x", title: "T" })).toEqual(stamp)
    expect(stampProps({})).toEqual({})
  })
})
