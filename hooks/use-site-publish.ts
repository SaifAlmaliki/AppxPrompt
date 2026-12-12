"use client"

import * as React from "react"
import { useTranslations } from "next-intl"

import { sitePublishPollDelay, type SitePublishState, type SitePublishSummary } from "@/lib/site-publish-protocol"

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange)
  return () => document.removeEventListener("visibilitychange", onChange)
}

type Body = { available?: boolean; site?: SitePublishSummary | null; error?: string; code?: string }

async function ask(url: string, init: RequestInit = {}): Promise<{ ok: boolean; body: Body | null }> {
  const response = await fetch(url, { cache: "no-store", ...init }).catch(() => null)
  const body: unknown = await response?.json().catch(() => null)
  return { ok: Boolean(response?.ok), body: typeof body === "object" && body !== null ? (body as Body) : null }
}

const sendJson = (method: "POST" | "PUT", value?: unknown): RequestInit =>
  value === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) }

/** Held with the project it's for, so another project's never shows, even in the render before it's asked for. */
type For<T> = { projectId: string; value: T } | null

const of = <T,>(held: For<T>, projectId: string) => (held?.projectId === projectId ? held.value : null)

/**
 * The website's published site, for the Publish dialog and the header's button. It lives in the workspace, so a
 * publish is followed with the dialog closed, but only while the tab can be seen. The server holds the status, so a
 * reload picks it back up. As `useWebPublish`'s, a refused publish answers with the server's code.
 */
export function useSitePublish(projectId: string, enabled = true) {
  const [stored, setStored] = React.useState<For<SitePublishState>>(null)
  // A refused publish or badge change, which stays until the next one. The first GET's failure only shows with nothing to show.
  const [actionError, setActionError] = React.useState<For<string>>(null)
  const [loadError, setLoadError] = React.useState<For<string>>(null)
  const [startingFor, setStartingFor] = React.useState<string | null>(null)
  const [polls, setPolls] = React.useState(0)
  const t = useTranslations("workspace.errors")
  const visible = React.useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState === "visible",
    () => true
  )

  const state = of(stored, projectId)
  const site = state?.site ?? null
  const starting = startingFor === projectId
  const error = of(actionError, projectId) ?? (state ? null : of(loadError, projectId))

  // Moves on whenever the project changes or the hook unmounts: an answer that comes back after is dropped.
  const generation = React.useRef(0)
  // Moves on with every change asked for, so a GET that set off before one can't put back what it replaced.
  const changes = React.useRef(0)
  const loading = React.useRef<AbortController | null>(null)
  const again = React.useRef(false)

  const put = React.useCallback(
    (summary: SitePublishSummary | null) =>
      setStored((prev) => ({ projectId, value: { available: of(prev, projectId)?.available ?? true, site: summary } })),
    [projectId]
  )

  /** One GET at a time: asked for while one runs, it runs again once that one is done. */
  const refresh = React.useCallback(async () => {
    if (loading.current) {
      again.current = true
      return
    }
    const gen = generation.current
    const controller = new AbortController()
    loading.current = controller
    try {
      do {
        again.current = false
        const seen = changes.current
        const { ok, body } = await ask(`/api/projects/${projectId}/publish/site`, { signal: controller.signal })
        if (gen !== generation.current) return
        if (seen !== changes.current) continue
        if (ok && body) {
          setStored({ projectId, value: { available: body.available === true, site: body.site ?? null } })
          setLoadError(null)
        } else {
          setLoadError({ projectId, value: body?.error ?? t("network") })
        }
      } while (again.current)
    } finally {
      if (loading.current === controller) {
        loading.current = null
        setPolls((n) => n + 1)
      }
    }
  }, [projectId, t])

  React.useEffect(() => {
    const gen = ++generation.current
    if (enabled) void refresh()
    return () => {
      if (generation.current === gen) generation.current++
      loading.current?.abort()
      loading.current = null
      again.current = false
    }
  }, [enabled, refresh])

  // Follows a running publish, one GET after another, and stops when it isn't running or can't be seen.
  const delay = starting ? null : sitePublishPollDelay(site, visible)
  React.useEffect(() => {
    if (delay === null) return
    const timer = setTimeout(() => void refresh(), delay)
    return () => clearTimeout(timer)
  }, [delay, polls, refresh])

  // Looked at again: catch up straight away rather than at the next tick.
  const deploying = site?.status === "deploying"
  const wasVisible = React.useRef(visible)
  React.useEffect(() => {
    if (visible && !wasVisible.current && deploying) void refresh()
    wasVisible.current = visible
  }, [visible, deploying, refresh])

  /** Answers with the server's code when it refused, such as an upgrade reason. */
  const publish = React.useCallback(async (): Promise<string | undefined> => {
    const gen = generation.current
    setStartingFor(projectId)
    setActionError(null)
    changes.current++
    try {
      const { ok, body } = await ask(`/api/projects/${projectId}/publish/site`, sendJson("POST"))
      if (gen !== generation.current) return
      if (!ok || !body) {
        setActionError({ projectId, value: body?.error ?? t("network") })
        // A publish already running is one this tab should follow.
        void refresh()
        return body?.code
      }
      put(body.site ?? null)
    } finally {
      setStartingFor((prev) => (prev === projectId ? null : prev))
    }
  }, [projectId, put, refresh, t])

  /** The new address, as typed: the server normalizes and checks it. Answers with why it wasn't saved, or null. */
  const rename = React.useCallback(
    async (name: string): Promise<string | null> => {
      const gen = generation.current
      changes.current++
      const { ok, body } = await ask(`/api/projects/${projectId}/publish/site/name`, sendJson("PUT", { name }))
      if (gen !== generation.current) return null
      if (!ok || !body) return body?.error ?? t("network")
      put(body.site ?? null)
      return null
    },
    [projectId, put, t]
  )

  /** Whether the next publish shows the badge. Answers with the server's code when it refused. */
  const setBadge = React.useCallback(
    async (show: boolean): Promise<string | undefined> => {
      const gen = generation.current
      setActionError(null)
      changes.current++
      const { ok, body } = await ask(`/api/projects/${projectId}/publish/site/badge`, sendJson("PUT", { show }))
      if (gen !== generation.current) return
      if (!ok || !body) {
        setActionError({ projectId, value: body?.error ?? t("network") })
        return body?.code
      }
      put(body.site ?? null)
    },
    [projectId, put, t]
  )

  return { state, starting, error, publish, rename, setBadge, refresh, active: starting || deploying }
}

export type SitePublishHook = ReturnType<typeof useSitePublish>
