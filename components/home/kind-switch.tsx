"use client"

import * as React from "react"
import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { GlobeIcon, SmartphoneIcon } from "lucide-react"

import type { ComposerKind } from "@/lib/home-data"
import { cn } from "@/lib/utils"

const OPTIONS = [
  { kind: "app", Icon: SmartphoneIcon },
  { kind: "web", Icon: GlobeIcon },
] as const

/** Home chooses the first option and End the last, in either direction. Base UI turns these keys off. */
export function kindForEdgeKey(key: string): ComposerKind | null {
  if (key === "Home") return OPTIONS[0].kind
  if (key === "End") return OPTIONS[OPTIONS.length - 1].kind
  return null
}

/**
 * Mobile app or Website, as a segmented radio group: Tab reaches the chosen one, the arrow keys move and
 * choose (flipped in right-to-left pages), and Home and End jump to the ends.
 */
export function KindSwitch({
  value,
  onValueChange,
  label,
  labels,
  disabled,
  className,
}: {
  value: ComposerKind
  onValueChange: (kind: ComposerKind) => void
  label: string
  labels: Record<ComposerKind, string>
  disabled?: boolean
  className?: string
}) {
  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const next = kindForEdgeKey(event.key)
    if (!next || disabled) return
    event.preventDefault()
    onValueChange(next)
    const index = OPTIONS.findIndex((option) => option.kind === next)
    event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")[index]?.focus()
  }

  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(next) => onValueChange(next as ComposerKind)}
      onKeyDown={handleKeyDown}
      disabled={disabled}
      className={cn("inline-flex shrink-0 items-center gap-0.5 rounded-full bg-muted/70 p-0.5", className)}
    >
      {OPTIONS.map(({ kind, Icon }) => (
        <Radio.Root
          key={kind}
          value={kind}
          className="inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors select-none hover:text-violet-700 focus-visible:ring-3 focus-visible:ring-ring/50 data-checked:bg-white data-checked:text-violet-700 data-checked:shadow-[0_2px_8px_-2px_rgba(76,29,149,0.3)] data-disabled:cursor-not-allowed data-disabled:opacity-60 [&_svg]:size-4 [&_svg]:shrink-0"
        >
          <Icon aria-hidden />
          {labels[kind]}
        </Radio.Root>
      ))}
    </RadioGroup>
  )
}
