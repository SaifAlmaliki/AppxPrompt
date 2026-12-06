import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import type { ScreenStatus } from "@/lib/agent-protocol"
import {
  CANVAS_FRAME,
  CANVAS_ZOOM,
  canvasFrames,
  fitCanvasView,
  frameKey,
  frameLoadQueue,
  zoomCanvasAt,
} from "@/lib/site-canvas"
import type { PageKind, PlannedPage, ProjectPage, SitePlan } from "@/lib/site-protocol"
import { sitePlanFixture } from "../agent/web/fixtures"

function planned(id: string, path: string, kind: PageKind = "marketing"): PlannedPage {
  return { id, name: id[0].toUpperCase() + id.slice(1), path, purpose: "", keyElements: [], kind, access: "public" }
}

function planOf(pages: PlannedPage[]): SitePlan {
  return { ...sitePlanFixture(), pages }
}

// A plan of its own: home, services and a booking page.
const plan = planOf([planned("home", "/"), planned("services", "/services"), planned("book", "/book", "app")])

function page(id: string, path: string, status: ScreenStatus, code: string | null = "export default function Page() {}"): ProjectPage {
  const position = plan.pages.findIndex((p) => p.id === id)
  return { id, name: id, path, position, kind: "marketing", access: "public", status, filePath: `app/(marketing)${path}/page.tsx`, code }
}

const url = "https://a.vercel.run/appx-enter?t=x&to=%2F"
const builtPages = [page("home", "/", "done"), page("services", "/services", "done"), page("book", "/book", "done")]

describe("canvasFrames", () => {
  it("frames only finished pages, in a row", () => {
    const frames = canvasFrames(plan, [page("home", "/", "done"), page("services", "/services", "generating"), page("book", "/book", "pending", null)], url)
    expect(frames.map((f) => f.src)).toEqual([url, null, null])
    expect(frames.map((f) => f.x)).toEqual([0, 1376, 2752])
    expect(frames.every((f) => f.y === 0)).toBe(true)
    expect(frames.map((f) => f.status)).toEqual(["done", "generating", "pending"])
  })

  it("sends each frame to its page's path", () => {
    const servicesOnly = planOf([planned("services", "/services")])
    expect(canvasFrames(servicesOnly, [page("services", "/services", "done")], url)[0].src).toContain("to=%2Fservices")
  })

  it("shows wireframes only to a viewer, or with no running preview", () => {
    expect(canvasFrames(plan, builtPages, null).every((f) => f.src === null)).toBe(true)
  })

  it("shows the plan's pages, planned, until the built pages match it", () => {
    expect(canvasFrames(plan, [], url).map((f) => [f.pageId, f.status])).toEqual(plan.pages.map((p) => [p.id, "planned"]))
    // Built pages from an older plan don't match this one's ids.
    const frames = canvasFrames(plan, [page("home", "/", "done"), page("services", "/services", "done")], url)
    expect(frames.map((f) => [f.pageId, f.status, f.src])).toEqual(plan.pages.map((p) => [p.id, "planned", null]))
    expect(frames.map((f) => [f.path, f.kind])).toEqual([["/", "marketing"], ["/services", "marketing"], ["/book", "app"]])
  })

  it("shows the built pages when there's no plan", () => {
    expect(canvasFrames(null, builtPages, url).map((f) => f.pageId)).toEqual(["home", "services", "book"])
    expect(canvasFrames(null, [], url)).toEqual([])
  })
})

describe("fitCanvasView", () => {
  it("fits every frame and its label in the padded viewport, centred", () => {
    const v = fitCanvasView(3, { width: 1000, height: 600 })
    expect(v.zoom).toBeCloseTo(904 / 4032)
    expect(v.x).toBeCloseTo(48)
    const height = (CANVAS_FRAME.height + CANVAS_FRAME.label) * v.zoom
    expect(v.y - CANVAS_FRAME.label * v.zoom).toBeCloseTo((600 - height) / 2)
  })

  it("never zooms in past full size", () => {
    expect(fitCanvasView(1, { width: 4000, height: 3000 }).zoom).toBe(CANVAS_ZOOM.max)
  })

  it("starts at full size with nothing to fit", () => {
    expect(fitCanvasView(0, { width: 1000, height: 600 })).toEqual({ x: 0, y: 0, zoom: 1 })
  })
})

describe("zoomCanvasAt", () => {
  it("keeps the point under the cursor still", () => {
    expect(zoomCanvasAt({ x: 0, y: 0, zoom: 0.5 }, 1, 100, 100)).toEqual({ x: -100, y: -100, zoom: 1 })
  })

  it("clamps the zoom", () => {
    expect(zoomCanvasAt({ x: 0, y: 0, zoom: 0.5 }, 9, 0, 0).zoom).toBe(CANVAS_ZOOM.max)
    expect(zoomCanvasAt({ x: 0, y: 0, zoom: 0.5 }, 0.001, 0, 0).zoom).toBe(CANVAS_ZOOM.min)
  })

  it("doesn't jump in when zooming out from a fit below the minimum", () => {
    expect(zoomCanvasAt({ x: 0, y: 0, zoom: 0.03 }, 0.03 / 1.2, 0, 0).zoom).toBe(0.03)
  })
})

describe("frameKey", () => {
  const [frame] = canvasFrames(plan, builtPages, url)

  it("changes when the page's code changes, so a rebuilt page reloads", () => {
    expect(frameKey(frame, "a")).toBe(frameKey(frame, "a"))
    expect(frameKey(frame, "a")).not.toBe(frameKey(frame, "b"))
    expect(frameKey(frame, "export default 1")).not.toBe(frameKey(frame, "export default 2"))
  })

  it("changes with the address, and keeps pages apart", () => {
    const [, other] = canvasFrames(plan, builtPages, url)
    expect(frameKey(frame, "a")).not.toBe(frameKey(other, "a"))
    expect(frameKey(frame, "a")).not.toBe(frameKey({ ...frame, src: `${url}x` }, "a"))
  })
})

describe("frameLoadQueue", () => {
  it("loads one frame at a time, in order", () => {
    expect([...frameLoadQueue(["a", null, "b", "c"], new Set())]).toEqual(["a"])
    expect([...frameLoadQueue(["a", null, "b", "c"], new Set(["a"]))]).toEqual(["a", "b"])
    expect([...frameLoadQueue(["a", "b", "c"], new Set(["a", "b", "c"]))]).toEqual(["a", "b", "c"])
  })

  it("reloads a rebuilt frame without unloading the ones after it", () => {
    expect([...frameLoadQueue(["a2", "b", "c"], new Set(["a", "b", "c"]))].sort()).toEqual(["a2", "b", "c"])
  })
})

describe("SiteCanvas", () => {
  const source = readFileSync("components/workspace/site/site-canvas.tsx", "utf8")

  it("never opens a VM of its own", () => {
    expect(source).not.toMatch(/site-preview["'`]|useSitePreview\(/)
  })

  it("keeps every frame out of reach of the mouse and keyboard", () => {
    expect(source).toContain("inert")
    expect(source).toContain("pointer-events-none")
    expect(source).toContain('loading="lazy"')
    expect(source).toContain('sandbox="allow-scripts allow-same-origin allow-forms allow-popups"')
  })
})
