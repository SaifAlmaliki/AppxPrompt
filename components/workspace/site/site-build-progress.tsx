"use client"

import { useTranslations } from "next-intl"
import { CheckIcon, CircleIcon, XIcon } from "lucide-react"

import type { SiteAgentState } from "@/lib/site-agent-state"
import type { ProjectPage } from "@/lib/site-protocol"
import { cn } from "@/lib/utils"
import { Spinner } from "@/components/ui/spinner"

/**
 * Live progress of a website's build: each page's status, then the file being written with the tail of its code.
 * A finished page opens in the preview, and the file being written in the Code tab.
 */
export function SiteBuildProgress({
  pages,
  writing,
  onOpenPage,
  onOpenFile,
}: {
  pages: ProjectPage[]
  writing: SiteAgentState["writing"]
  onOpenPage: (page: ProjectPage) => void
  onOpenFile: (path: string) => void
}) {
  const t = useTranslations("buildProgress")
  const tSite = useTranslations("workspace.site")
  const finished = pages.filter((p) => p.status === "done" || p.status === "failed").length

  return (
    <section
      aria-label={t("label")}
      className="w-full overflow-hidden rounded-2xl border border-violet-200/80 bg-white shadow-[0_12px_32px_-20px_rgba(76,29,149,0.4)]"
    >
      <div className="px-4 pt-3.5 pb-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold">{tSite("build.title")}</span>
          <span className="tabular-nums text-muted-foreground">{t("count", { finished, total: pages.length })}</span>
        </div>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={pages.length}
          aria-valuenow={finished}
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-violet-500/10"
        >
          <div
            className="h-full rounded-full bg-linear-to-r from-indigo-500 via-violet-500 to-fuchsia-500 transition-[width] duration-500"
            style={{ width: `${(finished / Math.max(pages.length, 1)) * 100}%` }}
          />
        </div>
      </div>

      <ol className="space-y-1.5 px-4 pb-3.5">
        {pages.map((page) => (
          <li key={page.id} className="flex items-center gap-2 text-sm">
            <StatusIcon status={page.status} />
            {page.status === "done" ? (
              <button
                type="button"
                onClick={() => onOpenPage(page)}
                aria-label={tSite("openPage", { name: page.name })}
                dir="auto"
                className="min-w-0 flex-1 truncate rounded text-start hover:text-violet-700 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                {page.name}
              </button>
            ) : (
              <span dir="auto" className={cn("min-w-0 flex-1 truncate", page.status === "pending" && "text-muted-foreground")}>
                {page.name}
              </span>
            )}
            {page.status === "generating" && (
              <span className="text-[11px] tabular-nums text-violet-700">
                {page.code ? t("lines", { count: page.code.split("\n").length }) : t("designing")}
              </span>
            )}
            {page.status === "failed" && <span className="text-[11px] text-red-600">{t("failed")}</span>}
          </li>
        ))}
      </ol>

      {/* Components are written too, though they aren't rows. */}
      {writing && (
        <>
          <div className="flex items-center gap-2 border-t border-violet-100 px-4 py-2.5 text-xs">
            <Spinner className="size-3.5 shrink-0 text-violet-600" />
            <span className="shrink-0 text-muted-foreground">{tSite("progress.writing")}</span>
            <button
              type="button"
              dir="ltr"
              onClick={() => onOpenFile(writing.path)}
              aria-label={tSite("progress.openFile", { path: writing.path })}
              className="min-w-0 flex-1 truncate rounded text-start font-mono text-[11px] text-violet-700 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              {writing.path}
            </button>
          </div>
          {writing.code && (
            // The row above names the file and opens all of it, so this glimpse is left out for screen readers.
            <pre
              aria-hidden
              dir="ltr"
              className="max-h-28 overflow-hidden border-t border-neutral-800 bg-neutral-950 px-4 py-2.5 font-mono text-[10.5px] leading-relaxed text-neutral-300"
            >
              {writing.code.split("\n").slice(-6).join("\n")}
              <span className="ms-0.5 inline-block h-3 w-1.5 animate-pulse bg-violet-400 align-middle" />
            </pre>
          )}
        </>
      )}
    </section>
  )
}

function StatusIcon({ status }: { status: ProjectPage["status"] }) {
  const t = useTranslations("buildProgress")
  if (status === "generating") return <Spinner className="size-4 shrink-0 text-violet-600" />
  if (status === "done") {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white">
        <CheckIcon className="size-2.5" strokeWidth={3} />
        <span className="sr-only">{t("done")}</span>
      </span>
    )
  }
  if (status === "failed") {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-red-500 text-white">
        <XIcon className="size-2.5" strokeWidth={3} />
      </span>
    )
  }
  return <CircleIcon className="size-4 shrink-0 text-neutral-300" aria-label={t("waiting")} />
}
