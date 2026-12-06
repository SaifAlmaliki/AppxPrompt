import { describe, expect, it } from "vitest"

import type { AgentEvent } from "@/lib/agent-protocol"
import { siteAgentReducer, type SiteAgentState } from "@/lib/site-agent-state"
import type { ProjectPage } from "@/lib/site-protocol"
import { sitePlanFixture } from "../agent/web/fixtures"

const plan = sitePlanFixture()

const initial: SiteAgentState = {
  messages: [],
  status: "planning",
  plan: null,
  pages: [],
  title: "New website",
  busy: false,
  activity: null,
  streamingText: "",
  reasoning: "",
  error: null,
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
