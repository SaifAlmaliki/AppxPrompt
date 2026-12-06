"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { LockIcon } from "lucide-react"

import { CANVAS_FRAME } from "@/lib/site-canvas"
import { PageWireframe } from "@/components/workspace/site/page-wireframe"

/**
 * A website's card face: a browser window over a faded sketch of a home page, the same sketch the canvas shows
 * before a page has code. It never runs the site, so a list of cards starts no VMs.
 */
export function SiteCardFrame({ name, initials, built }: { name: string; initials: string; built: boolean }) {
  const t = useTranslations("projects.card")
  const viewport = React.useRef<HTMLDivElement>(null)
  const [fit, setFit] = React.useState<{ scale: number; height: number } | null>(null)

  React.useEffect(() => {
    const element = viewport.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setFit(width > 0 ? { scale: width / CANVAS_FRAME.width, height } : null)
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
        {fit && (
          <div className="pointer-events-none flex justify-center opacity-60">
            <div
              className="shrink-0 origin-top"
              style={{ width: CANVAS_FRAME.width, height: fit.height / fit.scale, transform: `scale(${fit.scale})` }}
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
      </div>
    </div>
  )
}
