import type { SitePageRow } from "@/lib/agent/web/pages-store"
import type { SitePlan } from "@/lib/site-protocol"

/** A small physiotherapy clinic: two public marketing pages and an owner-only admin page. */
export function sitePlanFixture(): SitePlan {
  return {
    siteName: "Harbour Physio",
    tagline: "Sports and spinal physiotherapy in Leith",
    summary: "A physiotherapy clinic's site with its treatments and an admin page for the owner.",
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
        id: "admin",
        name: "Admin",
        path: "/admin",
        purpose: "See every enquiry",
        keyElements: ["enquiries table"],
        kind: "admin",
        access: "owner",
      },
    ],
    navigation: {
      header: [
        { label: "Home", path: "/" },
        { label: "Treatments", path: "/services" },
      ],
      footer: [{ label: "Treatments", path: "/services" }],
      signIn: false,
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
    ],
    components: [],
    serverRoutes: [],
    locale: "en",
  }
}

/** The stored page rows of a plan, as `prepareSitePages` would first write them. */
export function rowsFrom(plan: SitePlan, projectId = "p1"): SitePageRow[] {
  return plan.pages.map((page, position) => ({
    projectId,
    pageId: page.id,
    name: page.name,
    path: page.path,
    position,
    kind: page.kind,
    access: page.access,
    status: "pending",
    stage: "write",
    fixRounds: 0,
    reviewNotes: null,
    previousCode: null,
    updatedAt: new Date(0),
  }))
}
