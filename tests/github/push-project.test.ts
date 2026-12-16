import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Project } from "@/db"
import { EXPORT_CI_PATH } from "@/lib/generated-site/export"
import type { ExportedFile } from "@/lib/generated-app/export-project"

const PROJECT = "11111111-1111-4111-8111-111111111111"

const state = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  loadSite: vi.fn(),
  loadApp: vi.fn(),
  pushFiles: vi.fn(),
  scopes: "repo",
}))

vi.mock("@/lib/cloudhike/crypto", () => ({
  seal: (value: string) => value,
  unseal: (value: string) => value,
}))

vi.mock("@/lib/generated-site/load-export", () => ({ loadSiteExport: state.loadSite }))
vi.mock("@/lib/project-access", () => ({ loadProjectExport: state.loadApp }))
vi.mock("@/lib/github/push", () => ({ pushFiles: state.pushFiles }))

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { getTableName } = await import("drizzle-orm")
  type Table = Parameters<typeof getTableName>[0]

  function chain(name: string, kind: "select" | "update" | "delete") {
    const link: Record<string, unknown> = {}
    const self = () => link
    for (const method of ["where", "orderBy", "limit"]) link[method] = self
    link.from = (table: Table) => chain(getTableName(table), kind)
    link.set = () => link
    link.then = (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
      Promise.resolve(kind === "select" ? (state.rows[name] ?? []) : []).then(resolve, reject)
    return link
  }

  return {
    ...schema,
    db: {
      select: () => chain("", "select"),
      update: (table: Table) => chain(getTableName(table), "update"),
      delete: (table: Table) => chain(getTableName(table), "delete"),
    },
  }
})

import { pushProject } from "@/lib/github/projects"

const ci: ExportedFile = { path: EXPORT_CI_PATH, content: "name: CI\n" }
const readme: ExportedFile = { path: "README.md", content: "# Physio\n" }
const page: ExportedFile = { path: "app/(marketing)/page.tsx", content: "export default function Page() { return null }\n" }
const siteFiles = [readme, page, ci]
const previous = { [EXPORT_CI_PATH]: "abc", "README.md": "def" }

function project(platform: "web" | "ios-android"): Project {
  return { id: PROJECT, platform, title: platform === "web" ? "Physio Clinic" : "Habit Tracker" } as Project
}

const t = ((key: string) => key) as never

beforeEach(() => {
  state.rows = {
    project_github_repos: [
      { owner: "octo", name: "site", lastBranch: null, lastCommitSha: null, lastPushedAt: null, pushedFiles: { ...previous } },
    ],
    github_connections: [{ userId: 7, accessToken: "token", login: "octo" }],
  }
  state.scopes = "repo"
  state.loadSite.mockReset()
  state.loadApp.mockReset()
  state.pushFiles.mockReset()
  state.loadSite.mockResolvedValue({ name: "Physio Clinic", files: siteFiles, screenNames: { "app/(marketing)/page.tsx": "Home" } })
  state.loadApp.mockResolvedValue({
    name: "Habit Tracker",
    files: [readme, { path: "app/(tabs)/index.tsx", content: "screen" }],
    screenNames: { "app/(tabs)/index.tsx": "Today" },
  })
  state.pushFiles.mockResolvedValue({
    outcome: "pushed",
    repository: "octo/site",
    branch: "main",
    newBranch: false,
    commitMessage: "msg",
    filesChanged: 1,
    url: "https://github.com/octo/site",
    compareUrl: null,
    commitSha: "abc",
    pushedFiles: { "README.md": "sha" },
  })
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : String((input as { url?: string }).url)
      if (url.endsWith("/user")) {
        return new Response(JSON.stringify({ login: "octo" }), { status: 200, headers: { "x-oauth-scopes": state.scopes } })
      }
      if (url.endsWith("/repos/octo/site")) {
        return Response.json({
          full_name: "octo/site",
          name: "site",
          owner: { login: "octo" },
          private: true,
          archived: false,
          default_branch: "main",
          html_url: "https://github.com/octo/site",
          permissions: { push: true },
        })
      }
      return new Response("no", { status: 404 })
    }),
  )
})

afterEach(() => vi.unstubAllGlobals())

const pushedInput = () => state.pushFiles.mock.calls[0][1] as { kind?: string; files: ExportedFile[]; previous: Record<string, string | null> | null; appName: string }

describe("pushProject", () => {
  it("pushes a website from its Next.js export and skips the CI file without the workflow scope", async () => {
    const result = await pushProject(project("web"), 7, () => {}, t)
    expect(state.loadSite).toHaveBeenCalledWith(expect.objectContaining({ id: PROJECT, platform: "web" }), { includeServer: true })
    expect(state.loadApp).not.toHaveBeenCalled()
    expect(pushedInput().kind).toBe("site")
    expect(pushedInput().appName).toBe("Physio Clinic")
    expect(pushedInput().files.map((file) => file.path)).toEqual(["README.md", "app/(marketing)/page.tsx"])
    expect(pushedInput().previous).toEqual({ "README.md": "def" })
    expect(result.workflowSkipped).toBe(true)
  })

  it("keeps the CI file and reports workflowSkipped false when workflow was granted", async () => {
    state.scopes = "repo, workflow"
    const result = await pushProject(project("web"), 7, () => {}, t)
    expect(pushedInput().kind).toBe("site")
    expect(pushedInput().files.map((file) => file.path)).toContain(EXPORT_CI_PATH)
    expect(pushedInput().previous).toEqual(previous)
    expect(result.workflowSkipped).toBe(false)
  })

  it("still skips the CI file when a scope only contains the letters workflow", async () => {
    state.scopes = "repo, workflowish"
    const result = await pushProject(project("web"), 7, () => {}, t)
    expect(pushedInput().files.some((file) => file.path === EXPORT_CI_PATH)).toBe(false)
    expect(result.workflowSkipped).toBe(true)
  })

  it("keeps a mobile project's export, commit, and files on the path they have now", async () => {
    state.rows.project_github_repos = [
      {
        owner: "octo",
        name: "site",
        lastBranch: "appxprompt/update-old",
        lastCommitSha: "prev",
        lastPushedAt: new Date("2026-01-01T00:00:00.000Z"),
        pushedFiles: { ...previous, "app/(tabs)/index.tsx": "screen-sha" },
      },
    ]
    const appFiles = [readme, { path: "app/(tabs)/index.tsx", content: "screen" }, ci]
    state.loadApp.mockResolvedValue({ name: "Habit Tracker", files: appFiles, screenNames: { "app/(tabs)/index.tsx": "Today" } })
    const result = await pushProject(project("ios-android"), 7, () => {}, t)
    expect(state.loadApp).toHaveBeenCalledWith(expect.objectContaining({ id: PROJECT, platform: "ios-android" }), { includeServer: true })
    expect(state.loadSite).not.toHaveBeenCalled()
    expect(pushedInput().kind).toBeUndefined()
    expect(pushedInput().appName).toBe("Habit Tracker")
    expect(pushedInput().files).toEqual(appFiles)
    expect(pushedInput().previous).toEqual({ ...previous, "app/(tabs)/index.tsx": "screen-sha" })
    expect(result.workflowSkipped).toBeUndefined()
    const userCalls = vi.mocked(fetch).mock.calls.filter((call) => String(call[0]).endsWith("/user"))
    expect(userCalls).toEqual([])
  })
})
