import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { headerActionsFor, SITE_HEADER_ACTIONS } from "@/components/workspace/site/site-workspace-header"

describe("headerActionsFor", () => {
  it("gives the owner every control and a viewer only Export, as mobile does", () => {
    expect(SITE_HEADER_ACTIONS).toEqual(["backend", "services", "export", "publish"])
    expect(headerActionsFor(false)).toEqual(["backend", "services", "export", "publish"])
    expect(headerActionsFor(true)).toEqual(["export"])
  })
})

describe("the website workspace's sources", () => {
  it("draws its own header, with coming-soon controls and no mobile pieces", () => {
    const header = readFileSync("components/workspace/site/site-workspace-header.tsx", "utf8")
    expect(header).not.toMatch(/SmartphoneIcon|openSnack|components\/workspace\/workspace-header/)
    expect(header).toContain('"workspace.site"')
    expect(header).toContain("comingSoon")
    expect(header).toContain('aria-disabled="true"')
    expect(header).toContain("ShareDialog")
  })

  it("lays out the mobile shell's panels and holds the only preview hook", () => {
    const shell = readFileSync("components/workspace/site/site-workspace.tsx", "utf8")
    for (const must of ['defaultSize="24%"', 'defaultSize="46%"', 'defaultSize="30%"', "(min-width: 1024px)", "useSitePreview(project.id, !readOnly && shellBuilt)"]) {
      expect(shell).toContain(must)
    }
    expect(shell.match(/useSitePreview\(/g)).toHaveLength(1)
    expect(shell).not.toContain("chatNotice")
    expect(readFileSync("components/workspace/site/site-preview.tsx", "utf8")).not.toMatch(/useSitePreview\(/)
  })

  it("starts no preview VM until the build has written the site's shell, and says so in the Preview tab", () => {
    const shell = readFileSync("components/workspace/site/site-workspace.tsx", "utf8")
    expect(shell).toContain("const shellBuilt = Boolean(agent.plan?.buildSteps?.shell)")
    // The canvas draws wireframes, not a stale frame, until then.
    expect(shell).toMatch(/const previewUrl = !readOnly && shellBuilt && preview\.status \?/)
    expect(shell).toContain('tSite("preview.awaitingBuild")')
    const en = JSON.parse(readFileSync("messages/en.json", "utf8"))
    const ar = JSON.parse(readFileSync("messages/ar.json", "utf8"))
    expect(en.workspace.site.preview.awaitingBuild).toBe("Your site's preview opens once the build has set up its pages.")
    expect(ar.workspace.site.preview.awaitingBuild).toMatch(/\S/)
    expect(ar.workspace.site.preview.awaitingBuild).not.toContain("#")
  })
})
