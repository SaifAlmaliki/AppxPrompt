// The website plan's rules: the schema the web planner proposes with, and the checks that turn a proposal into a
// saved SitePlan or a sentence the planner can act on. Server only.

import { and, eq, sql } from "drizzle-orm"
import { z } from "zod"

import { db, projects } from "@/db"
import { BACKEND_SERVICE, COMPONENT_NAME, type DataCollection } from "@/lib/agent-protocol"
import { MAX_SERVER_ROUTES, slugify } from "@/lib/agent/changes"
import { isAdminPath, normalizePageAccess, ownerPageProblem } from "@/lib/agent/web/page-access"
import { DIRECTION_IDS, DIRECTION_SHELL, normalizeSiteDesign } from "@/lib/generated-site/directions"
import { isSafeSitePath } from "@/lib/generated-site/files"
import { SITE_SIGN_IN_PATH } from "@/lib/generated-site/generate/backend"
import { RESERVED_TYPE_NAMES } from "@/lib/generated-site/generate/data"
import { GENERATED_SITE_PATHS } from "@/lib/generated-site/site-files"
import { FOOTER_VARIANTS, HEADER_NAV_LIMITS, HEADER_VARIANTS, type HeaderVariant } from "@/lib/generated-site/generate/shell"
import { SECTION_LIBRARY, SITE_TEMPLATE_EXPORTS, UI_KIT } from "@/lib/generated-site/sections"
import { isWebPlatform, MAX_PROJECT_NAME_LENGTH } from "@/lib/projects"
import { normalizeSiteServerRoutes } from "@/lib/site-server/paths"
import {
  isReservedPageSegment,
  isSitePlan,
  PAGE_ACCESS,
  PAGE_KINDS,
  PAGE_PATH,
  type PlannedPage,
  type SiteComponent,
  siteComponentPath,
  type SiteContact,
  type SiteNavLink,
  type SiteNavigation,
  type SitePlan,
  type SiteServerRoute,
} from "@/lib/site-protocol"

/**
 * Whether a site's visitors can sign in. While they can't, a plan may not have signed-in pages. A plan with one also
 * has the public sign-in page at SITE_SIGN_IN_PATH, and its header then links there.
 */
export const SITE_VISITOR_ACCOUNTS: boolean = true

/** The refusal of a signed-in page while sites have no visitor accounts. */
export const VISITOR_SIGN_IN_COMING = "Visitor sign-in is coming in a later update, so make this page public or leave it out."

export const MAX_HEADER_LINKS = 6
export const MAX_FOOTER_LINKS = 12

/** The most header links a plan may have with this header layout: its desktop limit, within MAX_HEADER_LINKS. */
export function headerLinkLimit(variant: HeaderVariant): number {
  return Math.min(MAX_HEADER_LINKS, HEADER_NAV_LIMITS[variant])
}

/** The header layouts that hold fewer links, e.g. "5 with the split header". */
const TIGHTER_HEADERS = HEADER_VARIANTS.filter((variant) => headerLinkLimit(variant) < MAX_HEADER_LINKS)
  .map((variant) => `${headerLinkLimit(variant)} with the ${variant} header`)
  .join(", ")

/** The longest contact details a plan keeps. A longer one is dropped, not cut. */
export const CONTACT_LIMITS = { address: 200, phone: 40, email: 254, hoursLines: 7, hoursLine: 80 } as const
const { address: MAX_ADDRESS, phone: MAX_PHONE, email: MAX_EMAIL, hoursLines: MAX_HOURS_LINES, hoursLine: MAX_HOURS_LINE } =
  CONTACT_LIMITS
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const navLinkSchema = z.object({
  label: z.string().describe("Short link text, e.g. 'Treatments'"),
  path: z.string().describe("The path of a planned page, e.g. '/services'"),
})

const pageSchema = z.object({
  id: z.string().describe("Unique kebab-case slug, e.g. 'services'"),
  name: z.string().describe("Page name, e.g. 'Treatments'"),
  path: z
    .string()
    .describe(
      "The URL path: '/' for the home page, otherwise up to 3 lowercase kebab-case segments like '/services' or '/about/team'. No [params], and never starting with api, appx or appx-anything, _next or opengraph-image.",
    ),
  purpose: z.string().describe("One sentence on what a visitor does here"),
  keyElements: z.array(z.string()).describe("3 to 6 concrete sections or elements with real content"),
  kind: z
    .enum(PAGE_KINDS)
    .describe(
      `marketing (public pages about the business), app (pages people use, like booking${SITE_VISITOR_ACCOUNTS ? " or an account" : ""}) or admin (the owner's pages)`,
    ),
  access: z
    .enum(PAGE_ACCESS)
    .describe(
      SITE_VISITOR_ACCOUNTS
        ? "Who can open it: marketing pages are public, app pages public or signed-in, admin pages owner (with a path starting /admin)"
        : "Who can open it: marketing and app pages are public, admin pages owner (with a path starting /admin). Sites have no visitor sign-in yet, so never signed-in.",
    ),
})

// No min/max/regex constraints: not every model behind CloudHike accepts them
// in strict tool schemas. `normalizeSitePlan` checks the rules itself instead.
export const sitePlanSchema = z.object({
  siteName: z.string().describe("The business's or site's name"),
  tagline: z.string().describe("One line describing the business"),
  summary: z.string().describe("2 to 3 sentences: what the site is for and what visitors do on it"),
  targetUsers: z.string().describe("Who the site is for"),
  design: z.object({
    direction: z.enum(DIRECTION_IDS).describe("The design direction that suits the business"),
    themeId: z.string().describe("The id of one of the direction's themes"),
  }),
  pages: z.array(pageSchema).describe("The site's pages in build order, exactly one of them the home page at '/'"),
  navigation: z.object({
    header: z
      .array(navLinkSchema)
      .describe(
        `The header's links, at most ${MAX_HEADER_LINKS}${TIGHTER_HEADERS ? ` (${TIGHTER_HEADERS})` : ""}. Never an owner page.`,
      ),
    footer: z.array(navLinkSchema).describe(`The footer's links, at most ${MAX_FOOTER_LINKS}. Never an owner page.`),
    signIn: z
      .boolean()
      .describe(
        SITE_VISITOR_ACCOUNTS
          ? `Whether the header shows a sign-in link. It's saved as true exactly when the plan has a signed-in page, which then needs a public app page at "${SITE_SIGN_IN_PATH}".`
          : "Whether the header should show a sign-in link. Sites can't have accounts yet, so it's always saved as false.",
      ),
    headerVariant: z
      .enum(HEADER_VARIANTS)
      .nullable()
      .describe("The header layout, or null for the direction's own: bar, centered (two-tier masthead) or split"),
    footerVariant: z.enum(FOOTER_VARIANTS).nullable().describe("The footer layout, or null for the direction's own"),
  }),
  contact: z
    .object({
      address: z.string().nullable().describe("The business's address, or null"),
      phone: z.string().nullable().describe("The business's phone number, or null"),
      email: z.string().nullable().describe("The business's email address, or null"),
      hours: z.array(z.string()).describe("Opening hours, one line each, e.g. 'Mon–Fri 8–6'. Empty when not given."),
    })
    .describe("The business's own contact details, only as the person gave them. Never invent any: leave them null."),
  confidence: z
    .number()
    .describe("How sure you are, from 0 to 100, that this plan is what they want: the pages, what each is for, and the design."),
  openDecisions: z
    .array(z.string())
    .describe("Choices still open that would change the pages or what they do. Empty when none. At most 5, each under 200 characters."),
})

export type SitePlanInput = z.infer<typeof sitePlanSchema>

/** A server function as the planner plans it, with the integrations on. Its file follows from its id. */
export const siteServerRouteSchema = z.object({
  id: z.string().describe("Short kebab-case id, e.g. 'book-slot'. The route answers on /api/<id>. Never 'appx' or starting 'appx-'."),
  purpose: z.string().describe("One plain sentence on what it does and what it returns"),
  services: z.array(z.string()).describe("Slugs of the registered services it uses, plus 'backend' if it reads or saves the site's data"),
  access: z.enum(PAGE_ACCESS).describe("Who can call it: public (anyone), signed-in (a signed-in visitor) or owner (the owner, for admin pages). It answers POST only."),
  webhook: z.boolean().describe("True only for a payment provider's webhook, such as Stripe's events, which must be public. False for every other route."),
})

export type SiteServerRouteInput = z.infer<typeof siteServerRouteSchema>

/** The plan schema with the site's server functions, which propose_plan takes with the integrations on. */
export const siteServerPlanSchema = sitePlanSchema.extend({
  serverRoutes: z
    .array(siteServerRouteSchema)
    .describe("Server functions the pages call. Empty unless a feature holds a key, sees other people's records, takes payment or accepts a public form."),
})

const MAX_ROUTE_PURPOSE = 300

/**
 * The planned server functions as they'll be saved, or the first reason they can't be. `services` holds the slugs of
 * the registered services, which a route may use beside the site's own data.
 */
export function normalizePlannedSiteRoutes(input: SiteServerRouteInput[], services: readonly string[]): SiteServerRoute[] | string {
  if (input.length > MAX_SERVER_ROUTES) return `A site has at most ${MAX_SERVER_ROUTES} server functions.`
  const routes = normalizeSiteServerRoutes(input.map((route) => ({ ...route, kind: "function" })))
  if (typeof routes === "string") return routes
  for (const route of routes) {
    if (route.purpose.length > MAX_ROUTE_PURPOSE) return `The purpose of ${route.id} must be at most ${MAX_ROUTE_PURPOSE} characters.`
    const unknown = route.services.find((slug) => slug !== BACKEND_SERVICE && !services.includes(slug))
    if (unknown) return `Register ${unknown} with register_service before planning a server function that uses it.`
  }
  return routes
}

type InputPage = SitePlanInput["pages"][number]

function pathProblem(page: InputPage): string | null {
  if (!PAGE_PATH.test(page.path)) {
    return `Page "${page.name}" has the path "${page.path}". A path is "/" or up to 3 lowercase kebab-case segments like "/services" or "/about/team", with no [params], groups or special folders.`
  }
  const first = page.path.split("/")[1]
  if (isReservedPageSegment(first)) {
    return `Page "${page.name}" has the path "${page.path}", but the site keeps paths starting "/${first}" for itself. Pick another path.`
  }
  return null
}

function accessProblem(page: InputPage): string | null {
  if (page.kind === "marketing" && page.access !== "public") {
    return `"${page.path}" is a marketing page, so its access must be public.`
  }
  if (page.kind === "admin" && page.access !== "owner") return `"${page.path}" is an admin page, so its access must be owner.`
  if (page.kind === "admin" && !isAdminPath(page.path)) {
    return `"${page.path}" is an admin page, so its path must be "/admin" or start with "/admin/".`
  }
  if (page.kind === "app" && page.access === "owner") {
    return `"${page.path}" is an app page, so its access must be ${SITE_VISITOR_ACCOUNTS ? "public or signed-in" : "public"}. The owner's pages are admin pages.`
  }
  if (page.access === "signed-in" && !SITE_VISITOR_ACCOUNTS) return `"${page.path}": ${VISITOR_SIGN_IN_COMING}`
  return null
}

function navLinks(
  links: SitePlanInput["navigation"]["header"],
  place: "header" | "footer",
  pages: Map<string, PlannedPage>,
  limit: number,
  limitNote: string,
): SiteNavLink[] | string {
  const result: SiteNavLink[] = []
  for (const link of links) {
    const page = pages.get(link.path)
    if (!page) return `The ${place} links to "${link.path}", which isn't a planned page. Link only to the planned pages' paths.`
    if (page.access === "owner") return `The ${place} links to "${link.path}", an owner page. Owner pages never appear in the header or footer.`
    if (result.some((other) => other.path === link.path)) continue
    result.push({ label: link.label.trim() || page.name, path: link.path })
  }
  if (result.length > limit) return `The ${place} has ${result.length} links. It has at most ${limit}${limitNote}, so keep the most useful.`
  return result
}

function contactOf(input: SitePlanInput["contact"]): SiteContact | null {
  const field = (value: string | null, max: number) => {
    const trimmed = value?.trim() ?? ""
    return trimmed !== "" && trimmed.length <= max ? trimmed : null
  }
  const contact: SiteContact = {}
  const address = field(input.address, MAX_ADDRESS)
  const phone = field(input.phone, MAX_PHONE)
  const email = field(input.email, MAX_EMAIL)
  if (address) contact.address = address
  if (phone) contact.phone = phone
  if (email && EMAIL.test(email)) contact.email = email
  const hours = input.hours
    .map((line) => line.trim())
    .filter((line) => line !== "" && line.length <= MAX_HOURS_LINE)
    .slice(0, MAX_HOURS_LINES)
  if (hours.length > 0) contact.hours = hours
  return Object.keys(contact).length > 0 ? contact : null
}

/** Tidies a proposed site plan, or returns why it can't be used. */
export function normalizeSitePlan(input: SitePlanInput, opts: { maxPages: number; locale: "en" | "ar" }): SitePlan | string {
  if (input.pages.length < 1 || input.pages.length > opts.maxPages) {
    return `The plan has ${input.pages.length} pages. Plan between 1 and ${opts.maxPages}.`
  }
  const proposed = input.pages.map(normalizePageAccess)
  for (const page of proposed) {
    const problem = pathProblem(page)
    if (problem) return problem
  }
  const homes = proposed.filter((page) => page.path === "/")
  if (homes.length !== 1) return `The plan needs exactly one page at "/", the home page; it has ${homes.length}.`
  if (homes[0].kind !== "marketing" || homes[0].access !== "public") {
    return `The home page at "/" must be a public marketing page.`
  }
  const paths = new Set<string>()
  for (const page of proposed) {
    if (paths.has(page.path)) return `Two pages have the path "${page.path}". Give each page its own path.`
    paths.add(page.path)
  }
  for (const [i, page] of proposed.entries()) {
    const problem = ownerPageProblem(input.pages[i]) ?? accessProblem(page)
    if (problem) return problem
  }
  // The header's sign-in link and SignedInOnly both lead to the sign-in page.
  const signIn = proposed.some((page) => page.access === "signed-in")
  if (signIn) {
    const signInPage = proposed.find((page) => page.path === SITE_SIGN_IN_PATH)
    if (!signInPage) {
      return `The plan has signed-in pages, so it needs a public app page at "${SITE_SIGN_IN_PATH}" where visitors sign in or create an account: the header's sign-in link and every signed-in page lead there. Add it.`
    }
    if (signInPage.kind !== "app" || signInPage.access !== "public") {
      return `"${SITE_SIGN_IN_PATH}" is where visitors sign in, so it's an app page with public access.`
    }
  }

  const used = new Set<string>()
  const pages: PlannedPage[] = proposed.map((page) => {
    const base = slugify(page.id || page.name)
    let id = base
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`
    used.add(id)
    return { ...page, id }
  })
  const byPath = new Map(pages.map((page) => [page.path, page]))

  const design = normalizeSiteDesign({ direction: input.design.direction, themeId: input.design.themeId })
  const { headerVariant, footerVariant } = input.navigation
  const layout = headerVariant ?? DIRECTION_SHELL[design.direction].header
  const header = navLinks(
    input.navigation.header,
    "header",
    byPath,
    headerLinkLimit(layout),
    headerLinkLimit(layout) < MAX_HEADER_LINKS ? ` with the ${layout} header` : "",
  )
  if (typeof header === "string") return header
  const footer = navLinks(input.navigation.footer, "footer", byPath, MAX_FOOTER_LINKS, "")
  if (typeof footer === "string") return footer

  // The header links to the sign-in page exactly when a page needs signing in to, whatever the proposal says.
  const navigation: SiteNavigation = { header, footer, signIn }
  if (headerVariant) navigation.headerVariant = headerVariant
  if (footerVariant) navigation.footerVariant = footerVariant

  const contact = contactOf(input.contact)
  return {
    siteName: input.siteName,
    tagline: input.tagline,
    summary: input.summary,
    targetUsers: input.targetUsers,
    design,
    pages,
    navigation,
    ...(contact ? { contact } : {}),
    collections: [],
    components: [],
    serverRoutes: [],
    locale: opts.locale,
  }
}

/** A component's kebab-case feature folder, such as "booking". */
const COMPONENT_FEATURE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Names a component can't take: the template's sections, kit parts and their exports, and the types pages use. */
const TAKEN_COMPONENT_NAMES: ReadonlySet<string> = new Set([
  ...SECTION_LIBRARY.map((entry) => entry.name),
  ...UI_KIT.map((entry) => entry.name),
  ...Object.values(SITE_TEMPLATE_EXPORTS).flat(),
  ...RESERVED_TYPE_NAMES,
  "Link",
  "SignedInOnly",
])

/**
 * Why a site component can't be planned, or null: it needs a PascalCase name that no template part or record type
 * has, and a kebab-case feature that keeps its file out of the template's own folders.
 */
export function siteComponentProblem(component: Pick<SiteComponent, "name" | "feature">, collections: DataCollection[]): string | null {
  const { name, feature = "shared" } = component
  if (!COMPONENT_NAME.test(name)) return `"${name}" isn't a component name. Use PascalCase, such as "RatingStars".`
  // A page imports a record type and a component alike, so neither may have the other's name.
  const recordTypes = collections.flatMap((collection) => [collection.typeName, `New${collection.typeName}`])
  if (TAKEN_COMPONENT_NAMES.has(name) || recordTypes.includes(name)) {
    return `"${name}" is already the name of a part of the site's template or of a record type. Pick another name.`
  }
  if (!COMPONENT_FEATURE.test(feature)) return `${name}'s feature "${feature}" isn't a kebab-case folder name, such as "booking" or "shared".`
  // A "ui" or "sections" feature would land in the template's own folders, and an "appx" one among the generated files.
  const path = siteComponentPath({ name, feature })
  if (!isSafeSitePath(path)) return `${name}'s feature "${feature}" is one of the template's own folders. Use another.`
  if (GENERATED_SITE_PATHS(path)) return `${name}'s feature "${feature}" is a folder AppxPrompt generates. Use another.`
  return null
}

/** The project name a plan gives its website: the site name, tidied to fit a project name. Null when it's empty. */
export function sitePlanTitle(plan: Pick<SitePlan, "siteName">): string | null {
  const title = plan.siteName.trim().replace(/\s+/g, " ").slice(0, MAX_PROJECT_NAME_LENGTH).trim()
  return title || null
}

/** Changes these top-level values of the saved site plan and leaves the rest, such as a theme switched meanwhile. */
export async function mergeSitePlan(
  projectId: string,
  changes: Partial<SitePlan>,
  tx?: Parameters<Parameters<typeof db.transaction>[0]>[0],
): Promise<SitePlan> {
  const [project] = await (tx ?? db)
    .update(projects)
    .set({ plan: sql`${projects.plan} || ${JSON.stringify(changes)}::jsonb` })
    .where(and(eq(projects.id, projectId), eq(projects.platform, "web")))
    .returning({ platform: projects.platform, plan: projects.plan })
  if (!project || !isWebPlatform(project.platform) || !isSitePlan(project.plan)) {
    throw new Error("Only a website's plan can be merged as a site plan.")
  }
  return project.plan
}
