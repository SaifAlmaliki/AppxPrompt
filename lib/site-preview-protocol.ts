// What the website preview API answers. Shared by the client and the server, so nothing here imports runner code.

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
 * How long to wait before asking again, or null to stop. A running site is pinged to keep it alive,
 * but only while someone can see it.
 */
export function nextPollDelay(status: SitePreviewStatus, tabVisible: boolean): number | null {
  switch (status.state) {
    case "starting":
      return 2000
    case "running":
      return tabVisible ? 60_000 : null
    case "busy":
      return 10_000
    case "paused":
    case "unavailable":
      return null
  }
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

/** Under the preview cookie's lifetime, so an open frame gets a fresh one before it runs out. */
export const frameTokenMaxAgeMs = 50 * 60_000

/** Whether the frame's address is old enough that the next one should replace it. */
export function shouldSwapFrame({ frameSince, now }: { frameSince: number; now: number }): boolean {
  return now - frameSince > frameTokenMaxAgeMs
}
