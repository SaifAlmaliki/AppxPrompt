"use client"

import * as React from "react"
import { useFormatter, useTranslations } from "next-intl"
import { CloudOffIcon, GlobeIcon, HourglassIcon, LockIcon, MoonIcon, RotateCwIcon, SquarePenIcon } from "lucide-react"

import { useBrowserTimeZone } from "@/hooks/use-browser-time-zone"
import { useSiteBackendSync } from "@/hooks/use-site-backend-sync"
import { useSiteElementLabel, type SiteInlineEditor } from "@/hooks/use-site-inline-editor"
import { useSiteInspector } from "@/hooks/use-site-inspector"
import { useSiteThemeFrame } from "@/hooks/use-site-theme"
import type { useSitePreview } from "@/hooks/use-site-preview"
import { scaledSiteRect } from "@/lib/site-edit-state"
import type { SiteRect } from "@/lib/site-inspector-protocol"
import {
  DEVICE_WIDTHS,
  framedPreviewUrl,
  withPreviewPath,
  type Device,
  type SitePreviewStatus,
} from "@/lib/site-preview-protocol"
import type { SiteThemeFrames } from "@/lib/site-theme-frames"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DeviceToggle } from "@/components/workspace/site/device-toggle"

/** The page the frame was sent to. The frame is on another origin, so where it went after that is its own. */
function enteredPath(url: string) {
  const to = new URL(url).searchParams.get("to")
  return to?.startsWith("/") ? to : "/"
}

/** Runs `run` once each time `signal` goes up, but not for the value it starts at. */
function useSignal(signal: number, run: () => void) {
  const seen = React.useRef(signal)
  React.useEffect(() => {
    if (signal === seen.current) return
    seen.current = signal
    run()
  }, [run, signal])
}

/**
 * The owner's live website in a browser window, at `path`: an address bar, reload, and the width it's shown at.
 * With an editor, an Edit toggle turns on the preview's inspector, which picks elements instead of pressing them.
 */
export function SitePreview({
  preview,
  title,
  path,
  editor,
  themeFrames,
  syncing,
  onServiceNeeded,
}: {
  preview: ReturnType<typeof useSitePreview>
  title: string
  path: string
  /** A route in the frame says a service isn't connected. Heard only from the owner's own frame. */
  onServiceNeeded?: (slug: string) => void
  /** The owner's editor. A viewer has none, so nothing is ever posted to the frame for them. */
  editor?: SiteInlineEditor
  /** The owner's instant theme, which the frame is put on. */
  themeFrames?: SiteThemeFrames | null
  /** Whether the site loads its data again every few seconds, for what the build changes while it's seen. */
  syncing: boolean
}) {
  const t = useTranslations("workspace.site")
  const elementLabel = useSiteElementLabel()
  const { status, reload, retry } = preview
  const [device, setDevice] = React.useState<Device>("desktop")

  // The status is null on the server, so `window` is only read in the browser.
  const framed = status ? framedPreviewUrl(status, window.location.origin) : null
  const url = framed && withPreviewPath(framed, path)
  // A running answer whose address can't be trusted is shown as not available, and never framed.
  const shown: SitePreviewStatus | null = status?.state === "running" && !url ? { state: "unavailable" } : status

  // Which address has finished loading, so a new one shows a quiet bar while it loads.
  const [loadedUrl, setLoadedUrl] = React.useState<string | null>(null)
  const [previousUrl, setPreviousUrl] = React.useState(url)
  if (url !== previousUrl) {
    setPreviousUrl(url)
    if (!url) setLoadedUrl(null)
  }
  const loading = url !== null && loadedUrl !== url
  // The first page of a run stays behind the "starting" message, so the window never flashes blank.
  const firstLoad = url !== null && loadedUrl === null

  const owner = editor && !editor.readOnly ? editor : null
  const frameRef = React.useRef<HTMLIFrameElement>(null)
  // The element too, so the backend's sync follows it as it comes and goes.
  const [frameElement, setFrameElement] = React.useState<HTMLIFrameElement | null>(null)
  const attachFrame = React.useCallback((element: HTMLIFrameElement | null) => {
    frameRef.current = element
    setFrameElement(element)
  }, [])
  useSiteBackendSync(owner ? frameElement : null, framed ? new URL(framed).origin : null, syncing)
  const [readyCount, setReadyCount] = React.useState(0)
  const inspector = useSiteInspector(frameRef, owner ? url : null, {
    onReady: () => {
      setReadyCount((n) => n + 1)
      owner?.handleReady()
    },
    onSelected: owner?.handleSelected,
    onMoved: owner?.handleMoved,
    onEscape: owner?.exit,
    onServiceNeeded: owner ? onServiceNeeded : undefined,
  })
  useSiteThemeFrame(owner ? themeFrames : null, frameRef, owner ? url : null)
  const editing = Boolean(owner?.editing)
  const { ready, post } = inspector
  // Only once the inspector says it's ready, and again on each ready, since a page load starts it over.
  React.useEffect(() => {
    if (ready) post({ type: "edit-mode", enabled: editing })
  }, [editing, post, ready, readyCount])
  useSignal(
    owner?.selectParentSignal ?? 0,
    React.useCallback(() => post({ type: "select-parent" }), [post])
  )
  useSignal(
    owner?.clearSelectionSignal ?? 0,
    React.useCallback(() => post({ type: "clear-selection" }), [post])
  )

  const selection = owner?.selection ?? null
  const hovered = editing && inspector.hovered && inspector.hovered.source !== selection?.source ? inspector.hovered : null
  const labels = editing
    ? [
        ...(hovered ? [{ key: "hover", rect: hovered.rect, text: elementLabel(hovered.tag), selected: false }] : []),
        ...(selection ? [{ key: "selected", rect: selection.rect, text: elementLabel(selection.tag), selected: true }] : []),
      ]
    : []

  return (
    <section aria-label={t("previewLabel")} className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/60 bg-white shadow-[0_32px_64px_-24px_rgba(76,29,149,0.25)]">
      <div className="relative flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-2">
        <ChromeAction label={t("reload")} onClick={() => reload()} disabled={!status || status.state === "starting"}>
          <RotateCwIcon />
        </ChromeAction>
        <p className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full bg-muted/70 px-3 text-xs">
          {url ? (
            <LockIcon aria-hidden className="size-3 shrink-0 text-emerald-600" />
          ) : (
            <GlobeIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span className="sr-only">{t("address.label")}</span>
          {url ? (
            <span dir="ltr" className="min-w-0 truncate font-medium text-foreground/80">
              {inspector.path ?? enteredPath(url)}
            </span>
          ) : (
            <span className="min-w-0 truncate text-muted-foreground">
              {t(`address.${shown && shown.state !== "running" ? shown.state : "starting"}`)}
            </span>
          )}
        </p>
        {owner && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={editing}
                  disabled={!url || firstLoad || (owner.locked && !editing)}
                  onClick={editing ? owner.exit : owner.enter}
                  className="h-7 shrink-0 rounded-full px-2.5 text-xs text-muted-foreground hover:bg-violet-500/10 hover:text-violet-700 aria-pressed:bg-violet-600 aria-pressed:text-white aria-pressed:hover:bg-violet-700 aria-pressed:hover:text-white"
                />
              }
            >
              <SquarePenIcon />
              {t("editor.edit")}
            </TooltipTrigger>
            <TooltipContent>{owner.locked ? t("editor.editLocked") : t("editor.editHint")}</TooltipContent>
          </Tooltip>
        )}
        <DeviceToggle value={device} onChange={setDevice} />
        {loading && !firstLoad && (
          <span
            aria-hidden
            className="absolute inset-x-0 -bottom-px h-0.5 animate-shimmer bg-linear-to-r from-violet-500/0 via-violet-500/70 to-violet-500/0 bg-size-[200%_auto] [animation-duration:1.5s]"
          />
        )}
      </div>

      <Viewport device={device}>
        {(size) => (
          <>
            {url && size && (
              <ScaledFrame
                ref={attachFrame}
                url={url}
                device={device}
                size={size}
                title={t("frameTitle", { name: title })}
                hidden={firstLoad}
                onLoad={() => setLoadedUrl(url)}
              >
                {(scale) => labels.map(({ key, ...label }) => <FrameLabel key={key} {...label} scale={scale} />)}
              </ScaledFrame>
            )}
            {(!url || firstLoad) && <StatusMessage status={firstLoad ? { state: "starting" } : shown} onRetry={retry} />}
          </>
        )}
      </Viewport>
    </section>
  )
}

type Size = { width: number; height: number }

/** The box under the address bar. It keeps its size whatever the state, so nothing jumps. */
function Viewport({ device, children }: { device: Device; children: (size: Size | null) => React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [size, setSize] = React.useState<Size | null>(null)

  React.useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element
      if (width > 0 && height > 0) setSize((current) => (current?.width === width && current.height === height ? current : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={ref} data-device={device} className="relative min-h-0 flex-1 overflow-hidden bg-muted/40">
      {children(size)}
    </div>
  )
}

/**
 * What an element the inspector names is called, drawn over the frame. Its rect is in the frame's CSS pixels, so it's
 * scaled as the frame is; the frame is anchored at its top-left corner in both languages.
 */
function FrameLabel({ rect, scale, text, selected }: { rect: SiteRect; scale: number; text: string; selected: boolean }) {
  const box = scaledSiteRect(rect, scale)
  const top = box.y >= 20 ? box.y - 20 : box.y + box.height + 2
  return (
    <span
      aria-hidden
      dir="auto"
      style={{ left: Math.max(0, box.x), top: Math.max(0, top) }}
      className={cn(
        "absolute max-w-48 truncate rounded-md px-1.5 py-0.5 text-[10px] leading-4 font-medium whitespace-nowrap shadow-sm",
        selected ? "bg-violet-600 text-white" : "bg-white text-violet-700 ring-1 ring-violet-300"
      )}
    >
      {text}
    </span>
  )
}

/** The site at the device's width, scaled down to fit the panel and never up. */
function ScaledFrame({
  ref,
  url,
  device,
  size,
  title,
  hidden,
  onLoad,
  children,
}: {
  ref: React.Ref<HTMLIFrameElement>
  url: string
  device: Device
  size: Size
  title: string
  hidden: boolean
  onLoad: () => void
  /** Drawn over the frame, at its scale. */
  children?: (scale: number) => React.ReactNode
}) {
  const width = DEVICE_WIDTHS[device]
  const scale = Math.min(1, size.width / width)
  const narrower = width * scale < size.width

  return (
    // The page lays itself out in its own direction, so the frame is anchored the same way in both languages.
    <div dir="ltr" className={cn("absolute inset-0 flex justify-center", hidden && "invisible")}>
      <div
        className={cn("relative h-full shrink-0 overflow-hidden bg-white", narrower && "shadow-sm ring-1 ring-border/60")}
        style={{ width: width * scale }}
      >
        <iframe
          ref={ref}
          src={url}
          title={title}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          onLoad={onLoad}
          className="absolute top-0 start-0 border-0 bg-white"
          style={{ width, height: size.height / scale, transform: `scale(${scale})`, transformOrigin: "0 0" }}
        />
        {children && <div className="pointer-events-none absolute inset-0">{children(scale)}</div>}
      </div>
    </div>
  )
}

const MESSAGE_ICONS = {
  starting: GlobeIcon,
  busy: HourglassIcon,
  paused: MoonIcon,
  unavailable: CloudOffIcon,
} as const

function StatusMessage({ status, onRetry }: { status: SitePreviewStatus | null; onRetry: () => void }) {
  const t = useTranslations("workspace.site.status")
  const format = useFormatter()
  const timeZone = useBrowserTimeZone()
  const state = status === null || status.state === "running" ? "starting" : status.state
  const Icon = MESSAGE_ICONS[state]
  const waiting = state === "starting" || state === "busy"

  let body: string
  if (status?.state === "paused") {
    const resumesAt = new Date(status.resumesAt)
    body = Number.isNaN(resumesAt.getTime())
      ? t("paused.later")
      : t(`paused.${status.reason}`, {
          day: format.dateTime(resumesAt, { weekday: "long", timeZone }),
          time: format.dateTime(resumesAt, { hour: "numeric", minute: "2-digit", numberingSystem: "latn", timeZone }),
        })
  } else if (state === "busy" || state === "unavailable") {
    body = t(`${state}.body`)
  } else {
    body = t("starting.body")
  }

  return (
    <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white px-6 text-center">
      <span className="flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-600">
        <Icon aria-hidden className="size-5" />
      </span>
      <p
        className={cn(
          "max-w-sm text-sm font-medium text-balance",
          waiting &&
            "animate-shimmer bg-linear-to-r from-neutral-500 via-violet-600 to-neutral-500 bg-size-[200%_auto] bg-clip-text text-transparent [animation-duration:2.5s]"
        )}
      >
        {t(`${state}.title`)}
      </p>
      <p className="max-w-xs text-xs text-pretty text-muted-foreground">{body}</p>
      {state === "unavailable" && (
        <Button variant="outline" size="sm" className="mt-1 rounded-full px-3" onClick={onRetry}>
          <RotateCwIcon />
          {t("unavailable.retry")}
        </Button>
      )}
    </div>
  )
}

function ChromeAction({ label, children, ...props }: React.ComponentProps<typeof Button> & { label: string }) {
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
