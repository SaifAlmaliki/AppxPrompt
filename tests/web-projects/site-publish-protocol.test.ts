import { describe, expect, it } from "vitest"

import { SITE_PUBLISH_STEPS, fixItMessage, stepIndex } from "@/lib/site-publish-protocol"

describe("fixItMessage", () => {
  it("puts the build output in a fence under the intro", () => {
    expect(fixItMessage("Fix it:", "Type error")).toBe("Fix it:\n\n```\nType error\n```")
  })

  it("shortens every run of three or more backticks, so the output can't close the fence", () => {
    expect(fixItMessage("Fix it:", "a ```b``` c")).not.toContain("```b")
    expect(fixItMessage("Fix it:", "a ```b````` c")).toBe("Fix it:\n\n```\na ``b`` c\n```")
    expect(fixItMessage("Fix it:", "keep `one` and ``two``")).toBe("Fix it:\n\n```\nkeep `one` and ``two``\n```")
  })
})

describe("stepIndex", () => {
  it("places each step in order, and none before a publish has one", () => {
    expect(stepIndex("checking")).toBe(0)
    expect(stepIndex("going-live")).toBe(3)
    expect(SITE_PUBLISH_STEPS.map(stepIndex)).toEqual([0, 1, 2, 3])
    expect(stepIndex(null)).toBe(-1)
  })
})
