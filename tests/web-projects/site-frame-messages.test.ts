// The website workspace's Activity, Fix it and Services & keys: the preview's service-needed message, the gate that
// opens a service's dialog for it, the preview's restart after a credential change, and the wiring, as mobile has it.
import { readFileSync } from "node:fs"

import { Window } from "happy-dom"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import type { ServiceSummary } from "@/lib/services/protocol"
import { generatedSiteServerFiles } from "@/lib/generated-site/server-files"
import { siteAgentReducer, type SiteAgentState } from "@/lib/site-agent-state"
import { acceptFromFrame, readInspectorMessage } from "@/lib/site-inspector-protocol"
import { RESTART_POLL_MS, RESTART_WATCH_MS, stillBeforeRestart } from "@/lib/site-preview-protocol"
import { BACKEND_SLUG, SERVICE_NEEDED_REPEAT_MS, serviceNeededGate } from "@/lib/site-service-needed"

import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const PLAN = SITE_PLAN_FIXTURE
const FRAME = { name: "frame" }
const ORIGIN = "https://abc.vercel.run"
const needed = { channel: "appx-inspector", type: "service-needed", slug: "openai" }

describe("service-needed, as an inspector message", () => {
  it("reads a well-formed one, rebuilt from its known fields", () => {
    expect(readInspectorMessage(needed)).toEqual(needed)
    expect(readInspectorMessage({ ...needed, slug: "google-calendar", extra: "<script>" })).toEqual({ ...needed, slug: "google-calendar" })
    expect(readInspectorMessage({ ...needed, slug: `a${"b".repeat(63)}` })).toEqual({ ...needed, slug: `a${"b".repeat(63)}` })
  })

  it.each([
    { ...needed, slug: "../x" },
    { ...needed, channel: "other" },
    { channel: "appx-inspector", type: "service-needed" },
    { ...needed, slug: "" },
    { ...needed, slug: "-openai" },
    { ...needed, slug: "OpenAI" },
    { ...needed, slug: "open ai" },
    { ...needed, slug: `a${"b".repeat(64)}` },
    { ...needed, slug: 42 },
    { ...needed, slug: ["openai"] },
  ])("ignores %o", (m) => expect(readInspectorMessage(m)).toBeNull())

  it("is heard only from the preview frame's window at its origin", () => {
    expect(acceptFromFrame({ origin: ORIGIN, source: FRAME, data: needed }, { origin: ORIGIN, window: FRAME })).toEqual(needed)
    expect(acceptFromFrame({ origin: "https://old.vercel.run", source: FRAME, data: needed }, { origin: ORIGIN, window: FRAME })).toBeNull()
    expect(acceptFromFrame({ origin: ORIGIN, source: { name: "other" }, data: needed }, { origin: ORIGIN, window: FRAME })).toBeNull()
    expect(acceptFromFrame({ origin: ORIGIN, source: null, data: needed }, { origin: ORIGIN, window: null })).toBeNull()
  })

  it("is what the generated lib/api.ts posts, with the same slug rule", () => {
    const api = generatedSiteServerFiles(PLAN).find((f) => f.path === "lib/api.ts")!.content
    expect(api).toContain('"appx-inspector"')
    expect(api).toContain('{ channel: "appx-inspector", type: "service-needed", slug }')
    expect(api).toContain("const SERVICE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;")
    expect(readFileSync("site-template/appx/inspector-protocol.ts", "utf8")).toContain("const SERVICE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/")
    // Never through the protocol module, which a page must not import (P7-INSPECTOR).
    expect(api).not.toContain("inspector-protocol")
  })
})

describe("serviceNeededGate", () => {
  const services = [{ slug: "openai" }, { slug: "google-calendar" }]

  it("opens one of the project's services for the owner", () => {
    expect(serviceNeededGate()("openai", { owner: true, services, now: 0 })).toBe("service")
  })

  it("never opens for a viewer, or for a slug that isn't one of the project's services", () => {
    const gate = serviceNeededGate()
    expect(gate("openai", { owner: false, services, now: 0 })).toBeNull()
    expect(gate("stripe", { owner: true, services, now: 0 })).toBeNull()
    expect(gate("openai", { owner: true, services: [], now: 0 })).toBeNull()
    // A refused ask doesn't hold the next one back.
    expect(gate("openai", { owner: true, services, now: 1 })).toBe("service")
  })

  it("ignores the same slug again within 10 s, but not another one", () => {
    expect(SERVICE_NEEDED_REPEAT_MS).toBe(10_000)
    const gate = serviceNeededGate()
    expect(gate("openai", { owner: true, services, now: 1000 })).toBe("service")
    expect(gate("openai", { owner: true, services, now: 1000 + 9999 })).toBeNull()
    expect(gate("google-calendar", { owner: true, services, now: 1000 + 9999 })).toBe("service")
    expect(gate("openai", { owner: true, services, now: 1000 + 10_000 })).toBe("service")
    expect(gate("openai", { owner: true, services, now: 1000 + 10_001 })).toBeNull()
  })

  describe("for the backend, which lib/api.ts names for BackendNotConnected", () => {
    it("opens the Backend dialog for the owner, though it's never in the services list", () => {
      expect(BACKEND_SLUG).toBe("backend")
      expect(serviceNeededGate()("backend", { owner: true, services: [], now: 0 })).toBe("backend")
      expect(serviceNeededGate()("backend", { owner: true, services, now: 0 })).toBe("backend")
    })

    it("never for a viewer, and not again within 10 s", () => {
      const gate = serviceNeededGate()
      expect(gate("backend", { owner: false, services: [], now: 0 })).toBeNull()
      expect(gate("backend", { owner: true, services: [], now: 1000 })).toBe("backend")
      expect(gate("backend", { owner: true, services: [], now: 1000 + 9999 })).toBeNull()
      // Its own window: a service's ask still opens beside it.
      expect(gate("openai", { owner: true, services, now: 1000 + 9999 })).toBe("service")
      expect(gate("backend", { owner: true, services: [], now: 1000 + 10_000 })).toBe("backend")
    })

    it("is the slug the site's kit gives BackendNotConnected, and reaches the workspace only from its frame", () => {
      const runtime = readFileSync("site-template/lib/appx-server/runtime.ts", "utf8")
      expect(runtime).toMatch(/isNamed\(error, "BackendNotConnected"\)\) return coded\("not_connected", [^\n]*\{ service: "backend" \}\)/)
      const backend = { ...needed, slug: "backend" }
      expect(readInspectorMessage(backend)).toEqual(backend)
      expect(acceptFromFrame({ origin: ORIGIN, source: FRAME, data: backend }, { origin: ORIGIN, window: FRAME })).toEqual(backend)
      expect(acceptFromFrame({ origin: "https://old.vercel.run", source: FRAME, data: backend }, { origin: ORIGIN, window: FRAME })).toBeNull()
      expect(acceptFromFrame({ origin: ORIGIN, source: { name: "other" }, data: backend }, { origin: ORIGIN, window: FRAME })).toBeNull()
    })
  })
})

describe("stillBeforeRestart", () => {
  const watch = { origin: "https://old.vercel.run", until: 20_000 }

  it("holds while the old VM still answers, inside the watch", () => {
    expect(stillBeforeRestart(watch, { state: "running", url: "https://old.vercel.run/enter?t=2" }, 1000)).toBe(true)
  })

  it("ends once the VM is another, isn't running, or the watch is over", () => {
    expect(stillBeforeRestart(watch, { state: "running", url: "https://new.vercel.run/enter" }, 1000)).toBe(false)
    expect(stillBeforeRestart(watch, { state: "starting" }, 1000)).toBe(false)
    expect(stillBeforeRestart(watch, { state: "running", url: "https://old.vercel.run/enter" }, 20_000)).toBe(false)
    expect(stillBeforeRestart(null, { state: "running", url: "https://old.vercel.run/enter" }, 1000)).toBe(false)
    expect(stillBeforeRestart(watch, { state: "running", url: "not a url" }, 1000)).toBe(false)
  })
})

describe("the site agent's services", () => {
  const service = (slug: string, status: ServiceSummary["status"] = "missing") => ({ slug, name: slug, status }) as ServiceSummary
  const initial = {
    messages: [],
    status: "ready",
    plan: null,
    pages: [],
    serverRoutes: [],
    services: [service("openai")],
    serviceRequests: [],
    title: "Site",
    backend: { available: true, accountConnected: true, state: "disconnected", services: [], dashboardUrl: null, error: null },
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
  } satisfies SiteAgentState

  it("follows the planner's services and its requests, as mobile's agent does", () => {
    let state = siteAgentReducer(initial, { type: "event", event: { type: "services", services: [service("openai"), service("resend")] } })
    expect(state.services.map((s) => s.slug)).toEqual(["openai", "resend"])
    state = siteAgentReducer(state, { type: "event", event: { type: "service-request", slug: "resend" } })
    state = siteAgentReducer(state, { type: "event", event: { type: "service-request", slug: "resend" } })
    state = siteAgentReducer(state, { type: "event", event: { type: "service-request", slug: "openai" } })
    expect(state.serviceRequests).toEqual(["resend", "openai"])
    state = siteAgentReducer(state, { type: "service-request-handled" })
    expect(state.serviceRequests).toEqual(["openai"])
  })

  it("saves a service the dialog changed, and drops one it removed", () => {
    let state = siteAgentReducer(initial, { type: "service-changed", slug: "openai", summary: service("openai", "connected") })
    expect(state.services).toEqual([service("openai", "connected")])
    state = siteAgentReducer(state, { type: "service-changed", slug: "resend", summary: service("resend") })
    expect(state.services.map((s) => s.slug)).toEqual(["openai", "resend"])
    state = siteAgentReducer(state, { type: "service-changed", slug: "openai", summary: null })
    expect(state.services.map((s) => s.slug)).toEqual(["resend"])
  })
})

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let createRoot: typeof import("react-dom/client").createRoot
let useSiteInspector: typeof import("@/hooks/use-site-inspector").useSiteInspector
let useSitePreview: typeof import("@/hooks/use-site-preview").useSitePreview

beforeAll(async () => {
  const win = new Window({ url: "https://appxprompt.test/workspace/p1" })
  for (const key of Object.getOwnPropertyNames(win)) {
    if (key in globalThis && !["window", "document", "navigator", "location", "Event"].includes(key)) continue
    try {
      Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true })
    } catch {}
  }
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  React = await import("react")
  act = React.act
  createRoot = (await import("react-dom/client")).createRoot
  useSiteInspector = (await import("@/hooks/use-site-inspector")).useSiteInspector
  useSitePreview = (await import("@/hooks/use-site-preview")).useSitePreview
})

afterEach(() => {
  document.body.innerHTML = ""
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mount(element: React.ReactElement) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(element))
  return { unmount: () => act(() => root.unmount()) }
}

function receive(source: unknown, data: unknown, origin = ORIGIN) {
  const event = new Event("message")
  for (const [key, value] of Object.entries({ source, data, origin })) Object.defineProperty(event, key, { value })
  window.dispatchEvent(event)
}

describe("useSiteInspector's service-needed", () => {
  function renderInspector(onServiceNeeded: (slug: string) => void, url: string | null = `${ORIGIN}/enter?t=1`) {
    const contentWindow = { postMessage: vi.fn() }
    const frame = { current: { contentWindow } as unknown as HTMLIFrameElement }
    function Harness() {
      useSiteInspector(frame, url, { onServiceNeeded })
      return null
    }
    return { contentWindow, ...mount(React.createElement(Harness)) }
  }

  it("passes the slug on from the frame's own window at its origin", () => {
    const onServiceNeeded = vi.fn()
    const { contentWindow } = renderInspector(onServiceNeeded)
    receive(contentWindow, needed)
    expect(onServiceNeeded).toHaveBeenCalledWith("openai")
  })

  it("hears nothing from another window or origin, nothing malformed, and nothing without a frame address", () => {
    const onServiceNeeded = vi.fn()
    const { contentWindow, unmount } = renderInspector(onServiceNeeded)
    receive({}, needed)
    receive(contentWindow, needed, "https://old.vercel.run")
    receive(contentWindow, { ...needed, slug: "../x" })
    unmount()
    const none = renderInspector(onServiceNeeded, null)
    receive(none.contentWindow, needed)
    expect(onServiceNeeded).not.toHaveBeenCalled()
  })
})

describe("useSitePreview's reload for a restart", () => {
  const running = (url: string) => ({ state: "running", url })

  function renderPreview(answers: unknown[]) {
    const fetch = vi.fn(async () => Response.json(answers.length > 1 ? answers.shift() : answers[0]))
    vi.stubGlobal("fetch", fetch)
    const seen: { current: ReturnType<typeof useSitePreview> | null } = { current: null }
    function Harness() {
      seen.current = useSitePreview("p1", true)
      return null
    }
    mount(React.createElement(Harness))
    return { fetch, preview: () => seen.current! }
  }

  const flush = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  it("keeps asking every 2 s while the old VM answers, then frames the new one", async () => {
    vi.useFakeTimers()
    const { fetch, preview } = renderPreview([
      running("https://old.vercel.run/enter?t=1"),
      running("https://old.vercel.run/enter?t=2"),
      { state: "starting" },
      running("https://new.vercel.run/enter?t=3"),
    ])
    await flush()
    expect(preview().status).toEqual(running("https://old.vercel.run/enter?t=1"))

    act(() => preview().reload({ restarting: true }))
    await flush()
    expect(fetch).toHaveBeenCalledTimes(2)
    // The VM about to stop isn't framed again.
    expect(preview().status).toEqual(running("https://old.vercel.run/enter?t=1"))

    await flush(RESTART_POLL_MS)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(preview().status).toEqual({ state: "starting" })
    await flush(2000)
    expect(preview().status).toEqual(running("https://new.vercel.run/enter?t=3"))
    // Running again: back to the keep-alive's pace.
    await flush(RESTART_POLL_MS)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it("frames a new VM's address even when no start was seen between", async () => {
    vi.useFakeTimers()
    const { preview } = renderPreview([running("https://old.vercel.run/enter?t=1"), running("https://new.vercel.run/enter?t=2")])
    await flush()
    act(() => preview().reload({ restarting: true }))
    await flush()
    expect(preview().status).toEqual(running("https://new.vercel.run/enter?t=2"))
  })

  it("stops watching once the watch is over, when the VM was never restarted", async () => {
    vi.useFakeTimers()
    const { fetch, preview } = renderPreview([running("https://old.vercel.run/enter?t=1")])
    await flush()
    act(() => preview().reload({ restarting: true }))
    await flush()
    const asked = fetch.mock.calls.length
    await flush(RESTART_WATCH_MS)
    const watched = fetch.mock.calls.length - asked
    expect(watched).toBeGreaterThanOrEqual(RESTART_WATCH_MS / RESTART_POLL_MS - 1)
    expect(watched).toBeLessThanOrEqual(RESTART_WATCH_MS / RESTART_POLL_MS)
    const after = fetch.mock.calls.length
    await flush(30_000)
    expect(fetch.mock.calls.length).toBe(after)
  })

  it("leaves a plain reload as it was: a fresh address now, then the keep-alive's pace", async () => {
    vi.useFakeTimers()
    const { fetch, preview } = renderPreview([running("https://old.vercel.run/enter?t=1"), running("https://old.vercel.run/enter?t=2")])
    await flush()
    act(() => preview().reload())
    await flush()
    expect(preview().status).toEqual(running("https://old.vercel.run/enter?t=2"))
    await flush(RESTART_POLL_MS)
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe("the website workspace's wiring, as mobile's", () => {
  const workspace = readFileSync("components/workspace/site/site-workspace.tsx", "utf8")

  it("gives the owner's Activity tab Fix it only while the agent can take a message, sending the failure as mobile does", () => {
    expect(workspace).toContain("<ActivityPanel projectId={project.id} onFix={!readOnly && !agent.busy && agent.status === \"ready\" ? fixServerFailure : undefined} />")
    expect(workspace).toMatch(/void send\(\{ action: "message", content, failure \}\)/)
  })

  it("puts Services & keys in the header's services slot, and mounts the services dialog only for the owner", () => {
    expect(workspace).toMatch(/services: showServices \? \(\s*<ServicesButton projectId=\{project\.id\} services=\{agent\.services\} hasServer=\{false\} onOpen=\{openService\} \/>/)
    expect(workspace).toContain("const serviceDialogElement = !readOnly && (")
    expect(workspace).toContain("<ServiceDialog")
  })

  it("restarts the preview after a service is saved or removed", () => {
    expect(workspace).toMatch(/onChanged=\{\(slug, summary\) => \{\s*agent\.serviceChanged\(slug, summary\)\s*preview\.reload\(\{ restarting: true \}\)/)
  })

  it("opens a service's dialog for the preview's service-needed only through the gate", () => {
    expect(workspace).toContain("serviceNeededGate()")
    expect(workspace).toMatch(/gate\(slug, \{ owner: !readOnly, services: agent\.services, now: Date\.now\(\) \}\)/)
    const preview = readFileSync("components/workspace/site/site-preview.tsx", "utf8")
    expect(preview).toContain("onServiceNeeded: owner ? onServiceNeeded : undefined")
    const inspector = readFileSync("hooks/use-site-inspector.ts", "utf8")
    expect(inspector).toContain('case "service-needed":')
  })

  it("opens the site's Backend set-up dialog, Phase 5's, for the gate's backend, and a service's dialog otherwise", () => {
    expect(workspace).toMatch(
      /const target = gate\(slug, \{ owner: !readOnly, services: agent\.services, now: Date\.now\(\) \}\)\s*if \(target === "backend"\) setBackendDialogOpen\(true\)\s*else if \(target === "service"\) openService\(slug\)/
    )
    // The one BackendDialog, whose onLink and onDisconnect go through the backend route that calls siteBackendChanged.
    expect(workspace.match(/<BackendDialog\b/g)).toHaveLength(1)
    expect(workspace).toMatch(/<BackendDialog[\s\S]*?open=\{backendDialogOpen\}[\s\S]*?agent\.changeBackend\("POST"\)/)
  })
})
