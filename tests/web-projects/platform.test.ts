import { afterEach, describe, expect, it, vi } from "vitest"

import { composerPlatforms, isMobilePlatform, isWebPlatform, resolveNewProjectPlatform } from "@/lib/projects"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

afterEach(() => vi.unstubAllEnvs())

describe("resolveNewProjectPlatform", () => {
  it("accepts web only when website projects are on", () => {
    expect(resolveNewProjectPlatform("web", false)).toBeNull()
    expect(resolveNewProjectPlatform("web", true)).toBe("web")
  })

  it("accepts mobile platforms either way and refuses anything else", () => {
    expect(resolveNewProjectPlatform("ios", false)).toBe("ios")
    expect(resolveNewProjectPlatform("ios-android", true)).toBe("ios-android")
    expect(resolveNewProjectPlatform("windows", true)).toBeNull()
    expect(resolveNewProjectPlatform(undefined, true)).toBeNull()
  })
})

describe("composerPlatforms", () => {
  it("lists the mobile options, then web when it's on", () => {
    expect(composerPlatforms(false)).toEqual(["ios-android", "ios", "android"])
    expect(composerPlatforms(true)).toEqual(["ios-android", "ios", "android", "web"])
  })
})

describe("platform checks", () => {
  it("tells mobile platforms from web", () => {
    expect(isMobilePlatform("web")).toBe(false)
    expect(isMobilePlatform("android")).toBe(true)
    expect(isMobilePlatform("windows")).toBe(false)
    expect(isWebPlatform("web")).toBe(true)
    expect(isWebPlatform("ios")).toBe(false)
  })
})

describe("webProjectsEnabled", () => {
  it.each([
    ["1", "vercel", true],
    ["1", "local", false],
    ["1", "", false],
    ["", "vercel", false],
    ["0", "vercel", false],
    ["true", "vercel", false],
  ])("WEB_PROJECTS=%j SANDBOX_PROVIDER=%j → %s", (flag, provider, expected) => {
    vi.stubEnv("WEB_PROJECTS", flag)
    vi.stubEnv("SANDBOX_PROVIDER", provider)
    expect(webProjectsEnabled()).toBe(expected)
  })
})
