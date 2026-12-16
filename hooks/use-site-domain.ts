"use client"

import * as React from "react"
import { useTranslations } from "next-intl"

import { PLANS, type PlanId } from "@/lib/plans"
import { CUSTOM_DOMAIN_STATUSES, type SiteDomainState } from "@/lib/site-domain-protocol"

export type DomainView = "locked" | "publish-first" | "form" | "pending" | "connected" | "loading"

/**
 * Which screen the domain section shows. Locked only when the plan has no custom domain and nothing is connected,
 * so a downgraded owner still sees theirs. Ownership, a waiting registrar, and a misconfigured DNS all share the
 * records screen. `removeOnNextPublish` does not pick a screen.
 */
export function domainView(input: { plan: PlanId; published: boolean; state: SiteDomainState | null }): DomainView {
  if (input.state === null) return "loading"
  if (input.state.state === "none") {
    if (!PLANS[input.plan].customDomain) return "locked"
    return input.published ? "form" : "publish-first"
  }
  if (input.state.state === "connected") return "connected"
  return "pending"
}

type Held<T> = { projectId: string; value: T } | null

const of = <T,>(held: Held<T>, projectId: string) => (held?.projectId === projectId ? held.value : null)

const endpoint = (projectId: string) => `/api/projects/${projectId}/publish/site/domain`

function isSiteDomainState(body: unknown): body is SiteDomainState {
  if (typeof body !== "object" || body === null || !("state" in body)) return false
  const state = (body as { state: unknown }).state
  return state === "none" || CUSTOM_DOMAIN_STATUSES.some((status) => status === state)
}

function errorOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("error" in body)) return null
  const error = (body as { error: unknown }).error
  return typeof error === "string" ? error : null
}

/**
 * The owner's domain for the Publish dialog. One GET each time `enabled` becomes true (the dialog opening).
 * The error is the route's `error` string. A success body is a `SiteDomainState`, and a failed check keeps the
 * state already shown.
 */
export function useSiteDomain(projectId: string, enabled: boolean): {
  state: SiteDomainState | null
  error: string | null
  busy: boolean
  connect: (domain: string) => Promise<void>
  checkAgain: () => Promise<void>
  remove: () => Promise<void>
} {
  const t = useTranslations("workspace.errors")
  const network = React.useRef(t)
  network.current = t

  const [stored, setStored] = React.useState<Held<SiteDomainState>>(null)
  const [storedError, setStoredError] = React.useState<Held<string>>(null)
  const [busyFor, setBusyFor] = React.useState<string | null>(null)

  // Moves on when the dialog closes or the project changes, so a late answer is dropped.
  const generation = React.useRef(0)
  // Moves on with each action, so a GET that started before it can't overwrite what the action stored.
  const changes = React.useRef(0)
  // The request that currently owns `busy`. An older one finishing must not clear a newer one's busy flag.
  const runId = React.useRef(0)

  const run = React.useCallback(
    async (gen: number, init: RequestInit, invalidate: boolean) => {
      if (invalidate) changes.current++
      const seen = changes.current
      const id = ++runId.current
      setBusyFor(projectId)
      setStoredError(null)
      try {
        const response = await fetch(endpoint(projectId), { cache: "no-store", ...init }).catch(() => null)
        if (gen !== generation.current || init.signal?.aborted || seen !== changes.current) return
        const body: unknown = await response?.json().catch(() => null)
        if (gen !== generation.current || init.signal?.aborted || seen !== changes.current) return
        if (response?.ok && isSiteDomainState(body)) {
          setStored({ projectId, value: body })
          return
        }
        setStoredError({ projectId, value: errorOf(body) ?? network.current("network") })
      } finally {
        if (runId.current === id) setBusyFor((current) => (current === projectId ? null : current))
      }
    },
    [projectId]
  )

  const runRef = React.useRef(run)
  runRef.current = run

  React.useEffect(() => {
    if (!enabled) return
    const gen = ++generation.current
    const controller = new AbortController()
    void runRef.current(gen, { method: "GET", signal: controller.signal }, false)
    return () => {
      generation.current++
      controller.abort()
    }
  }, [enabled, projectId])

  const act = React.useCallback(
    (init: RequestInit) => run(generation.current, init, true),
    [run]
  )

  const connect = React.useCallback(
    (domain: string) =>
      act({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ domain }) }),
    [act]
  )
  const checkAgain = React.useCallback(() => act({ method: "GET" }), [act])
  const remove = React.useCallback(() => act({ method: "DELETE" }), [act])

  return { state: of(stored, projectId), error: of(storedError, projectId), busy: busyFor === projectId, connect, checkAgain, remove }
}
