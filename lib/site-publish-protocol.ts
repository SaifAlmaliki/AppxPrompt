// Types shared by the site publish routes (server) and the publish panel (client).

import { MAX_PROMPT_LENGTH } from "@/lib/projects"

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
  /** The owner's own choice. Free shows the badge whatever it is, so off on Free means it comes back. */
  badgeSaved: boolean
  canRemoveBadge: boolean
  /** The site is online at an address that isn't its name's: renamed, it moves once a publish of it is READY. */
  moving: boolean
}

/** What `GET /publish/site` answers. */
export type SitePublishState = { available: boolean; site: SitePublishSummary | null }

export const SITE_PUBLISH_POLL_MS = 5000

/** How long to wait before asking again: only while a publish runs and someone can see it. */
export function sitePublishPollDelay(site: SitePublishSummary | null, tabVisible: boolean): number | null {
  return site?.status === "deploying" && tabVisible ? SITE_PUBLISH_POLL_MS : null
}

/** Where a publish's step is in SITE_PUBLISH_STEPS, or -1 before it has one. */
export function stepIndex(step: SitePublishStep | null): number {
  return step === null ? -1 : SITE_PUBLISH_STEPS.indexOf(step)
}

const FENCE_END = "\n```"
const CUT_MARK = "…\n"

/**
 * The website chat message Fix it sends: the intro, then what the build said in a fence. A run of three or more
 * backticks in the output is cut to two, so nothing in it can close the fence early. The whole message fits the
 * chat's MAX_PROMPT_LENGTH: a longer output keeps only its end, where the error is, after a "…" line.
 */
export function fixItMessage(intro: string, output: string): string {
  const start = `${intro}\n\n\`\`\`\n`
  const body = output.replace(/`{3,}/g, "``")
  const room = MAX_PROMPT_LENGTH - start.length - FENCE_END.length
  if (body.length <= room) return `${start}${body}${FENCE_END}`
  const keep = Math.max(0, room - CUT_MARK.length)
  let tail = keep > 0 ? body.slice(-keep) : ""
  // Never start on the second half of a surrogate pair.
  if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1)
  return `${start}${CUT_MARK}${tail}${FENCE_END}`
}
