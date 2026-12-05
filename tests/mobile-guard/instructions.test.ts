import { describe, expect, it, vi } from "vitest"

// The instructions read these when their module loads, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("IMAGEKIT_ENABLED", "")
  vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
  vi.stubEnv("DEFAULT_SCREEN_COUNT", "")
})

import * as instructions from "@/lib/agent/instructions"
import { plannerInstructions } from "@/lib/agent/instructions"

import { MOBILE_CONNECTED_PLANNER_STATE, MOBILE_FRESH_PLANNER_STATE, MOBILE_PLANNER_STATE } from "./fixtures"

describe("mobile agent instructions", () => {
  it("keeps the mobile planner instructions byte-for-byte", () => {
    vi.stubEnv("IMAGEKIT_ENABLED", "")
    expect(plannerInstructions(MOBILE_PLANNER_STATE)).toMatchSnapshot()
  })

  it("keeps the planner instructions of a new project with no plan yet", () => {
    expect(plannerInstructions(MOBILE_FRESH_PLANNER_STATE)).toMatchSnapshot()
  })

  it("keeps the planner instructions of a built app with its backend, a service, and a server function", () => {
    expect(plannerInstructions(MOBILE_CONNECTED_PLANNER_STATE)).toMatchSnapshot()
  })

  it.each([
    "FOUNDATION_INSTRUCTIONS",
    "COMPONENT_LIBRARY_INSTRUCTIONS",
    "COMPONENT_INSTRUCTIONS",
    "BUILDER_INSTRUCTIONS",
    "SERVER_BUILDER_INSTRUCTIONS",
  ] as const)("keeps %s", (name) => {
    expect(instructions[name]).toMatchSnapshot()
  })
})
