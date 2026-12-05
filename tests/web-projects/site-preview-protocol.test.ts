import { describe, expect, it } from "vitest"

import {
  DEVICE_WIDTHS,
  frameTokenMaxAgeMs,
  isSafePreviewUrl,
  nextPollDelay,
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

  it("stops for a paused or unavailable site", () => {
    expect(nextPollDelay({ state: "paused", reason: "user", resumesAt }, true)).toBeNull()
    expect(nextPollDelay({ state: "paused", reason: "project", resumesAt }, false)).toBeNull()
    expect(nextPollDelay({ state: "unavailable" }, true)).toBeNull()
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
