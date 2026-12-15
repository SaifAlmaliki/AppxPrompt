"use client"

import * as React from "react"

import {
  nextPollDelay,
  pollsOnMount,
  pollsWhileHidden,
  previewOriginOf,
  RESTART_POLL_MS,
  RESTART_WATCH_MS,
  retryPollDelay,
  shouldSwapFrame,
  stillBeforeRestart,
  type SitePreviewStatus,
} from "@/lib/site-preview-protocol"

/** Coming back to the tab asks again at once, unless it asked this recently. */
const MIN_VISIBLE_GAP_MS = 5000

const KNOWN_STATES: SitePreviewStatus["state"][] = ["running", "starting", "paused", "busy", "unavailable"]

const tabVisible = () => document.visibilityState === "visible"

/**
 * The owner's website preview: starts it, follows it while it starts, and keeps it alive while the tab
 * is seen. A hidden tab asks nothing, except to follow a start already in flight. A running preview keeps
 * its frame address, so a fresh token never reloads the page under the person, until that address is old
 * enough that its cookie would run out, or a new VM answers; then the next one replaces it. Turned off, it asks
 * nothing at all.
 */
export function useSitePreview(
  projectId: string,
  enabled = true
): { status: SitePreviewStatus | null; reload(options?: { restarting?: boolean }): void; retry(): void } {
  const [status, setStatus] = React.useState<SitePreviewStatus | null>(null)
  const pollNow = React.useRef<(options?: { retry?: boolean; restarting?: boolean }) => void>(() => {})
  const forceSwap = React.useRef(false)

  React.useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let inFlight = false
    let failures = 0
    let lastAsked = 0
    let last: SitePreviewStatus | null = null
    let frame: { url: string; since: number } | null = null
    // The VM the server stops after a change's answer, until another answers or the watch is over.
    let restart: { origin: string; until: number } | null = null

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
      // A new VM's address always replaces the old one's, even when no start was seen between them.
      const newVm = frame !== null && previewOriginOf(frame.url) !== previewOriginOf(next.url)
      if (!frame || forceSwap.current || newVm || shouldSwapFrame({ frameSince: frame.since, now })) {
        frame = { url: next.url, since: now }
        forceSwap.current = false
      }
      const url = frame.url
      setStatus((current) => (current?.state === "running" && current.url === url ? current : { state: "running", url }))
    }

    async function poll(options: { retry?: boolean } = {}) {
      if (inFlight || cancelled) return
      clearTimeout(timer)
      timer = undefined
      inFlight = true
      lastAsked = Date.now()
      let next: SitePreviewStatus | null = null
      let retry = false
      try {
        const response = await fetch(`/api/projects/${projectId}/site-preview`, {
          method: "POST",
          cache: "no-store",
          // Asks the server to forget earlier failed starts and try once more.
          ...(options.retry ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ retry: true }) } : {}),
        })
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
        schedule(retryPollDelay(failures, tabVisible(), last))
        return
      }
      failures = 0
      apply(next)
      if (restart && !stillBeforeRestart(restart, next, Date.now())) restart = null
      schedule(restart && tabVisible() ? RESTART_POLL_MS : nextPollDelay(next, tabVisible()))
    }

    function onVisibilityChange() {
      if (!tabVisible()) {
        // Asking can start or extend a VM, so a hidden tab only keeps following a start in flight.
        if (!pollsWhileHidden(last)) schedule(null)
        return
      }
      if (inFlight) return
      if (last?.state === "unavailable") return
      if (last?.state === "paused" && Date.now() < Date.parse(last.resumesAt)) return
      const since = Date.now() - lastAsked
      if (since >= MIN_VISIBLE_GAP_MS) void poll()
      else schedule(MIN_VISIBLE_GAP_MS - since)
    }

    pollNow.current = (options = {}) => {
      if (options.restarting) {
        const origin = last?.state === "running" ? previewOriginOf(last.url) : null
        restart = origin ? { origin, until: Date.now() + RESTART_WATCH_MS } : null
      }
      void poll({ retry: options.retry })
    }
    if (pollsOnMount(tabVisible())) void poll()
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      cancelled = true
      clearTimeout(timer)
      pollNow.current = () => {}
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [projectId, enabled])

  /**
   * Asks again now, and lets the answer give the frame a fresh address. `restarting`: the server stops the VM after
   * the answer to a change, such as a service's credentials, so the VM still running isn't framed again, and it asks
   * every few seconds until another answers (the usual start then follows), for up to RESTART_WATCH_MS.
   */
  const reload = React.useCallback((options: { restarting?: boolean } = {}) => {
    if (options.restarting) {
      pollNow.current({ restarting: true })
      return
    }
    forceSwap.current = true
    pollNow.current()
  }, [])

  /** Asks again now after failed starts, clearing them so a new start can begin. */
  const retry = React.useCallback(() => {
    forceSwap.current = true
    pollNow.current({ retry: true })
  }, [])

  return { status, reload, retry }
}
