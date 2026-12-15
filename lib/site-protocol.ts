// Types shared by the website agent (server) and the website workspace (client).
// Client-safe: the only runtime import is DIRECTION_IDS.

import type { ChatMessage, DataCollection, PlannedServerRoute, ScreenStatus } from "@/lib/agent-protocol"
import type { AppBackend } from "@/lib/backend-protocol"
import { DIRECTION_IDS, type DirectionId } from "@/lib/generated-site/directions"

export const PAGE_KINDS = ["marketing", "app", "admin"] as const
export type PageKind = (typeof PAGE_KINDS)[number]

export const PAGE_ACCESS = ["public", "signed-in", "owner"] as const
export type PageAccess = (typeof PAGE_ACCESS)[number]

export const SITE_LOCALES = ["en", "ar"] as const
export type SiteLocale = (typeof SITE_LOCALES)[number]

export type PlannedPage = {
  /** kebab-case slug. */
  id: string
  name: string
  /** The URL path, e.g. "/" or "/bookings/[bookingId]". Matches SITE_PAGE_PATH. */
  path: string
  purpose: string
  keyElements: string[]
  kind: PageKind
  access: PageAccess
}

export type SiteNavLink = { label: string; path: string }

export type SiteNavigation = {
  header: SiteNavLink[]
  footer: SiteNavLink[]
  signIn: boolean
  /** A header layout from SECTION_LIBRARY. Absent means the direction's default. */
  headerVariant?: string
  /** A footer layout from SECTION_LIBRARY. Absent means the direction's default. */
  footerVariant?: string
}

export type SiteDesign = { direction: DirectionId; themeId: string; mode: "light" | "dark" }

/** The business's own details, as the owner gave them: what the site footer's `contact` shows. */
export type SiteContact = { address?: string; phone?: string; email?: string; hours?: string[] }

/** A piece of UI that pages share. Its code lives in site_files, so `code` stays unset. */
export type SiteComponent = {
  /** PascalCase, e.g. "BookingCard". */
  name: string
  purpose: string
  code?: string
  /** The kebab-case feature folder it belongs to, e.g. "booking". Absent means "shared". */
  feature?: string
}

/** What a generated site needs to reach its backend. Safe to ship inside the site. */
export type SiteBackend = AppBackend

/**
 * A website's server function: a POST route at `app/api/<id>/route.ts` (the path always comes from the id). Its
 * access takes the page values, and websites have no agent routes. `webhook` marks a public route another service
 * calls with a signed body (such as Stripe's events), which the server checker holds to the webhook rules.
 */
export type SiteServerRoute = Omit<PlannedServerRoute, "access" | "kind"> & { kind: "function"; access: PageAccess; webhook?: true }

/** A component change that's written and being checked: its code before, the pages it passed on, and its fixes so far. */
export type SiteComponentRewrite = { previousCode: string; checked: string[]; fixRounds: number }

/**
 * A component to write or change. `failedBuild` is the build it last failed in, which doesn't try it again.
 * `previousCode` is its last verified code when the stored file may be an attempt that never passed, kept when a
 * change is queued again over one being checked: the next write starts from it, and a failure puts it back.
 */
export type SitePendingComponent = { purpose: string; request: string; rewrite?: SiteComponentRewrite; failedBuild?: string; previousCode?: string }

/**
 * A server route or helper a round of changes saved: the request it was given, its code before the round, and for a
 * route the self-test of that code, which it gets back with it.
 */
export type SiteServerBuilt = {
  request: string
  previousCode: string | null
  previousSelfTest?: { status: "passed" | "failed" | "skipped"; detail: string | null } | null
}

/** A round of chat changes to a built site, until it's done. */
export type SitePendingChanges = {
  /** What to change about each page that has code, by page id. */
  edits: Record<string, string>
  /** The site's own components to write or change, by name. */
  components?: Record<string, SitePendingComponent>
  /** Components that couldn't be changed, which stay as they were. */
  failed?: string[]
  /**
   * The pages this round's build finished, by page id, with the edit each was given ("" for a new page), until the
   * round ends: a page the quality gate then blames gets its old code back and its edit again.
   */
  built?: Record<string, string>
  /** The server routes to write or change, by path: what to change, or "" to write one from its purpose. */
  serverRoutes?: Record<string, string>
  /**
   * The server routes and helpers this round's build saved, by path, with the request each was given and the code it
   * had before (null when the round made it), until the round ends: one the quality gate then blames gets that code
   * back, or goes when it had none.
   */
  serverBuilt?: Record<string, SiteServerBuilt>
  added: string[]
  updated: string[]
  removed: string[]
}

/**
 * The build's whole-site steps that have finished: the generated foundation files and the site's shell.
 * `backendBuild` is the build whose finish has given its backend setup a step of its own.
 */
export type SiteBuildSteps = { foundation: boolean; shell: boolean; backendBuild?: string }

export type SitePlan = {
  siteName: string
  tagline: string
  summary: string
  targetUsers: string
  design: SiteDesign
  pages: PlannedPage[]
  navigation: SiteNavigation
  contact?: SiteContact
  collections: DataCollection[]
  components: SiteComponent[]
  serverRoutes: SiteServerRoute[]
  pendingChanges?: SitePendingChanges
  backend?: SiteBackend
  /** Set once the planner asked the owner to connect a backend, so the workspace keeps reminding them. */
  backendNeeded?: boolean
  buildSteps?: SiteBuildSteps
  locale: SiteLocale
}

/** Where a page is in its build: written, checked against the running site, design-reviewed, finished. */
export const PAGE_STAGES = ["write", "check", "review", "done"] as const
export type PageStage = (typeof PAGE_STAGES)[number]

/** One page of a website project, as the workspace shows it. `id` is the page id. */
export type ProjectPage = {
  id: string
  name: string
  path: string
  position: number
  kind: PageKind
  access: PageAccess
  status: ScreenStatus
  filePath: string
  code: string | null
}

export type SiteChatMessage = Omit<ChatMessage, "plan"> & { plan?: SitePlan | null }

/** The quality gate's commands, in the order they run. */
export type GateStep = "format" | "lint" | "types" | "tests" | "build"
export type GateFailure = {
  step: GateStep
  output: string
  /** The pages the failure was blamed on, saved by the build's finish before it fails them, so a finish run again agrees. */
  blamedPageIds?: string[]
  /** The server routes and helpers it was blamed on, saved with blamedPageIds: siteServerBlame. */
  blamedServer?: { routes: string[]; helpers: string[] }
}

/** The file a build step is writing right now. `streamId` is what its `code-delta` events carry. */
export type SiteWritingFile = { path: string; streamId: string; name: string; kind: "page" | "component" }

function kebabName(name: string): string {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
}

/** A shared component's file: "BookingForm" in "booking" is "components/booking/booking-form.tsx". */
export function siteComponentPath(component: Pick<SiteComponent, "name" | "feature">): string {
  return `components/${component.feature ?? "shared"}/${kebabName(component.name)}.tsx`
}

/** What a component's streamed code is filed under. Page ids are kebab slugs, so this never matches one. */
export function siteComponentStreamId(name: string): string {
  return `component:${name}`
}

export const ROUTE_GROUPS: Record<PageKind, "(marketing)" | "(app)" | "(admin)"> = {
  marketing: "(marketing)",
  app: "(app)",
  admin: "(admin)",
}

/**
 * A path the planner may give a page: "/" or one to three kebab-case segments, with no `[param]` yet. This also
 * refuses Next's special folders: `(group)`, `@slot`, `_private` and catch-alls.
 */
export const PAGE_PATH = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*){0,2})?$/

/** First path segments the site keeps for its own routes. */
export const RESERVED_PAGE_SEGMENTS = ["api", "appx", "appx-enter", "appx-internal", "_next"] as const

/** Extensionless routes the shell writes at the site's root: app/opengraph-image.tsx is served at /opengraph-image. */
export const SHELL_ROUTE_SEGMENTS = ["opengraph-image"] as const

/**
 * Whether a page's first path segment belongs to the site itself. Every `appx` or `appx-*` segment is kept for the
 * preview's own routes, since the front gate turns away anything starting "/appx-internal", even "/appx-internals".
 */
export function isReservedPageSegment(segment: string): boolean {
  return (
    (RESERVED_PAGE_SEGMENTS as readonly string[]).includes(segment) ||
    /^appx(?:-|$)/.test(segment) ||
    (SHELL_ROUTE_SEGMENTS as readonly string[]).includes(segment)
  )
}

/** "/" or one or more segments, each a kebab-case name or `[param]`. */
export const SITE_PAGE_PATH = /^\/$|^(?:\/(?:[a-z0-9][a-z0-9-]*|\[[a-z][A-Za-z0-9]*\]))+$/

/** The page's file: "/about" in marketing is "app/(marketing)/about/page.tsx". */
export function pageFilePath(page: Pick<PlannedPage, "path" | "kind">): string {
  if (!SITE_PAGE_PATH.test(page.path)) throw new Error(`Invalid page path: ${page.path}`)
  if (!Object.hasOwn(ROUTE_GROUPS, page.kind)) throw new Error(`Invalid page kind: ${page.kind}`)
  const group = ROUTE_GROUPS[page.kind]
  return page.path === "/" ? `app/${group}/page.tsx` : `app/${group}${page.path}/page.tsx`
}

/** The template's own component folders, which a planned component never lands in. */
const TEMPLATE_COMPONENT_FOLDERS = ["components/ui/", "components/sections/"]

export type SiteFileOwner = { kind: "page"; page: PlannedPage } | { kind: "component"; name: string }

/**
 * The plan's page or component whose file `path` is, the only files a person may edit by hand. Null for anything
 * else: the generated files (the layout shell among them), the template's files and paths the plan doesn't have.
 */
export function siteFileOwner(plan: SitePlan, path: string): SiteFileOwner | null {
  if (typeof path !== "string" || path === "") return null
  for (const page of plan.pages ?? []) {
    let file: string
    try {
      file = pageFilePath(page)
    } catch {
      continue
    }
    if (file === path) return { kind: "page", page }
  }
  if (TEMPLATE_COMPONENT_FOLDERS.some((folder) => path.startsWith(folder))) return null
  const component = (plan.components ?? []).find((candidate) => siteComponentPath(candidate) === path)
  return component ? { kind: "component", name: component.name } : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** Whether a stored plan is a website's plan rather than an app's. */
export function isSitePlan(plan: unknown): plan is SitePlan {
  if (!isRecord(plan)) return false
  const { design, navigation } = plan
  return (
    typeof plan.siteName === "string" &&
    isRecord(design) &&
    (DIRECTION_IDS as readonly unknown[]).includes(design.direction) &&
    Array.isArray(plan.pages) &&
    Array.isArray(plan.collections) &&
    Array.isArray(plan.components) &&
    Array.isArray(plan.serverRoutes) &&
    isRecord(navigation) &&
    Array.isArray(navigation.header) &&
    (SITE_LOCALES as readonly unknown[]).includes(plan.locale)
  )
}
