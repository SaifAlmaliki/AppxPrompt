"use client"

import * as React from "react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import {
  ChevronDownIcon,
  CoinsIcon,
  DatabaseIcon,
  DownloadIcon,
  EyeIcon,
  GlobeIcon,
  KeyRoundIcon,
  RocketIcon,
  Share2Icon,
} from "lucide-react"

import { STATUS_STYLES, type ProjectStatus } from "@/lib/projects"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { LanguageToggle } from "@/components/language-toggle"
import { Logo } from "@/components/home/logo"
import { SiteExportMenuItems } from "@/components/workspace/site/site-export-menu"
import { ShareDialog } from "@/components/workspace/share-dialog"

/** The header's controls, in order. Each is a coming-soon control until the phase that enables it passes its own. */
export const SITE_HEADER_ACTIONS = ["backend", "services", "export", "publish"] as const
export type SiteHeaderAction = (typeof SITE_HEADER_ACTIONS)[number]

/** The controls a person gets, as mobile shows them: all four for the owner, Export alone for a shared viewer. */
export function headerActionsFor(readOnly: boolean): SiteHeaderAction[] {
  return readOnly ? ["export"] : [...SITE_HEADER_ACTIONS]
}

const COMING_SOON = "opacity-60 cursor-not-allowed"

/** A website's workspace header: the mobile header's pieces in the same places, with the controls websites don't have yet shown as coming soon. */
export function SiteWorkspaceHeader({
  projectId,
  name,
  status,
  credits,
  readOnly,
  actions = {},
}: {
  projectId: string
  name: string
  status: ProjectStatus
  credits: number
  /** Someone the project was shared with, who can look but not change it. */
  readOnly: boolean
  /** The controls a later phase enables, by slot; null shows nothing there. A slot without one shows its coming-soon control. */
  actions?: Partial<Record<SiteHeaderAction, React.ReactNode>>
}) {
  const t = useTranslations("workspace.header")
  const tHeader = useTranslations("header")
  const tCommon = useTranslations("common")
  const tPlatforms = useTranslations("platforms")
  const tStatus = useTranslations("projects.status")
  const format = useFormatter()
  const statusStyle = STATUS_STYLES[status]

  return (
    <header className="relative z-20 grid h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center md:grid-cols-[1fr_auto_1fr] gap-3 border-b border-border/60 bg-white/80 px-3 backdrop-blur-xl sm:px-4">
      <Link href="/" aria-label={tHeader("homeLabel")} className="justify-self-start rounded-xl">
        <span className="hidden sm:inline">
          <Logo className="size-8 rounded-full" />
        </span>
        <span className="sm:hidden">
          <Logo showText={false} className="size-8 rounded-full" />
        </span>
      </Link>

      <div className="flex min-w-0 items-center justify-center gap-2">
        <h1
          dir="auto"
          className="min-w-0 truncate text-sm md:max-w-[32vw] font-semibold tracking-tight sm:text-base"
          title={name}
        >
          {name}
        </h1>
        <span className="shrink-0 whitespace-nowrap hidden items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground md:inline-flex">
          <span aria-hidden className={cn("size-1.5 rounded-full", statusStyle.dot)} />
          {tStatus(status)}
        </span>
        <span className="shrink-0 whitespace-nowrap hidden items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground lg:inline-flex">
          <GlobeIcon className="size-3" />
          {tPlatforms("web")}
        </span>
        {readOnly && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-violet-500/10 px-2.5 py-1 text-xs font-medium text-violet-700">
            <EyeIcon className="size-3" />
            {t("viewOnly")}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 justify-self-end">
        <LanguageToggle />
        <Link
          href="/pricing"
          title={t("creditsTitle", { credits: tCommon("credits", { count: credits }) })}
          className="hidden h-8 items-center gap-1.5 rounded-full bg-violet-500/10 px-3 text-xs font-medium text-violet-700 transition-colors hover:bg-violet-500/15 xl:inline-flex"
        >
          <CoinsIcon className="size-3.5" />
          {format.number(credits, "integer")}
        </Link>

        {headerActionsFor(readOnly).map((slot) => (
          <React.Fragment key={slot}>
            {slot === "export" && actions.export != null ? (
              <SiteExportFrame menu={actions.export} projectId={projectId} readOnly={readOnly} />
            ) : actions[slot] !== undefined ? (
              actions[slot]
            ) : (
              <ComingSoonAction slot={slot} projectId={projectId} readOnly={readOnly} />
            )}
          </React.Fragment>
        ))}
      </div>
    </header>
  )
}

/** What a slot shows until its phase enables it: the mobile control it stands for, marked as coming soon. */
function ComingSoonAction({ slot, projectId, readOnly }: { slot: SiteHeaderAction; projectId: string; readOnly: boolean }) {
  const t = useTranslations("workspace.header")
  const tServices = useTranslations("services")

  switch (slot) {
    case "backend":
      return (
        <ComingSoon control={<Button variant="ghost" aria-disabled="true" aria-label={t("backend.connect")} className={cn("h-8 rounded-full px-3", COMING_SOON)} />}>
          <DatabaseIcon />
          <span className="hidden sm:inline">{t("backend.connect")}</span>
        </ComingSoon>
      )
    case "services":
      return (
        <ComingSoon control={<Button variant="ghost" aria-disabled="true" aria-label={tServices("menu.label")} className={cn("relative h-8 rounded-full px-3", COMING_SOON)} />}>
          <KeyRoundIcon />
          <span className="hidden lg:inline">{tServices("menu.label")}</span>
        </ComingSoon>
      )
    case "export":
      return readOnly ? (
        <ComingSoon control={<Button variant="outline" aria-disabled="true" aria-label={t("export")} className={cn("h-8 rounded-full px-3", COMING_SOON)} />}>
          <ExportLabel />
        </ComingSoon>
      ) : (
        <SiteExportFrame projectId={projectId} readOnly={readOnly} />
      )
    case "publish":
      return (
        <ComingSoon
          control={
            <Button
              aria-disabled="true"
              aria-label={t("publish")}
              className={cn(
                "h-8 rounded-full bg-linear-to-r from-indigo-500 via-violet-500 to-fuchsia-500 px-3.5 text-white shadow-md shadow-violet-500/30 hover:opacity-95",
                COMING_SOON
              )}
            />
          }
        >
          <RocketIcon />
          <span className="hidden sm:inline">{t("publish")}</span>
        </ComingSoon>
      )
  }
}

function ExportLabel() {
  const t = useTranslations("workspace.header")
  return (
    <>
      <DownloadIcon />
      <span className="hidden sm:inline">{t("export")}</span>
      <ChevronDownIcon className="size-3.5 opacity-60" />
    </>
  )
}

/**
 * A control that does nothing yet. It stays focusable, not `disabled`, so hovering it and reaching it with
 * the keyboard both say it's coming. `control` is drawn as the mobile control it stands for, holding `children`.
 */
function ComingSoon({ control, children }: { control: React.ReactElement; children: React.ReactNode }) {
  const t = useTranslations("workspace.site")
  return (
    <Tooltip>
      <TooltipTrigger render={control}>{children}</TooltipTrigger>
      <TooltipContent>{t("comingSoon")}</TooltipContent>
    </Tooltip>
  )
}

/**
 * The one Export menu. Share stays here for the owner. Download and Push are the export action's rows, placed in
 * this menu rather than beside it. `menu` wraps the dropdown so its dialogs stay mounted when the popup closes.
 */
function SiteExportFrame({
  menu,
  projectId,
  readOnly,
}: {
  menu?: React.ReactNode
  projectId: string
  readOnly: boolean
}) {
  const dropdown = <SiteExportDropdown projectId={projectId} readOnly={readOnly} />
  if (React.isValidElement<{ children?: React.ReactNode }>(menu)) return React.cloneElement(menu, { children: dropdown })
  return dropdown
}

function SiteExportDropdown({ projectId, readOnly }: { projectId: string; readOnly: boolean }) {
  const t = useTranslations("workspace.header")
  const [shareOpen, setShareOpen] = React.useState(false)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" className="h-8 rounded-full px-3" />}>
          <ExportLabel />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52 rounded-2xl">
          {!readOnly && (
            <>
              <DropdownMenuItem className="rounded-xl py-2" onClick={() => setShareOpen(true)}>
                <Share2Icon />
                {t("shareProject")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <SiteExportMenuItems />
        </DropdownMenuContent>
      </DropdownMenu>
      {!readOnly && <ShareDialog projectId={projectId} open={shareOpen} onOpenChange={setShareOpen} />}
    </>
  )
}
