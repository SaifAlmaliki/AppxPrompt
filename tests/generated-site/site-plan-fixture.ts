import type { SitePlan } from "@/lib/site-protocol"

/** A physiotherapy clinic: three public pages, a signed-in page and an owner page, on a paired theme. */
export const SITE_PLAN_FIXTURE: SitePlan = {
  siteName: "Harbour Physio",
  tagline: "Sports and spinal physiotherapy in Leith",
  summary: "A physiotherapy clinic's site with its treatments and online booking.",
  targetUsers: "Runners, desk workers and anyone recovering from an injury",
  design: { direction: "calm-clinical", themeId: "linen", mode: "light" },
  pages: [
    {
      id: "home",
      name: "Home",
      path: "/",
      purpose: "Introduce the clinic",
      keyElements: ["hero", "treatments"],
      kind: "marketing",
      access: "public",
    },
    {
      id: "services",
      name: "Treatments",
      path: "/services",
      purpose: "List the treatments and prices",
      keyElements: ["service list", "pricing"],
      kind: "marketing",
      access: "public",
    },
    {
      id: "book",
      name: "Book",
      path: "/book",
      purpose: "Book an appointment",
      keyElements: ["booking form"],
      kind: "marketing",
      access: "public",
    },
    {
      id: "my-bookings",
      name: "My bookings",
      path: "/account/bookings",
      purpose: "See and cancel your appointments",
      keyElements: ["booking list"],
      kind: "app",
      access: "signed-in",
    },
    {
      id: "admin",
      name: "Admin",
      path: "/admin",
      purpose: "See every booking",
      keyElements: ["bookings table"],
      kind: "admin",
      access: "owner",
    },
  ],
  navigation: {
    header: [
      { label: "Home", path: "/" },
      { label: "Treatments", path: "/services" },
      { label: "Book a session", path: "/book" },
    ],
    footer: [
      { label: "Treatments", path: "/services" },
      { label: "Book a session", path: "/book" },
    ],
    signIn: true,
  },
  collections: [
    {
      name: "services",
      typeName: "Service",
      fields: [
        { name: "name", type: "string" },
        { name: "minutes", type: "number" },
      ],
      items: [
        { id: "assessment", name: "First assessment", minutes: 60 },
        { id: "follow-up", name: "Follow-up treatment", minutes: 45 },
      ],
    },
    {
      name: "bookings",
      typeName: "Booking",
      fields: [
        { name: "serviceId", type: "string", references: "services" },
        { name: "date", type: "string" },
        { name: "time", type: "string" },
        { name: "name", type: "string" },
        { name: "email", type: "string" },
      ],
      items: [],
    },
  ],
  components: [],
  serverRoutes: [],
  locale: "en",
}
