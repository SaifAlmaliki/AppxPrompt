import { describe, expect, it } from "vitest"

import { SITE_PUBLISH_STATUSES, SITE_PUBLISH_STEPS, sitePublishPollDelay, type SitePublishSummary } from "@/lib/site-publish-protocol"

const summary: SitePublishSummary = {
  status: "idle",
  step: null,
  name: "physio-clinic-x7k2",
  address: "https://physio-clinic-x7k2.appxprompt.com",
  url: null,
  error: null,
  buildOutput: null,
  publishedAt: null,
  badge: true,
  badgeSaved: true,
  canRemoveBadge: false,
}

describe("site publish protocol", () => {
  it("lists the statuses and steps in order", () => {
    expect(SITE_PUBLISH_STATUSES).toEqual(["idle", "deploying", "ready", "failed", "suspended"])
    expect(SITE_PUBLISH_STEPS).toEqual(["checking", "uploading", "building", "going-live"])
  })

  it("polls every 5 seconds only while deploying and the tab is visible", () => {
    expect(sitePublishPollDelay({ ...summary, status: "deploying" }, true)).toBe(5000)
    expect(sitePublishPollDelay({ ...summary, status: "deploying" }, false)).toBeNull()
    expect(sitePublishPollDelay({ ...summary, status: "ready" }, true)).toBeNull()
    expect(sitePublishPollDelay({ ...summary, status: "failed" }, true)).toBeNull()
    expect(sitePublishPollDelay({ ...summary, status: "suspended" }, true)).toBeNull()
    expect(sitePublishPollDelay(null, true)).toBeNull()
  })
})
