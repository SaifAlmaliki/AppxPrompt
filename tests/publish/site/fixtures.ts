import type { Project } from "@/db/schema"
import type { SessionUser } from "@/lib/session"
import type { SitePlan } from "@/lib/site-protocol"

/** A physiotherapy clinic with a marketing home page, a booking page and a CloudHike backend. */
export const SITE_PLAN: SitePlan = {
  siteName: "Physio Clinic",
  tagline: "Physiotherapy for sports injuries and back pain",
  summary: "A physiotherapy clinic's site where people book an appointment.",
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
      id: "book",
      name: "Book",
      path: "/book",
      purpose: "Book an appointment",
      keyElements: ["booking form"],
      kind: "app",
      access: "public",
    },
  ],
  navigation: {
    header: [
      { label: "Home", path: "/" },
      { label: "Book", path: "/book" },
    ],
    footer: [{ label: "Book", path: "/book" }],
    signIn: false,
  },
  collections: [
    {
      name: "bookings",
      typeName: "Booking",
      fields: [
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
  backend: { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [] },
  locale: "en",
}

export const SITE_PLAN_AR: SitePlan = { ...SITE_PLAN, locale: "ar", siteName: "عيادة العلاج" }

export const SITE_PROJECT: Project = {
  id: "11111111-1111-4111-8111-111111111111",
  userId: 7,
  title: "Physio Clinic",
  prompt: "A website for my physio clinic where people can book",
  platform: "web",
  chatLanguage: "en",
  status: "ready",
  plan: SITE_PLAN,
  titleByOwner: false,
  isPublic: false,
  createdAt: new Date("2026-12-01T09:00:00.000Z"),
  updatedAt: new Date("2026-12-01T09:00:00.000Z"),
}

export const FREE_USER: SessionUser = {
  id: 7,
  name: "Sam",
  email: "sam@example.com",
  image: null,
  credits: 50,
  monthlyCredits: 0,
  plan: "free",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
}

export const PRO_USER: SessionUser = {
  ...FREE_USER,
  id: 8,
  name: "Pat",
  email: "pat@example.com",
  credits: 1000,
  monthlyCredits: 1000,
  plan: "pro",
  currentPeriodEnd: "2027-01-01T00:00:00.000Z",
}
