import { describe, expect, it } from "vitest"

import type { AgentEvent } from "@/lib/agent-protocol"
import type { BackendStatus } from "@/lib/backend-protocol"
import { backendChangeOf, siteAgentReducer, type SiteAgentState } from "@/lib/site-agent-state"
import { siteComponentStreamId, type ProjectPage } from "@/lib/site-protocol"
import { sitePlanFixture } from "../agent/web/fixtures"

const plan = sitePlanFixture()

const DISCONNECTED: BackendStatus = { available: true, accountConnected: true, state: "disconnected", services: [], dashboardUrl: null, error: null }
const READY: BackendStatus = { ...DISCONNECTED, state: "ready", services: [{ type: "postgres", status: "ready" }] }

const initial: SiteAgentState = {
  messages: [],
  status: "planning",
  plan: null,
  pages: [],
  serverRoutes: [],
  services: [],
  serviceRequests: [],
  title: "New website",
  backend: DISCONNECTED,
  backendRequest: null,
  busy: false,
  activity: null,
  streamingText: "",
  reasoning: "",
  error: null,
  files: [],
  writing: null,
  lastWritten: null,
  siteHostsChanges: 0,
}

function p(id: string): ProjectPage {
  return {
    id,
    name: id,
    path: id === "home" ? "/" : `/${id}`,
    position: 0,
    kind: "marketing",
    access: "public",
    status: "pending",
    filePath: `app/(marketing)/${id}/page.tsx`,
    code: null,
  }
}

const event = (e: AgentEvent) => ({ type: "event" as const, event: e })

describe("siteAgentReducer", () => {
  it("adds a site message once, with its plan, and ends the streamed text", () => {
    const streaming = siteAgentReducer(initial, event({ type: "text-delta", delta: "Pla" }))
    expect(streaming.streamingText).toBe("Pla")
    const s1 = siteAgentReducer(streaming, event({ type: "site-message", message: { id: "m1", role: "assistant", content: "Plan", plan } }))
    expect(s1.messages.at(-1)!.plan).toBe(plan)
    expect(s1.streamingText).toBe("")
    const again = siteAgentReducer(s1, event({ type: "site-message", message: { id: "m1", role: "assistant", content: "Plan", plan } }))
    expect(again.messages).toHaveLength(s1.messages.length)
  })

  it("adds a plain message once, without an app plan", () => {
    const s1 = siteAgentReducer(initial, event({ type: "message", message: { id: "m2", role: "assistant", content: "Hi" } }))
    expect(s1.messages).toEqual([{ id: "m2", role: "assistant", content: "Hi", plan: null }])
    expect(siteAgentReducer(s1, event({ type: "message", message: { id: "m2", role: "assistant", content: "Hi" } })).messages).toHaveLength(1)
  })

  it("keeps the build's server routes and each one's progress, as the mobile workspace does", () => {
    const route = { path: "app/api/book/route.ts", kind: "function" as const, purpose: "Books", status: "pending" as const, code: null, selfTest: null, selfTestDetail: null }
    const listed = siteAgentReducer(initial, event({ type: "server-routes", routes: [route] }))
    expect(listed.serverRoutes).toEqual([route])
    const writing = siteAgentReducer(listed, event({ type: "server-route", route: { ...route, status: "generating" } }))
    expect(writing.serverRoutes).toEqual([{ ...route, status: "generating" }])
    const helper = { ...route, path: "server/availability.ts", kind: "helper" as const, status: "done" as const }
    expect(siteAgentReducer(writing, event({ type: "server-route", route: helper })).serverRoutes.map((r) => r.path)).toEqual([route.path, helper.path])
  })

  it("keeps the pages, their status and their streamed code", () => {
    const withPages = siteAgentReducer(initial, event({ type: "pages", pages: [p("home"), p("book")] }))
    expect(siteAgentReducer(withPages, event({ type: "code-delta", screenId: "book", delta: "x" })).pages[1].code).toBe("x")
    const twice = siteAgentReducer(
      siteAgentReducer(withPages, event({ type: "code-delta", screenId: "book", delta: "x" })),
      event({ type: "code-delta", screenId: "book", delta: "y" }),
    )
    expect(twice.pages[1].code).toBe("xy")
    expect(siteAgentReducer(withPages, event({ type: "page", page: { ...p("home"), status: "done" } })).pages[0].status).toBe("done")
    // A component's stream carries an id no page has.
    expect(siteAgentReducer(withPages, event({ type: "code-delta", screenId: "component:Card", delta: "x" })).pages).toEqual(withPages.pages)
  })

  it("follows the plan, the status and the title", () => {
    expect(siteAgentReducer(initial, event({ type: "site-plan", plan })).plan).toBe(plan)
    expect(siteAgentReducer(initial, event({ type: "project-status", status: "building" })).status).toBe("building")
    expect(siteAgentReducer(initial, event({ type: "project-title", title: "Physio Clinic" })).title).toBe("Physio Clinic")
  })

  it("words the activity, keeps the reasoning, and shows an error", () => {
    const working = siteAgentReducer(initial, event({ type: "status", key: "writingPage", values: { name: "Home" } } as AgentEvent))
    expect(working.activity).toEqual({ key: "writingPage", values: { name: "Home" } })
    expect(siteAgentReducer(initial, event({ type: "reasoning-delta", delta: "hm" })).reasoning).toBe("hm")
    const failed = siteAgentReducer({ ...working, streamingText: "a" }, event({ type: "error", message: "Nope" }))
    expect(failed).toMatchObject({ error: "Nope", activity: null, streamingText: "" })
  })

  it("returns the same state for events it doesn't handle", () => {
    expect(siteAgentReducer(initial, event({ type: "screens", screens: [] } as AgentEvent))).toBe(initial)
    expect(siteAgentReducer(initial, event({ type: "site-writing", file: null }))).toBe(initial)
    expect(siteAgentReducer(initial, event({ type: "site-files", put: [], removed: [] }))).toBe(initial)
    expect(siteAgentReducer(initial, event({ type: "done" }))).toBe(initial)
    expect(siteAgentReducer(initial, event({ type: "future-event" } as unknown as AgentEvent))).toBe(initial)
  })

  it("begins, fails and ends a request as the mobile agent does", () => {
    const optimistic = { id: "local-1", role: "user" as const, content: "Hello" }
    const begun = siteAgentReducer({ ...initial, error: "old" }, { type: "begin", optimistic })
    expect(begun).toMatchObject({ busy: true, error: null, messages: [optimistic] })
    const failed = siteAgentReducer(begun, { type: "fail", message: "Lost", removeId: "local-1" })
    expect(failed).toMatchObject({ error: "Lost", messages: [] })
    expect(siteAgentReducer({ ...begun, streamingText: "a" }, { type: "reconnect" }).streamingText).toBe("")
    expect(siteAgentReducer(failed, { type: "end" })).toMatchObject({ busy: false, activity: null })
  })
})

describe("siteAgentReducer, the backend", () => {
  it("keeps the agent's request for the Connect Backend dialog until it's handled", () => {
    const asked = siteAgentReducer(initial, event({ type: "backend-request", reason: "Bookings need saving." }))
    expect(asked.backendRequest).toBe("Bookings need saving.")
    expect(siteAgentReducer(asked, { type: "backend-request-handled" }).backendRequest).toBeNull()
  })

  it("follows the backend's status as the agent sets it up", () => {
    expect(siteAgentReducer(initial, event({ type: "backend", backend: READY })).backend).toBe(READY)
  })

  it("takes a change's status, plan and rewritten files at once", () => {
    const withFiles: SiteAgentState = { ...initial, plan, files: [{ path: "lib/backend/config.ts", content: "cloudhike" }, { path: "a.ts", content: "a" }] }
    const changed = siteAgentReducer(withFiles, {
      type: "backend-changed",
      backend: DISCONNECTED,
      plan: { ...plan, siteName: "Changed" },
      files: [{ path: "lib/backend/config.ts", content: "local" }],
    })
    expect(changed.backend).toBe(DISCONNECTED)
    expect(changed.plan?.siteName).toBe("Changed")
    expect(changed.files).toEqual([{ path: "lib/backend/config.ts", content: "local" }, { path: "a.ts", content: "a" }])
  })

  it("counts each save that rewrites lib/site-hosts.json, so the workspace restarts the preview for its new hosts", () => {
    const hosts = (content: string) => ({ path: "lib/site-hosts.json", content })
    const withHosts: SiteAgentState = { ...initial, files: [hosts("{}")] }
    const setUp = siteAgentReducer(withHosts, event({ type: "site-files", put: [hosts('{"connect":["https://auth.example"]}')], removed: [] }))
    expect(setUp.siteHostsChanges).toBe(1)
    // A replayed event with the same content, or a save of other files, starts nothing.
    expect(siteAgentReducer(setUp, event({ type: "site-files", put: [hosts('{"connect":["https://auth.example"]}')], removed: [] })).siteHostsChanges).toBe(1)
    expect(siteAgentReducer(setUp, event({ type: "site-files", put: [{ path: "a.ts", content: "a" }], removed: [] })).siteHostsChanges).toBe(1)
    const disconnected = siteAgentReducer(setUp, { type: "backend-changed", backend: DISCONNECTED, plan, files: [hosts("{}")] })
    expect(disconnected.siteHostsChanges).toBe(2)
    expect(siteAgentReducer(disconnected, { type: "backend-changed", backend: DISCONNECTED, plan, files: [] }).siteHostsChanges).toBe(2)
  })
})

describe("backendChangeOf", () => {
  const backend = { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [] as never[] }
  const connected = { ...plan, backend }

  it("a link keeps the plan and the files; the agent sets the backend up after", () => {
    expect(backendChangeOf("POST", connected, READY)).toEqual({ backend: READY, plan: connected, files: [] })
  })

  it("a disconnect takes the backend out of the plan, and the files the route rewrote", () => {
    const files = [{ path: "lib/backend/config.ts", content: "local" }]
    const change = backendChangeOf("DELETE", connected, { ...DISCONNECTED, files })!
    expect(change.backend).toEqual(DISCONNECTED)
    expect(change.plan).not.toHaveProperty("backend")
    expect(change.plan?.siteName).toBe(plan.siteName)
    expect(change.files).toEqual(files)
  })

  it("keeps only well-formed files, and none when the answer has none", () => {
    expect(backendChangeOf("DELETE", connected, DISCONNECTED)!.files).toEqual([])
    expect(backendChangeOf("DELETE", connected, { ...DISCONNECTED, files: "x" })!.files).toEqual([])
    expect(backendChangeOf("DELETE", connected, { ...DISCONNECTED, files: [{ path: "a.ts" }, { path: "b.ts", content: "b" }, null] })!.files).toEqual([
      { path: "b.ts", content: "b" },
    ])
  })

  it("is null for an answer that isn't a status, and keeps a plan that isn't there yet", () => {
    expect(backendChangeOf("POST", connected, null)).toBeNull()
    expect(backendChangeOf("POST", connected, { files: [] })).toBeNull()
    expect(backendChangeOf("DELETE", null, DISCONNECTED)).toEqual({ backend: DISCONNECTED, plan: null, files: [] })
  })
})

describe("siteAgentReducer, the file being written", () => {
  const ev = event
  const withPages: SiteAgentState = {
    ...initial,
    status: "building",
    pages: [p("home"), p("book")],
    files: [{ path: "lib/site-config.ts", content: "config" }],
  }
  const form = {
    path: "components/booking/booking-form.tsx",
    streamId: siteComponentStreamId("BookingForm"),
    name: "BookingForm",
    kind: "component" as const,
  }
  const homeFile = { path: "app/(marketing)/page.tsx", streamId: "home", name: "Home", kind: "page" as const }

  it("streams a component without touching the pages, and saves it", () => {
    const w = siteAgentReducer(withPages, ev({ type: "site-writing", file: form }))
    expect(w.writing).toEqual({ ...form, code: "" })
    const d = siteAgentReducer(w, ev({ type: "code-delta", screenId: form.streamId, delta: "export const" }))
    expect(d.writing!.code).toBe("export const")
    expect(d.pages).toEqual(withPages.pages)
    const saved = siteAgentReducer(
      d,
      ev({ type: "site-files", put: [{ path: form.path, content: "export const BookingForm = () => null\n" }], removed: [] }),
    )
    expect(saved.writing).toBeNull()
    expect(saved.files.find((f) => f.path === form.path)!.content).toContain("BookingForm")
    expect(siteAgentReducer(saved, ev({ type: "site-files", put: [], removed: [form.path] })).files.some((f) => f.path === form.path)).toBe(
      false,
    )
    expect(siteAgentReducer(saved, ev({ type: "code-delta", screenId: "component:Nope", delta: "x" }))).toBe(saved)
  })

  it("starts a page's code again and streams it to both", () => {
    const pageWrite = siteAgentReducer(
      { ...withPages, pages: [{ ...p("home"), code: "old" }, p("book")] },
      ev({ type: "site-writing", file: homeFile }),
    )
    expect(pageWrite.pages[0].code).toBe("")
    const both = siteAgentReducer(pageWrite, ev({ type: "code-delta", screenId: "home", delta: "x" }))
    expect([both.writing!.code, both.pages[0].code]).toEqual(["x", "x"])
  })

  it("keeps the files and the other pages as they were on each delta", () => {
    const w = siteAgentReducer(withPages, ev({ type: "site-writing", file: homeFile }))
    const d = siteAgentReducer(w, ev({ type: "code-delta", screenId: "home", delta: "x" }))
    expect(d.files).toBe(w.files)
    expect(d.pages[1]).toBe(w.pages[1])
    const c = siteAgentReducer(siteAgentReducer(withPages, ev({ type: "site-writing", file: form })), ev({ type: "code-delta", screenId: form.streamId, delta: "x" }))
    expect(c.files).toBe(withPages.files)
    expect(c.pages).toBe(withPages.pages)
  })

  it("replaces and adds saved files, and sets a saved page's code", () => {
    const saved = siteAgentReducer(
      withPages,
      ev({
        type: "site-files",
        put: [
          { path: "lib/site-config.ts", content: "new config" },
          { path: "app/(marketing)/book/page.tsx", content: "book page" },
        ],
        removed: [],
      }),
    )
    expect(saved.files).toEqual([
      { path: "lib/site-config.ts", content: "new config" },
      { path: "app/(marketing)/book/page.tsx", content: "book page" },
    ])
    expect(saved.pages[1].code).toBe("book page")
    expect(saved.pages[0].code).toBeNull()
  })

  it("clears the file being written when the write ends", () => {
    const w = siteAgentReducer(withPages, ev({ type: "site-writing", file: form }))
    expect(siteAgentReducer(w, ev({ type: "site-writing", file: null })).writing).toBeNull()
    // Saving another file leaves it.
    expect(siteAgentReducer(w, ev({ type: "site-files", put: [{ path: "lib/x.ts", content: "" }], removed: [] })).writing).not.toBeNull()
  })

  it("clears the file being written on any project status, as a failed delivery may lose its end", () => {
    const w = siteAgentReducer(withPages, ev({ type: "site-writing", file: form }))
    for (const status of ["building", "ready", "failed"] as const) {
      expect(siteAgentReducer(w, ev({ type: "project-status", status })).writing).toBeNull()
    }
  })

  it("keeps the last written file until the next write, through its save", () => {
    const w = siteAgentReducer(withPages, ev({ type: "site-writing", file: form }))
    const d = siteAgentReducer(w, ev({ type: "code-delta", screenId: form.streamId, delta: "streamed" }))
    const ended = siteAgentReducer(d, ev({ type: "site-writing", file: null }))
    expect(ended.writing).toBeNull()
    expect(ended.lastWritten).toEqual({ path: form.path, code: "streamed" })
    // Another file's save leaves it; its own save shows the stored code, on the same path.
    const other = siteAgentReducer(ended, ev({ type: "site-files", put: [{ path: "lib/x.ts", content: "" }], removed: [] }))
    expect(other.lastWritten).toBe(ended.lastWritten)
    const saved = siteAgentReducer(ended, ev({ type: "site-files", put: [{ path: form.path, content: "stored" }], removed: [] }))
    expect(saved.lastWritten).toEqual({ path: form.path, code: "stored" })
    const next = siteAgentReducer(saved, ev({ type: "site-writing", file: homeFile }))
    expect(next.lastWritten).toBeNull()
    expect(next.writing).toEqual({ ...homeFile, code: "" })
  })

  it("drops the last written file when it's removed, or when the status changes before it was saved", () => {
    const ended = siteAgentReducer(siteAgentReducer(withPages, ev({ type: "site-writing", file: form })), ev({ type: "site-writing", file: null }))
    expect(ended.lastWritten).not.toBeNull()
    expect(siteAgentReducer(ended, ev({ type: "site-files", put: [], removed: [form.path] })).lastWritten).toBeNull()
    expect(siteAgentReducer(ended, ev({ type: "project-status", status: "ready" })).lastWritten).toBeNull()
  })

  it("stays on the last saved file when the build ends", () => {
    const ended = siteAgentReducer(siteAgentReducer(withPages, ev({ type: "site-writing", file: form })), ev({ type: "site-writing", file: null }))
    const saved = siteAgentReducer(ended, ev({ type: "site-files", put: [{ path: form.path, content: "stored" }], removed: [] }))
    expect(siteAgentReducer(saved, ev({ type: "project-status", status: "ready" })).lastWritten).toEqual({ path: form.path, code: "stored" })
  })

  it("clears a removed page's code", () => {
    const withCode = { ...withPages, pages: [p("home"), { ...p("book"), code: "book page" }] }
    const removed = siteAgentReducer(withCode, ev({ type: "site-files", put: [], removed: ["app/(marketing)/book/page.tsx"] }))
    expect(removed.pages[1].code).toBeNull()
    expect(removed.pages[0]).toBe(withCode.pages[0])
  })

  it("clears the file being written when the stream ends", () => {
    const w = siteAgentReducer(withPages, ev({ type: "site-writing", file: form }))
    expect(siteAgentReducer(w, { type: "end" }).writing).toBeNull()
    expect(siteAgentReducer(w, ev({ type: "done" })).writing).toBeNull()
  })
})
