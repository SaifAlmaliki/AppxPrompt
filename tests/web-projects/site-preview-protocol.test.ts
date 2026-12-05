import { describe, expect, it } from "vitest"

import {
  DEVICE_WIDTHS,
  frameTokenMaxAgeMs,
  isSafePreviewUrl,
  nextPollDelay,
  pollsOnMount,
  pollsWhileHidden,
  retryPollDelay,
  shouldSwapFrame,
} from "@/lib/site-preview-protocol"

const url = "https://abc.vercel.run/appx-enter?t=x"
const resumesAt = "2026-12-06T00:00:00.000Z"

describe("nextPollDelay", () => {
  it("polls a starting site quickly and a running one slowly while it's seen", () => {
    expect(nextPollDelay({ state: "starting" }, true)).toBe(2000)
    expect(nextPollDelay({ state: "starting" }, false)).toBe(2000)
    expect(nextPollDelay({ state: "running", url }, true)).toBe(60000)
    expect(nextPollDelay({ state: "running", url }, false)).toBeNull()
    expect(nextPollDelay({ state: "busy" }, true)).toBe(10000)
  })

  it("waits for a free spot only while the tab is seen", () => {
    expect(nextPollDelay({ state: "busy" }, false)).toBeNull()
  })

  it("stops for a paused or unavailable site", () => {
    expect(nextPollDelay({ state: "paused", reason: "user", resumesAt }, true)).toBeNull()
    expect(nextPollDelay({ state: "paused", reason: "project", resumesAt }, false)).toBeNull()
    expect(nextPollDelay({ state: "unavailable" }, true)).toBeNull()
  })
})

describe("pollsWhileHidden", () => {
  it("only follows a start already in flight", () => {
    expect(pollsWhileHidden({ state: "starting" })).toBe(true)
    for (const last of [null, { state: "running", url } as const, { state: "busy" } as const, { state: "unavailable" } as const]) {
      expect(pollsWhileHidden(last), JSON.stringify(last)).toBe(false)
    }
    expect(pollsWhileHidden({ state: "paused", reason: "user", resumesAt })).toBe(false)
  })
})

describe("retryPollDelay", () => {
  it("backs off 3s, 6s, 12s… up to half a minute while the tab is seen", () => {
    expect([1, 2, 3, 4, 5, 6].map((failures) => retryPollDelay(failures, true, null))).toEqual([3000, 6000, 12000, 24000, 30000, 30000])
    expect(retryPollDelay(1, true, { state: "running", url })).toBe(3000)
  })

  it("schedules nothing in a hidden tab, except to follow a start in flight", () => {
    expect(retryPollDelay(1, false, null)).toBeNull()
    expect(retryPollDelay(2, false, { state: "running", url })).toBeNull()
    expect(retryPollDelay(1, false, { state: "busy" })).toBeNull()
    expect(retryPollDelay(2, false, { state: "starting" })).toBe(6000)
  })
})

describe("pollsOnMount", () => {
  it("asks on mount only in a tab that is seen", () => {
    expect(pollsOnMount(true)).toBe(true)
    expect(pollsOnMount(false)).toBe(false)
  })
})

describe("isSafePreviewUrl", () => {
  it("accepts https on another origin only", () => {
    expect(isSafePreviewUrl(url, "https://appxprompt.com")).toBe(true)
    expect(isSafePreviewUrl("https://appxprompt.com/x", "https://appxprompt.com")).toBe(false)
    expect(isSafePreviewUrl("http://abc.vercel.run/", "https://appxprompt.com")).toBe(false)
  })

  it("refuses anything that isn't a web address", () => {
    expect(isSafePreviewUrl("javascript:alert(1)", "https://appxprompt.com")).toBe(false)
    expect(isSafePreviewUrl("not a url", "https://appxprompt.com")).toBe(false)
    expect(isSafePreviewUrl("", "https://appxprompt.com")).toBe(false)
  })
})

describe("shouldSwapFrame", () => {
  it("replaces the frame only once its token is older than the limit", () => {
    expect(frameTokenMaxAgeMs).toBe(50 * 60_000)
    expect(shouldSwapFrame({ frameSince: 0, now: 49 * 60_000 })).toBe(false)
    expect(shouldSwapFrame({ frameSince: 0, now: 51 * 60_000 })).toBe(true)
  })
})

describe("DEVICE_WIDTHS", () => {
  it("has the three device widths", () => {
    expect(DEVICE_WIDTHS).toEqual({ desktop: 1280, tablet: 834, phone: 390 })
  })
})
