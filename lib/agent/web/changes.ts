// Planning chat changes to a built website: the plan they leave, which pages move or go, and what each page and
// component that has to be rewritten is asked to do. Nothing here reads or writes the database.

import { componentLabel, COMPONENT_NAME } from "@/lib/agent-protocol"
import { slugify } from "@/lib/agent/changes"
import { normalizeSitePlan, siteComponentProblem, type SitePlanInput, sitePlanTitle } from "@/lib/agent/web/site-plan"
import type { SiteFile } from "@/lib/generated-site/files"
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
}

export type PageMove = { id: string; fromPath: string; toPath: string; fromFile: string; toFile: string }

export type SiteChanges = {
  plan: SitePlan
  removedPageIds: string[]
  /** The files of the removed pages. */
  removedFiles: string[]
  /** Pages whose path or kind changed, so their file moves and links to them follow. */
  moves: PageMove[]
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

function goneNote(page: PlannedPage) {
  return `The ${page.name} page (${page.path}) no longer exists. Remove every link to it.`
}

const unique = (values: string[]) => [...new Set(values)]

/**
 * The plan after `request`, or the one sentence saying why it can't be used, ending with what to do instead.
 * `files` are the site's stored files, for the pages and components that have code. Nothing is saved yet.
 * When only the site name, navigation or contact details change, `pendingChanges` stays as it was: the header,
 * footer and layouts are generated from the plan, so no page is rebuilt and nothing is charged.
 */
export function planSiteChanges(plan: SitePlan, files: SiteFile[], request: SiteChangeRequest, maxPages: number): SiteChanges | string {
  const { addPages, editPages, removePageIds, addComponents, editComponents } = request
  const rebuilds = [addPages, editPages, removePageIds, addComponents, editComponents].some((list) => list.length > 0)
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
  const removed = plan.pages.filter((page) => removedIds.has(page.id))
  const edited = new Map(editPages.filter((page) => !removedIds.has(page.id)).map((page) => [page.id, page]))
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
    added.push({ ...page, id })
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
  for (const page of added) {
    for (const id of linkFrom.get(page.id)!) {
      if (keptById.has(id) && pageCode(id)) addNote(id, `Add a link to ${page.name} (${page.path}).`)
    }
  }
  // Links to a removed page would lead nowhere, so the pages and components that have them change too.
  for (const page of kept) {
    const code = pageCode(page.id)
    if (!code) continue
    for (const gone of removed.filter((other) => linksToPath(code, other.path))) addNote(page.id, goneNote(gone))
  }

  const components = { ...earlierComponents }
  const queueComponent = (name: string, purpose: string, text: string) => {
    const waiting = components[name]?.request
    components[name] = { purpose, request: waiting ? `${waiting}\n${text}` : text }
  }
  for (const component of newComponents) queueComponent(component.name, component.purpose, addComponents.find((c) => c.name === component.name)!.request)
  const componentPurpose = (name: string) => library.find((component) => component.name === name)?.purpose ?? earlierComponents[name]?.purpose ?? ""
  for (const { name, request: text } of editComponents) queueComponent(name, componentPurpose(name), text)
  for (const component of library) {
    const code = stored.get(siteComponentPath(component))
    if (!code) continue
    for (const gone of removed.filter((page) => linksToPath(code, page.path))) queueComponent(component.name, component.purpose, goneNote(gone))
  }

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
        ...(earlier?.failed?.length ? { failed: earlier.failed } : {}),
        added: unique([...(earlier?.added ?? []), ...names(added), ...newNames.map(componentLabel)]),
        updated: unique([
          ...(earlier?.updated ?? []),
          ...names([...edited.keys()].map((id) => nextById.get(id)!)),
          ...editComponents.map((c) => componentLabel(c.name)),
        ]),
        removed: unique([...(earlier?.removed ?? []), ...names(removed)]),
      }
    : earlier

  const { contact: _contact, pendingChanges: _pendingChanges, ...rest } = plan
  return {
    plan: {
      ...rest,
      siteName: checked.siteName,
      pages: checked.pages,
      navigation: checked.navigation,
      ...(checked.contact ? { contact: checked.contact } : {}),
      components: [...library, ...newComponents],
      ...(pendingChanges ? { pendingChanges } : {}),
    },
    removedPageIds: removed.map((page) => page.id),
    removedFiles,
    moves,
  }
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
