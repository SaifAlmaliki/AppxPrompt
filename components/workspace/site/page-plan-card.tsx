"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { CheckIcon, ChevronDownIcon, HammerIcon, LayoutListIcon } from "lucide-react"

import { buildCost } from "@/lib/plans"
import { planCardView } from "@/lib/site-plan-view"
import type { PageAccess, ProjectPage, SitePlan } from "@/lib/site-protocol"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import type { PlanCardState } from "@/components/workspace/plan-card"

const ACCESS_STYLES: Record<PageAccess, string> = {
  public: "bg-emerald-500/10 text-emerald-700",
  "signed-in": "bg-sky-500/10 text-sky-700",
  owner: "bg-amber-500/10 text-amber-800",
}

/** Each page for the cost: its code only once it's done, as the build charges and refunds it. */
function costRows(pages: ProjectPage[]) {
  return pages.map((page) => ({ slug: page.id, code: page.status === "done" ? page.code : null }))
}

/** A website's plan in the chat: its design, its pages and their access, its navigation, and the button that builds it. */
export function PagePlanCard({
  plan,
  state,
  pages,
  disabled,
  onConfirm,
}: {
  plan: SitePlan
  state: PlanCardState
  /** What's built so far, so a retry only shows the cost of what's left. */
  pages: ProjectPage[]
  disabled?: boolean
  onConfirm?: () => void
}) {
  const t = useTranslations("sitePlanCard")
  const view = planCardView(plan)
  // Earlier versions start collapsed so the thread stays short.
  const [showPages, setShowPages] = React.useState(state !== "superseded")
  const [showDetails, setShowDetails] = React.useState(false)

  return (
    <section
      aria-label={t("label", { name: plan.siteName })}
      className={cn(
        "w-full overflow-hidden rounded-2xl border bg-white shadow-[0_12px_32px_-20px_rgba(76,29,149,0.4)]",
        state === "superseded" ? "border-border/60 opacity-70" : "border-violet-200/80"
      )}
    >
      <div className="bg-linear-to-br from-indigo-50 via-violet-50 to-fuchsia-50 px-4 pt-3.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-violet-700 uppercase">
            <LayoutListIcon className="size-3.5" />
            {t("title")}
          </span>
          {state === "superseded" && (
            <span className="rounded-full bg-white/80 px-2 py-0.5 text-[11px] text-muted-foreground">{t("earlier")}</span>
          )}
          {state === "confirmed" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
              <CheckIcon className="size-3" />
              {t("confirmed")}
            </span>
          )}
        </div>
        <h3 dir="auto" className="mt-1.5 text-base font-semibold tracking-tight">
          {plan.siteName}
        </h3>
        <p dir="auto" className="text-xs text-muted-foreground">
          {plan.tagline}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-muted-foreground">
          <span aria-hidden="true" className="flex items-center gap-1">
            {view.swatches.map((color, i) => (
              <span
                key={`${color}-${i}`}
                title={color}
                className="size-3.5 rounded-full ring-1 ring-black/10"
                style={{ backgroundColor: color }}
              />
            ))}
          </span>
          <span>
            <span className="sr-only">{t("direction")} </span>
            <span dir="ltr" className="font-medium text-foreground/80">
              {view.directionName}
            </span>
          </span>
          <span dir="ltr">{t("fonts", { display: view.fonts.display, text: view.fonts.text })}</span>
        </div>
      </div>

      <div className="px-4 py-3">
        <button
          type="button"
          onClick={() => setShowPages((s) => !s)}
          aria-expanded={showPages}
          className="flex w-full items-center justify-between text-start text-xs font-semibold"
        >
          {t("pages", { count: view.pages.length })}
          <ChevronDownIcon className={cn("size-3.5 text-muted-foreground transition-transform", showPages && "rotate-180")} />
        </button>

        {showPages && (
          <>
            <ol className="mt-2.5 space-y-2.5">
              {view.pages.map((page, i) => (
                <li key={page.id} className="flex gap-2.5">
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-violet-500/10 text-[11px] font-semibold text-violet-700">
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p dir="auto" className="text-sm font-medium">
                        {page.name}
                      </p>
                      <code dir="ltr" className="font-mono text-[11px] text-muted-foreground">
                        {page.path}
                      </code>
                      <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-medium", ACCESS_STYLES[page.access])}>
                        {t(`access.${page.access}`)}
                      </span>
                      {page.kind === "admin" && (
                        <span className="rounded-full bg-neutral-900/5 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700">
                          {t("kind.admin")}
                        </span>
                      )}
                    </div>
                    <p dir="auto" className="text-xs leading-relaxed text-muted-foreground">
                      {page.purpose}
                    </p>
                    {showDetails && (
                      <ul className="mt-1 space-y-0.5 text-xs text-foreground/80">
                        {(plan.pages[i]?.keyElements ?? []).map((element) => (
                          <li key={element} dir="auto" className="flex gap-1.5">
                            <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-violet-400" />
                            {element}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={() => setShowDetails((s) => !s)}
              className="mt-2.5 text-xs font-medium text-violet-700 hover:underline"
            >
              {showDetails ? t("hideDetails") : t("showDetails")}
            </button>

            <NavigationSketch siteName={plan.siteName} view={view} />
          </>
        )}
      </div>

      {state === "pending" && onConfirm && (
        <div className="space-y-2 border-t border-border/60 px-4 py-3">
          <Button
            onClick={onConfirm}
            disabled={disabled}
            className="h-9 w-full rounded-full bg-linear-to-r from-indigo-500 via-violet-500 to-fuchsia-500 text-white shadow-md shadow-violet-500/30 hover:opacity-95"
          >
            <HammerIcon />
            {t("confirm", { count: plan.pages.length })}
          </Button>
          <p className="text-center text-[11px] text-muted-foreground">{t("cost", { count: buildCost(plan, costRows(pages)) })}</p>
        </div>
      )}
    </section>
  )
}

/** A small drawing of the site's header and footer, with their links. */
function NavigationSketch({ siteName, view }: { siteName: string; view: ReturnType<typeof planCardView> }) {
  const t = useTranslations("sitePlanCard")
  return (
    <div className="mt-3 space-y-1.5">
      <p className="text-xs font-semibold">{t("navigation")}</p>
      <div className="overflow-hidden rounded-xl border border-border/70 bg-neutral-50 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-border/60 bg-white px-2.5 py-1.5">
          <span className="text-[10px] font-medium tracking-wide text-muted-foreground/80 uppercase">{t("header")}</span>
          <span dir="auto" className="me-auto truncate font-semibold">
            {siteName}
          </span>
          <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-muted-foreground">
            {view.header.map((link) => (
              <li key={`${link.path}-${link.label}`} dir="auto">
                {link.label}
              </li>
            ))}
          </ul>
          {view.signIn && (
            <span className="rounded-full bg-violet-600 px-2 py-0.5 font-medium text-white">{t("signIn")}</span>
          )}
        </div>
        <div aria-hidden className="h-6" />
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border/60 px-2.5 py-1.5 text-muted-foreground">
          <span className="text-[10px] font-medium tracking-wide text-muted-foreground/80 uppercase">{t("footer")}</span>
          <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {view.footer.map((link) => (
              <li key={`${link.path}-${link.label}`} dir="auto">
                {link.label}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
