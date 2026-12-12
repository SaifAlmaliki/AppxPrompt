// Live data while building: what the workspace posts to the site's frames. And Open admin's popup flow.
import { Window } from "happy-dom"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { syncMessageFor } from "@/hooks/use-site-backend-sync"
import { openSiteAdmin } from "@/lib/site-admin-open"
import { SITE_BACKEND_READY, SITE_SYNC_MESSAGE } from "@/lib/site-backend-protocol"

const ORIGIN = "https://abc.vercel.run"
const APP = "https://appxprompt.test"

describe("syncMessageFor", () => {
  it("answers the frame's own ready, at its origin, with the current syncing", () => {
    const frame = { contentWindow: {} }
    expect(syncMessageFor({ source: frame.contentWindow, origin: ORIGIN, data: { type: SITE_BACKEND_READY } }, frame, ORIGIN, true)).toEqual({
      type: SITE_SYNC_MESSAGE,
      syncing: true,
    })
    expect(syncMessageFor({ source: frame.contentWindow, origin: ORIGIN, data: { type: SITE_BACKEND_READY } }, frame, ORIGIN, false)).toEqual({
      type: SITE_SYNC_MESSAGE,
      syncing: false,
    })
  })

  it("ignores another window, another origin, and any other message", () => {
    const frame = { contentWindow: {} }
    expect(syncMessageFor({ source: {}, origin: ORIGIN, data: { type: SITE_BACKEND_READY } }, frame, ORIGIN, true)).toBeNull()
    expect(syncMessageFor({ source: frame.contentWindow, origin: "https://evil.run", data: { type: SITE_BACKEND_READY } }, frame, ORIGIN, true)).toBeNull()
    expect(syncMessageFor({ source: frame.contentWindow, origin: ORIGIN, data: { type: "other" } }, frame, ORIGIN, true)).toBeNull()
    expect(syncMessageFor({ source: frame.contentWindow, origin: ORIGIN, data: null }, frame, ORIGIN, true)).toBeNull()
    expect(syncMessageFor({ source: frame.contentWindow, origin: ORIGIN, data: SITE_BACKEND_READY }, frame, ORIGIN, true)).toBeNull()
  })

  it("never answers a frame with no window, even a message with no source", () => {
    expect(syncMessageFor({ source: null, origin: ORIGIN, data: { type: SITE_BACKEND_READY } }, { contentWindow: null }, ORIGIN, true)).toBeNull()
  })
})

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let createRoot: typeof import("react-dom/client").createRoot
let useSiteBackendSync: typeof import("@/hooks/use-site-backend-sync").useSiteBackendSync

beforeAll(async () => {
  const win = new Window({ url: `${APP}/workspace/p1` })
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
  useSiteBackendSync = (await import("@/hooks/use-site-backend-sync")).useSiteBackendSync
})

afterEach(() => {
  document.body.innerHTML = ""
})

/** A message arriving at the workspace's window. */
function receive(source: unknown, data: unknown, origin = ORIGIN) {
  const event = new Event("message")
  for (const [key, value] of Object.entries({ source, data, origin })) Object.defineProperty(event, key, { value })
  window.dispatchEvent(event)
}

function fakeFrame() {
  const contentWindow = { postMessage: vi.fn() }
  return { contentWindow, frame: { contentWindow } as unknown as HTMLIFrameElement }
}

function renderSync(initial: { frame: HTMLIFrameElement | null; origin: string | null; syncing: boolean }) {
  function Harness(props: typeof initial) {
    useSiteBackendSync(props.frame, props.origin, props.syncing)
    return null
  }
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const render = (props: typeof initial) => act(() => root.render(React.createElement(Harness, props)))
  render(initial)
  return { render, unmount: () => act(() => root.unmount()) }
}

describe("useSiteBackendSync", () => {
  it("answers every ready from the frame, at the frame's origin, never '*'", () => {
    const { contentWindow, frame } = fakeFrame()
    renderSync({ frame, origin: ORIGIN, syncing: true })
    expect(contentWindow.postMessage).not.toHaveBeenCalled()
    receive(contentWindow, { type: SITE_BACKEND_READY })
    receive(contentWindow, { type: SITE_BACKEND_READY })
    expect(contentWindow.postMessage.mock.calls).toEqual([
      [{ type: SITE_SYNC_MESSAGE, syncing: true }, ORIGIN],
      [{ type: SITE_SYNC_MESSAGE, syncing: true }, ORIGIN],
    ])
  })

  it("posts again whenever syncing changes, and answers with the latest", () => {
    const { contentWindow, frame } = fakeFrame()
    const sync = renderSync({ frame, origin: ORIGIN, syncing: false })
    sync.render({ frame, origin: ORIGIN, syncing: true })
    sync.render({ frame, origin: ORIGIN, syncing: true })
    sync.render({ frame, origin: ORIGIN, syncing: false })
    expect(contentWindow.postMessage.mock.calls).toEqual([
      [{ type: SITE_SYNC_MESSAGE, syncing: true }, ORIGIN],
      [{ type: SITE_SYNC_MESSAGE, syncing: false }, ORIGIN],
    ])
    receive(contentWindow, { type: SITE_BACKEND_READY })
    expect(contentWindow.postMessage.mock.calls.at(-1)).toEqual([{ type: SITE_SYNC_MESSAGE, syncing: false }, ORIGIN])
  })

  it("reads the frame's window for each message, as a navigation can replace it", () => {
    const first = { postMessage: vi.fn() }
    const second = { postMessage: vi.fn() }
    const frame = { contentWindow: first } as unknown as HTMLIFrameElement
    renderSync({ frame, origin: ORIGIN, syncing: true })
    ;(frame as unknown as { contentWindow: unknown }).contentWindow = second
    receive(first, { type: SITE_BACKEND_READY })
    receive(second, { type: SITE_BACKEND_READY })
    expect(first.postMessage).not.toHaveBeenCalled()
    expect(second.postMessage).toHaveBeenCalledWith({ type: SITE_SYNC_MESSAGE, syncing: true }, ORIGIN)
  })

  it("ignores other windows and origins, and posts nothing without a frame or origin", () => {
    const { contentWindow, frame } = fakeFrame()
    const sync = renderSync({ frame, origin: ORIGIN, syncing: true })
    receive({}, { type: SITE_BACKEND_READY })
    receive(contentWindow, { type: SITE_BACKEND_READY }, "https://evil.run")
    receive(contentWindow, { type: SITE_SYNC_MESSAGE, syncing: true })
    expect(contentWindow.postMessage).not.toHaveBeenCalled()

    sync.render({ frame, origin: null, syncing: false })
    sync.render({ frame: null, origin: ORIGIN, syncing: true })
    receive(contentWindow, { type: SITE_BACKEND_READY })
    expect(contentWindow.postMessage).not.toHaveBeenCalled()
  })

  it("stops listening once unmounted", () => {
    const { contentWindow, frame } = fakeFrame()
    const sync = renderSync({ frame, origin: ORIGIN, syncing: true })
    sync.unmount()
    receive(contentWindow, { type: SITE_BACKEND_READY })
    expect(contentWindow.postMessage).not.toHaveBeenCalled()
  })
})

/** A tab as window.open gives it, recording what's done to it in order. */
function fakeTab() {
  const steps: string[] = []
  const tab = {
    opener: {} as unknown,
    location: {
      set href(url: string) {
        steps.push(`navigate ${url}`)
      },
    },
    close: vi.fn(() => steps.push("close")),
  }
  return { tab, steps }
}

const ADMIN_URL = `${ORIGIN}/api/appx/owner?token=t&to=%2Fadmin`

describe("openSiteAdmin", () => {
  it("opens the tab before asking, cuts its opener, then sends it to the link", async () => {
    const { tab, steps } = fakeTab()
    const order: string[] = []
    const open = vi.fn(() => {
      order.push("open")
      return tab
    })
    const request = vi.fn(async () => {
      order.push(`request opener=${tab.opener === null}`)
      return Response.json({ url: ADMIN_URL })
    })
    const pending = openSiteAdmin({ projectId: "p1", appOrigin: APP, open, request })
    // Synchronously, in the click, so popup blockers allow it.
    expect(open).toHaveBeenCalledWith("", "_blank")
    expect(order).toEqual(["open", "request opener=true"])
    expect(await pending).toBe("opened")
    expect(request).toHaveBeenCalledWith("/api/projects/p1/site-admin-link", expect.objectContaining({ method: "POST" }))
    expect(tab.opener).toBeNull()
    expect(steps).toEqual([`navigate ${ADMIN_URL}`])
  })

  it("closes the tab and says the preview is needed on a 409 sitePreviewNotRunning", async () => {
    const { tab, steps } = fakeTab()
    const request = async () => Response.json({ error: "x", reason: "sitePreviewNotRunning" }, { status: 409 })
    expect(await openSiteAdmin({ projectId: "p1", appOrigin: APP, open: () => tab, request })).toBe("needsPreview")
    expect(steps).toEqual(["close"])
  })

  it.each([
    ["a server error", async () => Response.json({ error: "x" }, { status: 500 })],
    ["another 409", async () => Response.json({ error: "x", reason: "siteNotPublished" }, { status: 409 })],
    ["no connection", async () => Promise.reject(new TypeError("offline"))],
    ["an answer with no url", async () => Response.json({})],
    ["an unreadable answer", async () => new Response("<html>", { status: 200 })],
    ["a url that isn't https", async () => Response.json({ url: "http://abc.vercel.run/admin" })],
    ["a url on AppxPrompt's own origin", async () => Response.json({ url: `${APP}/admin` })],
    ["a javascript: url", async () => Response.json({ url: "javascript:alert(1)" })],
  ])("closes the tab and fails on %s", async (_label, request) => {
    const { tab, steps } = fakeTab()
    expect(await openSiteAdmin({ projectId: "p1", appOrigin: APP, open: () => tab, request })).toBe("failed")
    expect(steps).toEqual(["close"])
  })

  it("asks for the live admin when told to, and fails, closing the tab, when the site isn't published", async () => {
    const { tab, steps } = fakeTab()
    const request = vi.fn(async () => Response.json({ url: "https://physio.appxprompt.com/api/appx/owner?token=t" }))
    expect(await openSiteAdmin({ projectId: "p1", appOrigin: APP, target: "live", open: () => tab, request })).toBe("opened")
    expect(request).toHaveBeenCalledWith("/api/projects/p1/site-admin-link", expect.objectContaining({ body: JSON.stringify({ target: "live" }) }))
    expect(steps).toEqual(["navigate https://physio.appxprompt.com/api/appx/owner?token=t"])

    const closed = fakeTab()
    const refused = async () => Response.json({ error: "x", reason: "siteNotPublished" }, { status: 409 })
    expect(await openSiteAdmin({ projectId: "p1", appOrigin: APP, target: "live", open: () => closed.tab, request: refused })).toBe("failed")
    expect(closed.steps).toEqual(["close"])
  })

  it("fails without asking when the tab was blocked", async () => {
    const request = vi.fn()
    expect(await openSiteAdmin({ projectId: "p1", appOrigin: APP, open: () => null, request })).toBe("failed")
    expect(request).not.toHaveBeenCalled()
  })
})
