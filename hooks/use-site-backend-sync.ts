"use client"

import * as React from "react"

import { isSiteBackendReady, SITE_SYNC_MESSAGE, type SiteSyncMessage } from "@/lib/site-backend-protocol"

/**
 * The answer to a message at the workspace's window: the sync message, when it's the frame's own site saying its
 * backend is ready, from the origin the frame was sent to. Null for anything else.
 */
export function syncMessageFor(
  event: { source: unknown; origin: string; data: unknown },
  frame: { contentWindow: unknown },
  frameOrigin: string,
  syncing: boolean
): SiteSyncMessage | null {
  if (!frame.contentWindow || event.source !== frame.contentWindow) return null
  if (event.origin !== frameOrigin || !isSiteBackendReady(event.data)) return null
  return { type: SITE_SYNC_MESSAGE, syncing }
}

/**
 * Tells the site in `frame` whether to load its data again every few seconds: each time its backend says it's ready,
 * since a page load starts it over, and again whenever `syncing` changes. Only ever posted to `frameOrigin`.
 */
export function useSiteBackendSync(frame: HTMLIFrameElement | null, frameOrigin: string | null, syncing: boolean): void {
  const syncingRef = React.useRef(syncing)
  React.useEffect(() => {
    syncingRef.current = syncing
  })

  React.useEffect(() => {
    if (!frame || !frameOrigin) return
    function onMessage(event: MessageEvent) {
      const message = syncMessageFor(event, frame!, frameOrigin!, syncingRef.current)
      if (message) frame!.contentWindow?.postMessage(message, frameOrigin!)
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [frame, frameOrigin])

  // Only a change is posted: a page that loads from here on asks, and is answered above.
  const posted = React.useRef(syncing)
  React.useEffect(() => {
    if (posted.current === syncing) return
    posted.current = syncing
    if (frame && frameOrigin) frame.contentWindow?.postMessage({ type: SITE_SYNC_MESSAGE, syncing } satisfies SiteSyncMessage, frameOrigin)
  }, [frame, frameOrigin, syncing])
}
