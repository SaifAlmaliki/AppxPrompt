import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import type { Project } from "@/db"
import { isSiteServerFile } from "@/lib/generated-site/roles"
import { ExportUnavailableError } from "@/lib/project-access"
import { pageFilePath } from "@/lib/site-protocol"

import { EXPORT_FILES, EXPORT_PLAN } from "./export-fixtures"

import { loadSiteExport, type SiteExportDeps } from "@/lib/generated-site/load-export"

const pages = EXPORT_PLAN.pages.map((page) => ({ name: page.name, path: page.path, kind: page.kind }))

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Harbour Physio",
    status: "ready",
    platform: "web",
    plan: EXPORT_PLAN,
    ...overrides,
  } as Project
}

/** Page files stay in `listFiles`. Server files arrive only through `serverFiles`, so a missed merge drops the route. */
function deps(overrides: Partial<SiteExportDeps> = {}): SiteExportDeps {
  return {
    listFiles: async () => EXPORT_FILES.filter((file) => !isSiteServerFile(file.path)),
    serverFiles: async () => EXPORT_FILES.filter((file) => isSiteServerFile(file.path)),
    listPages: async () => pages,
    isBusy: async () => false,
    credentialNames: async () => [],
    ...overrides,
  }
}

describe("loadSiteExport", () => {
  it("gives the owner server code and a viewer none", async () => {
    const owner = await loadSiteExport(project(), { includeServer: true }, deps({ credentialNames: async () => ["RESEND_API_KEY"] }))
    const ownerPaths = owner.files.map((file) => file.path)
    expect(ownerPaths).toContain("app/api/availability/route.ts")
    expect(ownerPaths).toContain("package.json")
    const example = owner.files.find((file) => file.path === ".env.example")!.content
    expect(example.split("\n")).toContain("RESEND_API_KEY=")
    expect(example).not.toMatch(/RESEND_API_KEY=.+/)

    const viewer = await loadSiteExport(project(), { includeServer: false }, deps())
    expect(viewer.files.some((file) => isSiteServerFile(file.path))).toBe(false)
    expect(viewer.files.map((file) => file.path)).toContain("app/(marketing)/page.tsx")
    expect(viewer.files.map((file) => file.path)).toContain("package.json")
  })

  it("names pages for commit messages", async () => {
    const loaded = await loadSiteExport(project(), { includeServer: true }, deps())
    expect(loaded.screenNames[pageFilePath(EXPORT_PLAN.pages[0])]).toBe("Home")
    expect(loaded.screenNames["app/(marketing)/page.tsx"]).toBe("Home")
    expect(loaded.name).toBe("Physio Clinic")
    expect(loaded.slug).toBe("physio-clinic")

    const untitled = await loadSiteExport(project({ title: "Harbour Physio", plan: { ...EXPORT_PLAN, siteName: "" } }), { includeServer: true }, deps())
    expect(untitled.name).toBe("Harbour Physio")
    expect(untitled.slug).toBe("harbour-physio")
  })

  it("refuses while the agent is working, and when no page has code", async () => {
    const busy = loadSiteExport(
      project({ status: "building" }),
      { includeServer: true },
      deps({ isBusy: async () => true, listFiles: async () => [], serverFiles: async () => [] }),
    )
    await expect(busy).rejects.toMatchObject({ key: "exportBusySite" })

    // A stuck "building" status is not enough. Busy is the publish agent's check, which this stub turns off.
    const idle = await loadSiteExport(project({ status: "building" }), { includeServer: true }, deps({ isBusy: async () => false }))
    expect(idle.slug).toBe("physio-clinic")

    const empty = loadSiteExport(project(), { includeServer: true }, deps({ listFiles: async () => [], serverFiles: async () => [] }))
    await expect(empty).rejects.toBeInstanceOf(ExportUnavailableError)
    await expect(empty).rejects.toMatchObject({ key: "exportEmptySite" })

    const noPlan = loadSiteExport(project({ plan: null }), { includeServer: true }, deps())
    await expect(noPlan).rejects.toMatchObject({ key: "exportEmptySite" })
  })

  it("keeps the stored server file when the server list has the same path", async () => {
    const path = "app/api/availability/route.ts"
    const formatted = "export function GET() {\n  return Response.json({ times: [] })\n}\n"
    const raw = "export function GET(){return Response.json({times:[]})}\n"
    const loaded = await loadSiteExport(
      project(),
      { includeServer: true },
      deps({
        listFiles: async () => [
          ...EXPORT_FILES.filter((file) => !isSiteServerFile(file.path)),
          { path, content: formatted },
        ],
        serverFiles: async () => [{ path, content: raw }],
      }),
    )
    expect(loaded.files.find((file) => file.path === path)!.content).toBe(formatted)
  })

  it("does not look up credentials when the project has no id", async () => {
    const loaded = await loadSiteExport(
      project({ id: "" }),
      { includeServer: true },
      deps({
        credentialNames: async () => {
          throw new Error("looked up credentials")
        },
      }),
    )
    expect(loaded.files.find((file) => file.path === ".env.example")!.content).not.toContain("RESEND_API_KEY=")
  })

  it("merges stored files with server files and filters by role after publish", () => {
    const source = readFileSync("lib/generated-site/load-export.ts", "utf8")
    expect(source).toMatch(/exportedSiteFiles\([\s\S]*role[\s\S]*credentialNames/)
    expect(source).toMatch(/projectSiteServerFiles/)
    expect(source).not.toMatch(/siteFilesForRole/)
  })
})
