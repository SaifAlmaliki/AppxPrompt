"use client"

import * as React from "react"
import { useTranslations } from "next-intl"

import { readEvents } from "@/hooks/use-project-agent"
import { messageWithElement, messageWithFailure, type AgentEvent, type AgentRequest } from "@/lib/agent-protocol"
import { isUpgradeReason } from "@/lib/plans"
import type { ServiceSummary } from "@/lib/services/protocol"
import { backendChangeOf, siteAgentReducer, type SiteAgentState } from "@/lib/site-agent-state"
import { useUpgradeDialog } from "@/components/billing/upgrade-dialog"

const MAX_RECONNECTS = 5

/**
 * Talks to a website project's agent, as `useProjectAgent` does for an app: sends requests, reads the
 * streamed events, and keeps the chat, plan, pages and files up to date. On mount it picks up any work that's
 * waiting, like a fresh prompt from the home page or an unfinished build.
 */
export function useSiteAgent(
  projectId: string,
  initial: Pick<SiteAgentState, "messages" | "status" | "plan" | "pages" | "title" | "files" | "backend" | "serverRoutes" | "services">,
  readOnly: boolean
): SiteAgentState & {
  send(request: AgentRequest): Promise<boolean>
  /** Applies an event the workspace made itself, such as the files a hand edit saved, as if the agent sent it. */
  apply(event: AgentEvent): void
  /** Connects this site to the account the person already connected, or disconnects it. */
  changeBackend(method: "POST" | "DELETE"): Promise<boolean>
  clearBackendRequest(): void
  /** What the services dialog saved, or null for a service it took out of the site. */
  serviceChanged(slug: string, summary: ServiceSummary | null): void
  clearServiceRequest(): void
} {
  const [state, dispatch] = React.useReducer(siteAgentReducer, {
    ...initial,
    serviceRequests: [],
    backendRequest: null,
    busy: false,
    activity: null,
    streamingText: "",
    reasoning: "",
    error: null,
    writing: null,
    lastWritten: null,
    siteHostsChanges: 0,
  })
  const busyRef = React.useRef(false)
  const openUpgrade = useUpgradeDialog()
  const t = useTranslations("chat")

  const send = React.useCallback(
    async (request: AgentRequest): Promise<boolean> => {
      if (busyRef.current) return false
      busyRef.current = true
      const optimistic =
        request.action === "message"
          ? {
              id: `local-${Date.now()}`,
              role: "user" as const,
              // As it's stored, so the chat shows the element or failure it was about straight away.
              content: request.element
                ? messageWithElement(request.content, request.element)
                : request.failure
                  ? messageWithFailure(request.content, request.failure)
                  : request.content,
            }
          : request.action === "confirm"
            ? { id: `local-${Date.now()}`, role: "user" as const, content: t("confirmMessage") }
            : undefined
      dispatch({ type: "begin", optimistic })

      try {
        let response = await fetch(`/api/projects/${projectId}/agent`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        })
        if (!response.ok || !response.body) {
          const body = await response.json().catch(() => null)
          if (isUpgradeReason(body?.code)) openUpgrade(body.code)
          dispatch({ type: "fail", message: body?.error ?? t("errors.agentStart"), removeId: optimistic?.id })
          return false
        }

        // Long streams can drop. The work carries on on the server, so attach to it again.
        for (let attempt = 0; ; attempt++) {
          const onEvent = (event: AgentEvent) => {
            if (event.type === "upgrade") openUpgrade(event.reason)
            dispatch({ type: "event", event })
          }
          if (await readEvents(response.body, onEvent)) return true
          if (attempt === MAX_RECONNECTS) throw new Error("Lost the connection.")
          await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)))
          dispatch({ type: "reconnect" })
          response = await fetch(`/api/projects/${projectId}/agent`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "start" }),
          })
          if (!response.ok || !response.body) throw new Error("Couldn't attach again.")
        }
      } catch {
        dispatch({ type: "fail", message: t("errors.connectionLost") })
        return false
      } finally {
        busyRef.current = false
        dispatch({ type: "end" })
      }
    },
    [openUpgrade, projectId, t]
  )

  // Start (or reattach to) the agent once when the workspace opens.
  const started = React.useRef(false)
  React.useEffect(() => {
    // Only the owner runs the agent. Someone the project was shared with sees it as it was when the page loaded.
    if (started.current || readOnly) return
    started.current = true
    const last = initial.messages.at(-1)
    if (initial.status === "building" || (initial.status === "planning" && last?.role === "user")) {
      void send({ action: "start" })
    }
  }, [initial.messages, initial.status, readOnly, send])

  const apply = React.useCallback((event: AgentEvent) => dispatch({ type: "event", event }), [])

  const planRef = React.useRef(state.plan)
  React.useEffect(() => {
    planRef.current = state.plan
  })
  // As useProjectAgent's. A disconnect also rewrites the generated files, which its answer holds.
  const changeBackend = React.useCallback(
    async (method: "POST" | "DELETE") => {
      const response = await fetch(`/api/projects/${projectId}/backend`, { method }).catch(() => null)
      if (!response?.ok) return false
      const change = backendChangeOf(method, planRef.current, await response.json().catch(() => null))
      if (!change) return false
      dispatch({ type: "backend-changed", ...change })
      return true
    },
    [projectId]
  )

  const clearBackendRequest = React.useCallback(() => dispatch({ type: "backend-request-handled" }), [])
  const serviceChanged = React.useCallback(
    (slug: string, summary: ServiceSummary | null) => dispatch({ type: "service-changed", slug, summary }),
    []
  )
  const clearServiceRequest = React.useCallback(() => dispatch({ type: "service-request-handled" }), [])

  return { ...state, send, apply, changeBackend, clearBackendRequest, serviceChanged, clearServiceRequest }
}
