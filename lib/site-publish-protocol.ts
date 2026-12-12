// Types shared by the site publish routes (server) and the publish panel (client).

export const SITE_PUBLISH_STATUSES = ["idle", "deploying", "ready", "failed", "suspended"] as const
export type SitePublishStatus = (typeof SITE_PUBLISH_STATUSES)[number]

export const SITE_PUBLISH_STEPS = ["checking", "uploading", "building", "going-live"] as const
export type SitePublishStep = (typeof SITE_PUBLISH_STEPS)[number]

/** Where a website project's published site stands. There's one per project, and each publish updates it. */
export type SitePublishSummary = {
  status: SitePublishStatus
  /** The step of the publish that's running. Null unless deploying. */
  step: SitePublishStep | null
  name: string | null
  /** `https://<name>.<SITES_DOMAIN>`, once the site has a name. */
  address: string | null
  /** The address that's online now. Set only once a deployment is ready, and kept through failed updates. */
  url: string | null
  error: string | null
  buildOutput: string | null
  publishedAt: string | null
  /** Whether the next publish shows the AppxPrompt badge. */
  badge: boolean
  canRemoveBadge: boolean
}

/** What `GET /publish/site` answers. */
export type SitePublishState = { available: boolean; site: SitePublishSummary | null }

export const SITE_PUBLISH_POLL_MS = 5000

/** How long to wait before asking again: only while a publish runs and someone can see it. */
export function sitePublishPollDelay(site: SitePublishSummary | null, tabVisible: boolean): number | null {
  return site?.status === "deploying" && tabVisible ? SITE_PUBLISH_POLL_MS : null
}
