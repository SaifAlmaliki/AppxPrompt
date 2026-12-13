import { describe, expect, it } from "vitest"

import { MAX_PROMPT_LENGTH } from "@/lib/projects"
import { fixItMessage, SITE_PUBLISH_STATUSES, SITE_PUBLISH_STEPS, sitePublishPollDelay, type SitePublishSummary } from "@/lib/site-publish-protocol"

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
  moving: false,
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

describe("fixItMessage", () => {
  const intro = "My website failed to publish. Please fix it."

  it("sends a short output whole, in a fence, with runs of backticks cut to two", () => {
    expect(fixItMessage(intro, "Type error\n```bad```")).toBe(`${intro}\n\n\`\`\`\nType error\n\`\`bad\`\`\n\`\`\``)
  })

  it("keeps only the end of a long output, where the error is, under the chat's limit", () => {
    const output = `${"x".repeat(7980)}\nType error: the end`
    expect(output.length).toBeGreaterThan(8000 - 1)
    const message = fixItMessage(intro, output)
    expect(message.length).toBeLessThanOrEqual(MAX_PROMPT_LENGTH)
    expect(message.length).toBeGreaterThan(MAX_PROMPT_LENGTH - 20)
    expect(message.startsWith(`${intro}\n\n\`\`\`\n…\n`)).toBe(true)
    expect(message.endsWith("Type error: the end\n```")).toBe(true)
  })

  it("stays under the limit when the output is all backticks", () => {
    const message = fixItMessage(intro, "`".repeat(8000))
    expect(message.length).toBeLessThanOrEqual(MAX_PROMPT_LENGTH)
    expect(message.slice(intro.length + 5, -4)).not.toMatch(/`{3,}/)
  })
})
