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
    for (const must of ['defaultSize="24%"', 'defaultSize="46%"', 'defaultSize="30%"', "(min-width: 1024px)", "useSitePreview(project.id, !readOnly)"]) {
      expect(shell).toContain(must)
    }
    expect(shell).not.toContain("chatNotice")
    expect(readFileSync("components/workspace/site/site-preview.tsx", "utf8")).not.toMatch(/useSitePreview\(/)
  })
})
