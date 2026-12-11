// The preview's element inspector, which instrumentation-client.ts loads in next dev only. In edit mode it picks the
// page's elements by their source stamps (data-af-source, written only into the preview VM's copy) for the AppxPrompt
// workspace that frames the page, and it tries the workspace's instant themes on the page.
//
// It hears only the parent window at the parent origin, the generated lib/site-hosts.json's first frame ancestor, and
// posts only to that origin. Without one, or when the page isn't framed, it does nothing.

import hosts from "../lib/site-hosts.json"
import {
  acceptFromParent,
  INSPECTOR_CHANNEL,
  type InspectedSiteElement,
  type InspectorMessage,
  parentOriginFrom,
  type SiteRect,
  type WorkspaceMessage,
} from "./inspector-protocol"

type Outgoing<M = InspectorMessage> = M extends unknown ? Omit<M, "channel"> : never
type ThemeMessage = Extract<WorkspaceMessage, { type: "theme" }>

const SOURCE_SELECTOR = "[data-af-source]"
const MAX_LABEL = 60
/**
 * How long a selection that's lost its element is kept while the page may be drawing it again. A save writes its file
 * unstamped for a moment, and next dev hot-reloads that, before the stamped copy comes.
 */
export const SELECTION_GRACE_MS = 15_000

// The page must not react to anything while its elements are being picked.
const BLOCKED_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "touchstart",
  "touchend",
  "dblclick",
  "auxclick",
  "contextmenu",
  "keyup",
  "keypress",
]

let parentOrigin: string | null = null
let started = false
/** Whether the page has loaded and hydrated: until then, the workspace's messages wait in `queued`. */
let live = false
const queued: WorkspaceMessage[] = []
let lastPath: string | null = null

let enabled = false
let selected: HTMLElement | null = null
let selectedSource: string | null = null
let selectedVersion: string | null = null
let lastRect: SiteRect | null = null
/** When the selection lost its element, or null while it has one. */
let lostAt: number | null = null
let tracking = 0
let hoverBox: HTMLElement | null = null
let selectionBox: HTMLElement | null = null
let hovered: HTMLElement | null = null
let hoverFrame = 0
let lastHoverSource: string | null = null

let themeVariables: string[] = []
let modeBefore: { dark: boolean; colorScheme: string } | null = null

function post(message: Outgoing) {
  if (parentOrigin === null) return
  window.parent.postMessage({ channel: INSPECTOR_CHANNEL, ...message }, parentOrigin)
}

// ---------- Location ----------

function postLocation(path: string) {
  if (path === lastPath) return
  lastPath = path
  post({ type: "location", path })
}

/** Reports a navigation to `url` (relative or absolute); one off the page's origin is ignored. */
export function reportLocation(url: string) {
  // Before then, `ready` carries the page's path.
  if (!live) return
  let target: URL
  try {
    target = new URL(url, location.href)
  } catch {
    return
  }
  if (target.origin === location.origin) postLocation(target.pathname + target.search)
}

// ---------- Picking ----------

// The workspace's selection colours, not the site's.
function makeBox(selection: boolean) {
  const box = document.createElement("div")
  const tag = document.createElement("span")
  box.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;display:none;border-radius:3px;${
    selection ? "border:2px solid #7c3aed;background:rgba(124,58,237,.08)" : "border:2px dashed rgba(124,58,237,.7)"
  }`
  tag.style.cssText =
    "position:absolute;left:-2px;bottom:100%;margin-bottom:3px;padding:2px 7px;border-radius:6px;background:#7c3aed;color:#fff;font:600 13px/18px -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap"
  box.append(tag)
  document.body.append(box)
  return box
}

function tagOf(source: string) {
  return source.slice(source.lastIndexOf(":") + 1)
}

function toRect(element: HTMLElement): SiteRect {
  const { x, y, width, height } = element.getBoundingClientRect()
  return { x, y, width, height }
}

function placeBox(box: HTMLElement | null, element: HTMLElement | null) {
  if (!box) return
  if (!element) {
    box.style.display = "none"
    return
  }
  const rect = element.getBoundingClientRect()
  box.style.display = "block"
  box.style.left = `${rect.left}px`
  box.style.top = `${rect.top}px`
  box.style.width = `${rect.width}px`
  box.style.height = `${rect.height}px`
  const tag = box.firstElementChild as HTMLElement
  tag.textContent = tagOf(element.dataset.afSource ?? "")
  // An element at the very top keeps its tag inside the frame.
  tag.style.bottom = rect.top < 26 ? "auto" : "100%"
  tag.style.top = rect.top < 26 ? "3px" : "auto"
  tag.style.marginLeft = rect.top < 26 ? "5px" : "0"
}

function pickable(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>(SOURCE_SELECTOR) : null
}

function matchingElements(source: string) {
  return document.querySelectorAll<HTMLElement>(`[data-af-source="${CSS.escape(source)}"]`)
}

/** The element with `source` drawn nearest to `rect`, such as the same row of a list drawn again; else the first. */
function nearestMatch(source: string, rect: SiteRect | null): HTMLElement | undefined {
  const matches = [...matchingElements(source)]
  if (!rect) return matches[0]
  let nearest = matches[0]
  let best = Number.POSITIVE_INFINITY
  for (const match of matches) {
    const { x, y, width, height } = toRect(match)
    const distance = Math.abs(x - rect.x) + Math.abs(y - rect.y) + Math.abs(width - rect.width) + Math.abs(height - rect.height)
    if (distance < best) {
      best = distance
      nearest = match
    }
  }
  return nearest
}

function inspect(element: HTMLElement): InspectedSiteElement {
  const source = element.dataset.afSource ?? ""
  return {
    source,
    version: element.dataset.afVersion ?? "",
    tag: tagOf(source),
    rect: toRect(element),
    // innerText keeps the breaks between blocks that textContent runs together.
    label: (element.innerText || element.textContent || "").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL),
    instances: matchingElements(source).length,
    hasParent: Boolean(element.parentElement?.closest(SOURCE_SELECTOR)),
  }
}

function select(element: HTMLElement | null) {
  selected = element
  selectedSource = element?.dataset.afSource ?? null
  selectedVersion = element?.dataset.afVersion ?? null
  lastRect = element && toRect(element)
  lostAt = null
  placeBox(selectionBox, element)
  placeBox(hoverBox, null)
  post({ type: "element-selected", element: element && inspect(element) })
  cancelAnimationFrame(tracking)
  if (element) tracking = requestAnimationFrame(track)
}

/**
 * Keeps the outline on the element as it scrolls, resizes or is drawn again. Drawn again (a fast refresh of its
 * file), it's found by its source, and a new version is reported as a new selection. While it can't be found, the
 * selection is kept, unoutlined, for SELECTION_GRACE_MS before it's dropped.
 */
function track() {
  if (!selectedSource) return
  if (!selected?.isConnected || !selected.dataset.afSource) {
    const again = nearestMatch(selectedSource, lastRect)
    if (!again) {
      lostAt ??= Date.now()
      if (Date.now() - lostAt >= SELECTION_GRACE_MS) return select(null)
      selected = null
      placeBox(selectionBox, null)
      tracking = requestAnimationFrame(track)
      return
    }
    selected = again
    if (lostAt !== null) {
      lostAt = null
      placeBox(selectionBox, again)
    }
  }
  if (selected.dataset.afSource !== selectedSource || selected.dataset.afVersion !== selectedVersion) return select(selected)
  const rect = toRect(selected)
  if (
    !lastRect ||
    rect.x !== lastRect.x ||
    rect.y !== lastRect.y ||
    rect.width !== lastRect.width ||
    rect.height !== lastRect.height
  ) {
    lastRect = rect
    placeBox(selectionBox, selected)
    post({ type: "element-moved", rect })
  }
  tracking = requestAnimationFrame(track)
}

/** At most once a frame, and only when the hovered stamp changes. */
function reportHover() {
  hoverFrame = 0
  const source = hovered?.dataset.afSource ?? null
  if (source === lastHoverSource) return
  lastHoverSource = source
  post({ type: "hover", element: hovered && source ? { source, tag: tagOf(source), rect: toRect(hovered) } : null })
}

function swallow(event: Event) {
  event.preventDefault()
  event.stopImmediatePropagation()
}

function onPointerMove(event: Event) {
  hovered = pickable(event.target)
  placeBox(hoverBox, hovered === selected ? null : hovered)
  if (!hoverFrame) hoverFrame = requestAnimationFrame(reportHover)
}

function onClick(event: Event) {
  swallow(event)
  const element = pickable(event.target)
  // An unstamped spot only clears a selection there is.
  if (element || selected || selectedSource) select(element)
}

function onKeyDown(event: KeyboardEvent) {
  swallow(event)
  if (event.key === "Escape") post({ type: "edit-escape" })
}

// Scrolling stays on, to reach what's further down. Pinching would zoom the whole workspace from in here.
function onWheel(event: WheelEvent) {
  if (event.ctrlKey || event.metaKey) event.preventDefault()
}

function clearSelection() {
  if (selected || selectedSource) select(null)
}

function setEditMode(next: boolean) {
  if (enabled === next) return
  enabled = next
  const method = next ? "addEventListener" : "removeEventListener"
  // On the window while capturing, so these come before the page's own listeners.
  for (const type of BLOCKED_EVENTS) window[method](type, swallow, true)
  window[method]("click", onClick, true)
  window[method]("keydown", onKeyDown as EventListener, true)
  window[method]("pointermove", onPointerMove, true)
  if (next) {
    window.addEventListener("wheel", onWheel, { capture: true, passive: false })
    hoverBox ??= makeBox(false)
    selectionBox ??= makeBox(true)
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    document.documentElement.style.cursor = "crosshair"
  } else {
    window.removeEventListener("wheel", onWheel, { capture: true })
    document.documentElement.style.cursor = ""
    cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    hovered = null
    lastHoverSource = null
    placeBox(hoverBox, null)
    clearSelection()
  }
}

function selectParent() {
  const parent = selected?.parentElement?.closest<HTMLElement>(SOURCE_SELECTOR)
  if (parent) select(parent)
}

// ---------- Themes ----------

/** Sets the theme's variables and mode on the page; null puts back what the site had. */
function applyTheme({ variables, mode }: ThemeMessage) {
  const root = document.documentElement
  for (const name of themeVariables) if (!variables || !Object.hasOwn(variables, name)) root.style.removeProperty(name)
  themeVariables = variables ? Object.keys(variables) : []
  for (const [name, value] of Object.entries(variables ?? {})) root.style.setProperty(name, value)
  if (mode === null) {
    if (modeBefore) {
      root.classList.toggle("dark", modeBefore.dark)
      root.style.colorScheme = modeBefore.colorScheme
      modeBefore = null
    }
    return
  }
  modeBefore ??= { dark: root.classList.contains("dark"), colorScheme: root.style.colorScheme }
  root.style.colorScheme = mode
  root.classList.toggle("dark", mode === "dark")
}

// ---------- Start ----------

function apply(message: WorkspaceMessage) {
  switch (message.type) {
    case "edit-mode":
      return setEditMode(message.enabled)
    case "select-parent":
      return selectParent()
    case "clear-selection":
      return clearSelection()
    case "theme":
      return applyTheme(message)
  }
}

function onMessage(event: MessageEvent) {
  const message = acceptFromParent(event, { origin: parentOrigin, window: window.parent })
  if (!message) return
  if (live) apply(message)
  else queued.push(message)
}

/** Once React has hydrated (after load, plus a frame): says it's ready, then applies what came meanwhile, in order. */
function goLive() {
  requestAnimationFrame(() => {
    live = true
    lastPath = location.pathname + location.search
    post({ type: "ready", path: lastPath })
    for (const message of queued.splice(0)) apply(message)
  })
}

/**
 * Starts the inspector once, when the page is framed and lib/site-hosts.json names a parent origin it can trust.
 * Before the page has hydrated it posts nothing and changes nothing on the page, so React never meets its boxes,
 * styles or classes; `ready` says it has.
 */
export function startInspector(): void {
  if (started) return
  started = true
  const origin = parentOriginFrom(hosts)
  if (window.parent === window || origin === null) return
  parentOrigin = origin
  window.addEventListener("message", onMessage)
  window.addEventListener("popstate", () => reportLocation(location.href))
  if (document.readyState === "complete") goLive()
  else window.addEventListener("load", goLive, { once: true })
}
