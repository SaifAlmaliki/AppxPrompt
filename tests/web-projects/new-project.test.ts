import { describe, expect, it } from "vitest"

import { newProjectSeed } from "@/lib/generated-site/sample-site"
import { resolveNewProjectPlatform } from "@/lib/projects"

describe("newProjectSeed", () => {
  it("seeds nothing for a mobile project", () => {
    expect(newProjectSeed("ios-android", "Habit Tracker")).toEqual([])
    expect(newProjectSeed("ios", "Habit Tracker")).toEqual([])
  })

  it("seeds the sample site for a website project", () => {
    const files = newProjectSeed("web", "Physio Clinic")
    expect(files.map((f) => f.path)).toContain("app/(marketing)/page.tsx")
    // The layout reads the name from lib/site-config.ts, where it's written as a JSON string.
    expect(files.find((f) => f.path === "lib/site-config.ts")?.content).toContain('"name": "Physio Clinic"')
    expect(files.find((f) => f.path === "app/layout.tsx")?.content).toContain("siteConfig.name")
  })
})

describe("restoring a parked draft's platform", () => {
  it("falls back when a website draft comes back with websites off", () => {
    expect(resolveNewProjectPlatform("web", false)).toBeNull()
    expect(resolveNewProjectPlatform("web", true)).toBe("web")
    expect(resolveNewProjectPlatform("android", false)).toBe("android")
  })
})
