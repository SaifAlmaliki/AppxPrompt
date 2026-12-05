"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { MonitorIcon, SmartphoneIcon, TabletIcon } from "lucide-react"

import { DEVICE_WIDTHS, type Device } from "@/lib/site-preview-protocol"
import { cn } from "@/lib/utils"
import { useDirection } from "@/components/ui/direction"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

const DEVICES = Object.keys(DEVICE_WIDTHS) as Device[]

const ICONS: Record<Device, typeof MonitorIcon> = {
  desktop: MonitorIcon,
  tablet: TabletIcon,
  phone: SmartphoneIcon,
}

/** Picks the width the site is shown at. One stop in the tab order; the arrow keys move between sizes. */
export function DeviceToggle({ value, onChange }: { value: Device; onChange: (device: Device) => void }) {
  const t = useTranslations("workspace.site.device")
  const direction = useDirection()
  const refs = React.useRef<Partial<Record<Device, HTMLButtonElement | null>>>({})

  function onKeyDown(event: React.KeyboardEvent) {
    const forward = direction === "rtl" ? "ArrowLeft" : "ArrowRight"
    const backward = direction === "rtl" ? "ArrowRight" : "ArrowLeft"
    let step = 0
    if (event.key === forward || event.key === "ArrowDown") step = 1
    else if (event.key === backward || event.key === "ArrowUp") step = -1
    let next: Device | undefined
    if (step !== 0) next = DEVICES[(DEVICES.indexOf(value) + step + DEVICES.length) % DEVICES.length]
    else if (event.key === "Home") next = DEVICES[0]
    else if (event.key === "End") next = DEVICES[DEVICES.length - 1]
    if (!next) return
    event.preventDefault()
    onChange(next)
    refs.current[next]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label={t("label")}
      onKeyDown={onKeyDown}
      className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-full bg-muted/70 p-0.5"
    >
      {DEVICES.map((device) => {
        const Icon = ICONS[device]
        const checked = device === value
        return (
          <Tooltip key={device}>
            <TooltipTrigger
              ref={(node: HTMLButtonElement | null) => {
                refs.current[device] = node
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={t(device)}
              tabIndex={checked ? 0 : -1}
              onClick={() => onChange(device)}
              className={cn(
                "inline-flex h-7 w-8 items-center justify-center rounded-full outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                checked ? "bg-white text-violet-700 shadow-xs" : "text-muted-foreground hover:text-violet-700"
              )}
            >
              <Icon aria-hidden className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>{t("tooltip", { device: t(device), width: String(DEVICE_WIDTHS[device]) })}</TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
