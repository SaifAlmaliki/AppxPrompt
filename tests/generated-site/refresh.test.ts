import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SiteFile } from "@/lib/generated-site/files"
import type { SitePlan } from "@/lib/site-protocol"

const mocks = vi.hoisted(() => ({
  project: null as { platform: string; plan: unknown } | null,
  /** site_files, by path. */
  stored: new Map<string, string>(),
  put: vi.fn(),
  sync: vi.fn(),
  stop: vi.fn(),
}))

vi.mock("@/db", () => ({
  projects: { id: "id", platform: "platform", plan: "plan" },
  db: { select: () => ({ from: () => ({ where: async () => (mocks.project ? [mocks.project] : []) }) }) },
}))
vi.mock("@/lib/generated-site/store", () => ({
  putSiteFiles: mocks.put,
  readSiteFiles: async (_projectId: string, paths: string[]) =>
    paths.filter((path) => mocks.stored.has(path)).map((path) => ({ path, content: mocks.stored.get(path)! })),
}))
vi.mock("@/lib/site-sandbox/runner", () => ({ getSiteRunner: () => ({ sync: mocks.sync, stop: mocks.stop }) }))

import { refreshGeneratedSiteFiles, siteBackendChanged } from "@/lib/generated-site/refresh"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"

import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const BACKEND = { apiPath: `/api/apps/${PROJECT}`, authUrl: "https://auth.example", authKey: "pk_1", services: ["postgres" as const, "auth" as const] }

function plan(extra: Partial<SitePlan> = {}): SitePlan {
  return { ...SITE_PLAN_FIXTURE, buildSteps: { foundation: true, shell: true }, ...extra }
}

const written = (): SiteFile[] => mocks.put.mock.calls[0]?.[1] ?? []
let errors: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  mocks.project = { platform: "web", plan: plan({ backend: BACKEND }) }
  mocks.stored = new Map()
  mocks.put.mockReset()
  mocks.put.mockImplementation(async (_id: string, files: SiteFile[]) => {
    for (const file of files) mocks.stored.set(file.path, file.content)
  })
  mocks.sync.mockReset()
  mocks.sync.mockResolvedValue(true)
  mocks.stop.mockReset()
  mocks.stop.mockResolvedValue(undefined)
  errors = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => errors.mockRestore())

describe("refreshGeneratedSiteFiles", () => {
  it("writes the generated files and syncs them to the running VM", async () => {
    const files = await refreshGeneratedSiteFiles(PROJECT)
    const expected = generatedSiteFiles(plan({ backend: BACKEND }))
    expect(files).toEqual(expected)
    expect(mocks.put).toHaveBeenCalledWith(PROJECT, expected)
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, expected)
  })

  it("writes and syncs only the generated files whose stored content differs", async () => {
    const generated = generatedSiteFiles(plan({ backend: BACKEND }))
    for (const file of generated) mocks.stored.set(file.path, file.content)
    mocks.stored.set("lib/fonts.ts", "// stale")
    mocks.stored.delete("lib/env.ts")
    const files = await refreshGeneratedSiteFiles(PROJECT)
    expect(files.map((file) => file.path).sort()).toEqual(["lib/env.ts", "lib/fonts.ts"])
    expect(written()).toEqual(files)
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, files)
  })

  it("repairs files left from an older plan, as it compares against what's stored", async () => {
    mocks.project = { platform: "web", plan: plan() }
    await refreshGeneratedSiteFiles(PROJECT)
    // A plan saved after that read: the stored files are the older plan's.
    const newer = plan({ design: { direction: "calm-clinical", themeId: "sea-glass", mode: "light" } })
    mocks.project = { platform: "web", plan: newer }
    mocks.put.mockClear()
    const files = await refreshGeneratedSiteFiles(PROJECT)
    expect(files.length).toBeGreaterThan(0)
    for (const file of generatedSiteFiles(newer)) expect(mocks.stored.get(file.path), file.path).toBe(file.content)
    const older = new Map(generatedSiteFiles(plan()).map((file) => [file.path, file.content]))
    expect(files.every((file) => older.get(file.path) !== file.content)).toBe(true)
  })

  it("writes nothing when the stored files are already the plan's", async () => {
    for (const file of generatedSiteFiles(plan({ backend: BACKEND }))) mocks.stored.set(file.path, file.content)
    expect(await refreshGeneratedSiteFiles(PROJECT)).toEqual([])
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it("writes nothing before the build has written the shell", async () => {
    mocks.project = { platform: "web", plan: plan({ buildSteps: undefined }) }
    expect(await refreshGeneratedSiteFiles(PROJECT)).toEqual([])
    mocks.project = { platform: "web", plan: plan({ buildSteps: { foundation: true, shell: false } }) }
    expect(await refreshGeneratedSiteFiles(PROJECT)).toEqual([])
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it("does nothing for a mobile plan", async () => {
    mocks.project = { platform: "ios-android", plan: { appName: "Habits", screens: [] } }
    expect(await refreshGeneratedSiteFiles(PROJECT)).toEqual([])
    mocks.project = { platform: "ios-android", plan: plan() }
    expect(await refreshGeneratedSiteFiles(PROJECT)).toEqual([])
    mocks.project = null
    expect(await refreshGeneratedSiteFiles(PROJECT)).toEqual([])
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it("still returns the stored files when no VM is running or the sync fails", async () => {
    mocks.sync.mockResolvedValue(false)
    expect((await refreshGeneratedSiteFiles(PROJECT)).length).toBeGreaterThan(0)
    mocks.stored = new Map()
    mocks.sync.mockRejectedValue(new Error("postgres://secret@db"))
    expect((await refreshGeneratedSiteFiles(PROJECT)).length).toBeGreaterThan(0)
    expect(JSON.stringify(errors.mock.calls)).not.toContain("secret")
  })
})

describe("siteBackendChanged", () => {
  it("refreshes the generated files after a set-up", async () => {
    const files = await siteBackendChanged(PROJECT, "set-up")
    expect(files).toEqual(generatedSiteFiles(plan({ backend: BACKEND })))
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, files)
  })

  it("stops the VM after a set-up whose auth URL changes site-hosts.json, so the next start reads the new hosts", async () => {
    for (const file of generatedSiteFiles(plan())) mocks.stored.set(file.path, file.content)
    const files = await siteBackendChanged(PROJECT, "set-up")
    expect(files.map((file) => file.path)).toContain("lib/site-hosts.json")
    expect(mocks.stop).toHaveBeenCalledWith(PROJECT)
    expect(mocks.stop.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.put.mock.invocationCallOrder[0])
  })

  it("leaves the VM running after a set-up that doesn't change site-hosts.json", async () => {
    for (const file of generatedSiteFiles(plan({ backend: BACKEND }))) mocks.stored.set(file.path, file.content)
    mocks.stored.set("lib/env.ts", "// stale")
    const files = await siteBackendChanged(PROJECT, "set-up")
    expect(files.map((file) => file.path)).toEqual(["lib/env.ts"])
    expect(mocks.stop).not.toHaveBeenCalled()
  })

  it("still returns the files when stopping the VM after a set-up fails, and logs no error message", async () => {
    mocks.stop.mockRejectedValue(new Error("token=xyz"))
    const files = await siteBackendChanged(PROJECT, "set-up")
    expect(files.map((file) => file.path)).toContain("lib/site-hosts.json")
    expect(errors).toHaveBeenCalled()
    expect(JSON.stringify(errors.mock.calls)).not.toContain("token=xyz")
  })

  it("stops the VM after a disconnect, so the next start gets the new server key", async () => {
    mocks.project = { platform: "web", plan: plan() }
    const files = await siteBackendChanged(PROJECT, "disconnected")
    expect(mocks.stop).toHaveBeenCalledWith(PROJECT)
    expect(mocks.put).toHaveBeenCalledWith(PROJECT, files)
    expect(files).toEqual(generatedSiteFiles(plan()))
  })

  it("never throws when the sync fails", async () => {
    mocks.sync.mockRejectedValue(new Error("VM gone"))
    await expect(siteBackendChanged(PROJECT, "set-up")).resolves.toBeDefined()
  })

  it("never throws when writing the files fails, and logs no error message", async () => {
    mocks.put.mockRejectedValue(new Error("password=hunter2"))
    await expect(siteBackendChanged(PROJECT, "set-up")).resolves.toEqual([])
    expect(errors).toHaveBeenCalled()
    expect(JSON.stringify(errors.mock.calls)).not.toContain("hunter2")
  })

  it("still refreshes the files when stopping the VM fails", async () => {
    mocks.stop.mockRejectedValue(new Error("token=abc"))
    const files = await siteBackendChanged(PROJECT, "disconnected")
    expect(files.length).toBeGreaterThan(0)
    expect(JSON.stringify(errors.mock.calls)).not.toContain("token=abc")
  })
})
