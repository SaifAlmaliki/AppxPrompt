// The website canvas's layout: one desktop-width frame per page, in a row. Pure, so the client and tests share it.

import type { ScreenStatus } from "@/lib/agent-protocol"
import { DEVICE_WIDTHS, withPreviewPath } from "@/lib/site-preview-protocol"
import type { PageKind, ProjectPage, SitePlan } from "@/lib/site-protocol"

/** A frame's size, the space between frames, and the space above each for its name. */
export const CANVAS_FRAME = { width: DEVICE_WIDTHS.desktop, height: 800, gap: 96, label: 28 } as const
export const CANVAS_ZOOM = { min: 0.05, max: 1, step: 1.2 } as const

export type CanvasView = { x: number; y: number; zoom: number }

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
 */
export function canvasFrames(plan: SitePlan | null, pages: ProjectPage[], previewUrl: string | null): CanvasFrame[] {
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
  return items.map((item, i) => ({ ...item, x: i * (CANVAS_FRAME.width + CANVAS_FRAME.gap), y: 0 }))
}

/** The view that shows every frame and its label inside the padded viewport, centred, and never above full size. */
export function fitCanvasView(count: number, viewport: { width: number; height: number }, padding = 48): CanvasView {
  const width = count * CANVAS_FRAME.width + Math.max(count - 1, 0) * CANVAS_FRAME.gap
  const height = CANVAS_FRAME.height + CANVAS_FRAME.label
  const room = { width: viewport.width - padding * 2, height: viewport.height - padding * 2 }
  if (count === 0 || room.width <= 0 || room.height <= 0) return { x: 0, y: 0, zoom: 1 }
  // Not held to the minimum: a long row of pages still fits whole.
  const zoom = Math.min(room.width / width, room.height / height, CANVAS_ZOOM.max)
  return {
    zoom,
    x: (viewport.width - width * zoom) / 2,
    y: (viewport.height - height * zoom) / 2 + CANVAS_FRAME.label * zoom,
  }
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

/** A short FNV-1a hash of a page's code. */
function codeHash(code: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < code.length; i++) {
    hash ^= code.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${code.length.toString(36)}.${(hash >>> 0).toString(36)}`
}

/** What a frame is keyed on: a page whose code or address changed gets a new frame, so a rebuilt page reloads. */
export function frameKey(frame: Pick<CanvasFrame, "pageId" | "src">, code: string | null): string {
  return `${frame.pageId}|${frame.src ?? ""}|${code === null ? "" : codeHash(code)}`
}

/**
 * The framed pages that may load now: those already loaded, and the first one waiting. One at a time, in order,
 * so a canvas of ten pages never asks the preview server for ten pages at once while it's building.
 */
export function frameLoadQueue(keys: (string | null)[], loaded: ReadonlySet<string>): Set<string> {
  const allowed = new Set<string>()
  let waiting = false
  for (const key of keys) {
    if (key === null) continue
    if (loaded.has(key)) allowed.add(key)
    else if (!waiting) {
      allowed.add(key)
      waiting = true
    }
  }
  return allowed
}
