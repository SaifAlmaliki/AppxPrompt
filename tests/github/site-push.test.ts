import { describe, expect, it, vi, afterEach } from "vitest"

import ar from "@/messages/ar.json"
import en from "@/messages/en.json"
import { EXPORT_CI_PATH } from "@/lib/generated-site/export"
import type { ExportedFile } from "@/lib/generated-app/export-project"
import { GitHubClient, GitHubError, githubAuthorizeUrl } from "@/lib/github/client"
import { pushFiles, type PushInput, type PushedFiles } from "@/lib/github/push"
import type { GitHubRepo } from "@/lib/github/client"
import type { Translator } from "@/lib/i18n/server"

const WORKFLOW_SKIPPED = "Pushed without the CI workflow, because GitHub needs extra permission for workflow files."
const RECONNECT = "Reconnect GitHub"
const WORKFLOW_SKIPPED_AR = "تم الدفع دون سير عمل التكامل المستمر، لأن GitHub يحتاج إلى إذن إضافي لملفات سير العمل."
const RECONNECT_AR = "إعادة ربط GitHub"

const repo: GitHubRepo = {
  full_name: "octo/physio",
  name: "physio",
  owner: { login: "octo" },
  private: true,
  archived: false,
  default_branch: "main",
  html_url: "https://github.com/octo/physio",
}

const readme: ExportedFile = { path: "README.md", content: "# Physio Clinic\n" }
const home: ExportedFile = { path: "app/(marketing)/page.tsx", content: "export default function Page() { return null }\n" }
const ci: ExportedFile = { path: EXPORT_CI_PATH, content: "name: CI\n" }
const files = [readme, ci]

type Call = { path: string; method: string; body?: { message?: string } }

function fakeGitHub(empty: boolean) {
  const calls: Call[] = []
  const client = {
    async branchHead() {
      return empty ? null : "headsha"
    },
    async request<T>(path: string, init: { method?: string; body?: { message?: string } } = {}): Promise<T> {
      const method = init.method ?? "GET"
      calls.push({ path, method, body: init.body })
      if (method === "PUT" && path.endsWith("/contents/README.md")) return { commit: { sha: "seed" } } as T
      if (method === "POST" && path.endsWith("/git/blobs")) return { sha: `blob-${calls.length}` } as T
      if (method === "GET" && /\/git\/commits\/[^/]+$/.test(path)) return { tree: { sha: "basetree" } } as T
      if (method === "GET" && path.includes("/git/trees/")) return { tree: [] } as T
      if (method === "POST" && path.endsWith("/git/trees")) return { sha: "treesha" } as T
      if (method === "POST" && path.endsWith("/git/commits")) return { sha: "commitsha", html_url: "https://github.com/octo/physio/commit/commitsha" } as T
      if (path.includes("/git/refs")) return {} as T
      throw new Error(`unexpected ${method} ${path}`)
    },
  }
  return { client, calls }
}

const t = ((key: string) => key) as Translator<"errors">

async function commitOf(input: Omit<PushInput, "repo"> & { kind?: "app" | "site" }, empty: boolean) {
  const { client, calls } = fakeGitHub(empty)
  await pushFiles(client as never, { repo, ...input }, () => {}, t)
  const commit = calls.find((call) => call.method === "POST" && call.path.endsWith("/git/commits"))
  return commit?.body?.message ?? ""
}

async function prepareSitePush(...args: Parameters<Awaited<typeof import("@/lib/github/site-push")>["prepareSitePush"]>) {
  const { prepareSitePush: prepare } = await import("@/lib/github/site-push")
  return prepare(...args)
}

async function siteFileLabel(...args: Parameters<Awaited<typeof import("@/lib/generated-site/commit-labels")>["siteFileLabel"]>) {
  const { siteFileLabel: label } = await import("@/lib/generated-site/commit-labels")
  return label(...args)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("githubAuthorizeUrl", () => {
  it("still requests repo when no scope is passed", () => {
    expect(githubAuthorizeUrl("https://x/cb", "s").searchParams.get("scope")).toBe("repo")
  })

  it("requests repo and workflow for a website", async () => {
    const { SITE_OAUTH_SCOPE, githubAuthorizeUrl: authorize } = await import("@/lib/github/client")
    expect(SITE_OAUTH_SCOPE).toBe("repo workflow")
    expect(authorize("https://x/cb", "s", SITE_OAUTH_SCOPE).searchParams.get("scope")).toBe("repo workflow")
  })
})

describe("prepareSitePush", () => {
  const previous: PushedFiles = { [EXPORT_CI_PATH]: "abc", "README.md": "def" }

  it("drops the CI file from the push and from previous when workflow was not granted", async () => {
    const skipped = await prepareSitePush(files, { ...previous }, ["repo"])
    expect(skipped.workflowSkipped).toBe(true)
    expect(skipped.files.some((file) => file.path === EXPORT_CI_PATH)).toBe(false)
    expect(skipped.files).toEqual([readme])
    expect(skipped.previous).toEqual({ "README.md": "def" })
  })

  it("leaves previous null when there is nothing to drop", async () => {
    expect(await prepareSitePush(files, null, ["repo"])).toEqual({
      files: [readme],
      previous: null,
      workflowSkipped: true,
    })
  })

  it("keeps the CI file when workflow is its own scope", async () => {
    expect(await prepareSitePush(files, null, ["repo", "workflow"])).toEqual({ files, previous: null, workflowSkipped: false })
    const kept = await prepareSitePush(files, { ...previous }, ["workflow"])
    expect(kept).toEqual({ files, previous, workflowSkipped: false })
  })

  it("does not treat a scope that merely contains the letters workflow as permission", async () => {
    const skipped = await prepareSitePush(files, { ...previous }, ["public_repo", "workflowish"])
    expect(skipped.workflowSkipped).toBe(true)
    expect(skipped.files.some((file) => file.path === EXPORT_CI_PATH)).toBe(false)
    expect(skipped.previous).toEqual({ "README.md": "def" })
  })

  it("does not change the caller's previous record", async () => {
    const original = { ...previous }
    await prepareSitePush(files, original, ["repo"])
    expect(original).toEqual(previous)
  })
})

describe("siteFileLabel", () => {
  it("names a page from the plan", async () => {
    expect(await siteFileLabel("app/(marketing)/page.tsx", { "app/(marketing)/page.tsx": "Home" })).toBe("Home page")
  })

  it("names an API route by its URL path", async () => {
    expect(await siteFileLabel("app/api/availability/route.ts", {})).toBe("/api/availability server function")
    expect(await siteFileLabel("app/api/bookings/[id]/route.ts", {})).toBe("/api/bookings/[id] server function")
    expect(await siteFileLabel("app/api/(public)/availability/route.ts", {})).toBe("/api/availability server function")
  })

  it("prefers the page name when a path is in pageNames", async () => {
    expect(await siteFileLabel("app/api/availability/route.ts", { "app/api/availability/route.ts": "Hours" })).toBe("Hours page")
  })

  it("groups the rest of a website the way a person would say it", async () => {
    expect(await siteFileLabel("server/auth.ts", {})).toBe("server code")
    expect(await siteFileLabel("server/db/index.ts", {})).toBe("server code")
    expect(await siteFileLabel("components/ui/button.tsx", {})).toBe("UI kit")
    expect(await siteFileLabel("components/sections/hero.tsx", {})).toBe("sections")
    expect(await siteFileLabel("components/booking/SlotPicker.tsx", {})).toBe("Slot Picker component")
    expect(await siteFileLabel("app/layout.tsx", {})).toBe("site shell")
    expect(await siteFileLabel("app/(marketing)/layout.tsx", {})).toBe("site shell")
    expect(await siteFileLabel("app/(app)/layout.tsx", {})).toBe("site shell")
    expect(await siteFileLabel("app/(admin)/layout.tsx", {})).toBe("site shell")
    expect(await siteFileLabel("lib/site-config.ts", {})).toBe("site shell")
    expect(await siteFileLabel("app/globals.css", {})).toBe("theme")
    expect(await siteFileLabel("lib/fonts.ts", {})).toBe("theme")
    expect(await siteFileLabel("lib/backend/client.ts", {})).toBe("backend setup")
    expect(await siteFileLabel("lib/schemas/booking.ts", {})).toBe("data schemas")
  })

  it("returns null for plumbing and for paths the table does not name", async () => {
    expect(await siteFileLabel("package.json", {})).toBeNull()
    expect(await siteFileLabel("components/SlotPicker.tsx", {})).toBeNull()
    expect(await siteFileLabel("app/(shop)/layout.tsx", {})).toBeNull()
  })
})

describe("siteFirstCommitMessage", () => {
  it("describes a new Next.js website", async () => {
    const { siteFirstCommitMessage } = await import("@/lib/generated-site/commit-labels")
    expect(siteFirstCommitMessage("Physio Clinic", 12)).toBe(
      "Add Physio Clinic Next.js website\n\n12 files: the pages, components, theme, backend setup, and project configuration.\n\nPushed from AppxPrompt.",
    )
  })
})

describe("pushFiles commit messages", () => {
  it("a site's first commit says Next.js website", async () => {
    const message = await commitOf({ appName: "Physio Clinic", files: [readme, home], screenNames: {}, previous: null, lastBranch: null, kind: "site" }, true)
    expect(message).toBe(
      "Add Physio Clinic Next.js website\n\n2 files: the pages, components, theme, backend setup, and project configuration.\n\nPushed from AppxPrompt.",
    )
  })

  it("an app's first commit is unchanged", async () => {
    const message = await commitOf(
      { appName: "Habit Tracker", files: [readme, { path: "app/(tabs)/index.tsx", content: "export default function Screen() { return null }\n" }], screenNames: {}, previous: null, lastBranch: null },
      true,
    )
    expect(message).toBe(
      "Add Habit Tracker Expo project\n\n2 files: the screens, shared components, theme, data, backend setup, and project configuration.\n\nPushed from AppxPrompt.",
    )
  })

  it("a site's update commit names pages", async () => {
    const message = await commitOf(
      {
        appName: "Physio Clinic",
        files: [home],
        screenNames: { "app/(marketing)/page.tsx": "Home" },
        previous: { "app/(marketing)/page.tsx": "old" },
        lastBranch: null,
        kind: "site",
      },
      false,
    )
    expect(message.split("\n")[0]).toBe("Update Home page")
  })

  it("uses across the site, including one file, when a site subject is too long", async () => {
    const name = "Harbour".repeat(12)
    const message = await commitOf(
      {
        appName: "Physio Clinic",
        files: [home],
        screenNames: { "app/(marketing)/page.tsx": name },
        previous: { "app/(marketing)/page.tsx": "old" },
        lastBranch: null,
        kind: "site",
      },
      false,
    )
    expect(message.split("\n")[0]).toBe("Update 1 file across the site")
  })

  it("uses across the site for several files when the subject is too long", async () => {
    const about: ExportedFile = { path: "app/(marketing)/about/page.tsx", content: "export default function About() { return null }\n" }
    const message = await commitOf(
      {
        appName: "Physio Clinic",
        files: [home, about],
        screenNames: {
          "app/(marketing)/page.tsx": "A".repeat(40),
          "app/(marketing)/about/page.tsx": "B".repeat(40),
        },
        previous: { "app/(marketing)/page.tsx": "old", "app/(marketing)/about/page.tsx": "old" },
        lastBranch: null,
        kind: "site",
      },
      false,
    )
    expect(message.split("\n")[0]).toBe("Update 2 files across the site")
  })

  it("keeps across the app when no kind is passed", async () => {
    const name = "Harbour".repeat(12)
    const message = await commitOf(
      {
        appName: "Habit Tracker",
        files: [{ path: "app/(tabs)/index.tsx", content: "export default function Screen() { return null }\n" }],
        screenNames: { "app/(tabs)/index.tsx": name },
        previous: { "app/(tabs)/index.tsx": "old" },
        lastBranch: null,
      },
      false,
    )
    expect(message.split("\n")[0]).toBe("Update 1 file across the app")
  })
})

describe("grantedScopes", () => {
  function clientReplying(status: number, scopes: string | null) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        expect(String(url)).toBe("https://api.github.com/user")
        const headers = new Headers()
        if (scopes !== null) headers.set("x-oauth-scopes", scopes)
        return new Response("{}", { status, headers })
      }),
    )
    return new GitHubClient("token") as GitHubClient & { grantedScopes(): Promise<string[]> }
  }

  it("splits x-oauth-scopes on commas and trims each piece", async () => {
    const client = clientReplying(200, " repo , workflow ")
    await expect(client.grantedScopes()).resolves.toEqual(["repo", "workflow"])
  })

  it("keeps a scope that only contains the word workflow as its own piece", async () => {
    const client = clientReplying(200, "public_repo, workflowish")
    await expect(client.grantedScopes()).resolves.toEqual(["public_repo", "workflowish"])
  })

  it("returns no scopes when GitHub sends no header", async () => {
    const client = clientReplying(200, null)
    await expect(client.grantedScopes()).resolves.toEqual([])
  })

  it("asks the person to connect again when GitHub rejects the token", async () => {
    const client = clientReplying(401, null)
    await expect(client.grantedScopes()).rejects.toMatchObject({ key: "githubReauth", status: 401, code: "reauth" })
    await expect(client.grantedScopes()).rejects.toBeInstanceOf(GitHubError)
  })
})

describe("github.done copy", () => {
  it("says the workflow was skipped, in both languages", () => {
    expect(en.github.done.workflowSkipped).toBe(WORKFLOW_SKIPPED)
    expect(en.github.done.reconnect).toBe(RECONNECT)
    expect(ar.github.done.workflowSkipped).toBe(WORKFLOW_SKIPPED_AR)
    expect(ar.github.done.reconnect).toBe(RECONNECT_AR)
  })
})
