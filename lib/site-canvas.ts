// The website canvas's layout: one desktop-width frame per page, in a grid fitted to the panel. Pure, so the client
// and tests share it.

import type { ScreenStatus } from "@/lib/agent-protocol"
import { DEVICE_WIDTHS, withPreviewPath } from "@/lib/site-preview-protocol"
import type { PageKind, ProjectPage, SitePlan } from "@/lib/site-protocol"

/**
 * A frame's size and the space between frames, in board units, and the height of the name above each frame. The
 * name keeps its size on screen at any zoom, so `label` is in screen pixels.
 */
export const CANVAS_FRAME = { width: DEVICE_WIDTHS.desktop, height: 800, gap: 96, label: 28 } as const
export const CANVAS_ZOOM = { min: 0.05, max: 1, step: 1.2 } as const
/** A frame that hasn't loaded by then stops holding up the next one. */
export const FRAME_LOAD_TIMEOUT_MS = 8000

export type CanvasView = { x: number; y: number; zoom: number }
type Size = { width: number; height: number }

export type CanvasFrame = {
  pageId: string
  name: string
  path: string
  kind: PageKind
  status: ScreenStatus | "planned"
  /** The live page, or null to show its wireframe. */
  src: string | null
  x: number
  y: number
}

/**
 * The built pages when their ids match the plan's in order, otherwise the plan's pages, not built yet. Only a
 * finished page is framed, and only with a preview address: a viewer gets null and so only ever sees wireframes.
 * Frames fill rows of `columns`, each row leaving `labelSpace` board units above its frames for their names.
 */
export function canvasFrames(
  plan: SitePlan | null,
  pages: ProjectPage[],
  previewUrl: string | null,
  columns = Infinity,
  labelSpace: number = CANVAS_FRAME.label
): CanvasFrame[] {
  const builtMatchesPlan =
    pages.length > 0 &&
    (!plan || (pages.length === plan.pages.length && pages.every((p, i) => p.id === plan.pages[i].id)))
  const items: Omit<CanvasFrame, "x" | "y">[] = builtMatchesPlan
    ? pages.map((p) => ({
        pageId: p.id,
        name: p.name,
        path: p.path,
        kind: p.kind,
        status: p.status,
        src: previewUrl && p.status === "done" ? withPreviewPath(previewUrl, p.path) : null,
      }))
    : (plan?.pages ?? []).map((p) => ({ pageId: p.id, name: p.name, path: p.path, kind: p.kind, status: "planned", src: null }))
  const perRow = Math.max(1, columns)
  return items.map((item, i) => ({
    ...item,
    x: (i % perRow) * (CANVAS_FRAME.width + CANVAS_FRAME.gap),
    y: Math.floor(i / perRow) * (CANVAS_FRAME.height + labelSpace + CANVAS_FRAME.gap),
  }))
}

/**
 * The view that shows every frame and its name inside the padded viewport, centred, and never above full size,
 * with the frames in rows of `columns` (one row by default). Not held to the minimum zoom, so many pages still fit.
 */
export function fitCanvasView(count: number, viewport: Size, padding = 48, columns = count): CanvasView {
  const room = { width: viewport.width - padding * 2, height: viewport.height - padding * 2 }
  if (count === 0 || room.width <= 0 || room.height <= 0) return { x: 0, y: 0, zoom: 1 }
  const cols = Math.min(Math.max(1, columns), count)
  const rows = Math.ceil(count / cols)
  const width = cols * CANVAS_FRAME.width + (cols - 1) * CANVAS_FRAME.gap
  // The names take the same height on screen at any zoom; the frames and gaps share what's left.
  const height = rows * CANVAS_FRAME.height + (rows - 1) * CANVAS_FRAME.gap
  const zoom = Math.min(
    room.width / width,
    Math.max(room.height - rows * CANVAS_FRAME.label, 1) / height,
    CANVAS_ZOOM.max
  )
  const onScreen = height * zoom + rows * CANVAS_FRAME.label
  return {
    zoom,
    x: (viewport.width - width * zoom) / 2,
    y: (viewport.height - onScreen) / 2 + CANVAS_FRAME.label,
  }
}

/** How many columns show `count` frames largest in the viewport. On a tie, the wider grid. */
export function canvasColumns(count: number, viewport: Size, padding = 48): number {
  let best = 1
  let bestZoom = -Infinity
  for (let columns = 1; columns <= count; columns++) {
    const { zoom } = fitCanvasView(count, viewport, padding, columns)
    if (zoom >= bestZoom) {
      best = columns
      bestZoom = zoom
    }
  }
  return best
}

/** The space above each row for its names, in board units: the label's screen height at the fitted zoom. */
export function canvasLabelSpace(zoom: number): number {
  return CANVAS_FRAME.label / zoom
}

export type CanvasFit = { view: CanvasView; columns: number; labelSpace: number }

/** The grid and view that show `count` frames largest, fitted to the viewport. */
export function fitCanvas(count: number, viewport: Size, padding = 48): CanvasFit {
  const columns = canvasColumns(count, viewport, padding)
  const view = fitCanvasView(count, viewport, padding, columns)
  return { view, columns, labelSpace: canvasLabelSpace(view.zoom) }
}

/**
 * Whether the board fits itself now: once the viewport has a size, and again only when the set of frames changes.
 * A resize alone keeps the person's pan and zoom, as on the mobile canvas.
 */
export function needsFit(fittedKey: string | null, layoutKey: string, viewportWidth: number): boolean {
  return viewportWidth > 0 && fittedKey !== layoutKey
}

/**
 * Zooms around a point in viewport coordinates, keeping that point still. A view fitted below the minimum can
 * zoom out no further, but doesn't jump in.
 */
export function zoomCanvasAt(view: CanvasView, zoom: number, cx: number, cy: number): CanvasView {
  const next = Math.min(CANVAS_ZOOM.max, Math.max(Math.min(CANVAS_ZOOM.min, view.zoom), zoom))
  return {
    zoom: next,
    x: cx - ((cx - view.x) / view.zoom) * next,
    y: cy - ((cy - view.y) / view.zoom) * next,
  }
}

/** Whether any of a frame, or its name, shows in the viewport. Nothing does before the viewport is measured. */
export function frameInView(frame: Pick<CanvasFrame, "x" | "y">, view: CanvasView, viewport: Size | null): boolean {
  if (!viewport) return false
  const left = view.x + frame.x * view.zoom
  const top = view.y + frame.y * view.zoom - CANVAS_FRAME.label
  const right = view.x + (frame.x + CANVAS_FRAME.width) * view.zoom
  const bottom = view.y + (frame.y + CANVAS_FRAME.height) * view.zoom
  return right > 0 && left < viewport.width && bottom > 0 && top < viewport.height
}

/** A frame's corner radius in board units: round on screen at any zoom, but never more than a small part of it. */
export function frameRadius(zoom: number): number {
  return Math.min(12 / zoom, 96)
}

/** The direction a page is drawn in: the site's own language, whatever the interface's. */
export function siteDirection(plan: Pick<SitePlan, "locale"> | null): "rtl" | "ltr" {
  return plan?.locale === "ar" ? "rtl" : "ltr"
}

/**
 * Whether a click on a frame opens it. The click that ends a drag doesn't; a key press (`detail` 0) always does,
 * even right after one.
 */
export function opensOnClick(detail: number, panned: boolean): boolean {
  return detail === 0 || !panned
}

/** A short FNV-1a hash of a page's code. */
export function codeHash(code: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < code.length; i++) {
    hash ^= code.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${code.length.toString(36)}.${(hash >>> 0).toString(36)}`
}

function keyOf(frame: Pick<CanvasFrame, "pageId" | "src">, hash: string): string {
  return `${frame.pageId}|${frame.src ?? ""}|${hash}`
}

/** What a frame is keyed on: a page whose code or address changed gets a new frame, so a rebuilt page reloads. */
export function frameKey(frame: Pick<CanvasFrame, "pageId" | "src">, code: string | null): string {
  return keyOf(frame, code === null ? "" : codeHash(code))
}

/**
 * `frameKey`, remembering each page's last hash. While a build streams one page's code, the others' code is the
 * same string as before, so comparing it is instant and nothing is hashed again.
 */
export function frameKeyer(hash: (code: string) => string = codeHash) {
  const cache = new Map<string, { code: string; hash: string }>()
  return (frame: Pick<CanvasFrame, "pageId" | "src">, code: string | null): string => {
    if (code === null) return keyOf(frame, "")
    let entry = cache.get(frame.pageId)
    if (entry?.code !== code) {
      entry = { code, hash: hash(code) }
      cache.set(frame.pageId, entry)
    }
    return keyOf(frame, entry.hash)
  }
}

/**
 * The framed pages that may load now: those already loaded, and the first one waiting that's in view. One at a
 * time, in order, and only what the person can see, so the canvas never asks the preview server for many pages at
 * once while it's building.
 */
export function frameLoadQueue(
  keys: (string | null)[],
  loaded: ReadonlySet<string>,
  inView: boolean[] = keys.map(() => true)
): Set<string> {
  const allowed = new Set<string>()
  let waiting = false
  keys.forEach((key, i) => {
    if (key === null) return
    if (loaded.has(key)) allowed.add(key)
    else if (!waiting && inView[i]) {
      allowed.add(key)
      waiting = true
    }
  })
  return allowed
}
