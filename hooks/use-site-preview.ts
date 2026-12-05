"use client"

import * as React from "react"

import { nextPollDelay, shouldSwapFrame, type SitePreviewStatus } from "@/lib/site-preview-protocol"

/** Waits after a failed request: 3s, 6s, 12s… up to half a minute. */
function retryDelay(failures: number) {
  return Math.min(3000 * 2 ** (failures - 1), 30_000)
}

/** Coming back to the tab asks again at once, unless it asked this recently. */
const MIN_VISIBLE_GAP_MS = 5000

const KNOWN_STATES: SitePreviewStatus["state"][] = ["running", "starting", "paused", "busy", "unavailable"]

const tabVisible = () => document.visibilityState === "visible"

/**
 * The owner's website preview: starts it, follows it while it starts, and keeps it alive while the tab
 * is seen. A running preview keeps its frame address, so a fresh token never reloads the page under the
 * person, until that address is old enough that its cookie would run out; then the next one replaces it.
 */
export function useSitePreview(projectId: string): { status: SitePreviewStatus | null; reload(): void } {
  const [status, setStatus] = React.useState<SitePreviewStatus | null>(null)
  const pollNow = React.useRef<() => void>(() => {})
  const forceSwap = React.useRef(false)

  React.useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    let failures = 0
    let lastAsked = 0
    let last: SitePreviewStatus | null = null
    let frame: { url: string; since: number } | null = null

    function schedule(delay: number | null) {
      clearTimeout(timer)
      timer = delay === null ? undefined : setTimeout(() => void poll(), delay)
    }

    function apply(next: SitePreviewStatus) {
      last = next
      if (next.state !== "running") {
        frame = null
        setStatus(next)
        return
      }
      const now = Date.now()
      if (!frame || forceSwap.current || shouldSwapFrame({ frameSince: frame.since, now })) {
        frame = { url: next.url, since: now }
        forceSwap.current = false
      }
      const url = frame.url
      setStatus((current) => (current?.state === "running" && current.url === url ? current : { state: "running", url }))
    }

    async function poll() {
      if (inFlight || cancelled) return
      clearTimeout(timer)
      timer = undefined
      inFlight = true
      lastAsked = Date.now()
      let next: SitePreviewStatus | null = null
      let retry = false
      try {
        const response = await fetch(`/api/projects/${projectId}/site-preview`, { method: "POST", cache: "no-store" })
        if (response.ok) {
          const body = (await response.json()) as SitePreviewStatus
          if (KNOWN_STATES.includes(body?.state)) next = body
          else retry = true
        }
        // Not found, signed out or refused: asking again won't change the answer.
        else if ([401, 403, 404].includes(response.status)) next = { state: "unavailable" }
        else retry = true
      } catch {
        retry = true
      }
      inFlight = false
      if (cancelled) return
      if (retry || !next) {
        failures += 1
        schedule(retryDelay(failures))
        return
      }
      failures = 0
      apply(next)
      schedule(nextPollDelay(next, tabVisible()))
    }

    function onVisibilityChange() {
      if (!tabVisible()) {
        // A running site is only kept alive while someone can see it.
        if (last?.state === "running" && failures === 0) schedule(null)
        return
      }
      if (inFlight) return
      if (last?.state === "unavailable") return
      if (last?.state === "paused" && Date.now() < Date.parse(last.resumesAt)) return
      const since = Date.now() - lastAsked
      if (since >= MIN_VISIBLE_GAP_MS) void poll()
      else schedule(MIN_VISIBLE_GAP_MS - since)
    }

    pollNow.current = () => void poll()
    void poll()
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      cancelled = true
      clearTimeout(timer)
      pollNow.current = () => {}
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [projectId])

  /** Asks again now, and lets the answer give the frame a fresh address. */
  const reload = React.useCallback(() => {
    forceSwap.current = true
    pollNow.current()
  }, [])

  return { status, reload }
}
