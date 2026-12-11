"use client"

import { useTranslations } from "next-intl"
import { ChevronDownIcon, PaletteIcon } from "lucide-react"

import type { DesignDirection, SiteTheme } from "@/lib/generated-site/directions"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/** Keeps a Latin theme name in one piece inside a sentence of either direction. */
const isolate = (name: string) => `\u2068${name}\u2069`

function ThemeSwatch({ theme }: { theme: SiteTheme }) {
  const { background, primary, accent } = theme.colors
  return (
    <span aria-hidden className="flex shrink-0 -space-x-1">
      {[background, primary, accent].map((color, i) => (
        <span key={i} className="size-3.5 rounded-full ring-1 ring-black/15 ring-offset-1 ring-offset-white" style={{ backgroundColor: color }} />
      ))}
    </span>
  )
}

/** Attached to the top of the canvas, as an app's is. A theme of the site's direction restyles it at once. */
export function SiteThemeSwitcher({
  direction,
  themeId,
  onChange,
  disabled,
}: {
  direction: DesignDirection
  themeId: string
  onChange: (themeId: string) => void
  /** While the site is being built, which writes the theme's files too. */
  disabled?: boolean
}) {
  const t = useTranslations("workspace.site.themeSwitcher")
  const current = direction.themes.find((theme) => theme.id === themeId) ?? direction.themes[0]

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={t("trigger", { name: isolate(current.name) })}
        className="absolute top-0 left-1/2 z-10 flex h-9 max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-b-2xl border-x border-b border-border/60 bg-white pe-2.5 ps-3 text-xs font-medium shadow-[0_8px_20px_-14px_rgba(76,29,149,0.45)] outline-none transition-colors hover:bg-violet-50 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-60 data-popup-open:bg-violet-50"
      >
        <PaletteIcon className="size-3.5 shrink-0 text-violet-600" aria-hidden />
        <bdi className="truncate">{current.name}</bdi>
        <ThemeSwatch theme={current} />
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" sideOffset={6} className="w-60 rounded-2xl p-1.5">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-[11px]">{t("label")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={current.id} onValueChange={(value) => onChange(String(value))}>
            {direction.themes.map((theme) => (
              <DropdownMenuRadioItem key={theme.id} value={theme.id} className="gap-2.5 rounded-xl py-2">
                <ThemeSwatch theme={theme} />
                <bdi className="min-w-0 flex-1 truncate">{theme.name}</bdi>
                <span className="me-5 text-[11px] text-muted-foreground">{t(`mode.${theme.mode}`)}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
