// The workspace's instant theme switch: what it posts to the site's frames, and how its saves settle.
import { Window } from "happy-dom"
import { IntlProvider } from "use-intl"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { DESIGN_DIRECTIONS, resolveSiteTheme } from "@/lib/generated-site/directions"
import { siteThemeCssVariables } from "@/lib/generated-site/generate/tokens"
import { INSPECTOR_CHANNEL } from "@/lib/site-inspector-protocol"
import { SiteThemeFrames, siteThemePreview } from "@/lib/site-theme-frames"
import type { SitePlan } from "@/lib/site-protocol"

import { sitePlanFixture } from "../agent/web/fixtures"

vi.mock("next-intl", async () => await import("use-intl"))

const ORIGIN = "https://vm-1.example.dev"
const THEMES = DESIGN_DIRECTIONS["calm-clinical"].themes.map((theme) => theme.id)
const vars = (themeId: string) => siteThemePreview({ direction: "calm-clinical", themeId }).variables

function fakeFrame(origin = ORIGIN) {
  const win = { postMessage: vi.fn() }
  return { win, frame: { origin, window: () => win as unknown as Window } }
}

const ready = (source: unknown, origin = ORIGIN) => ({ origin, source, data: { channel: INSPECTOR_CHANNEL, type: "ready", path: "/" } })
/** A frame's `ready` arriving at the workspace's window. */
function dispatchReady(source: unknown) {
  const event = new Event("message")
  for (const [key, value] of Object.entries(ready(source))) Object.defineProperty(event, key, { value })
  window.dispatchEvent(event)
}
const posted = (win: { postMessage: ReturnType<typeof vi.fn> }) => win.postMessage.mock.calls.map(([message, origin]) => ({ message, origin }))

describe("siteThemePreview", () => {
  it("is the theme's colours as the site's stylesheet names them, in the theme's own mode", () => {
    const linen = DESIGN_DIRECTIONS["calm-clinical"].themes.find((t) => t.id === "linen")!
    expect(siteThemePreview({ direction: "calm-clinical", themeId: "linen" })).toEqual({ variables: siteThemeCssVariables(linen), mode: "light" })
  })

  it("takes the dark half of a pair when the dark theme is chosen", () => {
    const { dark } = resolveSiteTheme({ direction: "calm-clinical", themeId: "night-shift", mode: "dark" })
    expect(siteThemePreview({ direction: "calm-clinical", themeId: "night-shift" })).toEqual({ variables: siteThemeCssVariables(dark!), mode: "dark" })
  })

  it("only holds values the inspector accepts", () => {
    for (const id of THEMES)
      for (const value of Object.values(vars(id))) expect(value).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe("SiteThemeFrames", () => {
  it("posts a theme to every frame at its exact origin, and null puts the site's own back", () => {
    const frames = new SiteThemeFrames()
    const a = fakeFrame()
    const b = fakeFrame("https://vm-2.example.dev")
    frames.add(a.frame)
    frames.add(b.frame)
    const theme = siteThemePreview({ direction: "calm-clinical", themeId: "stone" })
    frames.set(theme)
    expect(posted(a.win)).toEqual([{ message: { channel: INSPECTOR_CHANNEL, type: "theme", ...theme }, origin: ORIGIN }])
    expect(posted(b.win)[0].origin).toBe("https://vm-2.example.dev")
    frames.set(null)
    expect(posted(a.win)[1].message).toEqual({ channel: INSPECTOR_CHANNEL, type: "theme", variables: null, mode: null })
  })

  it("posts the current theme again to a frame each time it says it's ready, and only to that frame", () => {
    const frames = new SiteThemeFrames()
    const a = fakeFrame()
    const b = fakeFrame()
    frames.add(a.frame)
    frames.add(b.frame)
    frames.handle(ready(a.win))
    expect(a.win.postMessage).not.toHaveBeenCalled()
    frames.set(siteThemePreview({ direction: "calm-clinical", themeId: "stone" }))
    a.win.postMessage.mockClear()
    b.win.postMessage.mockClear()
    frames.handle(ready(a.win))
    frames.handle(ready(a.win))
    expect(a.win.postMessage).toHaveBeenCalledTimes(2)
    expect(b.win.postMessage).not.toHaveBeenCalled()
  })

  it("ignores a ready from another origin, another window or not on the channel", () => {
    const frames = new SiteThemeFrames()
    const a = fakeFrame()
    frames.add(a.frame)
    frames.set(siteThemePreview({ direction: "calm-clinical", themeId: "stone" }))
    a.win.postMessage.mockClear()
    frames.handle(ready(a.win, "https://evil.example"))
    frames.handle(ready({ postMessage: vi.fn() }))
    frames.handle({ origin: ORIGIN, source: a.win, data: { type: "ready", path: "/" } })
    expect(a.win.postMessage).not.toHaveBeenCalled()
  })

  it("posts nothing more on ready once the theme is settled, until another is set", () => {
    const frames = new SiteThemeFrames()
    const a = fakeFrame()
    frames.add(a.frame)
    frames.set(siteThemePreview({ direction: "calm-clinical", themeId: "stone" }))
    frames.settle()
    a.win.postMessage.mockClear()
    frames.handle(ready(a.win))
    expect(a.win.postMessage).not.toHaveBeenCalled()
    expect(frames.current).not.toBeNull()
    frames.set(siteThemePreview({ direction: "calm-clinical", themeId: "linen" }))
    frames.handle(ready(a.win))
    expect(a.win.postMessage).toHaveBeenCalledTimes(2)
  })

  it("stops posting to a frame once it's removed", () => {
    const frames = new SiteThemeFrames()
    const a = fakeFrame()
    const remove = frames.add(a.frame)
    remove()
    frames.set(siteThemePreview({ direction: "calm-clinical", themeId: "stone" }))
    expect(a.win.postMessage).not.toHaveBeenCalled()
  })
})

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let createRoot: typeof import("react-dom/client").createRoot
let useSiteTheme: typeof import("@/hooks/use-site-theme").useSiteTheme
let messages: Record<string, unknown>

beforeAll(async () => {
  const win = new Window({ url: "http://localhost/" })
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
  useSiteTheme = (await import("@/hooks/use-site-theme")).useSiteTheme
  messages = (await import("@/messages/en.json")).default as Record<string, unknown>
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ""
})

const settle = (ms = 5) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

type Deferred = { themeId: string; resolve: (response: Response | null) => void }

/** Each PUT waits until the test answers it. */
function stubFetch() {
  const requests: Deferred[] = []
  const fetchMock = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        requests.push({
          themeId: JSON.parse(init.body as string).themeId,
          resolve: (response) => (response ? resolve(response) : reject(new TypeError("offline"))),
        })
      })
  )
  vi.stubGlobal("fetch", fetchMock)
  return { requests, fetchMock }
}

function savedResponse(plan: SitePlan, themeId: string) {
  const next = { ...plan, design: { direction: plan.design.direction, themeId, mode: DESIGN_DIRECTIONS[plan.design.direction].themes.find((t) => t.id === themeId)!.mode } }
  return Response.json({ ok: true, plan: next, files: [{ path: "app/globals.css", content: `/* ${themeId} */` }], synced: true })
}

function renderHook(plan: SitePlan, busy = false) {
  const apply = vi.fn()
  const result: { current: ReturnType<typeof useSiteTheme> | null } = { current: null }
  const agent = { plan, status: "ready" as const, busy, apply }
  function Harness({ agent: current }: { agent: typeof agent }) {
    result.current = useSiteTheme("p1", current, true)
    return null
  }
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const render = (next: typeof agent) =>
    act(() => root.render(React.createElement(IntlProvider, { locale: "en", messages, timeZone: "UTC", children: React.createElement(Harness, { agent: next }) })))
  // The workspace applies the events it's given, as useSiteAgent does.
  apply.mockImplementation((event: { type: string; plan?: SitePlan }) => {
    if (event.type === "site-plan" && event.plan) {
      agent.plan = event.plan
      void render({ ...agent })
    }
  })
  return { result, apply, render: () => render({ ...agent }), agent }
}

describe("useSiteTheme", () => {
  it("recolours the frames straight away and saves, then follows the saved plan", async () => {
    const { requests } = stubFetch()
    const plan = sitePlanFixture()
    const { result, apply, render } = renderHook(plan)
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)

    act(() => result.current!.change("sea-glass"))
    expect(posted(frame.win).at(-1)!.message).toMatchObject({ type: "theme", variables: vars("sea-glass"), mode: "light" })
    expect(result.current!.themeId).toBe("sea-glass")
    expect(requests.map((r) => r.themeId)).toEqual(["sea-glass"])

    await act(async () => requests[0].resolve(savedResponse(plan, "sea-glass")))
    await settle()
    expect(apply).toHaveBeenCalledWith({ type: "site-plan", plan: expect.objectContaining({ design: expect.objectContaining({ themeId: "sea-glass" }) }) })
    expect(apply).toHaveBeenCalledWith({ type: "site-files", put: [{ path: "app/globals.css", content: "/* sea-glass */" }], removed: [] })
    expect(result.current!.themeId).toBe("sea-glass")
  })

  it("ends on the last of four quick clicks, with no slow earlier save landing after it", async () => {
    const { requests } = stubFetch()
    const plan = sitePlanFixture()
    const { result, apply, render } = renderHook(plan)
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)

    for (const id of ["sea-glass", "stone", "harbor", "night-shift"]) act(() => result.current!.change(id))
    expect(result.current!.themeId).toBe("night-shift")
    expect(posted(frame.win).map((p) => (p.message as { variables: Record<string, string> }).variables)).toEqual(
      ["sea-glass", "stone", "harbor", "night-shift"].map(vars)
    )
    // One save at a time: the first is still on its way.
    expect(requests.map((r) => r.themeId)).toEqual(["sea-glass"])

    await act(async () => requests[0].resolve(savedResponse(plan, "sea-glass")))
    await settle()
    // The ones clicked past are never sent; the last one is.
    expect(requests.map((r) => r.themeId)).toEqual(["sea-glass", "night-shift"])
    expect(result.current!.themeId).toBe("night-shift")

    await act(async () => requests[1].resolve(savedResponse(plan, "night-shift")))
    await settle()
    const plans = apply.mock.calls.filter(([event]) => event.type === "site-plan").map(([event]) => event.plan.design.themeId)
    expect(plans.at(-1)).toBe("night-shift")
    expect(result.current!.themeId).toBe("night-shift")
    expect(posted(frame.win).at(-1)!.message).toMatchObject({ variables: vars("night-shift"), mode: "dark" })
    expect(requests).toHaveLength(2)
  })

  it("gives a frame that loads mid-save the theme again, and one that loads after it reached the preview nothing", async () => {
    const { requests } = stubFetch()
    const plan = sitePlanFixture()
    const { result, render } = renderHook(plan)
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)

    act(() => result.current!.change("stone"))
    frame.win.postMessage.mockClear()
    dispatchReady(frame.win)
    expect(posted(frame.win).map((p) => p.message)).toEqual([expect.objectContaining({ variables: vars("stone") })])

    await act(async () => requests[0].resolve(savedResponse(plan, "stone")))
    await settle()
    frame.win.postMessage.mockClear()
    dispatchReady(frame.win)
    expect(frame.win.postMessage).not.toHaveBeenCalled()
  })

  it("keeps giving a loading frame the theme when the save didn't reach the preview", async () => {
    const { requests } = stubFetch()
    const plan = sitePlanFixture()
    const { result, render } = renderHook(plan)
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)
    act(() => result.current!.change("stone"))
    const unsynced = await savedResponse(plan, "stone").json()
    await act(async () => requests[0].resolve(Response.json({ ...unsynced, synced: false })))
    await settle()
    frame.win.postMessage.mockClear()
    dispatchReady(frame.win)
    expect(frame.win.postMessage).toHaveBeenCalledTimes(1)
  })

  it("puts the frames and the selection back when the save fails", async () => {
    const { requests } = stubFetch()
    const { result, apply, render } = renderHook(sitePlanFixture())
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)

    act(() => result.current!.change("stone"))
    await act(async () => requests[0].resolve(Response.json({ error: "Theme not found." }, { status: 404 })))
    await settle()
    expect(result.current!.themeId).toBe("linen")
    // Nothing was switched before, so the site's own stylesheet comes back.
    expect(posted(frame.win).at(-1)!.message).toEqual({ channel: INSPECTOR_CHANNEL, type: "theme", variables: null, mode: null })
    expect(apply).toHaveBeenCalledWith({ type: "error", message: expect.any(String) })
    expect(apply).not.toHaveBeenCalledWith(expect.objectContaining({ type: "site-plan" }))
  })

  it("goes back to the last saved theme, not the site's first, when a later save fails", async () => {
    const { requests } = stubFetch()
    const plan = sitePlanFixture()
    const { result, render } = renderHook(plan)
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)

    act(() => result.current!.change("sea-glass"))
    await act(async () => requests[0].resolve(savedResponse(plan, "sea-glass")))
    await settle()
    act(() => result.current!.change("stone"))
    await act(async () => requests[1].resolve(null))
    await settle()
    expect(result.current!.themeId).toBe("sea-glass")
    expect(posted(frame.win).at(-1)!.message).toMatchObject({ variables: vars("sea-glass"), mode: "light" })
  })

  it("says the site is being built when the server refuses for that", async () => {
    const { requests } = stubFetch()
    const { result, apply, render } = renderHook(sitePlanFixture())
    await render()
    act(() => result.current!.change("stone"))
    await act(async () => requests[0].resolve(Response.json({ error: "x", reason: "siteThemeBuilding" }, { status: 409 })))
    await settle()
    const en = messages as { workspace: { site: { themeSwitcher: { building: string } } } }
    expect(apply).toHaveBeenCalledWith({ type: "error", message: en.workspace.site.themeSwitcher.building })
  })

  it("is disabled, and switches nothing, while the agent works", async () => {
    const { fetchMock } = stubFetch()
    const { result, render } = renderHook(sitePlanFixture(), true)
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)
    expect(result.current!.disabled).toBe(true)
    act(() => result.current!.change("stone"))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(frame.win.postMessage).not.toHaveBeenCalled()
    expect(result.current!.themeId).toBe("linen")
  })

  it("does nothing for the theme already shown, or one the direction doesn't have", async () => {
    const { fetchMock } = stubFetch()
    const { result, render } = renderHook(sitePlanFixture())
    await render()
    act(() => result.current!.change("linen"))
    act(() => result.current!.change(DESIGN_DIRECTIONS.editorial.themes[0].id))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("follows a theme the agent switched to, recolouring frames it had recoloured", async () => {
    const { requests } = stubFetch()
    const plan = sitePlanFixture()
    const { result, render, agent } = renderHook(plan)
    await render()
    const frame = fakeFrame()
    result.current!.frames!.add(frame.frame)
    act(() => result.current!.change("sea-glass"))
    await act(async () => requests[0].resolve(savedResponse(plan, "sea-glass")))
    await settle()

    agent.plan = { ...plan, design: { direction: "editorial", themeId: "ink", mode: "dark" } }
    await render()
    expect(result.current!.themeId).toBe("ink")
    expect(result.current!.direction?.id).toBe("editorial")
    expect(posted(frame.win).at(-1)!.message).toMatchObject({ variables: siteThemePreview({ direction: "editorial", themeId: "ink" }).variables, mode: "dark" })
  })
})
