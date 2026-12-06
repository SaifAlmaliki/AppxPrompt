"use client"

import * as React from "react"
import { useFormatter, useTranslations } from "next-intl"
import { CloudOffIcon, GlobeIcon, HourglassIcon, LockIcon, MoonIcon, RotateCwIcon } from "lucide-react"

import { useBrowserTimeZone } from "@/hooks/use-browser-time-zone"
import type { useSitePreview } from "@/hooks/use-site-preview"
import {
  DEVICE_WIDTHS,
  framedPreviewUrl,
  withPreviewPath,
  type Device,
  type SitePreviewStatus,
} from "@/lib/site-preview-protocol"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DeviceToggle } from "@/components/workspace/site/device-toggle"

/** The page the frame was sent to. The frame is on another origin, so where it went after that is its own. */
function enteredPath(url: string) {
  const to = new URL(url).searchParams.get("to")
  return to?.startsWith("/") ? to : "/"
}

/** The owner's live website in a browser window, at `path`: an address bar, reload, and the width it's shown at. */
export function SitePreview({
  preview,
  title,
  path,
}: {
  preview: ReturnType<typeof useSitePreview>
  title: string
  path: string
}) {
  const t = useTranslations("workspace.site")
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

  return (
    <section aria-label={t("previewLabel")} className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/60 bg-white shadow-[0_32px_64px_-24px_rgba(76,29,149,0.25)]">
      <div className="relative flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-2">
        <ChromeAction label={t("reload")} onClick={reload} disabled={!status || status.state === "starting"}>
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
              {enteredPath(url)}
            </span>
          ) : (
            <span className="min-w-0 truncate text-muted-foreground">
              {t(`address.${shown && shown.state !== "running" ? shown.state : "starting"}`)}
            </span>
          )}
        </p>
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
                url={url}
                device={device}
                size={size}
                title={t("frameTitle", { name: title })}
                hidden={firstLoad}
                onLoad={() => setLoadedUrl(url)}
              />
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

/** The site at the device's width, scaled down to fit the panel and never up. */
function ScaledFrame({
  url,
  device,
  size,
  title,
  hidden,
  onLoad,
}: {
  url: string
  device: Device
  size: Size
  title: string
  hidden: boolean
  onLoad: () => void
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
          src={url}
          title={title}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          onLoad={onLoad}
          className="absolute top-0 start-0 border-0 bg-white"
          style={{ width, height: size.height / scale, transform: `scale(${scale})`, transformOrigin: "0 0" }}
        />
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
