import { describe, expect, it } from "vitest"

import { PLANS, UPGRADE_REASONS, isUpgradeReason } from "@/lib/plans"
import ar from "@/messages/ar.json"
import en from "@/messages/en.json"

describe("website plan features", () => {
  it("keeps the badge and custom domains for Pro", () => {
    expect(PLANS.free).toMatchObject({ customDomain: false, removeBadge: false })
    expect(PLANS.pro).toMatchObject({ customDomain: true, removeBadge: true })
  })

  it("allows 10 publishes a day on Free and 30 on Pro", () => {
    expect(PLANS.free.sitePublishDailyLimit).toBe(10)
    expect(PLANS.pro.sitePublishDailyLimit).toBe(30)
  })

  it("leaves the app limits as they were", () => {
    expect(PLANS.free).toMatchObject({ name: "Free", maxProjects: 2, maxScreens: 5, nativePublish: false })
    expect(PLANS.pro).toMatchObject({ name: "Pro", maxProjects: null, maxScreens: 10, nativePublish: true })
  })
})

describe("upgrade reasons", () => {
  it("include removing the badge", () => {
    expect(UPGRADE_REASONS).toContain("remove-badge")
    expect(isUpgradeReason("remove-badge")).toBe(true)
  })

  it("each have a title and description in every language", () => {
    for (const reason of UPGRADE_REASONS) {
      for (const messages of [en, ar]) {
        const entry = (messages.upgrade as Record<string, unknown>)[reason] as { title?: string; description?: string } | undefined
        expect(entry?.title, `${reason}.title`).toBeTruthy()
        expect(entry?.description, `${reason}.description`).toBeTruthy()
      }
    }
  })
})
