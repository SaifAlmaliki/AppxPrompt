// The push dialog's done step, rendered in happy-dom, with the push stream stubbed.
import { Window } from "happy-dom"
import { IntlProvider } from "use-intl"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import type { GitHubPushResult } from "@/lib/github-protocol"

vi.mock("next-intl", async () => await import("use-intl"))

const WORKFLOW_SKIPPED = "Pushed without the CI workflow, because GitHub needs extra permission for workflow files."
const RECONNECT = "Reconnect GitHub"
const WORKFLOW_SKIPPED_AR = "تم الدفع دون سير عمل التكامل المستمر، لأن GitHub يحتاج إلى إذن إضافي لملفات سير العمل."
const RECONNECT_AR = "إعادة ربط GitHub"
const PROJECT = "p1"

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let createRoot: typeof import("react-dom/client").createRoot
let GitHubDialog: typeof import("@/components/workspace/github-dialog").GitHubDialog
let messages: Record<string, unknown>
let arMessages: Record<string, unknown>
let win: Window

beforeAll(async () => {
  win = new Window({ url: "http://localhost/" })
  for (const key of Object.getOwnPropertyNames(win)) {
    if (key in globalThis && !["window", "document", "navigator", "location", "Event", "KeyboardEvent", "MouseEvent"].includes(key)) continue
    try {
      Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true })
    } catch {}
  }
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  React = await import("react")
  act = React.act
  createRoot = (await import("react-dom/client")).createRoot
  ;({ GitHubDialog } = await import("@/components/workspace/github-dialog"))
  messages = (await import("@/messages/en.json")).default as Record<string, unknown>
  arMessages = (await import("@/messages/ar.json")).default as Record<string, unknown>
}, 60_000)

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ""
})

const h = (type: unknown, props: Record<string, unknown> | null = null, ...children: React.ReactNode[]) =>
  React.createElement(type as React.FunctionComponent, props, ...children)

function result(workflowSkipped?: boolean): GitHubPushResult {
  return {
    outcome: "pushed",
    repository: "octo/site",
    branch: "main",
    newBranch: false,
    commitMessage: "Add Physio Clinic Next.js website",
    filesChanged: 2,
    url: "https://github.com/octo/site",
    compareUrl: null,
    ...(workflowSkipped === undefined ? {} : { workflowSkipped }),
  }
}

const status = {
  available: true,
  account: { login: "octo" },
  repository: {
    fullName: "octo/site",
    url: "https://github.com/octo/site",
    empty: false,
    defaultBranch: "main",
    lastBranch: "main",
    lastPushedAt: "2026-12-01T00:00:00.000Z",
  },
}

function stubPush(workflowSkipped?: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = `${JSON.stringify({ type: "done", result: result(workflowSkipped) })}\n`
        return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } })
      }
      return Response.json(status)
    }),
  )
}

async function show(locale: "en" | "ar", workflowSkipped?: boolean) {
  stubPush(workflowSkipped)
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(
      h(IntlProvider, { locale, messages: locale === "ar" ? arMessages : messages, timeZone: "UTC" }, h(GitHubDialog, {
        projectId: PROJECT,
        projectName: "Physio Clinic",
        defaultRepoName: "physio-clinic",
        open: true,
        onOpenChange: () => {},
        connectResult: null,
        beforeExport: async () => true,
      })),
    )
  })
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  return document.body
}

function reconnect(body: HTMLElement) {
  return body.querySelector(`a[href="/api/projects/${PROJECT}/github/connect"]`)
}

describe("DoneView", () => {
  beforeEach(() => {
    stubPush(true)
  })

  it("shows the skipped-workflow notice and a reconnect link only when the push left CI out", async () => {
    const skipped = await show("en", true)
    expect(skipped.textContent).toContain("Pushed 2 files to GitHub.")
    expect(skipped.textContent).toContain(WORKFLOW_SKIPPED)
    expect(reconnect(skipped)?.textContent).toContain(RECONNECT)

    document.body.innerHTML = ""
    const kept = await show("en", false)
    expect(kept.textContent).toContain("Pushed 2 files to GitHub.")
    expect(kept.textContent).not.toContain(WORKFLOW_SKIPPED)
    expect(reconnect(kept)).toBeNull()

    document.body.innerHTML = ""
    const omitted = await show("en")
    expect(omitted.textContent).toContain("octo/site")
    expect(omitted.textContent).not.toContain(WORKFLOW_SKIPPED)
    expect(reconnect(omitted)).toBeNull()
  })

  it("shows the same notice in Arabic", async () => {
    const skipped = await show("ar", true)
    expect(skipped.textContent).toContain(WORKFLOW_SKIPPED_AR)
    expect(reconnect(skipped)?.textContent).toContain(RECONNECT_AR)
  })
})
