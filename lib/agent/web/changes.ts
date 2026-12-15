// Chat changes to a built website: planning them (the plan they leave, which pages move or go, and what each page
// and component that has to be rewritten is asked to do), which reads nothing, and saving them.

import { db } from "@/db"
import { componentLabel, COMPONENT_NAME } from "@/lib/agent-protocol"
import { slugify } from "@/lib/agent/changes"
import { normalizePageAccess, ownerPageProblem } from "@/lib/agent/web/page-access"
import { rewritePreviousCode } from "@/lib/agent/web/pages-store"
import {
  mergeSitePlan,
  normalizePlannedSiteRoutes,
  normalizeSitePlan,
  siteComponentProblem,
  type SitePlanInput,
  sitePlanTitle,
  type SiteServerRouteInput,
} from "@/lib/agent/web/site-plan"
import type { SiteFile } from "@/lib/generated-site/files"
import { changedGeneratedSiteFiles } from "@/lib/generated-site/refresh"
import { deleteSiteFiles, putSiteFiles, readSiteFiles } from "@/lib/generated-site/store"
import { getSiteRunner, type SiteRunner } from "@/lib/site-sandbox/runner"
import { normalizeSiteServerRoutes, siteApiRouteUrl, siteServerRoutePath } from "@/lib/site-server/paths"
import { dropSiteServerRoutes } from "@/lib/site-server/routes-store"
import {
  pageFilePath,
  type PlannedPage,
  siteComponentPath,
  type SiteComponent,
  type SiteContact,
  type SiteNavLink,
  type SiteNavigation,
  type SitePendingChanges,
  type SitePlan,
  type SiteServerRoute,
} from "@/lib/site-protocol"

/** What the person asked to change about a built site. Its theme and design direction change through set_theme. */
export type SiteChangeRequest = {
  siteName: string | null
  /** The complete new header and footer. */
  navigation: SiteNavigation | null
  /** The complete new contact details. */
  contact: SiteContact | null
  /** `linkFrom` holds the ids of the pages that get a link to the new page. */
  addPages: (PlannedPage & { linkFrom: string[] })[]
  /** The complete page. An empty request means only its name, path, kind or access changed. */
  editPages: (PlannedPage & { request: string })[]
  removePageIds: string[]
  addComponents: { name: string; purpose: string; request: string; feature?: string }[]
  editComponents: { name: string; request: string }[]
  /**
   * The site's complete new list of server routes, or absent to keep them. `request` says what to change in an
   * existing route's code; "" for a new one or one that stays as it is.
   */
  serverRoutes?: (SiteServerRouteInput & { request: string })[]
}

export type PageMove = { id: string; fromPath: string; toPath: string; fromFile: string; toFile: string }

export type SiteChanges = {
  plan: SitePlan
  removedPageIds: string[]
  /** The files of the removed pages. */
  removedFiles: string[]
  /** Pages whose path or kind changed, so their file moves and links to them follow. */
  moves: PageMove[]
  /** The server routes the plan dropped, which go with their files. */
  removedServerRoutes?: string[]
  /** The server routes whose access or webhook changed: they lose their code and files, so they're written anew. */
  unbuiltServerRoutes?: string[]
  /**
   * Nothing needs a build: only the site name, navigation or contact details changed, which the generated files
   * carry, so saving costs nothing. Not the same as `pendingChanges` reading as before: after a failed round, a move
   * leaves it looking the same and still needs the build to move the page's row.
   */
  free: boolean
}

/** Treats "Services", "services" and "Services Page" as the same page, in any script. Null when there's nothing to compare. */
function pageKey(value: string) {
  const key = value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-page$/, "")
  return key || null
}

/** The ids slugify falls back to for names without Latin letters, which say nothing about the page. */
const GENERIC_ID = /^screen(-\d+)?$/

function idKey(id: string) {
  return GENERIC_ID.test(id) ? null : pageKey(id)
}

const QUOTE = `["'\`]`

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Whether the code has a string literal linking to `path`: the path itself, with a trailing slash, query or hash. */
export function linksToPath(code: string, path: string): boolean {
  return new RegExp(`(${QUOTE})${escapeRegExp(path)}/?(?:[?#][^"'\`]*)?\\1`).test(code)
}

const PATH_LITERAL = /(["'`])(\/[^"'`\s]*)\1/g

/**
 * Points links at the pages' new paths. `moves` maps an old path to its new one. A string literal equal to an old
 * path moves, and so does one that continues it with "/", "?" or "#": "/services/x?y=1" follows "/services".
 * A literal that is itself a key moves by that key, so a nested page can be kept in place by mapping it to itself.
 */
export function rewriteSiteLinks(code: string, moves: Map<string, string>): string {
  if (moves.size === 0) return code
  const prefixes = [...moves.keys()].filter((path) => path !== "/").sort((a, b) => b.length - a.length)
  return code.replace(PATH_LITERAL, (match, quote: string, literal: string) => {
    const end = literal.search(/[?#]/)
    const path = end === -1 ? literal : literal.slice(0, end)
    const rest = end === -1 ? "" : literal.slice(end)
    const exact = moves.get(path)
    if (exact !== undefined) return `${quote}${exact}${rest}${quote}`
    const from = prefixes.find((prefix) => path.startsWith(`${prefix}/`))
    if (!from) return match
    return `${quote}${moves.get(from)}${path.slice(from.length)}${rest}${quote}`
  })
}

/**
 * What a page or component linking to a removed page is asked to do. Only the current code gets it: the code a page
 * keeps to restore after a failed rebuild keeps such a link, which the quality gate reports once it's restored.
 */
function goneNote(page: PlannedPage) {
  return `The ${page.name} page (${page.path}) no longer exists. Remove every link to it.`
}

const unique = (values: string[]) => [...new Set(values)]

/** What a new list of server routes changes: the routes it leaves, what each queued one is asked, and what goes. */
type SiteRouteChanges = {
  next: SiteServerRoute[]
  /** By path: what to change, or "" to write it from its purpose. */
  queue: Record<string, string>
  added: SiteServerRoute[]
  edited: SiteServerRoute[]
  removed: SiteServerRoute[]
  /** Routes whose access or webhook changed, so their old code mustn't be kept or put back. */
  unbuilt: string[]
}

const sameServices = (a: string[], b: string[]) => a.length === b.length && a.every((slug) => b.includes(slug))

/** What `listed` changes about the plan's server routes, or why it can't be used. Null when it keeps them. */
function siteRouteChanges(
  plan: SitePlan,
  listed: SiteChangeRequest["serverRoutes"],
  services: readonly string[] | null,
): SiteRouteChanges | string | null {
  if (!listed) return null
  const current = plan.serverRoutes ?? []
  const routes = listed.map(({ request: _request, ...route }) => route)
  const next = services ? normalizePlannedSiteRoutes(routes, services) : normalizeSiteServerRoutes(routes.map((route) => ({ ...route, kind: "function" })))
  if (typeof next === "string") return next
  const before = new Map(current.map((route) => [route.path, route]))
  const requests = new Map(listed.map((route) => [siteServerRoutePath(route.id), route.request.trim()]))
  const changes: SiteRouteChanges = { next, queue: {}, added: [], edited: [], removed: [], unbuilt: [] }
  for (const route of next) {
    const old = before.get(route.path)
    const text = requests.get(route.path) ?? ""
    if (!old) {
      changes.added.push(route)
      changes.queue[route.path] = ""
    } else if (old.access !== route.access || (old.webhook === true) !== (route.webhook === true)) {
      // Its access check is its code's first statement, so the old code is never kept for the new access.
      changes.unbuilt.push(route.path)
      changes.edited.push(route)
      changes.queue[route.path] = text
    } else if (text || old.purpose !== route.purpose || !sameServices(old.services, route.services)) {
      changes.edited.push(route)
      changes.queue[route.path] = text
    }
  }
  const kept = new Set(next.map((route) => route.path))
  changes.removed = current.filter((route) => !kept.has(route.path))
  return changes
}

/** What a page or component calling a removed route is asked to do. */
function goneRouteNote(route: SiteServerRoute) {
  return `The server route ${siteApiRouteUrl(route.path)} no longer exists. Remove what calls it, and any control that only did that.`
}

/**
 * The plan after `request`, or the one sentence saying why it can't be used, ending with what to do instead.
 * `files` are the site's stored files, for the pages and components that have code. Nothing is saved yet.
 * When only the site name, navigation or contact details change, `pendingChanges` stays as it was: the header,
 * footer and layouts are generated from the plan, so no page is rebuilt and nothing is charged. `services` holds the
 * registered services' slugs, which a route may use; without it, a route's services aren't checked against them.
 */
export function planSiteChanges(
  plan: SitePlan,
  files: SiteFile[],
  request: SiteChangeRequest,
  maxPages: number,
  options: { services?: readonly string[] } = {},
): SiteChanges | string {
  const { addPages, editPages, removePageIds, addComponents, editComponents } = request
  const routes = siteRouteChanges(plan, request.serverRoutes, options.services ?? null)
  if (typeof routes === "string") return routes
  const changesRoutes = routes !== null && (Object.keys(routes.queue).length > 0 || routes.removed.length > 0)
  const rebuilds = [addPages, editPages, removePageIds, addComponents, editComponents].some((list) => list.length > 0) || changesRoutes
  if (!rebuilds && !request.siteName?.trim() && !request.navigation && !request.contact) {
    return "The request changes nothing. Put in it what the person's latest message asks for."
  }

  const before = new Map(plan.pages.map((page) => [page.id, page]))
  const missing = unique([...editPages.map((page) => page.id), ...removePageIds].filter((id) => !before.has(id)))
  if (missing.length > 0) return `These pages don't exist: ${missing.join(", ")}. Use the ids in the current plan.`
  const home = plan.pages.find((page) => page.path === "/")
  if (home && removePageIds.includes(home.id)) return `The home page at "/" can't be removed. Change it with editPages instead.`
  const homeEdit = home && editPages.find((page) => page.id === home.id)
  if (homeEdit && homeEdit.path !== "/") return `The home page stays at "/", so keep its path and give other pages the new paths.`

  // ---- Components ----
  const library = plan.components
  const earlierComponents = plan.pendingChanges?.components ?? {}
  const knownComponents = new Set([...library.map((component) => component.name), ...Object.keys(earlierComponents)])
  const missingComponents = editComponents.map((c) => c.name).filter((name) => !knownComponents.has(name))
  if (missingComponents.length > 0) {
    return `These components don't exist: ${missingComponents.join(", ")}. Use the names in the current plan, or addComponents for a new one.`
  }
  const newNames = addComponents.map((c) => c.name)
  const badNames = newNames.filter((name, i) => !COMPONENT_NAME.test(name) || knownComponents.has(name) || newNames.indexOf(name) !== i)
  if (badNames.length > 0) {
    return `Can't add ${badNames.join(", ")}. Each new component needs its own PascalCase name, and editComponents changes one the site already has.`
  }
  const componentPaths = new Set(library.map(siteComponentPath))
  const newComponents: SiteComponent[] = []
  for (const { name, purpose, feature } of addComponents) {
    const problem = siteComponentProblem({ name, feature }, plan.collections)
    if (problem) return problem
    const component: SiteComponent = { name, purpose: purpose.trim(), ...(feature ? { feature } : {}) }
    if (!component.purpose) return `Give ${name} a one-sentence purpose.`
    const path = siteComponentPath(component)
    if (componentPaths.has(path)) return `${name}'s file would be ${path}, which another component already has. Pick another name.`
    componentPaths.add(path)
    newComponents.push(component)
  }

  // ---- Pages ----
  const removedIds = new Set(removePageIds)
  // Asked before the kind and access are made to agree, which would make such a page an admin page.
  for (const page of [...editPages.filter((page) => !removedIds.has(page.id)), ...addPages]) {
    const problem = ownerPageProblem(page)
    if (problem) return problem
  }
  const removed = plan.pages.filter((page) => removedIds.has(page.id))
  // A page's kind and access are made to agree first, so an owner page moves into the admin group with its file.
  const edited = new Map(editPages.filter((page) => !removedIds.has(page.id)).map((page) => [page.id, normalizePageAccess(page)]))
  const kept = plan.pages
    .filter((page) => !removedIds.has(page.id))
    .map((page): PlannedPage => {
      const edit = edited.get(page.id)
      if (!edit) return page
      const { request: _request, ...rest } = edit
      return rest
    })

  const taken = new Set(plan.pages.flatMap((page) => [idKey(page.id), pageKey(page.name)]))
  taken.delete(null)
  const takenPaths = new Set([...plan.pages, ...kept].map((page) => page.path))
  const usedIds = new Set(plan.pages.map((page) => page.id))
  const idMap = new Map<string, string>()
  const repeated: string[] = []
  const added: (PlannedPage & { linkFrom: string[] })[] = []
  for (const page of addPages) {
    const base = slugify(page.id || page.name)
    const keys = [idKey(base), pageKey(page.name)].filter((key) => key !== null)
    if (keys.some((key) => taken.has(key)) || takenPaths.has(page.path)) {
      repeated.push(`${page.name} (${page.path})`)
      continue
    }
    keys.forEach((key) => taken.add(key))
    takenPaths.add(page.path)
    let id = base
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`
    usedIds.add(id)
    idMap.set(page.id, id)
    added.push(normalizePageAccess({ ...page, id }))
  }
  if (repeated.length > 0) {
    return `The site already has ${repeated.join(", ")}. Leave ${repeated.length === 1 ? "it" : "them"} out of addPages and only add what the person's latest message asks for. To change an existing page, use editPages.`
  }

  const next = [...kept, ...added.map(({ linkFrom: _linkFrom, ...page }) => page)]
  // A site that's over the limit after a downgrade can still be edited, but not grow.
  if (next.length < 1 || (next.length > maxPages && next.length > plan.pages.length)) {
    return `That leaves ${next.length} pages. A site has between 1 and ${maxPages}.`
  }

  // ---- Navigation ----
  const removedPaths = new Set(removed.map((page) => page.path))
  const nextPaths = new Set(next.map((page) => page.path))
  const keptById = new Map(kept.map((page) => [page.id, page]))
  /** Each kept page by its old path, so a link to it follows its move and its new name. */
  const byOldPath = new Map(kept.map((page) => [before.get(page.id)!.path, { old: before.get(page.id)!, page }]))
  const followCurrent = (link: SiteNavLink): SiteNavLink[] => {
    if (removedPaths.has(link.path)) return []
    const target = byOldPath.get(link.path)
    if (!target) return [link]
    return [{ label: link.label === target.old.name ? target.page.name : link.label, path: target.page.path }]
  }
  // A new navigation may still name a moved page by its old path, or a removed one.
  const followAsked = (link: SiteNavLink): SiteNavLink[] => {
    if (nextPaths.has(link.path)) return [link]
    const target = byOldPath.get(link.path)
    if (target) return [{ ...link, path: target.page.path }]
    return removedPaths.has(link.path) ? [] : [link]
  }
  const follow = request.navigation ? followAsked : followCurrent
  const navigation = request.navigation ?? plan.navigation
  const contact = request.contact ?? plan.contact ?? {}

  // The same rules as a proposed plan: paths, the home page, access, navigation limits and contact details.
  const checked = normalizeSitePlan(
    {
      siteName: request.siteName?.trim() || plan.siteName,
      tagline: plan.tagline,
      summary: plan.summary,
      targetUsers: plan.targetUsers,
      design: { direction: plan.design.direction, themeId: plan.design.themeId },
      pages: next,
      navigation: {
        header: navigation.header.flatMap(follow),
        footer: navigation.footer.flatMap(follow),
        // normalizeSitePlan sets it from the pages: on exactly when one needs signing in to.
        signIn: false,
        // A stored plan's layouts came through normalizeSitePlan, and a new navigation's through the tool's schema.
        headerVariant: (navigation.headerVariant ?? null) as SitePlanInput["navigation"]["headerVariant"],
        footerVariant: (navigation.footerVariant ?? null) as SitePlanInput["navigation"]["footerVariant"],
      },
      contact: { address: contact.address ?? null, phone: contact.phone ?? null, email: contact.email ?? null, hours: contact.hours ?? [] },
      confidence: 100,
      openDecisions: [],
    },
    { maxPages: Math.max(maxPages, next.length), locale: plan.locale },
  )
  if (typeof checked === "string") return checked

  const nextById = new Map(checked.pages.map((page) => [page.id, page]))
  const linkedPaths = new Set([...checked.navigation.header, ...checked.navigation.footer].map((link) => link.path))
  const linkFrom = new Map<string, string[]>()
  for (const page of added) {
    const from = unique(page.linkFrom.map((id) => idMap.get(id) ?? id))
    const unknown = from.filter((id) => !nextById.has(id) || id === page.id)
    if (unknown.length > 0) {
      return `${page.name}'s linkFrom names ${unknown.join(", ")}, which ${unknown.length === 1 ? "isn't a page" : "aren't pages"} of the site. Use the ids of the pages that stay.`
    }
    linkFrom.set(page.id, from)
  }
  const unreachable = added.filter((page) => page.access !== "owner" && !linkedPaths.has(page.path) && linkFrom.get(page.id)!.length === 0)
  if (unreachable.length > 0) {
    return `Nothing links to ${unreachable.map((page) => page.name).join(", ")}, so visitors couldn't open it. Add it to the navigation, or list the pages that should link to it in linkFrom.`
  }

  // ---- Files ----
  const moves: PageMove[] = []
  for (const page of kept) {
    const old = before.get(page.id)!
    const fromFile = pageFilePath(old)
    const toFile = pageFilePath(page)
    if (old.path !== page.path || fromFile !== toFile) moves.push({ id: page.id, fromPath: old.path, toPath: page.path, fromFile, toFile })
  }
  const movedInto = new Set(moves.map((move) => move.toFile))
  const removedFiles = unique(removed.map((page) => pageFilePath(page))).filter((path) => !movedInto.has(path))

  // ---- What each rewrite is asked to do ----
  const stored = new Map(files.map((file) => [file.path, file.content]))
  /** A page's code, under the file it had before these changes. */
  const pageCode = (id: string) => stored.get(pageFilePath(before.get(id)!)) ?? null

  const edits: Record<string, string> = {}
  const addNote = (id: string, note: string) => {
    edits[id] = edits[id] ? `${edits[id]}\n${note}` : note
  }
  for (const page of edited.values()) {
    if (page.request.trim() && pageCode(page.id)) addNote(page.id, page.request.trim())
  }
  // A page with no code yet, a new one among them, is written from its plan, so the link goes in its purpose.
  const purposeNotes = new Map<string, string[]>()
  for (const page of added) {
    for (const id of linkFrom.get(page.id)!) {
      const note = `Add a link to ${page.name} (${page.path}).`
      if (keptById.has(id) && pageCode(id)) addNote(id, note)
      else purposeNotes.set(id, [...(purposeNotes.get(id) ?? []), note])
    }
  }
  // Links to a removed page would lead nowhere, so the pages and components that have them change too. A path a
  // moved page takes over still leads somewhere.
  const gonePages = removed.filter((page) => !nextPaths.has(page.path))
  // So do the pages and components that call a removed server route.
  const goneRoutes = routes?.removed ?? []
  const callsGone = (code: string) => goneRoutes.filter((route) => linksToPath(code, siteApiRouteUrl(route.path)))
  for (const page of kept) {
    const code = pageCode(page.id)
    if (!code) continue
    for (const gone of gonePages.filter((other) => linksToPath(code, other.path))) addNote(page.id, goneNote(gone))
    for (const route of callsGone(code)) addNote(page.id, goneRouteNote(route))
  }

  const components = { ...earlierComponents }
  // A change queued over one a stopped build left mid-check keeps the last verified code, since the stored file may be
  // an attempt that never passed. It's tried again from the start in the next build.
  const queueComponent = (name: string, purpose: string, text: string) => {
    const waiting = Object.hasOwn(components, name) ? components[name] : undefined
    const previousCode = waiting?.rewrite?.previousCode ?? waiting?.previousCode
    components[name] = {
      purpose,
      request: waiting?.request ? `${waiting.request}\n${text}` : text,
      ...(previousCode !== undefined ? { previousCode } : {}),
    }
  }
  for (const component of newComponents) queueComponent(component.name, component.purpose, addComponents.find((c) => c.name === component.name)!.request)
  const componentPurpose = (name: string) => library.find((component) => component.name === name)?.purpose ?? earlierComponents[name]?.purpose ?? ""
  for (const { name, request: text } of editComponents) queueComponent(name, componentPurpose(name), text)
  for (const component of library) {
    const code = stored.get(siteComponentPath(component))
    if (!code) continue
    for (const gone of gonePages.filter((page) => linksToPath(code, page.path))) queueComponent(component.name, component.purpose, goneNote(gone))
    for (const route of callsGone(code)) queueComponent(component.name, component.purpose, goneRouteNote(route))
  }

  // Routes still waiting from an earlier change come first, so this one can build on them.
  const goneRoutePaths = new Set(goneRoutes.map((route) => route.path))
  const serverQueue: Record<string, string> = Object.fromEntries(
    Object.entries(plan.pendingChanges?.serverRoutes ?? {}).filter(([path]) => !goneRoutePaths.has(path)),
  )
  for (const [path, text] of Object.entries(routes?.queue ?? {})) {
    const waiting = Object.hasOwn(serverQueue, path) ? serverQueue[path] : ""
    serverQueue[path] = waiting && text ? `${waiting}\n${text}` : waiting || text
  }
  const purposes = (list: SiteServerRoute[]) => list.map((route) => route.purpose)

  // What's still waiting from an earlier change comes first, so this one can build on it.
  const earlier = plan.pendingChanges
  for (const [id, text] of Object.entries(earlier?.edits ?? {})) {
    if (!removedIds.has(id)) edits[id] = edits[id] ? `${text}\n${edits[id]}` : text
  }

  const names = (pages: PlannedPage[]) => pages.map((page) => page.name)
  const pendingChanges: SitePendingChanges | undefined = rebuilds
    ? {
        edits,
        components,
        ...(Object.keys(serverQueue).length > 0 ? { serverRoutes: serverQueue } : {}),
        ...(earlier?.failed?.length ? { failed: earlier.failed } : {}),
        added: unique([...(earlier?.added ?? []), ...names(added), ...newNames.map(componentLabel), ...purposes(routes?.added ?? [])]),
        updated: unique([
          ...(earlier?.updated ?? []),
          ...names([...edited.keys()].map((id) => nextById.get(id)!)),
          ...editComponents.map((c) => componentLabel(c.name)),
          ...purposes(routes?.edited ?? []),
        ]),
        removed: unique([...(earlier?.removed ?? []), ...names(removed), ...purposes(goneRoutes)]),
      }
    : earlier

  const { contact: _contact, pendingChanges: _pendingChanges, ...rest } = plan
  return {
    plan: {
      ...rest,
      siteName: checked.siteName,
      pages: checked.pages.map((page) => {
        const notes = purposeNotes.get(page.id)
        return notes ? { ...page, purpose: [page.purpose, ...notes].join(" ") } : page
      }),
      navigation: checked.navigation,
      ...(checked.contact ? { contact: checked.contact } : {}),
      components: [...library, ...newComponents],
      ...(routes ? { serverRoutes: routes.next } : {}),
      ...(pendingChanges ? { pendingChanges } : {}),
    },
    removedPageIds: removed.map((page) => page.id),
    removedFiles,
    moves,
    ...(goneRoutes.length > 0 ? { removedServerRoutes: goneRoutes.map((route) => route.path) } : {}),
    ...(routes?.unbuilt.length ? { unbuiltServerRoutes: routes.unbuilt } : {}),
    free: !rebuilds,
  }
}

/**
 * What `rewriteSiteLinks` needs for these moves: each moved page's old path to its new one, and every page still
 * at a path under a moved one mapped to itself, so "/services/pricing" stays put when "/services" moves. A move that
 * only changes the kind keeps its path, so it moves no link.
 */
export function siteLinkMoves(pages: PlannedPage[], moves: PageMove[]): Map<string, string> {
  const links = new Map(moves.filter((move) => move.fromPath !== move.toPath).map((move) => [move.fromPath, move.toPath]))
  const prefixes = [...links.keys()].filter((path) => path !== "/")
  for (const page of pages) {
    if (!links.has(page.path) && prefixes.some((prefix) => page.path.startsWith(`${prefix}/`))) links.set(page.path, page.path)
  }
  return links
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export type ApplySiteChangesDeps = {
  transaction: <T>(run: (tx: Transaction) => Promise<T>) => Promise<T>
  runner: Pick<SiteRunner, "sync" | "remove">
}

export type SavedSiteChanges = {
  plan: SitePlan
  /** The files written: moved pages, pages and components whose links changed, and generated files that differed. */
  put: SiteFile[]
  /** The files deleted: the removed pages' and the moved pages' old ones. */
  removed: string[]
}

function defaultDeps(): ApplySiteChangesDeps {
  return { transaction: (run) => db.transaction(run), runner: getSiteRunner() }
}

/** Plan values the changes never set: the design changes through set_theme and the build steps through the build. */
function savedPlanValues({ design: _design, buildSteps: _buildSteps, backend: _backend, ...plan }: SitePlan): Partial<SitePlan> {
  // Contact details taken out have to go from the stored plan too, which a merge would otherwise keep.
  return { ...plan, contact: plan.contact ?? {} }
}

/**
 * Saves the changes in one transaction: deletes the removed pages' files, moves each moved page's file (every one
 * read first, so two pages can swap paths), points every page's and component's links at the moved paths, merges
 * the plan, and rewrites each generated file whose stored content isn't what the saved plan gives. The page rows
 * are left to the build, which prepares them, with one exception: the code a page keeps to restore after a failed
 * rebuild (`previous_code`) gets the same link rewrite, so a restored page never links to a moved page's old path.
 * Its links to removed pages aren't touched; the quality gate reports them once it's restored. The server routes the
 * plan dropped go with their files, and those whose access changed lose their code, in the same transaction. Then
 * the preview's VM gets the same changes, best effort: a VM that isn't running gets the stored files when it next starts.
 */
export async function applySiteChanges(projectId: string, changes: SiteChanges, deps: ApplySiteChangesDeps = defaultDeps()): Promise<SavedSiteChanges> {
  const { plan, removedFiles, moves } = changes
  const links = siteLinkMoves(plan.pages, moves)
  const droppedRoutes = { removed: changes.removedServerRoutes ?? [], unbuilt: changes.unbuiltServerRoutes ?? [] }
  const routeFiles = [...droppedRoutes.removed, ...droppedRoutes.unbuilt]
  const saved = await deps.transaction(async (tx) => {
    if (routeFiles.length > 0) await dropSiteServerRoutes(projectId, droppedRoutes, tx)
    const codePaths = unique([
      ...removedFiles,
      ...moves.flatMap((move) => [move.fromFile, move.toFile]),
      ...plan.pages.map((page) => pageFilePath(page)),
      ...plan.components.map(siteComponentPath),
    ])
    const stored = new Map((await readSiteFiles(projectId, codePaths, tx)).map((file) => [file.path, file.content]))
    const next = new Map(stored)
    for (const path of removedFiles) next.delete(path)
    const sources = moves.map((move) => ({ move, content: stored.get(move.fromFile) }))
    for (const { move } of sources) next.delete(move.fromFile)
    // A page that was never built leaves its new path empty, even when a removed page's file was there.
    for (const { move, content } of sources) {
      if (content === undefined) next.delete(move.toFile)
      else next.set(move.toFile, content)
    }
    for (const [path, content] of next) next.set(path, rewriteSiteLinks(content, links))

    const put: SiteFile[] = [...next].filter(([path, content]) => stored.get(path) !== content).map(([path, content]) => ({ path, content }))
    const removed = [...stored.keys()].filter((path) => !next.has(path))
    await deleteSiteFiles(projectId, removed, tx)
    if (links.size > 0) await rewritePreviousCode(projectId, (code) => rewriteSiteLinks(code, links), tx)
    const merged = await mergeSitePlan(projectId, savedPlanValues(plan), tx)
    // As a theme save does: compared against what's stored, and only once the build has written the shell.
    put.push(...(await changedGeneratedSiteFiles(projectId, merged, tx)))
    await putSiteFiles(projectId, put, tx)
    return { plan: merged, put, removed }
  })

  // Every file the store no longer has, a stale one at a move's target among them, and the removed and moved
  // pages' files even when the store had none, in case the VM does.
  const written = new Set(saved.put.map((file) => file.path))
  const gone = unique([...removedFiles, ...moves.map((move) => move.fromFile), ...saved.removed, ...routeFiles]).filter((path) => !written.has(path))
  if (gone.length > 0) {
    await deps.runner.remove(projectId, gone).catch((cause) => {
      console.error(`Removing a website's files from its preview failed (${cause instanceof Error ? cause.name : "Error"}).`)
    })
  }
  if (saved.put.length > 0) {
    await deps.runner.sync(projectId, saved.put).catch((cause) => {
      console.error(`Writing a website's files into its preview failed (${cause instanceof Error ? cause.name : "Error"}).`)
    })
  }
  return { ...saved, removed: gone }
}

/**
 * The project's new name once the changes rename the site, as `propose_plan` names it. Null when the owner chose
 * the project's name, or it stays the same.
 */
export function siteChangeTitle(project: { title: string; titleByOwner: boolean }, before: SitePlan, after: SitePlan): string | null {
  if (project.titleByOwner || before.siteName === after.siteName) return null
  const title = sitePlanTitle(after)
  return title && title !== project.title ? title : null
}
