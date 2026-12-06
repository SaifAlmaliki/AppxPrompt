import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"

import type { ScreenStatus } from "@/lib/agent-protocol"
import {
  CANVAS_FRAME,
  CANVAS_ZOOM,
  FRAME_LOAD_TIMEOUT_MS,
  canvasColumns,
  canvasFrames,
  fitCanvas,
  fitCanvasView,
  frameInView,
  frameKey,
  frameKeyer,
  frameLoadQueue,
  frameRadius,
  needsFit,
  opensOnClick,
  siteDirection,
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
    // The label keeps its size on screen, so its space is reserved in screen pixels.
    const height = CANVAS_FRAME.height * v.zoom + CANVAS_FRAME.label
    expect(v.y - CANVAS_FRAME.label).toBeCloseTo((600 - height) / 2)
  })

  it("never zooms in past full size", () => {
    expect(fitCanvasView(1, { width: 4000, height: 3000 }).zoom).toBe(CANVAS_ZOOM.max)
  })

  it("starts at full size with nothing to fit", () => {
    expect(fitCanvasView(0, { width: 1000, height: 600 })).toEqual({ x: 0, y: 0, zoom: 1 })
  })
})

describe("the fitted grid", () => {
  const room = { width: 662, height: 750 }
  const many = Array.from({ length: 10 }, (_, i) => planned(`page-${i}`, `/page-${i}`))

  /** Every frame's box on screen, its label included. */
  function screenBoxes(count: number) {
    const fit = fitCanvas(count, room)
    const frames = canvasFrames(planOf(many.slice(0, count)), [], null, fit.columns, fit.labelSpace)
    const { x, y, zoom } = fit.view
    return {
      fit,
      frames,
      boxes: frames.map((f) => ({
        left: x + f.x * zoom,
        right: x + (f.x + CANVAS_FRAME.width) * zoom,
        labelTop: y + f.y * zoom - CANVAS_FRAME.label,
        top: y + f.y * zoom,
        bottom: y + (f.y + CANVAS_FRAME.height) * zoom,
      })),
    }
  }

  it("picks the column count that shows the frames largest", () => {
    for (const count of [1, 2, 3, 4, 6, 10]) {
      const best = canvasColumns(count, room)
      for (let c = 1; c <= count; c++) {
        expect(fitCanvasView(count, room, 48, best).zoom).toBeGreaterThanOrEqual(fitCanvasView(count, room, 48, c).zoom)
      }
    }
  })

  it("shows four pages as two by two, and ten in three columns, in a 662×750 panel", () => {
    expect(canvasColumns(4, room)).toBe(2)
    expect(fitCanvas(4, room).view.zoom).toBeCloseTo(0.213, 2)
    // Two columns would be 12%: five rows of labels kept at screen size cost more height than a third column costs width.
    expect(canvasColumns(10, room)).toBe(3)
    expect(fitCanvas(10, room).view.zoom).toBeCloseTo(0.14, 2)
    expect(fitCanvasView(10, room, 48, 2).zoom).toBeCloseTo(0.117, 2)
  })

  it("keeps a wide panel's few pages in a row", () => {
    expect(canvasColumns(3, { width: 2400, height: 700 })).toBe(3)
    expect(canvasFrames(plan, [], null).map((f) => f.y)).toEqual([0, 0, 0])
  })

  it("lays the frames out in rows of the chosen columns", () => {
    const { frames, fit } = screenBoxes(4)
    const pitch = CANVAS_FRAME.height + fit.labelSpace + CANVAS_FRAME.gap
    expect(frames.map((f) => [f.x, f.y])).toEqual([
      [0, 0],
      [1376, 0],
      [0, pitch],
      [1376, pitch],
    ])
  })

  it("never lets a label reach the frame above it, at the fitted zoom", () => {
    for (const count of [4, 10]) {
      const { boxes, fit } = screenBoxes(count)
      for (let i = fit.columns; i < boxes.length; i++) {
        const above = boxes[i - fit.columns]
        expect(boxes[i].top - above.bottom).toBeGreaterThanOrEqual(CANVAS_FRAME.label)
        expect(boxes[i].labelTop).toBeGreaterThan(above.bottom)
      }
    }
  })

  it("fits every frame and label inside the padded panel", () => {
    for (const count of [1, 4, 10]) {
      const { boxes } = screenBoxes(count)
      expect(Math.min(...boxes.map((b) => b.left))).toBeGreaterThanOrEqual(48 - 0.01)
      expect(Math.max(...boxes.map((b) => b.right))).toBeLessThanOrEqual(room.width - 48 + 0.01)
      expect(Math.min(...boxes.map((b) => b.labelTop))).toBeGreaterThanOrEqual(48 - 0.01)
      expect(Math.max(...boxes.map((b) => b.bottom))).toBeLessThanOrEqual(room.height - 48 + 0.01)
    }
  })
})

describe("needsFit", () => {
  it("fits once the panel has a size, then again only when the pages change", () => {
    expect(needsFit(null, "a|b", 0)).toBe(false)
    expect(needsFit(null, "a|b", 600)).toBe(true)
    // A resize alone keeps the person's pan and zoom.
    expect(needsFit("a|b", "a|b", 800)).toBe(false)
    expect(needsFit("a|b", "a|b|c", 800)).toBe(true)
  })
})

describe("frameInView", () => {
  const viewport = { width: 600, height: 400 }
  const frame = { x: 1376, y: 0 }

  it("tells whether any of a frame shows in the panel", () => {
    expect(frameInView(frame, { x: 0, y: 0, zoom: 0.25 }, viewport)).toBe(true)
    expect(frameInView(frame, { x: 0, y: 0, zoom: 1 }, viewport)).toBe(false)
    expect(frameInView(frame, { x: -1000, y: 0, zoom: 1 }, viewport)).toBe(true)
    expect(frameInView(frame, { x: -1000, y: -900, zoom: 1 }, viewport)).toBe(false)
    expect(frameInView(frame, { x: 0, y: 0, zoom: 0.25 }, null)).toBe(false)
  })
})

describe("frameRadius", () => {
  it("keeps the corners round on screen, up to a cap", () => {
    expect(frameRadius(1) * 1).toBeCloseTo(12)
    expect(frameRadius(0.2) * 0.2).toBeCloseTo(12)
    expect(frameRadius(0.05)).toBe(96)
  })
})

describe("siteDirection", () => {
  it("follows the site's language, not the interface's", () => {
    expect(siteDirection({ ...plan, locale: "ar" })).toBe("rtl")
    expect(siteDirection(plan)).toBe("ltr")
    expect(siteDirection(null)).toBe("ltr")
  })
})

describe("opensOnClick", () => {
  it("ignores the click that ends a drag, but never a key press", () => {
    expect(opensOnClick(1, false)).toBe(true)
    expect(opensOnClick(1, true)).toBe(false)
    expect(opensOnClick(0, true)).toBe(true)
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

describe("frameKeyer", () => {
  const [home, services] = canvasFrames(plan, builtPages, url)

  it("hashes a page's code once, until that page's code changes", () => {
    const hash = vi.fn((code: string) => `h${code.length}`)
    const key = frameKeyer(hash)
    const homeCode = "export default function Home() {}"
    const servicesCode = "export default function Services() {}"
    key(home, homeCode)
    key(services, servicesCode)
    // Another page's code streaming in, many times over.
    for (let i = 0; i < 5; i++) key(home, homeCode)
    expect(hash).toHaveBeenCalledTimes(2)
    expect(key(home, `${homeCode} `)).not.toBe(key(home, homeCode))
    expect(hash).toHaveBeenCalledTimes(4)
  })

  it("gives the same keys as frameKey", () => {
    const key = frameKeyer()
    expect(key(home, "a")).toBe(frameKey(home, "a"))
    expect(key(home, null)).toBe(frameKey(home, null))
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

  it("gives a turn only to a frame in view, and keeps the ones already loaded", () => {
    expect([...frameLoadQueue(["a", "b", "c"], new Set(), [false, true, true])]).toEqual(["b"])
    expect([...frameLoadQueue(["a", "b", "c"], new Set(["a"]), [false, false, true])]).toEqual(["a", "c"])
    expect([...frameLoadQueue(["a", "b"], new Set(), [false, false])]).toEqual([])
  })

  it("lets a frame that never loads hold the queue only briefly", () => {
    expect(FRAME_LOAD_TIMEOUT_MS).toBeLessThanOrEqual(10_000)
    expect(FRAME_LOAD_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000)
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

  it("opens a frame from the keyboard after a drag, and lays a page out in the site's direction", () => {
    expect(source).toContain("opensOnClick(event.detail, panned.current)")
    expect(source).toContain("siteDirection(plan)")
    expect(source).toContain("needsFit(fittedKey.current, layoutKey")
  })
})
