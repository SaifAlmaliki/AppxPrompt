// What the website preview API answers. Shared by the client and the server, so nothing here imports runner code.

import { PAGE_PATH } from "@/lib/site-protocol"

export type SitePreviewStatus =
  | { state: "running"; url: string }
  | { state: "starting" }
  /** `resumesAt` is an ISO time, the next UTC midnight. */
  | { state: "paused"; reason: "project" | "user"; resumesAt: string }
  /** The platform-wide ceiling of running previews is reached. */
  | { state: "busy" }
  | { state: "unavailable" }

/** The page widths the preview frame shows the site at. */
export const DEVICE_WIDTHS = { desktop: 1280, tablet: 834, phone: 390 } as const

export type Device = keyof typeof DEVICE_WIDTHS

/**
 * How long to wait before asking again, or null to stop. Asking can start or extend a VM, so a hidden tab only
 * follows a start already in flight: a running site is kept alive, and a free spot waited for, only while it's seen.
 */
export function nextPollDelay(status: SitePreviewStatus, tabVisible: boolean): number | null {
  switch (status.state) {
    case "starting":
      return 2000
    case "running":
      return tabVisible ? 60_000 : null
    case "busy":
      return tabVisible ? 10_000 : null
    case "paused":
    case "unavailable":
      return null
  }
}

/** Whether a hidden tab keeps asking: only to follow a start already in flight until it finishes. */
export function pollsWhileHidden(last: SitePreviewStatus | null): boolean {
  return last?.state === "starting"
}

/** After a failed request, how long until the next: 3s, 6s, 12s… up to half a minute. Null in a hidden tab, but for a start in flight. */
export function retryPollDelay(failures: number, tabVisible: boolean, last: SitePreviewStatus | null): number | null {
  if (!tabVisible && !pollsWhileHidden(last)) return null
  return Math.min(3000 * 2 ** (failures - 1), 30_000)
}

/** A tab opened in the background asks only once it's seen. */
export function pollsOnMount(tabVisible: boolean): boolean {
  return tabVisible
}

/** The preview runs on its own `https:` origin, never this app's, so it can't reach the app's cookies. */
export function isSafePreviewUrl(url: string, appOrigin: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return parsed.protocol === "https:" && parsed.origin !== appOrigin
}

/** The address the frame shows: a running preview's, on a safe origin. Anything else is never framed. */
export function framedPreviewUrl(status: SitePreviewStatus | null, appOrigin: string): string | null {
  return status?.state === "running" && isSafePreviewUrl(status.url, appOrigin) ? status.url : null
}

/** The enter address, sent on to a page's path. A path that isn't a page's sends it to "/". */
export function withPreviewPath(url: string, path: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  parsed.searchParams.set("to", PAGE_PATH.test(path) ? path : "/")
  return parsed.toString()
}

/**
 * After a change that stops the VM once its answer is sent, such as a service's credentials: how long the workspace
 * keeps asking for the new one, and how often, while the old VM still answers.
 */
export const RESTART_WATCH_MS = 20_000
export const RESTART_POLL_MS = 2000

/** A running preview's origin, which is its VM's; null when its address can't be read. */
export function previewOriginOf(url: string): string | null {
  try {
    const { origin } = new URL(url)
    return origin === "null" ? null : origin
  } catch {
    return null
  }
}

/** Whether an answer still comes from the VM a restart is waited for to replace: running at that origin, inside the watch. */
export function stillBeforeRestart(watch: { origin: string; until: number } | null, next: SitePreviewStatus, now: number): boolean {
  if (!watch || now >= watch.until || next.state !== "running") return false
  return previewOriginOf(next.url) === watch.origin
}

/** Under the preview cookie's lifetime, so an open frame gets a fresh one before it runs out. */
export const frameTokenMaxAgeMs = 50 * 60_000

/** Whether the frame's address is old enough that the next one should replace it. */
export function shouldSwapFrame({ frameSince, now }: { frameSince: number; now: number }): boolean {
  return now - frameSince > frameTokenMaxAgeMs
}
