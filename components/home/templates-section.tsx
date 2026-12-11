"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { ArrowUpRightIcon } from "lucide-react"

import { KindSwitch } from "@/components/home/kind-switch"
import {
  listenComposerBusy,
  listenComposerKind,
  sendComposerKind,
  TEMPLATES,
  USE_PROMPT_EVENT,
  WEB_TEMPLATES,
  type ComposerKind,
  type UsePromptDetail,
} from "@/lib/home-data"

export function TemplatesSection({ webProjects }: { webProjects: boolean }) {
  const t = useTranslations("templates")
  const [kind, setKind] = React.useState<ComposerKind>("app")
  const [composerBusy, setComposerBusy] = React.useState(false)

  // The section shows the type the composer is making, and holds it while the composer creates a project.
  React.useEffect(() => {
    if (!webProjects) return
    const stopKind = listenComposerKind(window, "templates", setKind)
    const stopBusy = listenComposerBusy(window, setComposerBusy)
    return () => {
      stopKind()
      stopBusy()
    }
  }, [webProjects])

  function chooseKind(next: ComposerKind) {
    setKind(next)
    sendComposerKind(window, next, "templates")
  }

  function applyTemplate(detail: UsePromptDetail) {
    window.dispatchEvent(new CustomEvent(USE_PROMPT_EVENT, { detail }))
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const showWeb = webProjects && kind === "web"

  return (
    <section id="templates" className="scroll-mt-24">
      {webProjects ? (
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("heading")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{t("subheading")}</p>
          </div>
          <KindSwitch
            value={kind}
            onValueChange={chooseKind}
            label={t("kind.label")}
            labels={{ app: t("kind.app"), web: t("kind.web") }}
            disabled={composerBusy}
            className="self-start sm:self-auto"
          />
        </div>
      ) : (
        <div className="mb-6">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("heading")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("subheading")}</p>
        </div>
      )}

      <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {showWeb
          ? WEB_TEMPLATES.map((template) => (
              <li key={template.id}>
                <TemplateCard
                  emoji={template.emoji}
                  category={t(`web.${template.id}.category`)}
                  name={t(`web.${template.id}.name`)}
                  description={t(`web.${template.id}.description`)}
                  partsLabel={t("pagesLabel")}
                  parts={t.raw(`web.${template.id}.pages`) as string[]}
                  onUse={() => applyTemplate({ prompt: t(`web.${template.id}.prompt`), platform: "web" })}
                />
              </li>
            ))
          : TEMPLATES.map((template) => (
              <li key={template.id}>
                <TemplateCard
                  emoji={template.emoji}
                  category={t(`${template.id}.category`)}
                  name={t(`${template.id}.name`)}
                  description={t(`${template.id}.description`)}
                  partsLabel={t("screensLabel")}
                  parts={t.raw(`${template.id}.screens`) as string[]}
                  onUse={() => applyTemplate(t(`${template.id}.prompt`))}
                />
              </li>
            ))}
      </ul>
    </section>
  )
}

function TemplateCard({
  emoji,
  category,
  name,
  description,
  partsLabel,
  parts,
  onUse,
}: {
  emoji: string
  category: string
  name: string
  description: string
  /** "Screens" for an app, "Pages" for a website. */
  partsLabel: string
  parts: string[]
  onUse: () => void
}) {
  const t = useTranslations("templates")

  return (
    <button
      type="button"
      onClick={onUse}
      className="group flex h-full w-full flex-col rounded-[2rem] border border-border/60 bg-white/70 p-5 text-start shadow-[0_4px_20px_-12px_rgba(76,29,149,0.25)] transition-all hover:-translate-y-0.5 hover:border-violet-200 hover:bg-white hover:shadow-[0_12px_32px_-12px_rgba(124,58,237,0.35)] focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      <div className="flex items-start justify-between gap-3">
        <span
          aria-hidden
          className="flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-2xl"
        >
          {emoji}
        </span>
        <span className="rounded-full bg-violet-500/10 px-2.5 py-1 text-[11px] font-medium text-violet-700">
          {category}
        </span>
      </div>

      <h3 className="mt-4 font-semibold tracking-tight">{name}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>

      <ul aria-label={partsLabel} className="mt-4 flex flex-wrap gap-1.5">
        {parts.map((part) => (
          <li key={part} className="rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">
            {part}
          </li>
        ))}
      </ul>

      <span className="mt-auto inline-flex items-center gap-1 pt-5 text-sm font-medium text-violet-700">
        {t("use")}
        <ArrowUpRightIcon className="size-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 rtl:-scale-x-100 rtl:group-hover:-translate-x-0.5" />
      </span>
    </button>
  )
}
