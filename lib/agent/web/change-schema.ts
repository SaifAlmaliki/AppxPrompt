// What the web planner's update_app tool is called with, and the change request it becomes. Server only.

import { z } from "zod"

import type { SiteChangeRequest } from "@/lib/agent/web/changes"
import { sitePlanSchema, siteServerRouteSchema } from "@/lib/agent/web/site-plan"
import type { SiteContact, SiteNavigation } from "@/lib/site-protocol"

const pageSchema = sitePlanSchema.shape.pages.element

// No min/max/regex constraints, and nullable rather than optional fields: not every model behind CloudHike accepts
// them in strict tool schemas. `planSiteChanges` checks the rules itself instead.
export const siteChangesSchema = z.object({
  siteName: z.string().nullable().describe("The new site name, or null to keep it"),
  navigation: sitePlanSchema.shape.navigation
    .nullable()
    .describe("The complete new header and footer, or null to keep them. Links to removed pages are dropped and links to moved pages follow them."),
  contact: sitePlanSchema.shape.contact
    .nullable()
    .describe("The business's complete contact details as they are now, or null to keep them. Only as the person gave them: never invent any."),
  addPages: z
    .array(
      pageSchema.extend({
        linkFrom: z
          .array(z.string())
          .describe("Ids of existing pages that should get a link to it. Empty only when the navigation links to it or it's an owner page."),
      }),
    )
    .describe("New pages the person's latest message asks for. Never a page the current plan already has."),
  editPages: z
    .array(
      pageSchema.extend({
        id: z.string().describe("The id of a page in the current plan. It can't change, even when renaming or moving the page."),
        request: z
          .string()
          .describe("Exactly what to change in this page's content, with every detail the person gave. Empty when only its name, path, kind or access changes."),
      }),
    )
    .describe("Existing pages to change, each with its complete updated details. The home page stays at '/'."),
  removePageIds: z.array(z.string()).describe("Ids of pages to delete. Never the home page."),
  addComponents: z
    .array(
      z.object({
        name: z.string().describe("New PascalCase name, e.g. 'RatingStars'"),
        feature: z.string().nullable().describe("The kebab-case folder it belongs in, e.g. 'booking', or null for 'shared'"),
        purpose: z.string().describe("One sentence on what it draws"),
        request: z.string().describe("What it looks like, what it does, and the props pages will pass it"),
      }),
    )
    .describe("New components of the site's own that several pages need. Name them in the request of each page that should use them."),
  editComponents: z
    .array(
      z.object({
        name: z.string().describe("The name of one of the site's own components"),
        request: z.string().describe("Exactly what to change in this component's code, with every detail the person gave"),
      }),
    )
    .describe("The site's own components to change. Every page using one updates without being rewritten, so prefer this to editPages."),
})

export type SiteChangesInput = z.infer<typeof siteChangesSchema>

/** update_app's parameters with the integrations on: the site's server functions too. */
export const siteServerChangesSchema = siteChangesSchema.extend({
  serverRoutes: z
    .array(
      siteServerRouteSchema.extend({
        request: z
          .string()
          .describe("Exactly what to change in this existing function's code, with every detail the person gave. Empty for a new function or one that stays as it is."),
      }),
    )
    .nullable()
    .describe(
      "The site's complete new list of server functions, or null to keep them. Keep each one's id; one left out is removed, and the pages calling it are rewritten without the call.",
    ),
})

export type SiteServerChangesInput = z.infer<typeof siteServerChangesSchema>

function contactOf(input: NonNullable<SiteChangesInput["contact"]>): SiteContact {
  const contact: SiteContact = {}
  if (input.address !== null) contact.address = input.address
  if (input.phone !== null) contact.phone = input.phone
  if (input.email !== null) contact.email = input.email
  if (input.hours.length > 0) contact.hours = input.hours
  return contact
}

function navigationOf(input: NonNullable<SiteChangesInput["navigation"]>): SiteNavigation {
  const { headerVariant, footerVariant, ...links } = input
  return { ...links, ...(headerVariant ? { headerVariant } : {}), ...(footerVariant ? { footerVariant } : {}) }
}

/** The tool's input as a change request: null fields become absent ones. */
export function siteChangeRequestOf(input: SiteChangesInput & { serverRoutes?: SiteServerChangesInput["serverRoutes"] }): SiteChangeRequest {
  return {
    ...(input.serverRoutes ? { serverRoutes: input.serverRoutes } : {}),
    siteName: input.siteName,
    navigation: input.navigation && navigationOf(input.navigation),
    contact: input.contact && contactOf(input.contact),
    addPages: input.addPages,
    editPages: input.editPages,
    removePageIds: input.removePageIds,
    addComponents: input.addComponents.map(({ feature, ...component }) => ({ ...component, ...(feature ? { feature } : {}) })),
    editComponents: input.editComponents,
  }
}
