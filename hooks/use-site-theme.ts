"use client"

import * as React from "react"
import { useTranslations } from "next-intl"

import type { useSiteAgent } from "@/hooks/use-site-agent"
import { DESIGN_DIRECTIONS, normalizeSiteDesign, type DesignDirection } from "@/lib/generated-site/directions"
import type { SiteFile } from "@/lib/generated-site/files"
import { frameOriginOf } from "@/lib/site-inspector-protocol"
import { isSitePlan } from "@/lib/site-protocol"
import { SiteThemeFrames, siteThemePreview, type SiteThemePreview } from "@/lib/site-theme-frames"

type Agent = Pick<ReturnType<typeof useSiteAgent>, "plan" | "status" | "busy" | "apply">

/** The theme the server has, and what the frames showed for it: null when they show the site's own stylesheet. */
type Saved = { direction: string; themeId: string; preview: SiteThemePreview | null }

/**
 * The owner's instant theme switch. A theme goes to every frame of the site straight away, then is saved; saves go
 * one at a time, and one clicked past before it went is never sent, so the last click is what's saved. A failed save
 * puts the frames and the selection back to the last saved theme.
 */
export function useSiteTheme(projectId: string, agent: Agent, enabled: boolean) {
  const t = useTranslations("workspace.site.themeSwitcher")
  const { plan, status, busy, apply } = agent
  // While the agent works on the site, which may switch its theme or write its files itself.
  const disabled = busy || status === "building"
  const design = plan ? normalizeSiteDesign(plan.design) : null
  const [frames] = React.useState(() => new SiteThemeFrames())
  // The theme picked but not saved yet; null shows the plan's.
  const [chosen, setChosen] = React.useState<string | null>(null)

  const saved = React.useRef<Saved | null>(design && { direction: design.direction, themeId: design.themeId, preview: null })
  const wanted = React.useRef<string | null>(null)
  const saving = React.useRef(false)
  const planRef = React.useRef(plan)
  const disabledRef = React.useRef(disabled)
  React.useEffect(() => {
    planRef.current = plan
    disabledRef.current = disabled
  })

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => frames.handle(event)
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [frames])

  // The agent's set_theme, or the first plan: the frames follow it, if they were showing a theme of their own.
  const direction = design?.direction
  const themeId = design?.themeId
  const mode = design?.mode
  // Looked at again once the owner's own saves settle, in case the agent's change came meanwhile.
  React.useEffect(() => {
    if (!direction || !themeId || chosen !== null || saving.current || wanted.current !== null) return
    const current = saved.current
    if (current?.direction === direction && current.themeId === themeId) return
    const preview = frames.current ? siteThemePreview({ direction, themeId, mode }) : null
    saved.current = { direction, themeId, preview }
    if (frames.current) {
      frames.set(preview)
      // The agent has written its files already.
      frames.settle()
    }
  }, [chosen, direction, frames, mode, themeId])

  const failure = React.useCallback(
    async (response: Response | null) => {
      const body = await response?.json().catch(() => null)
      if (body?.reason === "siteThemeBuilding") return t("building")
      return t("saveFailed")
    },
    [t]
  )

  const drain = React.useCallback(async () => {
    if (saving.current) return
    saving.current = true
    // Whether the last save reached the preview's VM, so the frames show what its stylesheet now has.
    let inPreview = false
    try {
      while (wanted.current !== null && wanted.current !== saved.current?.themeId) {
        const target = wanted.current
        const response = await fetch(`/api/projects/${projectId}/site-theme`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ themeId: target }),
        }).catch(() => null)
        const body = response?.ok ? await response.json().catch(() => null) : null
        if (body && isSitePlan(body.plan)) {
          const next = normalizeSiteDesign(body.plan.design)
          saved.current = { direction: next.direction, themeId: next.themeId, preview: siteThemePreview(next) }
          apply({ type: "site-plan", plan: body.plan })
          const files: SiteFile[] = Array.isArray(body.files) ? body.files : []
          if (files.length > 0) apply({ type: "site-files", put: files, removed: [] })
          inPreview = body.synced === true
          continue
        }
        inPreview = false
        // Clicked past while it was on its way: the later choice goes next.
        if (wanted.current !== target) continue
        wanted.current = null
        frames.set(saved.current?.preview ?? null)
        apply({ type: "error", message: await failure(response) })
      }
      // A frame that loads from now on gets the saved theme from the stylesheet. Until then, one that loads mid-save
      // is given it again on its `ready`.
      if (inPreview) frames.settle()
      wanted.current = null
      setChosen(null)
    } finally {
      saving.current = false
    }
  }, [apply, failure, frames, projectId])

  const change = React.useCallback(
    (next: string) => {
      const current = planRef.current
      if (!enabled || !current || disabledRef.current) return
      const { direction: currentDirection } = normalizeSiteDesign(current.design)
      if (!DESIGN_DIRECTIONS[currentDirection].themes.some((theme) => theme.id === next)) return
      if (next === (wanted.current ?? saved.current?.themeId)) return
      // The frames first, so the colours change before anything is saved.
      frames.set(siteThemePreview({ direction: currentDirection, themeId: next }))
      wanted.current = next
      setChosen(next)
      void drain()
    },
    [drain, enabled, frames]
  )

  return {
    frames: enabled ? frames : null,
    direction: design ? (DESIGN_DIRECTIONS[design.direction] as DesignDirection) : null,
    themeId: chosen ?? design?.themeId ?? null,
    disabled,
    change,
  }
}

/** Puts a frame of the site on `frames` while it shows `url`, so it gets the owner's instant theme. */
export function useSiteThemeFrame(frames: SiteThemeFrames | null | undefined, frame: React.RefObject<HTMLIFrameElement | null>, url: string | null) {
  React.useEffect(() => {
    const origin = frameOriginOf(url)
    if (!frames || !origin) return
    return frames.add({ origin, window: () => frame.current?.contentWindow ?? null })
  }, [frame, frames, url])
}
