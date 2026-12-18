import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { projects } from "@/db"
import { SUMMARY_COLUMNS, toProjectSummary } from "@/lib/project-summaries"

const row = {
  id: "p1",
  title: "Harbor Dental",
  appName: null,
  tagline: "Gentle care by the sea",
  accentColor: "#0ea5e9",
  status: "ready" as const,
  platform: "ios-android" as const,
  isPublic: false,
  hasPreview: true,
  updatedAt: new Date("2026-12-01T10:00:00Z"),
}

describe("toProjectSummary", () => {
  it("carries the project's platform", () => {
    expect(toProjectSummary({ ...row, platform: "web" }, "owner", null).platform).toBe("web")
    expect(toProjectSummary({ ...row, platform: "ios" }, "owner", null).platform).toBe("ios")
    expect(toProjectSummary({ ...row, platform: "android" }, "owner", null).platform).toBe("android")
    expect(toProjectSummary(row, "viewer", "Sam").platform).toBe("ios-android")
  })

  it("names a web project's card by its title", () => {
    // A site plan has no appName; propose_plan already wrote the site's name into the title, unless the owner renamed it.
    expect(toProjectSummary({ ...row, platform: "web" }, "owner", null).name).toBe("Harbor Dental")
  })
})

describe("SUMMARY_COLUMNS", () => {
  it("reads the platform column", () => {
    expect(SUMMARY_COLUMNS.platform).toBe(projects.platform)
  })

  it("never reads a site's name into appName, so an owner's rename wins", () => {
    const appName = JSON.stringify(SUMMARY_COLUMNS.appName.queryChunks)
    expect(appName).toContain("appName")
    expect(appName).not.toContain("siteName")
  })
})

describe("home project cards", () => {
  const card = readFileSync("components/home/project-card.tsx", "utf8")
  const frame = readFileSync("components/home/site-card-frame.tsx", "utf8")
  const section = readFileSync("components/home/projects-section.tsx", "utf8")

  it("never loads a website's preview", () => {
    expect(section).toContain("seen && project.hasPreview && !isWebPlatform(project.platform)")
  })

  it("draws a website in a browser frame that never opens a VM", () => {
    expect(card).toContain("<SiteCardFrame")
    expect(frame).not.toMatch(/useProjectPreview|site-preview["'`]|useSitePreview\(|vercel\.run/)
    expect(frame).toContain('sandbox=""')
    expect(frame).toContain('<PageWireframe kind="marketing"')
  })

  it("labels every card with its platform", () => {
    expect(card).toContain('t("card.website")')
    expect(card).toContain('t("card.mobileApp")')
  })
})
