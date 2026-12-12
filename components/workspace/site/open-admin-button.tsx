"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { AlertCircleIcon, LayoutDashboardIcon } from "lucide-react"

import { openSiteAdmin } from "@/lib/site-admin-open"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const NOTICE_MS = 6000

/**
 * Opens the website's admin in a tab of its own, signed in as the owner. Only while the preview runs, as the link
 * goes into it; until then it stays focusable and says so, so the toolbar never shifts as it turns on.
 */
export function OpenAdminButton({ projectId, running }: { projectId: string; running: boolean }) {
  const t = useTranslations("workspace.site")
  const [opening, setOpening] = React.useState(false)
  const [notice, setNotice] = React.useState<"openAdminFailed" | "openAdminNeedsPreview" | null>(null)

  React.useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  function open() {
    if (!running || opening) return
    setNotice(null)
    setOpening(true)
    // The tab opens in this click, before anything is awaited, so a popup blocker lets it through.
    void openSiteAdmin({
      projectId,
      appOrigin: window.location.origin,
      open: (url, target) => window.open(url, target),
      request: (input, init) => fetch(input, init),
    }).then((result) => {
      setOpening(false)
      if (result !== "opened") setNotice(result === "needsPreview" ? "openAdminNeedsPreview" : "openAdminFailed")
    })
  }

  const unavailable = !running || opening

  return (
    <>
      <Tooltip disabled={running}>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              aria-disabled={unavailable}
              aria-label={t("openAdmin")}
              onClick={open}
              className={cn(
                "h-8 shrink-0 rounded-full px-3 text-muted-foreground hover:bg-violet-500/10 hover:text-violet-700",
                !running && "cursor-not-allowed opacity-60 hover:bg-transparent hover:text-muted-foreground"
              )}
            />
          }
        >
          <LayoutDashboardIcon />
          <span className="hidden @md:inline">{t("openAdmin")}</span>
        </TooltipTrigger>
        <TooltipContent>{t("openAdminNeedsPreview")}</TooltipContent>
      </Tooltip>
      {notice && (
        <p
          role="alert"
          className="absolute end-3 top-full z-20 mt-2 flex max-w-xs items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 shadow-sm"
        >
          <AlertCircleIcon className="mt-px size-3.5 shrink-0" />
          {t(notice)}
        </p>
      )}
    </>
  )
}
