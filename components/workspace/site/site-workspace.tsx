"use client"

import Link from "next/link"
import { useTranslations } from "next-intl"
import { ArrowLeftIcon, EyeIcon, GlobeIcon, MessageSquareIcon } from "lucide-react"

import { LanguageToggle } from "@/components/language-toggle"
import { Logo } from "@/components/home/logo"
import { SitePreview } from "@/components/workspace/site/site-preview"

/** A website project's workspace. Building by chat comes later; for now it's the site's live preview. */
export function SiteWorkspace({ project, readOnly }: { project: { id: string; title: string }; readOnly: boolean }) {
  const t = useTranslations("workspace")
  const tSite = useTranslations("workspace.site")
  const tPlatforms = useTranslations("platforms")

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-background">
      <header className="relative z-20 grid h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-border/60 bg-white/80 px-3 backdrop-blur-xl sm:px-4 md:grid-cols-[1fr_auto_1fr]">
        <Link
          href="/"
          aria-label={t("backHome")}
          className="inline-flex h-9 items-center gap-1.5 justify-self-start rounded-full ps-1.5 pe-1 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ArrowLeftIcon aria-hidden className="size-4 rtl:-scale-x-100" />
          <Logo showText={false} className="size-8 rounded-full" />
        </Link>

        <div className="flex min-w-0 items-center justify-center gap-2">
          <h1 dir="auto" title={project.title} className="min-w-0 truncate text-sm font-semibold tracking-tight sm:text-base md:max-w-[32vw]">
            {project.title}
          </h1>
          <span className="hidden shrink-0 items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs whitespace-nowrap text-muted-foreground sm:inline-flex">
            <GlobeIcon aria-hidden className="size-3" />
            {tPlatforms("web")}
          </span>
          {readOnly && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-violet-500/10 px-2.5 py-1 text-xs font-medium text-violet-700">
              <EyeIcon aria-hidden className="size-3" />
              {t("header.viewOnly")}
            </span>
          )}
        </div>

        <div className="flex items-center justify-self-end">
          <LanguageToggle />
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col gap-3 bg-linear-to-b from-violet-50/60 to-white p-3 sm:p-4">
        {readOnly ? (
          <div className="flex flex-1 items-center justify-center">
            <div className="max-w-sm rounded-[2rem] border border-border/60 bg-white/80 p-8 text-center">
              <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-600">
                <EyeIcon aria-hidden className="size-5" />
              </span>
              <h2 className="mt-4 text-base font-semibold">{tSite("readOnly.title")}</h2>
              <p className="mt-2 text-sm text-muted-foreground">{tSite("readOnly.body")}</p>
            </div>
          </div>
        ) : (
          <>
            <p className="mx-auto flex max-w-full shrink-0 items-center gap-2 rounded-full border border-border/60 bg-white py-1.5 ps-2 pe-3.5 text-xs text-muted-foreground shadow-xs">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-violet-500/10 text-violet-700">
                <MessageSquareIcon aria-hidden className="size-3" />
              </span>
              <span className="min-w-0">{tSite("chatNotice")}</span>
            </p>
            <SitePreview projectId={project.id} title={project.title} />
          </>
        )}
      </main>
    </div>
  )
}
