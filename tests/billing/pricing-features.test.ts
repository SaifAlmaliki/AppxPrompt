import { describe, expect, it } from "vitest"

import { pricingFeatureIds } from "@/lib/pricing-features"

describe("pricingFeatureIds", () => {
  it("keeps today's rows when website projects are off", () => {
    expect(pricingFeatureIds(false)).toEqual(["credits", "build", "projects", "screens", "web", "stores"])
  })

  it("inserts websites and domain after screens when website projects are on", () => {
    expect(pricingFeatureIds(true)).toEqual(["credits", "build", "projects", "screens", "websites", "domain", "web", "stores"])
  })
})
