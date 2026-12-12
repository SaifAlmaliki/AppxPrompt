import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SiteFile } from "@/lib/generated-site/files"
import type { SitePlan } from "@/lib/site-protocol"

const mocks = vi.hoisted(() => ({
  user: null as { id: number } | null,
  /** The stored project. The owner guard only finds it for its owner. */
  project: null as Record<string, unknown> | null,
  build: null as object | null,
  run: null as object | null,
  merge: vi.fn(),
  put: vi.fn(),
  /** site_files, by path. */
  stored: new Map<string, string>(),
  sync: vi.fn(),
  spendCredits: vi.fn(),
  spendCreditParts: vi.fn(),
  snapshot: vi.fn(),
}))

vi.mock("@/lib/publish/site/snapshot", () => ({ publishSnapshotRunning: mocks.snapshot }))

vi.mock("@/lib/session", () => ({ getCurrentUser: async () => mocks.user }))
vi.mock("@/db", () => ({
  projects: { id: "id", userId: "userId", status: "status", platform: "platform", plan: "plan" },
  db: {
    select: () => ({
      from: () => ({ where: async () => (mocks.project && mocks.project.userId === mocks.user?.id ? [mocks.project] : []) }),
    }),
  },
}))
vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number, extra?: object) => Response.json({ key, ...extra }, { status }),
}))
vi.mock("@/lib/agent/builds", () => ({ activeBuild: async () => mocks.build }))
vi.mock("@/lib/agent/runs", () => ({ getRun: () => mocks.run }))
vi.mock("@/lib/agent/web/site-plan", () => ({ mergeSitePlan: mocks.merge }))
vi.mock("@/lib/generated-site/store", () => ({
  putSiteFiles: mocks.put,
  readSiteFiles: async (_projectId: string, paths: string[]) =>
    paths.filter((path) => mocks.stored.has(path)).map((path) => ({ path, content: mocks.stored.get(path)! })),
}))
vi.mock("@/lib/site-sandbox/runner", () => ({ getSiteRunner: () => ({ sync: mocks.sync }) }))
vi.mock("@/lib/billing/credits", () => ({ spendCredits: mocks.spendCredits, spendCreditParts: mocks.spendCreditParts }))

import { maxDuration, PUT } from "@/app/api/projects/[projectId]/site-theme/route"
import { DESIGN_DIRECTIONS } from "@/lib/generated-site/directions"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { saveSiteTheme } from "@/lib/generated-site/theme"

import { sitePlanFixture } from "../agent/web/fixtures"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const themes = DESIGN_DIRECTIONS["calm-clinical"].themes
const theme = (id: string) => themes.find((t) => t.id === id)!
const PAGE = "app/(marketing)/page.tsx"

function plan(extra: Partial<SitePlan> = {}): SitePlan {
  return { ...sitePlanFixture(), buildSteps: { foundation: true, shell: true }, ...extra }
}

const params = (projectId = PROJECT) => ({ params: Promise.resolve({ projectId }) })
const put = (body: unknown, projectId?: string) =>
  PUT(new Request("http://x/api", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), params(projectId))

const written = (): SiteFile[] => mocks.put.mock.calls[0]?.[1] ?? []
const file = (files: SiteFile[], path: string) => files.find((f) => f.path === path)

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  mocks.user = { id: 7 }
  mocks.project = { id: PROJECT, userId: 7, platform: "web", status: "ready", plan: plan() }
  mocks.build = null
  mocks.run = null
  mocks.merge.mockReset()
  mocks.merge.mockImplementation(async (_id: string, changes: Partial<SitePlan>) => {
    mocks.project!.plan = { ...(mocks.project!.plan as SitePlan), ...changes }
    return mocks.project!.plan
  })
  mocks.put.mockReset()
  mocks.put.mockImplementation(async (_id: string, files: SiteFile[]) => {
    for (const f of files) mocks.stored.set(f.path, f.content)
  })
  // The build wrote the shell for the plan as it was.
  mocks.stored = new Map([...generatedSiteFiles(plan()).map((f): [string, string] => [f.path, f.content]), [PAGE, "page"]])
  mocks.sync.mockReset()
  mocks.sync.mockResolvedValue(true)
  mocks.spendCredits.mockReset()
  mocks.spendCreditParts.mockReset()
  mocks.snapshot.mockReset()
  mocks.snapshot.mockResolvedValue(false)
})

afterEach(() => vi.unstubAllEnvs())

describe("saveSiteDesign's files", () => {
  const switchTo = async (themeId: string) => {
    await saveSiteTheme(PROJECT, themeId)
    return written().map((f) => f.path).sort()
  }

  it("writes each generated file whose stored content the new plan changes, and nothing else", async () => {
    await saveSiteTheme(PROJECT, "sea-glass")
    const next = generatedSiteFiles(mocks.project!.plan as SitePlan)
    const before = new Map(generatedSiteFiles(plan()).map((f) => [f.path, f.content]))
    expect(written()).toEqual(next.filter((f) => before.get(f.path) !== f.content))
    expect(written().length).toBeGreaterThan(0)
    expect(mocks.stored.get(PAGE)).toBe("page")
  })

  it("rewrites the theme's colours wherever the generated files hold them", async () => {
    expect(await switchTo("sea-glass")).toEqual(["app/globals.css", "app/icon.svg", "app/opengraph-image.tsx"])
    for (const f of written()) expect(f.content, f.path).toContain(theme("sea-glass").colors.primary)
  })

  it("rewrites the layout and site config when the new theme has no dark pair", async () => {
    expect(await switchTo("stone")).toEqual(expect.arrayContaining(["app/globals.css", "app/layout.tsx", "lib/site-config.ts"]))
  })

  it("rewrites the layout's opening mode when switching to the other half of the pair, whose stylesheet is the same", async () => {
    const paths = await switchTo("night-shift")
    expect(paths).not.toContain("app/globals.css")
    expect(paths).toContain("app/layout.tsx")
  })

  it("writes nothing when the stored files are already the plan's", async () => {
    const saved = await saveSiteTheme(PROJECT, "linen")
    expect(saved?.files).toEqual([])
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it("repairs a stale generated file, even one the theme doesn't touch", async () => {
    mocks.stored.set("lib/fonts.ts", "// stale")
    mocks.stored.delete("app/robots.ts")
    const paths = await switchTo("sea-glass")
    expect(paths).toEqual(expect.arrayContaining(["app/globals.css", "lib/fonts.ts", "app/robots.ts"]))
    const generated = generatedSiteFiles(mocks.project!.plan as SitePlan)
    for (const f of generated) expect(mocks.stored.get(f.path), f.path).toBe(f.content)
  })
})
describe("saveSiteTheme", () => {
  it("switches to another theme of the direction and rewrites only the files it changes", async () => {
    const saved = await saveSiteTheme(PROJECT, "sea-glass")
    expect(saved?.plan.design).toEqual({ direction: "calm-clinical", themeId: "sea-glass", mode: "light" })
    expect(mocks.merge).toHaveBeenCalledWith(PROJECT, { design: { direction: "calm-clinical", themeId: "sea-glass", mode: "light" } })
    expect(mocks.put).toHaveBeenCalledTimes(1)
    const files = written()
    expect(files.map((f) => f.path).sort()).toEqual(["app/globals.css", "app/icon.svg", "app/opengraph-image.tsx"])
    expect(file(files, "app/globals.css")!.content).toContain(`--primary: ${theme("sea-glass").colors.primary};`)
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, files)
    expect(saved).toEqual({ plan: mocks.project!.plan, files, synced: true })
  })

  it("takes the theme's own mode", async () => {
    const saved = await saveSiteTheme(PROJECT, "harbor")
    expect(saved?.plan.design).toEqual({ direction: "calm-clinical", themeId: "harbor", mode: "dark" })
  })

  it("refuses a theme from another direction, or one that doesn't exist", async () => {
    expect(await saveSiteTheme(PROJECT, DESIGN_DIRECTIONS.editorial.themes[0].id)).toBeNull()
    expect(await saveSiteTheme(PROJECT, "nope")).toBeNull()
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it("refuses a project with no site plan", async () => {
    mocks.project!.plan = null
    expect(await saveSiteTheme(PROJECT, "sea-glass")).toBeNull()
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it("keeps going when no VM is running", async () => {
    mocks.sync.mockResolvedValue(false)
    const saved = await saveSiteTheme(PROJECT, "sea-glass")
    expect(saved?.plan.design.themeId).toBe("sea-glass")
    expect(saved?.synced).toBe(false)
    expect(mocks.put).toHaveBeenCalledTimes(1)
  })

  it("keeps going when the sync throws", async () => {
    mocks.sync.mockRejectedValue(new Error("VM gone"))
    const saved = await saveSiteTheme(PROJECT, "sea-glass")
    expect(saved?.synced).toBe(false)
  })

  it("only changes the plan before the build has written the shell, which has no files to rewrite", async () => {
    mocks.project!.plan = plan({ buildSteps: undefined })
    const saved = await saveSiteTheme(PROJECT, "sea-glass")
    expect(saved?.plan.design.themeId).toBe("sea-glass")
    expect(saved?.files).toEqual([])
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })
})

describe("PUT site-theme", () => {
  it("401 signed out", async () => {
    mocks.user = null
    const response = await put({ themeId: "sea-glass" })
    expect(response.status).toBe(401)
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it("404 for a viewer, a mobile project or a bad id", async () => {
    mocks.user = { id: 8 }
    expect((await put({ themeId: "sea-glass" })).status).toBe(404)
    mocks.user = { id: 7 }
    mocks.project!.platform = "ios-android"
    expect((await put({ themeId: "sea-glass" })).status).toBe(404)
    mocks.project!.platform = "web"
    expect((await put({ themeId: "sea-glass" }, "not-a-uuid")).status).toBe(404)
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it("409 webNotYet while websites are off", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    const response = await put({ themeId: "sea-glass" })
    expect(response.status).toBe(409)
    expect((await response.json()).key).toBe("webNotYet")
  })

  it("400 for a body without a theme id", async () => {
    for (const body of [{}, { themeId: 3 }, { themeId: "" }, null]) {
      const response = await put(body)
      expect(response.status).toBe(400)
      expect((await response.json()).key).toBe("invalidRequest")
    }
  })

  it("404 themeNotFound for a theme the direction doesn't have", async () => {
    const response = await put({ themeId: DESIGN_DIRECTIONS.editorial.themes[0].id })
    expect(response.status).toBe(404)
    expect((await response.json()).key).toBe("themeNotFound")
  })

  it.each([
    ["the project is building", () => (mocks.project!.status = "building")],
    ["a build is active", () => (mocks.build = { id: "b1" })],
    ["the agent is working", () => (mocks.run = { projectId: PROJECT })],
  ])("409 while %s, as the site-files route refuses, changing nothing", async (_label, arrange) => {
    arrange()
    const response = await put({ themeId: "sea-glass" })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ key: "siteThemeBuilding", reason: "siteThemeBuilding" })
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it("409 sitePublishRunning while a publish takes its snapshot, changing nothing", async () => {
    mocks.snapshot.mockResolvedValue(true)
    const response = await put({ themeId: "sea-glass" })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ key: "sitePublishRunning", reason: "sitePublishRunning" })
    expect(mocks.snapshot).toHaveBeenCalledWith(expect.objectContaining({ id: PROJECT, platform: "web" }))
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
  })

  it("200 for the owner, with the saved plan and the files it rewrote", async () => {
    const response = await put({ themeId: "sea-glass" })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ok).toBe(true)
    expect(body.plan.design.themeId).toBe("sea-glass")
    expect(body.files.map((f: SiteFile) => f.path)).toContain("app/globals.css")
    expect(body.synced).toBe(true)
  })

  it("has a minute to rewrite and sync the theme's files", () => {
    expect(maxDuration).toBe(60)
  })

  it("costs no credits", async () => {
    expect((await put({ themeId: "sea-glass" })).status).toBe(200)
    expect((await put({ themeId: "linen" })).status).toBe(200)
    expect(mocks.spendCredits).not.toHaveBeenCalled()
    expect(mocks.spendCreditParts).not.toHaveBeenCalled()
  })
})
