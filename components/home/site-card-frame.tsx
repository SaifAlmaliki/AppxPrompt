"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { LockIcon } from "lucide-react"

import { PageWireframe } from "@/components/workspace/site/page-wireframe"
import { DEVICE_WIDTHS, siteCardView } from "@/lib/site-card"
import type { ProjectSummary } from "@/lib/projects"

/**
 * A website's card face. A published site shows in a frame that can't run scripts or take input. Otherwise the card
 * shows its pages' sketches, or the initials until it has pages. It never starts a preview.
 */
export function SiteCardFrame({
  name,
  initials,
  built,
  site,
}: {
  name: string
  initials: string
  built: boolean
  site?: ProjectSummary["site"]
}) {
  const t = useTranslations("projects.card")
  const view = siteCardView(site)
  const viewport = React.useRef<HTMLDivElement>(null)
  const [fit, setFit] = React.useState<{ scale: number; height: number; width: number } | null>(null)

  React.useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setFit(width > 0 ? { scale: width / DEVICE_WIDTHS.desktop, height, width } : null)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="relative mt-7 flex h-[19rem] w-[88%] max-w-72 shrink-0 flex-col overflow-hidden rounded-t-2xl border border-white bg-white shadow-xl shadow-violet-950/10 ring-1 ring-violet-950/5 transition-transform duration-500 group-hover:-translate-y-2">
      <div aria-hidden className="flex h-7 shrink-0 items-center gap-2.5 border-b border-neutral-100 bg-neutral-50/90 px-3">
        <div className="flex shrink-0 gap-1">
          <span className="size-2 rounded-full bg-rose-300" />
          <span className="size-2 rounded-full bg-amber-300" />
          <span className="size-2 rounded-full bg-emerald-300" />
        </div>
        <div className="flex h-4 min-w-0 flex-1 items-center gap-1.5 rounded-full bg-white px-2 ring-1 ring-neutral-200/70">
          <LockIcon className="size-2.5 shrink-0 text-neutral-400" />
          <span className="h-1 w-2/5 rounded-full bg-neutral-200" />
        </div>
      </div>

      <div ref={viewport} className="relative min-h-0 flex-1 overflow-hidden">
        {fit && view.kind === "live" && (
          <div className="pointer-events-none flex h-full justify-center">
            <iframe
              src={view.url}
              sandbox=""
              tabIndex={-1}
              aria-hidden
              inert
              loading="lazy"
              referrerPolicy="no-referrer"
              title={t("siteFrameTitle", { name })}
              className="pointer-events-none shrink-0 origin-top border-0"
              style={{ width: DEVICE_WIDTHS.desktop, height: fit.height / fit.scale, transform: `scale(${fit.scale})` }}
            />
          </div>
        )}
        {fit && view.kind === "wireframes" && <WireframeGrid pages={view.pages} width={fit.width} height={fit.height} />}
        {view.kind === "empty" && (
          <>
            {fit && (
              <div className="pointer-events-none flex justify-center opacity-60">
                <div
                  className="shrink-0 origin-top"
                  style={{ width: DEVICE_WIDTHS.desktop, height: fit.height / fit.scale, transform: `scale(${fit.scale})` }}
                >
                  <PageWireframe kind="marketing" name={name} />
                </div>
              </div>
            )}
            <div aria-hidden className="absolute inset-0 bg-linear-to-b from-white/30 via-white/70 to-white/90" />
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 px-5 pb-11 text-center">
              <span
                aria-hidden
                dir="auto"
                className="flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-lg font-semibold tracking-tight text-white shadow-lg shadow-violet-500/30 ring-4 ring-white"
              >
                {initials}
              </span>
              {!built && <p className="max-w-44 text-[11px] leading-snug text-muted-foreground">{t("noSitePreview")}</p>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function WireframeGrid({
  pages,
  width,
  height,
}: {
  pages: NonNullable<ProjectSummary["site"]>["pages"]
  width: number
  height: number
}) {
  const shown = pages.slice(0, 4)
  const cols = shown.length === 1 ? 1 : 2
  const rows = shown.length <= 2 ? 1 : 2
  const gap = 6
  const cellWidth = (width - gap * (cols - 1)) / cols
  const cellHeight = (height - gap * (rows - 1)) / rows
  const scale = cellWidth > 0 ? cellWidth / DEVICE_WIDTHS.desktop : 0

  return (
    <div
      className="grid h-full"
      style={{ gap, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
    >
      {shown.map((page, index) => (
        <div key={`${page.kind}-${index}`} className="min-h-0 min-w-0 overflow-hidden bg-white">
          {scale > 0 && (
            <div className="flex justify-center">
              <div className="shrink-0 origin-top" style={{ width: DEVICE_WIDTHS.desktop, height: cellHeight / scale, transform: `scale(${scale})` }}>
                <PageWireframe kind={page.kind} name={page.name} />
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
