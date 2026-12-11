import { Window as HappyWindow } from "happy-dom"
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
/** The markup as a document, to find an element and read its classes. */
const parse = (markup: string) => {
  const doc = new HappyWindow().document
  doc.body.innerHTML = markup
  return doc
}
const classList = (el: { getAttribute(name: string): string | null }) =>
  (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)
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
    // One width for every number, so the titles beside them line up.
    for (const number of out.matchAll(/<span\b[^>]*class="([^"]*)"[^>]*>0\d<\/span>/g))
      expect(number[1].split(" ")).toContain("min-w-[1.5em]")
  })

  it("defaults to the ruled list rather than a row of cards", () => {
    expect(html(<FeatureGrid title="Why us" items={items} />)).toContain('data-variant="list"')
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
    const meta = paragraph(out, "£75")
    expect(meta.text).toBe("£75 60 min")
    expect(meta.tag).not.toMatch(/\b(?:md:|lg:)?(?:inline-)?(?:flex|grid)\b/)
  })

  it("puts the name and price on one row at md, the description beneath, and the 4 / 5 / 3 split from lg", () => {
    const row = parse(html(<ServiceList title="Treatments" services={services} />)).querySelector("ul > li")!
    const [name, description, price] = [...row.children].map(classList)
    expect(classList(row)).toEqual(expect.arrayContaining(["md:grid-cols-12"]))
    expect(name).toEqual(expect.arrayContaining(["min-w-0", "md:col-span-8", "lg:col-span-4"]))
    expect(price).toEqual(expect.arrayContaining(["min-w-0", "md:col-span-4", "md:text-end", "lg:col-span-3"]))
    // Between the two in the markup, so it's read in that order; laid out after the price until lg.
    expect(description).toEqual(
      expect.arrayContaining(["min-w-0", "md:col-span-12", "md:order-last", "lg:col-span-5", "lg:order-none"]),
    )
    for (const cell of [name, description, price]) expect(cell.filter((c) => /^md:col-span-(?:3|5)$/.test(c))).toEqual([])
    expect(row.children[1].textContent).toBe("A full first look.")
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

  it("sets the large quote beside its heading only from lg up, where it has the width", () => {
    const out = html(<Testimonials title="Patients" items={quotes} />)
    expect(out).toContain("lg:grid-cols-12")
    expect(out).not.toMatch(/\b(?:sm|md):(?:grid-cols-12|col-span-\d+)\b/)
    for (const span of ["lg:col-span-4", "lg:col-span-8"]) expect(out).toContain(span)
  })
})

/** The opening tag and text of the first <p> whose text includes `needle`. */
const paragraph = (markup: string, needle: string) => {
  const found = [...markup.matchAll(/(<p\b[^>]*>)([\s\S]*?)<\/p>/g)].find((m) => text(m[2]).includes(needle))
  return { tag: found?.[1] ?? "", text: text(found?.[2] ?? "") }
}

describe("Pricing", () => {
  it("marks the highlighted tier with a badge, not colour alone", () => {
    expect(html(<Pricing title="Prices" tiers={[{ ...tier, highlighted: true }]} highlightLabel="Most popular" />)).toMatch(
      /data-slot="badge"/,
    )
    expect(html(<Pricing title="Prices" tiers={[tier]} highlightLabel="Most popular" />)).not.toMatch(/data-slot="badge"/)
    const labelled = html(<Pricing title="Prices" tiers={[{ ...tier, highlighted: true }]} highlightLabel="Most popular" />)
    expect(labelled).toMatch(/data-slot="badge"[^>]*>Most popular</)
  })

  it("shows no badge without a label, keeping the highlighted tier's heavier border and solid button", () => {
    const out = html(
      <Pricing
        title="Prices"
        tiers={[
          { ...tier, highlighted: true },
          { ...tier, name: "Basic" },
        ]}
      />,
    )
    expect(out).not.toMatch(/data-slot="badge"/)
    expect(out).not.toContain(">Standard</span>")
    const rows = [...out.matchAll(/<li\b[^>]*class="([^"]*\brounded-lg\b[^"]*)"/g)].map((m) => m[1].split(" "))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toContain("border-2")
    expect(rows[1]).not.toContain("border-2")
  })

  it("reads the price and its period together, as one run of text", () => {
    const out = html(<Pricing title="Prices" tiers={[tier]} />)
    const price = paragraph(out, "£60")
    expect(price.text).toBe("£60 per session")
    expect(price.tag).not.toMatch(/\b(?:md:|lg:)?(?:inline-)?(?:flex|grid)\b/)
  })

  it("splits a tier into its three columns only from lg up, where the action fits", () => {
    const out = html(<Pricing title="Prices" tiers={[tier]} />)
    expect(out).toContain("lg:grid-cols-12")
    expect(out).not.toMatch(/\b(?:sm|md):grid-cols-12\b/)
    expect(out).not.toMatch(/\b(?:sm|md):col-span-(?:[3-9]|1[0-2])\b/)
    for (const span of ["lg:col-span-4", "lg:col-span-5", "lg:col-span-3"]) expect(out).toContain(span)
  })

  it("Pricing's button can't overflow its column at md", () => {
    const long = { ...tier, cta: { label: "Book a full assessment and treatment plan today", href: "/book?plan=standard" } }
    const cta = classList(parse(html(<Pricing title="Prices" tiers={[long]} />)).querySelector('a[href="/book?plan=standard"]')!)
    expect(cta).toEqual(expect.arrayContaining(["w-full", "whitespace-normal", "md:w-auto", "md:max-w-full", "lg:max-w-full"]))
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

  it("rules the list off top and bottom, like the other ruled lists", () => {
    const root = /<div\b[^>]*data-slot="accordion"[^>]*>/.exec(html(<Faq title="Questions" items={faqs} />))?.[0] ?? ""
    expect(root).toMatch(/class="[^"]*\bborder-[ty]\b/)
    expect(root).toMatch(/class="[^"]*\bborder-[by]\b/)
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

  it("runs a lead without a photo across the row at a readable measure", () => {
    const out = html(<Team title="Our team" members={[{ name: "Dr Sara Malik", role: "Lead", bio: "Fifteen years." }]} />)
    const copy = /<div\b[^>]*class="([^"]*)"[^>]*><h3/.exec(out)?.[1].split(" ") ?? []
    expect(copy).toEqual(expect.arrayContaining(["md:col-span-12", "max-w-prose"]))
    expect(copy).not.toContain("md:col-span-7")
    const withPhoto = /<div\b[^>]*class="([^"]*)"[^>]*><h3/.exec(html(<Team title="Our team" members={members} />))?.[1]
    expect(withPhoto?.split(" ")).toContain("md:col-span-7")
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

  const photos = (n: number) => Array.from({ length: n }, (_, i) => ({ ...img, src: `https://ik.imagekit.io/${i}.jpg` }))
  const largeTiles = (markup: string) =>
    [...markup.matchAll(/<li\b[^>]*class="([^"]*)"/g)]
      .map((m, i) => [i, m[1].split(" ")] as const)
      .filter(([, c]) => c.includes("col-span-2"))

  it("enlarges the grid's first photo only when there are five or more, so a short gallery leaves no holes", () => {
    expect(largeTiles(html(<Gallery title="Clinic" images={photos(3)} />))).toEqual([])
    expect(largeTiles(html(<Gallery title="Clinic" images={photos(4)} />))).toEqual([])
    const six = largeTiles(html(<Gallery title="Clinic" images={photos(6)} />))
    expect(six.map(([i]) => i)).toEqual([0])
    expect(six[0][1]).toContain("row-span-2")
  })

  it.each(["grid", "masonry"] as const)(
    "stands in token-coloured blocks for photos still to come in the %s layout",
    (variant) => {
      const out = html(<Gallery title="Clinic" images={[img]} placeholders={["Reception", "Treatment room"]} variant={variant} />)
      expect(tags(out, "li")).toBe(3)
      expect(count(out, " alt=")).toBe(1)
      expect(count(out, 'data-slot="image-placeholder"')).toBe(2)
      // Decoration, like every placeholder: the list's items for them are hidden from assistive tech too.
      expect(count(out, '<li aria-hidden="true"')).toBe(2)
      expect(out).toContain("Treatment room")
      expect(out.indexOf(" alt=")).toBeLessThan(out.indexOf("image-placeholder"))
    },
  )

  it("counts placeholders with photos when it enlarges the grid's first tile", () => {
    const labels = ["Reception", "Room one", "Studio", "Room two", "Equipment"]
    expect(largeTiles(html(<Gallery title="Clinic" images={[]} placeholders={labels.slice(0, 4)} />))).toEqual([])
    expect(largeTiles(html(<Gallery title="Clinic" images={[]} placeholders={labels} />)).map(([i]) => i)).toEqual([0])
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
