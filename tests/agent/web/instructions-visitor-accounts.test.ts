import { describe, expect, it, vi } from "vitest"

// The instructions read these when their module loads, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("IMAGEKIT_ENABLED", "")
  vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
})

const accounts = vi.hoisted(() => ({ on: true }))

vi.mock("@/lib/agent/web/site-plan", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/agent/web/site-plan")>()
  return {
    ...original,
    get SITE_VISITOR_ACCOUNTS() {
      return accounts.on
    },
  }
})

import { webPlannerInstructions, type WebPlannerState } from "@/lib/agent/web/instructions"

import { sitePlanFixture } from "./fixtures"

const STATE: WebPlannerState = {
  status: "ready",
  plan: sitePlanFixture(),
  builtPages: 3,
  assetNames: [],
  account: { plan: "free", credits: 100 },
  locale: "en",
}

describe("the web planner's sign-in lines", () => {
  it("is on for websites", async () => {
    const actual = await vi.importActual<typeof import("@/lib/agent/web/site-plan")>("@/lib/agent/web/site-plan")
    expect(actual.SITE_VISITOR_ACCOUNTS).toBe(true)
  })

  it("says visitor sign-in isn't available while SITE_VISITOR_ACCOUNTS is off", () => {
    accounts.on = false
    const text = webPlannerInstructions(STATE)
    expect(text).toContain("- Visitor accounts: websites have no sign-in in this release")
    expect(text).toContain('Keep `signIn` false: see "Not available for websites yet"')
    expect(text).toContain("- Never add a signed-in page or a sign-in page")
    expect(text).not.toContain('"app", access "signed-in"')
  })

  it("says none of it once SITE_VISITOR_ACCOUNTS is on, and teaches signed-in pages", () => {
    accounts.on = true
    const text = webPlannerInstructions(STATE)
    expect(text).not.toContain("Visitor accounts:")
    expect(text).not.toContain("Keep `signIn` false")
    expect(text).not.toContain("Never add a signed-in page")
    expect(text).toContain('"app", access "signed-in"')
    expect(text).toContain("# Not available for websites yet\n- File uploads:")
  })
})
