// The messages between a generated site's browser backend and AppxPrompt's preview frame. AppxPrompt reads these
// constants, and the generated lib/backend/provider.ts has them interpolated, so the two can't drift.
// Client-safe: no imports.

/** What the site posts to its parent frame when its backend starts, so AppxPrompt knows it can ask it to sync. */
export const SITE_BACKEND_READY = "appx:backend-ready"

/** What AppxPrompt posts to turn the site's syncing on or off. */
export const SITE_SYNC_MESSAGE = "appx:syncing"

/** How often a syncing site loads its collections again: the mobile preview's interval. */
export const SITE_SYNC_INTERVAL_MS = 5000

export type SiteSyncMessage = { type: typeof SITE_SYNC_MESSAGE; syncing: boolean }

/** Whether a message from the site's frame says its backend is ready. */
export function isSiteBackendReady(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { type?: unknown }).type === SITE_BACKEND_READY
}
