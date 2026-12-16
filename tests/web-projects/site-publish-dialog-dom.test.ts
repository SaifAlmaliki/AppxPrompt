// The website Publish dialog and its hook, rendered for real in happy-dom, with fetch stubbed.
import { Window } from "happy-dom"
import { IntlProvider } from "use-intl"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePublishHook } from "@/hooks/use-site-publish"
import type { SitePublishState, SitePublishSummary } from "@/lib/site-publish-protocol"

const account = vi.hoisted(() => ({ openUpgrade: vi.fn() }))

vi.mock("next-intl", async () => await import("use-intl"))
vi.mock("@/components/billing/upgrade-dialog", () => ({ useUpgradeDialog: () => account.openUpgrade }))
vi.mock("@/lib/auth-client", () => ({ useAuth: () => ({ user: { plan: "free" }, isPending: false }) }))

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let createRoot: typeof import("react-dom/client").createRoot
let SitePublishDialog: typeof import("@/components/workspace/site/site-publish-dialog").SitePublishDialog
let SitePublishButton: typeof import("@/components/workspace/site/site-publish-dialog").SitePublishButton
let useSitePublish: typeof import("@/hooks/use-site-publish").useSitePublish
let messages: Record<string, unknown>
let arMessages: Record<string, unknown>
let win: Window

beforeAll(async () => {
  // React DOM reads the DOM globals when it loads, so they're set before it's imported below.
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
  ;({ SitePublishDialog, SitePublishButton } = await import("@/components/workspace/site/site-publish-dialog"))
  useSitePublish = (await import("@/hooks/use-site-publish")).useSitePublish
  messages = (await import("@/messages/en.json")).default as Record<string, unknown>
  arMessages = (await import("@/messages/ar.json")).default as Record<string, unknown>
  // The imports take a while when the whole suite runs at once.
}, 60_000)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  account.openUpgrade.mockClear()
  document.body.innerHTML = ""
  setVisibility("visible")
})

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).endsWith("/publish/site/domain")) {
        return { ok: true, status: 200, json: async () => ({ state: "none" }) }
      }
      return { ok: false, status: 500, json: async () => ({ error: "unexpected" }) }
    })
  )
})

const h = (type: unknown, props: Record<string, unknown> | null = null, ...children: React.ReactNode[]) =>
  React.createElement(type as React.FunctionComponent, props, ...children)

function mount(locale: "en" | "ar" = "en") {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  return {
    root,
    render: (node: React.ReactNode) =>
      act(() => root.render(h(IntlProvider, { locale, messages: locale === "ar" ? arMessages : messages, timeZone: "UTC" }, node))),
  }
}

/** Lets promises that don't need a timer settle. */
const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })

function type(field: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(field, value)
  field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event)
}

function setVisibility(value: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value, configurable: true })
  document.dispatchEvent(new win.Event("visibilitychange") as unknown as Event)
}

const ADDRESS = "https://physio-clinic-x7k2.appxprompt.com"

function summary(overrides: Partial<SitePublishSummary> = {}): SitePublishSummary {
  return {
    status: "ready",
    step: null,
    name: "physio-clinic-x7k2",
    address: ADDRESS,
    url: ADDRESS,
    error: null,
    buildOutput: null,
    publishedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    badge: true,
    badgeSaved: true,
    canRemoveBadge: false,
    moving: false,
    ...overrides,
  }
}

function fakeHook(state: SitePublishState | null, overrides: Partial<SitePublishHook> = {}): SitePublishHook {
  return {
    state,
    starting: false,
    error: null,
    active: state?.site?.status === "deploying",
    publish: vi.fn(async () => undefined),
    rename: vi.fn(async () => null),
    setBadge: vi.fn(async () => undefined),
    refresh: vi.fn(async () => {}),
    ...overrides,
  }
}

function dialogOf(publishState: SitePublishHook, props: Record<string, unknown> = {}) {
  return h(SitePublishDialog, {
    projectId: "p1",
    open: true,
    onOpenChange: () => {},
    publishState,
    onFixIt: () => {},
    hasOwnerPage: false,
    chatBusy: false,
    ...props,
  })
}

const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const buttonNamed = (name: string) => [...dialog().querySelectorAll("button")].find((b) => b.textContent?.trim() === name)

describe("SitePublishDialog", () => {
  it("says publishing isn't set up, with nothing to press", async () => {
    await mount().render(dialogOf(fakeHook({ available: false, site: null })))
    expect(dialog().textContent).toContain("Publishing websites isn't set up on this server yet.")
    expect(buttonNamed("Publish")).toBeUndefined()
  })

  it("introduces a site never published and publishes it, opening the upgrade dialog for an upgrade reason", async () => {
    const publish = vi.fn(async () => "credits")
    await mount().render(dialogOf(fakeHook({ available: true, site: null }, { publish })))
    expect(dialog().textContent).toContain("Your site goes online at its own address. Publishing is free on every plan.")
    await act(async () => buttonNamed("Publish")!.click())
    await flush()
    expect(publish).toHaveBeenCalled()
    expect(account.openUpgrade).toHaveBeenCalledWith("credits")
  })

  it.each([
    "Your site saves data or has sign-in pages, so it needs a backend. Connect one, then publish.",
    "You've reached today's limit for publishing websites. Try again tomorrow.",
  ])("shows the server's words for a refused publish: %s", async (words) => {
    await mount().render(dialogOf(fakeHook({ available: true, site: null }, { error: words })))
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(words)
  })

  it("shows the four steps while deploying, the current one marked, and that it can be closed", async () => {
    await mount().render(dialogOf(fakeHook({ available: true, site: summary({ status: "deploying", step: "building", url: null }) })))
    const steps = [...dialog().querySelectorAll("ol > li")]
    expect(steps.map((li) => li.textContent)).toEqual(["Checking your site", "Uploading", "Building", "Going live"])
    expect(steps.map((li) => li.getAttribute("aria-current"))).toEqual([null, null, "step", null])
    expect(dialog().textContent).toContain("You can close this. Publishing carries on.")
    // No address to change while it runs.
    expect(buttonNamed("Change")).toBeUndefined()
  })

  it("marks the first step while the publish is still starting", async () => {
    await mount().render(dialogOf(fakeHook({ available: true, site: null }, { starting: true, active: true })))
    expect([...dialog().querySelectorAll("ol > li")].map((li) => li.getAttribute("aria-current"))).toEqual(["step", null, null, null])
  })

  it("shows a live site's address, when it was published, a copy button and Publish changes", async () => {
    const publish = vi.fn(async () => undefined)
    await mount().render(dialogOf(fakeHook({ available: true, site: summary() }, { publish })))
    expect(dialog().textContent).toContain("Your site is live")
    expect(dialog().textContent).toContain("Published 3 minutes ago")
    const link = dialog().querySelector(`a[href="${ADDRESS}"]`)!
    expect(link.textContent).toBe("physio-clinic-x7k2.appxprompt.com")
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toBe("noopener")
    expect(buttonNamed("Copy link")).toBeDefined()
    expect(buttonNamed("Open admin")).toBeUndefined()
    await act(async () => buttonNamed("Publish changes")!.click())
    expect(publish).toHaveBeenCalled()
  })

  it("opens the live admin in a tab opened in the click, and closes it when there's no link", async () => {
    const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() }
    const open = vi.fn(() => tab)
    vi.stubGlobal("open", open)
    win.open = open as never
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith("/publish/site/domain")) {
        return { ok: true, status: 200, json: async () => ({ state: "none" }) }
      }
      return { ok: false, status: 409, json: async () => ({ error: "x", reason: "siteNotPublished" }) }
    })
    vi.stubGlobal("fetch", fetchMock)
    await mount().render(dialogOf(fakeHook({ available: true, site: summary() }), { hasOwnerPage: true }))
    await act(async () => buttonNamed("Open admin")!.click())
    await flush()
    expect(open).toHaveBeenCalledWith("", "_blank")
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/p1/site-admin-link", expect.objectContaining({ body: JSON.stringify({ target: "live" }) }))
    expect(tab.close).toHaveBeenCalled()
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("We couldn't open the admin. Try again.")
  })

  it("says why a publish failed, that the last version is online, what the build said, and fixes it in the chat", async () => {
    const onFixIt = vi.fn()
    const onOpenChange = vi.fn()
    const site = summary({ status: "failed", error: "Your site has a problem that stops it from building, so it wasn't published.", buildOutput: "Type error: x ```y```" })
    const publish = vi.fn(async () => undefined)
    await mount().render(dialogOf(fakeHook({ available: true, site }, { publish }), { onFixIt, onOpenChange }))
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(site.error)
    expect(dialog().textContent).toContain("Your last version is still online.")
    expect(dialog().querySelector(`a[href="${ADDRESS}"]`)).not.toBeNull()

    const details = buttonNamed("What the build said")!
    expect(details.getAttribute("aria-expanded")).toBe("false")
    await act(async () => details.click())
    const pre = dialog().querySelector("pre")!
    expect(pre.getAttribute("dir")).toBe("ltr")
    expect(pre.getAttribute("class")).toContain("max-h-64")
    expect(pre.textContent).toBe("Type error: x ```y```")

    await act(async () => buttonNamed("Fix it")!.click())
    expect(onFixIt).toHaveBeenCalledWith(
      "Publishing failed because the site didn't build. Fix it so it builds. Here's what the build said:\n\n```\nType error: x ``y``\n```"
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await act(async () => buttonNamed("Try again")!.click())
    expect(publish).toHaveBeenCalled()
  })

  it("holds Fix it back while the agent works", async () => {
    const onFixIt = vi.fn()
    const site = summary({ status: "failed", url: null, error: "It failed.", buildOutput: "Type error" })
    await mount().render(dialogOf(fakeHook({ available: true, site }), { onFixIt, chatBusy: true }))
    const fix = buttonNamed("Fix it")!
    expect(fix.getAttribute("aria-disabled")).toBe("true")
    expect(document.getElementById(fix.getAttribute("aria-describedby")!)?.textContent).toBe("The agent is working")
    await act(async () => fix.click())
    expect(onFixIt).not.toHaveBeenCalled()
    expect(dialog().textContent).not.toContain("Your last version is still online.")
  })

  it("keeps Your domain when a publish fails and the last version is still online", async () => {
    const site = summary({ status: "failed", error: "It failed." })
    await mount().render(dialogOf(fakeHook({ available: true, site })))
    await flush()
    expect(dialog().textContent).toContain("Your last version is still online.")
    expect(dialog().textContent).toContain("Your own domain is part of Pro.")
  })

  it("keeps Your domain while a live site is publishing again", async () => {
    await mount().render(
      dialogOf(fakeHook({ available: true, site: summary({ status: "deploying", step: "building" }) }))
    )
    await flush()
    expect(dialog().querySelector('[aria-current="step"]')?.textContent).toBe("Building")
    expect(dialog().textContent).toContain("Your own domain is part of Pro.")
  })

  it("says a site was taken down, with no buttons and no settings", async () => {
    await mount().render(dialogOf(fakeHook({ available: true, site: summary({ status: "suspended" }) })))
    expect(dialog().textContent).toContain("This site has been taken down")
    expect(dialog().textContent).toContain("This site has been taken down by AppxPrompt. Contact support to find out more.")
    // Only the dialog's close button.
    expect([...dialog().querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Close"])
    expect(dialog().querySelector('[role="switch"]')).toBeNull()
  })

  it("keeps the badge on Free, offering Pro, and says it comes back when it was turned off", async () => {
    const { render } = mount()
    await render(dialogOf(fakeHook({ available: true, site: summary({ canRemoveBadge: false }) })))
    const badge = dialog().querySelector('[role="switch"]')!
    expect(badge.getAttribute("aria-checked")).toBe("true")
    expect(badge.hasAttribute("data-disabled")).toBe(true)
    expect(dialog().textContent).toContain('Show "Made with AppxPrompt"')
    expect(dialog().textContent).toContain("Takes effect the next time you publish.")
    await act(async () => buttonNamed("Remove it with Pro")!.click())
    expect(account.openUpgrade).toHaveBeenCalledWith("remove-badge")

    await render(dialogOf(fakeHook({ available: true, site: summary({ canRemoveBadge: false, badgeSaved: false }) })))
    expect(dialog().textContent).toContain("On Free, the badge is shown. It comes back the next time you publish.")
  })

  it("lets Pro turn the badge off", async () => {
    const setBadge = vi.fn(async () => undefined)
    await mount().render(dialogOf(fakeHook({ available: true, site: summary({ canRemoveBadge: true, badge: true }) }, { setBadge })))
    const badge = dialog().querySelector('[role="switch"]') as HTMLElement
    expect(badge.hasAttribute("data-disabled")).toBe(false)
    expect(buttonNamed("Remove it with Pro")).toBeUndefined()
    await act(async () => badge.click())
    await flush()
    expect(setBadge).toHaveBeenCalledWith(false)
  })

  it("isolates the address and the link left to right in Arabic", async () => {
    await mount("ar").render(dialogOf(fakeHook({ available: true, site: summary() })))
    expect(dialog().textContent).toContain("موقعك متاح الآن")
    expect(dialog().querySelector(`a[href="${ADDRESS}"]`)!.getAttribute("dir")).toBe("ltr")
    const host = dialog().querySelector("bdi")!
    expect(host.getAttribute("dir")).toBe("ltr")
    expect(host.textContent).toBe("physio-clinic-x7k2.appxprompt.com")
    expect(dialog().textContent).toContain("منذ 3 دقائق")
  })
})

describe("SitePublishButton", () => {
  it("says Publishing… with a spinner while a publish runs", async () => {
    const { render } = mount()
    await render(h(SitePublishButton, { active: false, onClick: () => {} }))
    expect(document.querySelector("button")!.getAttribute("aria-label")).toBe("Publish")
    await render(h(SitePublishButton, { active: true, onClick: () => {} }))
    expect(document.querySelector("button")!.getAttribute("aria-label")).toBe("Publishing…")
    expect(document.querySelector("button .animate-spin")).not.toBeNull()
  })
})

type Call = { url: string; method: string; body: unknown }

/** A fetch whose answers wait until the test releases them, one at a time. */
function stubServer() {
  const calls: Call[] = []
  const pending: { call: Call; answer: (status: number, body: unknown) => void }[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit = {}) => {
      // The domain section reads on its own. Answering it here keeps this queue about the publish hook.
      if (String(url).endsWith("/publish/site/domain")) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ state: "none" }) })
      }
      const call = { url, method: init.method ?? "GET", body: typeof init.body === "string" ? JSON.parse(init.body) : undefined }
      calls.push(call)
      return new Promise((resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        pending.push({ call, answer: (status, body) => resolve({ ok: status < 400, status, json: async () => body }) })
      })
    })
  )
  return {
    calls,
    pending,
    async answer(status: number, body: unknown) {
      const next = pending.shift()!
      await act(async () => next.answer(status, body))
      await flush()
      return next.call
    },
  }
}

function harness(initialProject = "p1") {
  const seen: { hook: SitePublishHook | null; setProject: (id: string) => void } = { hook: null, setProject: () => {} }
  function Harness() {
    const [projectId, setProject] = React.useState(initialProject)
    const hook = useSitePublish(projectId)
    seen.hook = hook
    seen.setProject = setProject
    return dialogOf(hook, { projectId })
  }
  return { seen, element: h(Harness) }
}

const deploying = (step: SitePublishSummary["step"] = "uploading") => ({ available: true, site: summary({ status: "deploying", step, url: null }) })

describe("useSitePublish", () => {
  it("asks on mount, follows a publish every 5 seconds while it runs, and stops once it's live", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const server = stubServer()
    const { seen, element } = harness()
    await mount().render(element)
    expect(server.calls).toEqual([{ url: "/api/projects/p1/publish/site", method: "GET", body: undefined }])
    await server.answer(200, deploying())
    expect(seen.hook!.active).toBe(true)

    await act(async () => vi.advanceTimersByTime(4999))
    expect(server.calls).toHaveLength(1)
    await act(async () => vi.advanceTimersByTime(1))
    expect(server.calls).toHaveLength(2)
    // Never a second while one is out.
    await act(async () => vi.advanceTimersByTime(20_000))
    expect(server.calls).toHaveLength(2)
    await server.answer(200, deploying("building"))
    expect(dialog().querySelector('[aria-current="step"]')?.textContent).toBe("Building")

    await act(async () => vi.advanceTimersByTime(5000))
    await server.answer(200, { available: true, site: summary() })
    expect(seen.hook!.active).toBe(false)
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(server.calls).toHaveLength(3)
  })

  it("asks nothing while the tab is hidden, and catches up when it's seen again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const server = stubServer()
    const { element } = harness()
    await mount().render(element)
    await server.answer(200, deploying())
    await act(async () => setVisibility("hidden"))
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(server.calls).toHaveLength(1)
    await act(async () => setVisibility("visible"))
    expect(server.calls).toHaveLength(2)
  })

  it("drops a late answer for the project it was showing before", async () => {
    const server = stubServer()
    const { seen, element } = harness()
    await mount().render(element)
    await act(async () => seen.setProject("p2"))
    expect(server.calls.map((c) => c.url)).toEqual(["/api/projects/p1/publish/site", "/api/projects/p2/publish/site"])
    // p1's answer comes back late, then p2's.
    const late = server.pending.shift()!
    await act(async () => late.answer(200, { available: true, site: summary({ name: "old-site" }) }))
    await flush()
    expect(seen.hook!.state).toBeNull()
    await server.answer(200, { available: true, site: null })
    expect(seen.hook!.state).toEqual({ available: true, site: null })
  })

  it("stops following when unmounted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const server = stubServer()
    const { element } = harness()
    const { root, render } = mount()
    await render(element)
    await server.answer(200, deploying())
    await act(async () => root.unmount())
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(server.calls).toHaveLength(1)
  })

  it("sends the new address as exactly { name }, at most 40 characters, and says the site moves", async () => {
    const server = stubServer()
    await mount().render(harness().element)
    await server.answer(200, { available: true, site: summary() })
    await act(async () => buttonNamed("Change")!.click())
    const field = dialog().querySelector('input[type="text"]') as HTMLInputElement
    expect(field.value).toBe("physio-clinic-x7k2")
    expect(field.getAttribute("maxlength")).toBe("40")
    expect(field.getAttribute("dir")).toBe("ltr")
    expect(field.getAttribute("autocapitalize")).toBe("off")
    expect(field.getAttribute("spellcheck")).toBe("false")
    expect(dialog().textContent).toContain(".appxprompt.com")

    await act(async () => type(field, "  Physio-Clinic "))
    await act(async () => (field.form as HTMLFormElement).requestSubmit())
    expect(server.calls.at(-1)).toEqual({ url: "/api/projects/p1/publish/site/name", method: "PUT", body: { name: "Physio-Clinic" } })
    await server.answer(400, { error: "That address is reserved. Choose another.", code: undefined })
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("That address is reserved. Choose another.")

    await act(async () => (field.form as HTMLFormElement).requestSubmit())
    await server.answer(200, { site: summary({ status: "deploying", step: "checking", name: "physio-clinic", moving: true }) })
    expect(dialog().querySelector('input[type="text"]')).toBeNull()
    expect(dialog().textContent).toContain("Your new address is saved. The site moves to it within a few minutes, and the old address stops working.")
  })

  it("says the site is moving from what the server says, so it survives a reload, and stops once it has moved", async () => {
    const moving = "Your new address is saved. The site moves to it within a few minutes, and the old address stops working."
    const { render } = mount()
    await render(dialogOf(fakeHook({ available: true, site: summary({ status: "deploying", step: "building", name: "physio-clinic", moving: true }) })))
    expect(dialog().textContent).toContain(moving)
    await render(dialogOf(fakeHook({ available: true, site: summary({ name: "physio-clinic", moving: false }) })))
    expect(dialog().textContent).not.toContain(moving)
  })

  it("sends the badge as exactly { show }, and opens the upgrade dialog when Free can't hide it", async () => {
    const server = stubServer()
    const { seen, element } = harness()
    await mount().render(element)
    await server.answer(200, { available: true, site: summary({ canRemoveBadge: true }) })
    await act(async () => (dialog().querySelector('[role="switch"]') as HTMLElement).click())
    expect(server.calls.at(-1)).toEqual({ url: "/api/projects/p1/publish/site/badge", method: "PUT", body: { show: false } })
    await server.answer(403, { error: "Removing the badge is part of Pro.", code: "remove-badge" })
    expect(account.openUpgrade).toHaveBeenCalledWith("remove-badge")
    expect(seen.hook!.error).toBe("Removing the badge is part of Pro.")
  })

  it("shows a refused publish's words and follows the publish that's already running", async () => {
    const server = stubServer()
    const { seen, element } = harness()
    await mount().render(element)
    await server.answer(200, { available: true, site: summary() })
    await act(async () => buttonNamed("Publish changes")!.click())
    expect(server.calls.at(-1)).toEqual({ url: "/api/projects/p1/publish/site", method: "POST", body: undefined })
    expect(seen.hook!.starting).toBe(true)
    await server.answer(409, { error: "This site is already being published. Wait for it to finish." })
    expect(server.calls.at(-1)!.method).toBe("GET")
    await server.answer(200, deploying())
    expect(seen.hook!.active).toBe(true)
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("This site is already being published. Wait for it to finish.")
  })
})
