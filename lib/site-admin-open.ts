// Open admin: the owner's website admin in a tab of its own, signed in through a one-time link. Client-safe.

import { isSafePreviewUrl } from "@/lib/site-preview-protocol"

export type OpenAdminResult = "opened" | "needsPreview" | "failed"

type Tab = { opener: unknown; location: { href: string }; close(): void }

/**
 * Opens the tab first, in the click, so a popup blocker lets it through, and cuts it off from this window. Then it
 * asks for the link and sends the tab there, or closes it again. The link is only followed to the site's own
 * `https:` origin, never this app's: the preview's, or with `target: "live"` the published site's.
 */
export async function openSiteAdmin({
  projectId,
  appOrigin,
  target = "preview",
  open,
  request,
}: {
  projectId: string
  appOrigin: string
  target?: "preview" | "live"
  open: (url: string, target: string) => Tab | null
  request: (input: string, init: RequestInit) => Promise<Response>
}): Promise<OpenAdminResult> {
  const tab = open("", "_blank")
  if (!tab) return "failed"
  tab.opener = null

  const response = await request(`/api/projects/${projectId}/site-admin-link`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ target }),
    cache: "no-store",
  }).catch(() => null)
  const body: unknown = await response?.json().catch(() => null)
  const url = typeof body === "object" && body !== null ? (body as { url?: unknown }).url : undefined
  if (response?.ok && typeof url === "string" && isSafePreviewUrl(url, appOrigin)) {
    tab.location.href = url
    return "opened"
  }
  tab.close()
  const reason = typeof body === "object" && body !== null ? (body as { reason?: unknown }).reason : undefined
  return response?.status === 409 && reason === "sitePreviewNotRunning" ? "needsPreview" : "failed"
}
