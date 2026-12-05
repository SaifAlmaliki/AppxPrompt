import { HeartPulseIcon, TimerIcon } from "lucide-react"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Faq } from "@/components/sections/faq"
import { FeatureGrid } from "@/components/sections/feature-grid"
import { Gallery } from "@/components/sections/gallery"
import { Pricing } from "@/components/sections/pricing"
import { ServiceList } from "@/components/sections/service-list"
import { Team } from "@/components/sections/team"
import { Testimonials } from "@/components/sections/testimonials"

const html = (node: ReactNode) => renderToStaticMarkup(node)
const count = (text: string, part: string) => text.split(part).length - 1
/** How many `<tag` elements the markup opens (so `li` doesn't count an SVG's `<line>`). */
const tags = (markup: string, tag: string) => markup.match(new RegExp(`<${tag}\\b`, "g"))?.length ?? 0
/** The markup with its tags removed and whitespace collapsed: roughly what a screen reader reads. */
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim()

const items = [
  { title: "Same-week appointments", text: "Most patients are seen within five days.", icon: TimerIcon },
  { title: "Chartered physios", text: "Every clinician is HCPC registered.", icon: HeartPulseIcon },
  { title: "A plan for home", text: "Exercises you can do in ten minutes a day." },
]
const quotes = [
  { quote: "I ran the marathon three months after my knee surgery.", name: "Aisha K.", detail: "Runner" },
  { quote: "Clear, kind and practical.", name: "Tom R." },
]
const faqs = [
  { question: "Do I need a referral?", answer: "No. You can book directly." },
  { question: "How long is a session?", answer: "Forty-five minutes." },
]
const tier = {
  name: "Standard",
  price: "£60",
  period: "per session",
  description: "One-to-one treatment.",
  features: ["45 minutes", "Home exercise plan"],
  cta: { label: "Book Standard", href: "/book?plan=standard" },
}
const img = { src: "https://ik.imagekit.io/a.jpg", alt: "The waiting room", width: 1200, height: 800 }
const img2 = { src: "https://ik.imagekit.io/b.jpg", alt: "A treatment bed", width: 800, height: 1200 }
const members = [
  { name: "Dr Sara Malik", role: "Lead physiotherapist", bio: "Fifteen years in sports injury.", image: img2 },
  { name: "James Ortiz", role: "Physiotherapist", image: img },
  { name: "Lena Fischer", role: "Sports massage" },
]

describe("FeatureGrid", () => {
  it("nests its items' headings one level below its own", () => {
    expect(html(<FeatureGrid title="Why us" items={items} />)).toMatch(/<h2[\s\S]*<h3/)
    expect(html(<FeatureGrid title="Why us" items={items} headingLevel={3} />)).toMatch(/<h3[\s\S]*<h4/)
    expect(html(<FeatureGrid title="Why us" items={items} headingLevel={3} />)).not.toContain("<h2")
    expect(html(<FeatureGrid title="Why us" items={items} />)).not.toContain("<h1")
  })

  it.each(["cards", "list", "numbered"] as const)("renders the %s layout as a list of every item", (variant) => {
    const out = html(
      <FeatureGrid id="why" eyebrow="Why Harbour" title="Why us" lede="Three reasons." items={items} variant={variant} />,
    )
    expect(out).toMatch(
      new RegExp(`<section[^>]*id="why"[^>]*data-variant="${variant}"|<section[^>]*data-variant="${variant}"[^>]*id="why"`),
    )
    expect(out).toMatch(variant === "numbered" ? /<ol\b/ : /<ul\b/)
    expect(tags(out, "li")).toBe(3)
    expect(tags(out, "h3")).toBe(3)
    expect(out).toContain("Why Harbour")
    expect(out).toContain("Three reasons.")
  })

  it("hides the icons from assistive tech", () => {
    const out = html(<FeatureGrid title="Why us" items={items} />)
    expect(count(out, "<svg")).toBe(2)
    for (const svg of out.matchAll(/<svg\b[^>]*>/g)) expect(svg[0]).toContain('aria-hidden="true"')
  })

  it("numbers the numbered layout's items, leaving the count to the list", () => {
    const out = html(<FeatureGrid title="Why us" items={items} variant="numbered" />)
    expect(out).toMatch(/<span[^>]*aria-hidden="true"[^>]*>01<\/span>/)
    expect(out).toContain(">03</span>")
  })
})

describe("ServiceList", () => {
  const services = [
    { name: "Assessment", description: "A full first look.", price: "£75", duration: "60 min", href: "/services/assessment" },
    { name: "Follow-up", description: "Treatment and progress." },
  ]

  it("lists the services with their headings one level down", () => {
    const out = html(<ServiceList id="services" title="Treatments" services={services} />)
    expect(out).toMatch(/<section[^>]*id="services"/)
    expect(out).toMatch(/<h2[\s\S]*<ul[\s\S]*<h3/)
    expect(tags(out, "li")).toBe(2)
    expect(html(<ServiceList title="Treatments" services={services} headingLevel={3} />)).toMatch(/<h3[\s\S]*<h4/)
  })

  it("links a service only when it has a page, and shows its price and length", () => {
    const out = html(<ServiceList title="Treatments" services={services} />)
    expect(tags(out, "a")).toBe(1)
    expect(out).toContain('href="/services/assessment"')
    expect(text(out)).toContain("£75")
    expect(text(out)).toContain("60 min")
  })
})

describe("Testimonials", () => {
  it("sets each quote as a figure with a blockquote and a caption", () => {
    const out = html(<Testimonials title="Patients" items={quotes} />)
    expect(out).toMatch(/<figure[\s\S]*<blockquote[\s\S]*<figcaption/)
    expect(tags(out, "figure")).toBe(2)
    expect(tags(out, "figcaption")).toBe(2)
    expect(out).toContain("Runner")
    expect(out).toMatch(/<h2/)
  })

  it.each(["feature", "grid"] as const)("renders the %s layout", (variant) => {
    const out = html(<Testimonials id="reviews" title="Patients" items={quotes} variant={variant} headingLevel={3} />)
    expect(out).toMatch(new RegExp(`data-variant="${variant}"`))
    expect(out).toContain('id="reviews"')
    expect(out).toMatch(/<h3/)
    expect(out).not.toMatch(/<h[12]\b/)
    expect(tags(out, "blockquote")).toBe(2)
  })
})

describe("Pricing", () => {
  it("marks the highlighted tier with a badge, not colour alone", () => {
    expect(html(<Pricing title="Prices" tiers={[{ ...tier, highlighted: true }]} />)).toMatch(/data-slot="badge"/)
    expect(html(<Pricing title="Prices" tiers={[tier]} />)).not.toMatch(/data-slot="badge"/)
    const labelled = html(<Pricing title="Prices" tiers={[{ ...tier, highlighted: true }]} highlightLabel="Most popular" />)
    expect(labelled).toMatch(/data-slot="badge"[^>]*>Most popular</)
  })

  it("reads the price and its period together", () => {
    const out = html(<Pricing title="Prices" tiers={[tier]} />)
    const price = [...out.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => text(m[1])).find((t) => t.includes("£60"))
    expect(price).toBe("£60 per session")
  })

  it("lists tiers and their features, with a link each and the note", () => {
    const out = html(
      <Pricing id="prices" title="Prices" tiers={[tier, { ...tier, name: "Premium" }]} note="Prices include VAT." />,
    )
    expect(out).toMatch(/<section[^>]*id="prices"/)
    expect(out).toMatch(/<h2[\s\S]*<h3[^>]*>Standard[\s\S]*<h3[^>]*>Premium/)
    expect(count(out, 'href="/book?plan=standard"')).toBe(2)
    expect(tags(out, "ul")).toBe(3)
    expect(out).toContain("Prices include VAT.")
    for (const svg of out.matchAll(/<svg\b[^>]*>/g)) expect(svg[0]).toContain('aria-hidden="true"')
  })
})

describe("Faq", () => {
  it("opens each answer from a real button", () => {
    expect(html(<Faq title="Questions" items={faqs} />)).toMatch(/<button[^>]*aria-expanded="false"/)
    expect(tags(html(<Faq title="Questions" items={faqs} />), "button")).toBe(2)
  })

  it("nests the questions one level below its heading", () => {
    expect(html(<Faq id="faq" title="Questions" items={faqs} />)).toMatch(/<h2[\s\S]*<h3[^>]*>[\s\S]*Do I need a referral\?/)
    const nested = html(<Faq title="Questions" items={faqs} headingLevel={3} />)
    expect(nested).toMatch(/<h3[\s\S]*<h4/)
    expect(nested).not.toContain("<h2")
    expect(html(<Faq id="faq" title="Questions" items={faqs} />)).toContain('id="faq"')
  })
})

describe("Team", () => {
  it("lists the members with their names one level below the section's heading", () => {
    const out = html(<Team id="team" eyebrow="People" title="Our team" lede="Who you'll see." members={members} />)
    expect(out).toMatch(/<section[^>]*id="team"/)
    expect(out).toMatch(/<h2[\s\S]*<h3[^>]*>Dr Sara Malik/)
    expect(tags(out, "li")).toBe(3)
    expect(tags(out, "h3")).toBe(3)
    expect(out).toContain("Fifteen years in sports injury.")
    expect(html(<Team title="Our team" members={members} headingLevel={3} />)).toMatch(/<h3[\s\S]*<h4/)
  })

  it("shows the photos it has, with their alt text, and leaves the rest out", () => {
    const out = html(<Team title="Our team" members={members} />)
    expect(tags(out, "img")).toBe(2)
    expect(out).toContain('alt="A treatment bed"')
    expect(out).toContain('alt="The waiting room"')
  })
})

describe("Gallery", () => {
  it("gives every photo its alt text", () => {
    expect(count(html(<Gallery title="Clinic" images={[img, img2]} />), " alt=")).toBe(2)
    expect(count(html(<Gallery title="Clinic" images={[img, img2]} variant="masonry" />), " alt=")).toBe(2)
  })

  it.each(["grid", "masonry"] as const)("renders the %s layout as a list", (variant) => {
    const out = html(<Gallery id="clinic" title="Clinic" images={[img, img2]} variant={variant} headingLevel={3} />)
    expect(out).toMatch(new RegExp(`data-variant="${variant}"`))
    expect(out).toContain('id="clinic"')
    expect(out).toMatch(/<h3/)
    expect(tags(out, "li")).toBe(2)
  })

  it("keeps each photo's own shape in the masonry layout, set in CSS columns", () => {
    const out = html(<Gallery title="Clinic" images={[img, img2]} variant="masonry" />)
    expect(out).toMatch(/<ul[^>]*class="[^"]*\bcolumns-2\b/)
    for (const tag of out.matchAll(/<img\b[^>]*>/g)) {
      expect(tag[0]).not.toMatch(/\baspect-/)
      expect(tag[0]).not.toMatch(/\bobject-cover\b/)
    }
  })
})
