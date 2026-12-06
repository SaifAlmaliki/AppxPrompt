// The starter website a new website project is written with until it has a design of its own: a five-page
// physiotherapy clinic, generated from a plan in any design direction, with hand-written pages built from the
// section library. The pages are written as Biome formats them, so the site passes `biome check` as it is.

import type { DataCollection } from "@/lib/agent-protocol"
import { type DirectionId, normalizeSiteDesign } from "@/lib/generated-site/directions"
import type { SiteFile } from "@/lib/generated-site/files"
import { SAMPLE_COPY, SAMPLE_PAGE_IDS, type SampleCopy, type SamplePageId } from "@/lib/generated-site/sample-copy"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { isWebPlatform, type ProjectPlatform } from "@/lib/projects"
import { type PlannedPage, pageFilePath, type SiteLocale, type SitePlan } from "@/lib/site-protocol"

export type SampleSiteOptions = { direction?: DirectionId; themeId?: string; mode?: "light" | "dark"; locale?: SiteLocale }

const PAGE_PATHS: Record<SamplePageId, string> = {
  home: "/",
  services: "/services",
  about: "/about",
  book: "/book",
  contact: "/contact",
}

const FOOTER_PAGES: SamplePageId[] = ["services", "about", "contact"]

const strings = (names: string[]) => names.map((name) => ({ name, type: "string" as const }))

const COLLECTIONS: DataCollection[] = [
  {
    name: "bookings",
    typeName: "Booking",
    fields: strings(["serviceId", "date", "time", "name", "email", "phone", "notes", "idempotencyKey"]),
    items: [],
  },
  { name: "enquiries", typeName: "Enquiry", fields: strings(["name", "email", "message"]), items: [] },
]

/** The files a new project starts with: the sample site for a website, nothing for a mobile app. */
export function newProjectSeed(platform: ProjectPlatform, title: string): SiteFile[] {
  return isWebPlatform(platform) ? sampleSiteFiles(title) : []
}

/** The sample clinic's plan, named `siteName`: five public pages, a header with all of them, bookings and enquiries. */
export function samplePlan(siteName: string, options: SampleSiteOptions = {}): SitePlan {
  const locale = options.locale ?? "en"
  const copy = SAMPLE_COPY[locale]
  const design = normalizeSiteDesign({
    direction: options.direction ?? "calm-clinical",
    themeId: options.themeId,
    mode: options.mode,
  })
  const link = (id: SamplePageId) => ({ label: copy.pages[id].name, path: PAGE_PATHS[id] })
  const pages: PlannedPage[] = SAMPLE_PAGE_IDS.map((id) => ({
    id,
    name: copy.pages[id].name,
    path: PAGE_PATHS[id],
    purpose: copy.pages[id].purpose,
    keyElements: [...copy.pages[id].keyElements],
    kind: "marketing",
    access: "public",
  }))
  return {
    siteName,
    tagline: copy.tagline,
    summary: copy.summary,
    targetUsers: copy.targetUsers,
    design,
    pages,
    navigation: { header: SAMPLE_PAGE_IDS.map(link), footer: FOOTER_PAGES.map(link), signIn: false },
    collections: COLLECTIONS.map((collection) => ({ ...collection, fields: [...collection.fields], items: [] })),
    components: [
      { name: "BookingForm", purpose: copy.components.bookingForm, feature: "booking" },
      { name: "ContactForm", purpose: copy.components.contactForm, feature: "contact" },
    ],
    serverRoutes: [],
    locale,
  }
}

// ---- Writing data as Biome formats it (80 columns, 2-space indent, trailing commas) ----

type Data = string | number | boolean | Data[] | { [key: string]: Data | undefined }

const LINE_WIDTH = 80
/** Biome breaks a long `key: "text"` after the colon, but not when the key is shorter than this. */
const SHORT_KEY = 5

/** Columns a line takes: combining marks such as Arabic short vowels take none. */
function columns(line: string): number {
  return [...line].filter((char) => !/\p{M}/u.test(char)).length
}

function scalar(value: string | number | boolean): string {
  return typeof value === "string"
    ? JSON.stringify(value).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)
    : String(value)
}

function isScalar(value: Data): value is string | number | boolean {
  return typeof value !== "object"
}

function property(key: string, value: Data, indent: number): string {
  const pad = " ".repeat(indent)
  if (isScalar(value)) {
    const line = `${pad}${key}: ${scalar(value)},`
    if (columns(line) <= LINE_WIDTH || typeof value !== "string" || key.length < SHORT_KEY) return line
    return `${pad}${key}:\n${pad}  ${scalar(value)},`
  }
  if (Array.isArray(value) && value.every(isScalar)) {
    const line = `${pad}${key}: [${value.map(scalar).join(", ")}],`
    if (value.length === 0 || columns(line) <= LINE_WIDTH) return line
    return `${pad}${key}: [\n${value.map((item) => `${pad}  ${scalar(item)},\n`).join("")}${pad}],`
  }
  return `${pad}${key}: ${block(value, indent)},`
}

/** An object, or a list of objects, starting on the current line and closing at `indent`. */
function block(value: Data, indent: number): string {
  const pad = " ".repeat(indent)
  if (Array.isArray(value))
    return `[\n${value.map((item) => `${pad}  ${block(item, indent + 2)},\n`).join("")}${pad}]`
  if (isScalar(value)) return scalar(value)
  const lines = Object.entries(value).flatMap(([key, item]) => (item === undefined ? [] : [property(key, item, indent + 2)]))
  return `{\n${lines.join("\n")}\n${pad}}`
}

// ---- The pages ----

type Section = { name: string; from: string; element: string }

const section = (name: string, file: string, element: string): Section => ({
  name,
  from: `@/components/sections/${file}`,
  element,
})

function importLines(sections: Section[]): string {
  const imports = new Map<string, string[]>()
  for (const { name, from } of sections) imports.set(from, [...(imports.get(from) ?? []), name])
  imports.set("@/lib/site-config", ["siteConfig"])
  return [...imports.keys()]
    .sort()
    .map((from) => `import { ${imports.get(from)!.sort().join(", ")} } from "${from}";`)
    .join("\n")
}

/** Above every page's copy, for whoever edits it next (the owner never sees it). */
const STAND_IN_NOTE = `// Sample content: every quote, person, credential, price and contact detail
// here is a stand-in. Replace each with the business's own, or remove the
// section. Never publish invented quotes or reviews.`

function pageFile(component: string, copy: Data, locale: SiteLocale, sections: Section[]): string {
  return `import type { Metadata } from "next";

${importLines(sections)}

${STAND_IN_NOTE}
const copy = ${block(copy, 0)};

export const metadata: Metadata = {
  title: copy.meta.title,
  description: copy.meta.description,
  openGraph: {
    title: \`\${copy.meta.title} | \${siteConfig.name}\`,
    description: copy.meta.description,
    siteName: siteConfig.name,
    type: "website",
    locale: ${scalar(locale === "ar" ? "ar_AR" : "en_US")},
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: siteConfig.name,
      },
    ],
  },
};

export default function ${component}() {
  return (
    <>
${sections.map((s) => `      ${s.element}\n`).join("")}    </>
  );
}
`
}

function pages(copy: SampleCopy, locale: SiteLocale): Record<SamplePageId, string> {
  const { home, services, about, book, contact } = copy
  return {
    home: pageFile("HomePage", home, locale, [
      section("HeroSplit", "hero-split", "<HeroSplit {...copy.hero} />"),
      section("FeatureGrid", "feature-grid", '<FeatureGrid {...copy.steps} variant="numbered" />'),
      section("Testimonials", "testimonials", '<Testimonials {...copy.testimonials} variant="feature" />'),
      section("CtaBand", "cta-band", '<CtaBand {...copy.cta} variant="solid" />'),
    ]),
    services: pageFile("ServicesPage", services, locale, [
      section("HeroStatement", "hero-statement", "<HeroStatement {...copy.hero} />"),
      section("ServiceList", "service-list", "<ServiceList {...copy.services} />"),
      section("Pricing", "pricing", '<Pricing id="packages" {...copy.pricing} />'),
      section("Faq", "faq", "<Faq {...copy.faq} />"),
    ]),
    about: pageFile(
      "AboutPage",
      { ...about, gallery: { title: about.gallery.title, images: [], placeholders: about.gallery.placeholders } },
      locale,
      [
        section("HeroEditorial", "hero-editorial", "<HeroEditorial {...copy.hero} />"),
        section("Team", "team", '<Team id="team" {...copy.team} />'),
        section("Gallery", "gallery", '<Gallery {...copy.gallery} variant="grid" />'),
      ],
    ),
    book: pageFile("BookPage", book, locale, [
      section("HeroMedia", "hero-media", "<HeroMedia {...copy.hero} />"),
      { name: "BookingForm", from: "@/components/booking/booking-form", element: "<BookingForm {...copy.booking} />" },
    ]),
    contact: pageFile("ContactPage", contact, locale, [
      section("HeroStatement", "hero-statement", "<HeroStatement {...copy.hero} />"),
      { name: "ContactForm", from: "@/components/contact/contact-form", element: "<ContactForm {...copy.contact} />" },
    ]),
  }
}

const BOOKING_FORM = `"use client";

import {
  type BookingRequest,
  BookingWidget,
  type BookingWidgetProps,
} from "@/components/sections/booking-widget";
import { useCollection } from "@/lib/backend";
import { siteConfig } from "@/lib/site-config";

export type BookingFormProps = Omit<
  BookingWidgetProps,
  "onSubmit" | "labels" | "taken"
>;

const sameDetails = (a: BookingRequest, b: BookingRequest) =>
  a.serviceId === b.serviceId &&
  a.date === b.date &&
  a.time === b.time &&
  a.name === b.name &&
  a.email === b.email &&
  (a.phone ?? "") === (b.phone ?? "") &&
  (a.notes ?? "") === (b.notes ?? "");

/** The booking widget, saving each booking to the bookings collection. */
export function BookingForm(props: BookingFormProps) {
  const { items, add } = useCollection("bookings");

  const taken: Record<string, string[]> = {};
  for (const booking of items) {
    taken[booking.date] = [...(taken[booking.date] ?? []), booking.time];
  }

  const onSubmit = async (request: BookingRequest) => {
    // A retry of a booking that went through comes back with the same key: only an identical one is accepted.
    const earlier = items.find(
      (booking) => booking.idempotencyKey === request.idempotencyKey,
    );
    if (earlier) {
      if (sameDetails(earlier, request)) return;
      throw new Error("This booking key was used for a different booking.");
    }
    if (taken[request.date]?.includes(request.time)) {
      throw new Error("That time has just been booked.");
    }
    await add({
      serviceId: request.serviceId,
      date: request.date,
      time: request.time,
      name: request.name,
      email: request.email,
      phone: request.phone ?? "",
      notes: request.notes ?? "",
      idempotencyKey: request.idempotencyKey,
    });
  };

  return (
    <BookingWidget
      {...props}
      taken={taken}
      onSubmit={onSubmit}
      labels={siteConfig.ui.booking}
    />
  );
}
`

const CONTACT_FORM = `"use client";

import {
  type ContactRequest,
  ContactSection,
  type ContactSectionProps,
} from "@/components/sections/contact-section";
import { useCollection } from "@/lib/backend";
import { siteConfig } from "@/lib/site-config";

export type ContactFormProps = Omit<ContactSectionProps, "onSubmit" | "labels">;

/** The contact section, saving each message to the enquiries collection. */
export function ContactForm(props: ContactFormProps) {
  const { add } = useCollection("enquiries");

  const onSubmit = async (message: ContactRequest) => {
    // Only bots fill in the hidden website field: their messages are dropped, though the form thanks them.
    if (message.website !== "") return;
    await add({
      name: message.name,
      email: message.email,
      message: message.message,
    });
  };

  return (
    <ContactSection
      {...props}
      onSubmit={onSubmit}
      labels={siteConfig.ui.contact}
    />
  );
}
`

/**
 * The sample site: the generated files for its plan, its five pages and the two client components that connect the
 * booking and contact widgets to their collections. `siteName` only reaches code through lib/site-config.ts, as JSON.
 */
export function sampleSiteFiles(siteName: string, options: SampleSiteOptions = {}): SiteFile[] {
  const plan = samplePlan(siteName, options)
  const written = pages(SAMPLE_COPY[plan.locale], plan.locale)
  return [
    ...generatedSiteFiles(plan),
    ...plan.pages.map((page) => ({ path: pageFilePath(page), content: written[page.id as SamplePageId] })),
    { path: "components/booking/booking-form.tsx", content: BOOKING_FORM },
    { path: "components/contact/contact-form.tsx", content: CONTACT_FORM },
  ]
}
