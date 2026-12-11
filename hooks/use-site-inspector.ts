"use client"

import * as React from "react"

import {
  acceptFromFrame,
  INSPECTOR_CHANNEL,
  type InspectedSiteElement,
  type InspectorMessage,
  type SiteRect,
  type WorkspaceMessage,
} from "@/lib/site-inspector-protocol"

type Hovered = Pick<InspectedSiteElement, "source" | "tag" | "rect">
type Outgoing = WorkspaceMessage extends infer M ? (M extends WorkspaceMessage ? Omit<M, "channel"> : never) : never

export type SiteInspectorHandlers = {
  /** Each `ready`, which a page load in the frame sends again. */
  onReady?(path: string): void
  onSelected?(element: InspectedSiteElement | null): void
  onMoved?(rect: SiteRect): void
  onEscape?(): void
}

/** The frame's origin, from the address it was sent to; null when there's none to trust. */
function originOf(url: string | null): string | null {
  if (!url) return null
  try {
    const { origin } = new URL(url)
    return origin === "null" ? null : origin
  } catch {
    return null
  }
}

/**
 * Talks to the dev-only inspector in the website preview's frame. Only messages from that frame's window at the
 * preview's current origin are heard, and every one is only a claim about the page. Posts go to that exact origin.
 */
export function useSiteInspector(
  frame: React.RefObject<HTMLIFrameElement | null>,
  previewUrl: string | null,
  handlers: SiteInspectorHandlers = {},
) {
  const origin = originOf(previewUrl)
  const [state, setState] = React.useState<{
    origin: string | null
    ready: boolean
    path: string | null
    hovered: Hovered | null
    selected: InspectedSiteElement | null
  }>({ origin, ready: false, path: null, hovered: null, selected: null })
  // A new origin is a new VM, whose page says nothing yet.
  if (state.origin !== origin) setState({ origin, ready: false, path: null, hovered: null, selected: null })

  const handlersRef = React.useRef(handlers)
  React.useEffect(() => {
    handlersRef.current = handlers
  })

  React.useEffect(() => {
    if (!origin) return
    function onMessage(event: MessageEvent) {
      // Read each time: the frame's window is another one after it's swapped.
      const message: InspectorMessage | null = acceptFromFrame(event, { origin, window: frame.current?.contentWindow ?? null })
      if (!message) return
      const on = handlersRef.current
      switch (message.type) {
        case "ready":
          setState((current) => ({ ...current, ready: true, path: message.path, hovered: null, selected: null }))
          on.onReady?.(message.path)
          return
        case "location":
          setState((current) => ({ ...current, path: message.path, hovered: null }))
          return
        case "hover":
          setState((current) => (current.hovered?.source === message.element?.source && current.hovered?.rect === message.element?.rect ? current : { ...current, hovered: message.element }))
          return
        case "element-selected":
          setState((current) => ({ ...current, selected: message.element }))
          on.onSelected?.(message.element)
          return
        case "element-moved":
          setState((current) => (current.selected ? { ...current, selected: { ...current.selected, rect: message.rect } } : current))
          on.onMoved?.(message.rect)
          return
        case "edit-escape":
          on.onEscape?.()
          return
      }
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [frame, origin])

  const post = React.useCallback(
    (message: Outgoing) => {
      const target = frame.current?.contentWindow
      if (!target || !origin) return
      target.postMessage({ ...message, channel: INSPECTOR_CHANNEL }, origin)
    },
    [frame, origin],
  )

  return { ready: state.ready, path: state.path, hovered: state.hovered, selected: state.selected, post }
}
