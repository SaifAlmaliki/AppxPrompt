"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { CircleDashedIcon, LayoutGridIcon, MaximizeIcon, MinusIcon, PlusIcon, XIcon } from "lucide-react"

import { useActivityText } from "@/hooks/use-activity-text"
import { useSiteBackendSync } from "@/hooks/use-site-backend-sync"
import { useSiteThemeFrame } from "@/hooks/use-site-theme"
import type { Activity } from "@/lib/agent-protocol"
import {
  CANVAS_FRAME,
  CANVAS_ZOOM,
  FRAME_LOAD_TIMEOUT_MS,
  canvasFrames,
  fitCanvas,
  frameInView,
  frameKeyer,
  frameLoadQueue,
  frameRadius,
  needsFit,
  opensOnClick,
  siteDirection,
  zoomCanvasAt,
  type CanvasFrame,
  type CanvasView,
} from "@/lib/site-canvas"
import type { ProjectPage, SitePlan } from "@/lib/site-protocol"
import type { SiteThemeFrames } from "@/lib/site-theme-frames"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { PageWireframe } from "@/components/workspace/site/page-wireframe"

/** How far a press moves before it pans, so a click on a frame still opens it. */
const PAN_THRESHOLD = 4

/** The board's dots, as far apart as the mobile canvas's, and doubled when zoomed out so they never turn to a haze. */
function dotSpacing(zoom: number) {
  let spacing = 22 * zoom
  while (spacing < 11) spacing *= 2
  return spacing
}

type Pan = { pointerId: number; startX: number; startY: number; origin: CanvasView; panning: boolean }

/**
 * Every page of the website side by side on a board, as the mobile canvas shows an app's screens: a finished page
 * as a live frame, scaled down and out of reach, and the rest as wireframes. Every frame is the owner's one preview
 * address at another path, so the canvas starts nothing of its own; a viewer gets no address and sees wireframes.
 */
export function SiteCanvas({
  plan,
  pages,
  previewUrl,
  activity,
  onOpenPage,
  themeFrames,
  themeSwitcher,
  syncing = false,
}: {
  plan: SitePlan | null
  pages: ProjectPage[]
  /** The running preview's address, or null for a viewer or while it isn't running. */
  previewUrl: string | null
  /** Whether each live frame loads its data again every few seconds, as the Preview tab's does while building. */
  syncing?: boolean
  /** The agent's current activity, shown while there's nothing to draw yet. */
  activity: Activity | null
  onOpenPage: (page: Pick<ProjectPage, "path">) => void
  /** The owner's instant theme, which each live frame is put on. */
  themeFrames?: SiteThemeFrames | null
  /** The owner's theme switcher, across the top of the board. */
  themeSwitcher?: React.ReactNode
}) {
  const t = useTranslations("canvas")
  const tSite = useTranslations("workspace.site.canvas")
  const viewportRef = React.useRef<HTMLDivElement>(null)
  const siteDir = siteDirection(plan)
  // The grid is chosen only when the board fits itself, so a resize never reflows it.
  const [grid, setGrid] = React.useState({ columns: Infinity, labelSpace: CANVAS_FRAME.label as number })
  const frames = React.useMemo(
    () => canvasFrames(plan, pages, previewUrl, grid.columns, grid.labelSpace),
    [plan, pages, previewUrl, grid]
  )
  // Each page's code is hashed once per change: another page's code streaming in doesn't hash it again.
  const [keyFor] = React.useState(() => frameKeyer())
  const keys = React.useMemo(() => {
    const codeById = new Map(pages.map((p) => [p.id, p.code]))
    return frames.map((frame) => (frame.src ? keyFor(frame, codeById.get(frame.pageId) ?? null) : null))
  }, [frames, pages, keyFor])
  const layoutKey = frames.map((f) => f.pageId).join("|")
  const count = frames.length

  const [view, setView] = React.useState<CanvasView>({ x: 0, y: 0, zoom: 1 })
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null)
  const [panning, setPanning] = React.useState(false)
  const pan = React.useRef<Pan | null>(null)
  const panned = React.useRef(false)

  // Frames load one at a time, and only those in view; a frame whose code changed gets a new key, so it loads again.
  const [settled, setSettled] = React.useState<ReadonlySet<string>>(() => new Set())
  const loadable = frameLoadQueue(
    keys,
    settled,
    frames.map((frame) => frameInView(frame, view, size))
  )
  const settle = React.useCallback((key: string) => {
    setSettled((current) => (current.has(key) ? current : new Set(current).add(key)))
  }, [])

  const fit = React.useCallback(() => {
    const el = viewportRef.current
    if (!el || el.clientWidth === 0) return
    const next = fitCanvas(count, { width: el.clientWidth, height: el.clientHeight })
    setView(next.view)
    setGrid((current) =>
      current.columns === next.columns && current.labelSpace === next.labelSpace
        ? current
        : { columns: next.columns, labelSpace: next.labelSpace }
    )
  }, [count])

  // Fit once the viewport has a size, and again only when the set of pages changes, as the mobile canvas does.
  const fittedKey = React.useRef<string | null>(null)
  React.useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = el
      setSize((current) => (current?.width === width && current.height === height ? current : { width, height }))
      if (!needsFit(fittedKey.current, layoutKey, width)) return
      fittedKey.current = layoutKey
      fit()
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [fit, layoutKey])

  // Wheel pans the board; Ctrl/⌘ + wheel (and trackpad pinch) zooms. Native, because React's wheel listener is passive.
  React.useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    function onWheel(event: WheelEvent) {
      event.preventDefault()
      if (event.ctrlKey || event.metaKey) {
        const rect = el!.getBoundingClientRect()
        setView((v) => zoomCanvasAt(v, v.zoom * Math.exp(-event.deltaY * 0.01), event.clientX - rect.left, event.clientY - rect.top))
      } else {
        setView((v) => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }))
      }
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  function zoomFromCenter(factor: number) {
    const el = viewportRef.current
    if (el) setView((v) => zoomCanvasAt(v, v.zoom * factor, el.clientWidth / 2, el.clientHeight / 2))
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 && event.button !== 1) return
    panned.current = false
    pan.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origin: view, panning: false }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const current = pan.current
    if (!current || current.pointerId !== event.pointerId) return
    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    if (!current.panning) {
      if (Math.hypot(dx, dy) < PAN_THRESHOLD) return
      // Captured only once it's a drag: a capture from the press would take the frame's click with it.
      current.panning = true
      panned.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
      setPanning(true)
    }
    setView({ ...current.origin, x: current.origin.x + dx, y: current.origin.y + dy })
  }

  function endPan() {
    pan.current = null
    setPanning(false)
  }

  const open = React.useCallback(
    (frame: CanvasFrame, event: React.MouseEvent) => {
      // A drag that started on a frame pans the board, and doesn't open the page; Enter or Space always does.
      if (!opensOnClick(event.detail, panned.current)) return
      onOpenPage({ path: frame.path })
    },
    [onOpenPage]
  )

  // A frame reached with the keyboard is brought into view, across and down.
  const reveal = React.useCallback((frame: CanvasFrame) => {
    const el = viewportRef.current
    if (!el) return
    setView((v) => {
      const left = v.x + frame.x * v.zoom
      const right = left + CANVAS_FRAME.width * v.zoom
      const top = v.y + frame.y * v.zoom - CANVAS_FRAME.label
      const bottom = v.y + (frame.y + CANVAS_FRAME.height) * v.zoom
      const x = left >= 0 && right <= el.clientWidth ? v.x : el.clientWidth / 2 - (frame.x + CANVAS_FRAME.width / 2) * v.zoom
      const y =
        top >= 0 && bottom <= el.clientHeight
          ? v.y
          : (el.clientHeight + CANVAS_FRAME.label) / 2 - (frame.y + CANVAS_FRAME.height / 2) * v.zoom
      return x === v.x && y === v.y ? v : { ...v, x, y }
    })
  }, [])

  return (
    <section aria-label={t("label")} className="relative flex h-full min-h-0 flex-col bg-neutral-50">
      <div
        ref={viewportRef}
        role="application"
        aria-roledescription={t("roleDescription")}
        aria-label={tSite("viewport")}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        // Focus can scroll even a clipped box; the board moves only by its view.
        onScroll={(event) => {
          event.currentTarget.scrollTop = 0
          event.currentTarget.scrollLeft = 0
        }}
        className={cn(
          "relative min-h-0 flex-1 touch-none overflow-hidden select-none",
          panning ? "cursor-grabbing" : "cursor-grab"
        )}
        style={{
          backgroundImage: "radial-gradient(rgba(76,29,149,0.14) 1px, transparent 1px)",
          backgroundSize: `${dotSpacing(view.zoom)}px ${dotSpacing(view.zoom)}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
      >
        {/* The board's coordinates are physical in both languages, as the mobile canvas's are. */}
        <div
          className="absolute top-0"
          style={{ left: 0, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, transformOrigin: "0 0" }}
        >
          {frames.map((frame, i) => {
            const key = keys[i]
            return (
              <PageFrame
                key={key ?? frame.pageId}
                frame={frame}
                loadKey={key}
                mayLoad={key !== null && loadable.has(key)}
                zoom={view.zoom}
                labelSpace={grid.labelSpace}
                siteDir={siteDir}
                themeFrames={themeFrames ?? null}
                syncing={syncing}
                onOpen={open}
                onReveal={reveal}
                onSettled={settle}
              />
            )
          })}
        </div>

        {count === 0 && <CanvasEmptyState activity={activity} />}
      </div>

      {themeSwitcher && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-9 *:pointer-events-auto">{themeSwitcher}</div>
      )}

      <div
        role="toolbar"
        aria-label={t("toolbar")}
        className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-white/70 bg-white/90 p-1 shadow-[0_8px_32px_-12px_rgba(76,29,149,0.35)] ring-1 ring-black/[0.03] backdrop-blur-xl"
      >
        <ToolButton label={t("tools.zoomOut")} onClick={() => zoomFromCenter(1 / CANVAS_ZOOM.step)} disabled={view.zoom <= CANVAS_ZOOM.min}>
          <MinusIcon />
        </ToolButton>
        <span dir="ltr" className="w-12 text-center text-xs font-medium tabular-nums text-muted-foreground" aria-live="polite">
          {Math.round(view.zoom * 100)}%
        </span>
        <ToolButton label={t("tools.zoomIn")} onClick={() => zoomFromCenter(CANVAS_ZOOM.step)} disabled={view.zoom >= CANVAS_ZOOM.max}>
          <PlusIcon />
        </ToolButton>
        <ToolButton label={t("tools.fit")} onClick={fit}>
          <MaximizeIcon />
        </ToolButton>
      </div>
    </section>
  )
}

/** A frame redraws only when what it shows changes: the pages' code streaming in leaves the others alone. */
function sameFrameProps(a: React.ComponentProps<typeof PageFrameView>, b: React.ComponentProps<typeof PageFrameView>) {
  const keys = Object.keys(a.frame) as (keyof CanvasFrame)[]
  return (
    a.loadKey === b.loadKey &&
    a.mayLoad === b.mayLoad &&
    a.zoom === b.zoom &&
    a.labelSpace === b.labelSpace &&
    a.siteDir === b.siteDir &&
    a.themeFrames === b.themeFrames &&
    a.syncing === b.syncing &&
    a.onOpen === b.onOpen &&
    a.onReveal === b.onReveal &&
    a.onSettled === b.onSettled &&
    keys.every((key) => a.frame[key] === b.frame[key])
  )
}

const PageFrame = React.memo(PageFrameView, sameFrameProps)

function PageFrameView({
  frame,
  loadKey,
  mayLoad,
  zoom,
  labelSpace,
  siteDir,
  themeFrames,
  syncing,
  onOpen,
  onReveal,
  onSettled,
}: {
  frame: CanvasFrame
  /** A framed page's key, reported back once it has loaded. */
  loadKey: string | null
  /** Whether this frame's turn to load has come. */
  mayLoad: boolean
  zoom: number
  /** The board space above the frame for its name. */
  labelSpace: number
  /** The site's own direction, which its page is drawn in. */
  siteDir: "rtl" | "ltr"
  themeFrames: SiteThemeFrames | null
  syncing: boolean
  onOpen: (frame: CanvasFrame, event: React.MouseEvent) => void
  onReveal: (frame: CanvasFrame) => void
  onSettled: (key: string) => void
}) {
  const t = useTranslations("workspace.site.canvas")
  const [loaded, setLoaded] = React.useState(false)
  // Once a frame has started loading it keeps going, even if an earlier page's rebuild takes the turn.
  const [started, setStarted] = React.useState(false)
  if (mayLoad && !started) setStarted(true)
  const live = Boolean(frame.src && loadKey && (mayLoad || started))
  const iframeRef = React.useRef<HTMLIFrameElement>(null)
  // Its page runs the same inspector as the Preview tab's, so it takes the owner's instant theme too.
  useSiteThemeFrame(themeFrames, iframeRef, live ? frame.src : null)
  // And the same backend, so its data follows the build as the Preview tab's does.
  const [iframeElement, setIframeElement] = React.useState<HTMLIFrameElement | null>(null)
  const attachIframe = React.useCallback((element: HTMLIFrameElement | null) => {
    iframeRef.current = element
    setIframeElement(element)
  }, [])
  useSiteBackendSync(iframeElement, live && frame.src ? new URL(frame.src).origin : null, syncing)
  // Labels, marks, outlines and corners keep their size on screen at any zoom.
  const unscale = 1 / zoom
  // The name keeps its screen size, but never outgrows the space its row keeps for it when zoomed out.
  const labelScale = Math.min(unscale, labelSpace / CANVAS_FRAME.label)
  const radius = frameRadius(zoom)

  React.useEffect(() => {
    if (!live || !loadKey) return
    const timer = setTimeout(() => onSettled(loadKey), FRAME_LOAD_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [live, loadKey, onSettled])

  return (
    <div className="absolute" style={{ left: frame.x, top: frame.y - labelSpace, width: CANVAS_FRAME.width }}>
      <div className="relative" style={{ height: labelSpace }}>
        <div
          className="absolute bottom-0 flex items-baseline gap-2 pb-2"
          style={{ left: 0, width: CANVAS_FRAME.width / labelScale, transform: `scale(${labelScale})`, transformOrigin: "0 100%" }}
        >
          <p dir="auto" className="min-w-0 truncate text-[13px] font-medium text-foreground/80">
            {frame.name}
          </p>
          <p dir="ltr" className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {frame.path}
          </p>
        </div>
      </div>

      <div className="relative" style={{ height: CANVAS_FRAME.height }}>
        <div
          dir={siteDir}
          className="absolute inset-0 overflow-hidden bg-white"
          style={{
            borderRadius: radius,
            boxShadow: `0 0 0 ${unscale}px rgba(15,23,42,0.08), 0 ${20 * unscale}px ${48 * unscale}px -${20 * unscale}px rgba(76,29,149,0.3)`,
          }}
        >
          <div
            className={cn(
              "absolute inset-0 transition-[opacity,filter] duration-500",
              (frame.status === "planned" || frame.status === "pending") && "opacity-60",
              frame.status === "failed" && "opacity-50 grayscale"
            )}
          >
            <PageWireframe kind={frame.kind} name={frame.name} />
          </div>

          {(frame.status === "generating" || (live && !loaded)) && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 animate-shimmer bg-linear-to-r from-white/0 via-violet-200/40 to-white/0 bg-size-[200%_auto] [animation-duration:2.5s]"
            />
          )}

          {live && (
            // Seen, never used: no pointer, no focus, nothing read out. The frame's button opens the page.
            <iframe
              ref={attachIframe}
              src={frame.src!}
              title={t("frameTitle", { name: frame.name })}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              loading="lazy"
              tabIndex={-1}
              aria-hidden
              inert
              onLoad={() => {
                setLoaded(true)
                onSettled(loadKey!)
              }}
              className={cn(
                "pointer-events-none absolute top-0 start-0 border-0 bg-white transition-opacity duration-500",
                loaded ? "opacity-100" : "opacity-0"
              )}
              style={{ width: CANVAS_FRAME.width, height: CANVAS_FRAME.height }}
            />
          )}
        </div>

        {/* Outside the page, so it reads in the interface's direction. */}
        {frame.status !== "done" && (
          <div
            className="pointer-events-none absolute top-1/2 left-1/2"
            // Full size on screen, but never wider than the frame it sits in.
            style={{ transform: `translate(-50%, -50%) scale(${Math.min(unscale, CANVAS_FRAME.width / 160)})` }}
          >
            <FrameMark status={frame.status} />
          </div>
        )}

        <button
          type="button"
          aria-label={t("open", { name: frame.name })}
          onClick={(event) => onOpen(frame, event)}
          onFocus={(event) => {
            if (event.currentTarget.matches(":focus-visible")) onReveal(frame)
          }}
          className="absolute inset-0 cursor-pointer outline-violet-500 transition-[outline-color] hover:outline-solid hover:outline-violet-300 focus-visible:outline-solid focus-visible:outline-violet-500"
          style={{ borderRadius: radius, outlineWidth: 2 * unscale, outlineOffset: 4 * unscale }}
        />
      </div>
    </div>
  )
}

function FrameMark({ status }: { status: Exclude<CanvasFrame["status"], "done"> }) {
  const t = useTranslations("workspace.site.canvas")
  const tStatus = useTranslations("canvas.status")
  const tBuild = useTranslations("buildProgress")
  return (
    <span className="flex items-center gap-2 rounded-full bg-white/90 py-1.5 ps-2 pe-3.5 text-xs font-medium whitespace-nowrap shadow-[0_8px_24px_-12px_rgba(76,29,149,0.45)] ring-1 ring-black/[0.04] backdrop-blur">
      {status === "generating" ? (
        <>
          <Spinner className="size-4 shrink-0 text-violet-600" aria-hidden />
          <span className="text-violet-700">{tStatus("building")}</span>
        </>
      ) : status === "failed" ? (
        <>
          <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-red-500 text-white">
            <XIcon aria-hidden className="size-2.5" strokeWidth={3} />
          </span>
          <span className="text-red-700">{tBuild("failed")}</span>
        </>
      ) : (
        <>
          <CircleDashedIcon aria-hidden className="size-4 shrink-0 text-neutral-400" />
          <span className="text-muted-foreground">{t("noCode")}</span>
        </>
      )}
    </span>
  )
}

function CanvasEmptyState({ activity }: { activity: Activity | null }) {
  const t = useTranslations("workspace.site.canvas")
  const activityText = useActivityText()
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
      <div className="max-w-xs rounded-3xl border border-white/70 bg-white/80 p-6 text-center shadow-[0_12px_40px_-20px_rgba(76,29,149,0.35)] backdrop-blur">
        <span className="mx-auto flex size-11 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-600">
          {activity ? <Spinner className="size-5" aria-hidden /> : <LayoutGridIcon aria-hidden className="size-5" />}
        </span>
        <p className="mt-3 text-sm text-muted-foreground">{t("empty")}</p>
        {activity && (
          <p
            role="status"
            dir="auto"
            className="mt-2 animate-shimmer bg-linear-to-r from-neutral-500 via-violet-600 to-neutral-500 bg-size-[200%_auto] bg-clip-text text-xs font-medium text-transparent [animation-duration:2.5s]"
          >
            {activityText(activity)}
          </p>
        )}
      </div>
    </div>
  )
}

function ToolButton({ label, children, ...props }: React.ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            className="rounded-full text-muted-foreground hover:bg-violet-500/10 hover:text-violet-700"
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
