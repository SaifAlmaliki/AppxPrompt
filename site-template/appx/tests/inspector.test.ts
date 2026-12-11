// @vitest-environment happy-dom

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const PARENT_ORIGIN = "http://localhost:4000"

vi.mock("../../lib/site-hosts.json", () => ({ default: { connect: [], frameAncestors: ["http://localhost:4000"], images: [] } }))

const sent: [unknown, unknown][] = []
const parent = { postMessage: (message: unknown, origin: unknown) => sent.push([message, origin]) }
const realParent = Object.getOwnPropertyDescriptor(window, "parent")

const PAGE = "app/(marketing)/page.tsx"
const VERSION = "0123abcd"

let reportLocation: (url: string) => void
let SELECTION_GRACE_MS: number

/** What the inspector posted since the last call, each checked to go only to the parent's origin. */
function posted(): Record<string, unknown>[] {
  return sent.splice(0).map(([message, origin]) => {
    expect(origin).toBe(PARENT_ORIGIN)
    expect(message).toMatchObject({ channel: "appx-inspector" })
    return message as Record<string, unknown>
  })
}

function fromParent(data: unknown, { origin = PARENT_ORIGIN, source = parent as unknown } = {}) {
  window.dispatchEvent(Object.assign(new Event("message"), { data, origin, source }))
}

const workspace = (message: Record<string, unknown>) => fromParent({ channel: "appx-inspector", ...message })
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!
/** The selection's outline, the second box edit mode adds. */
const selectionBox = () => document.body.querySelectorAll<HTMLElement>(":scope > div")[1]

function pointer(type: string, target: Element) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

beforeAll(async () => {
  Object.defineProperty(window, "parent", { configurable: true, value: parent })
  history.replaceState(null, "", "/services?from=home")
  document.body.innerHTML = `
    <main data-af-source="${PAGE}:4:main" data-af-version="${VERSION}">
      <section id="hero" data-af-source="${PAGE}:5:HeroSplit" data-af-version="${VERSION}">
        <button id="press" type="button">Book   a <b>visit</b></button>
      </section>
      <p class="row" data-af-source="${PAGE}:9:p" data-af-version="${VERSION}">One</p>
      <p class="row" data-af-source="${PAGE}:9:p" data-af-version="${VERSION}">Two</p>
    </main>`
  // Still loading, so the inspector waits for load.
  Object.defineProperty(document, "readyState", { configurable: true, get: () => "loading" })
  const inspector = await import("../inspector")
  inspector.startInspector()
  reportLocation = inspector.reportLocation
  SELECTION_GRACE_MS = inspector.SELECTION_GRACE_MS
})

afterAll(() => {
  if (realParent) Object.defineProperty(window, "parent", realParent)
})

describe("the inspector", () => {
  it("changes nothing and posts nothing before the page has loaded and hydrated", async () => {
    workspace({ type: "theme", variables: { "--primary": "#111111", "--accent": "#222222" }, mode: "dark" })
    workspace({ type: "edit-mode", enabled: true })
    workspace({ type: "theme", variables: { "--primary": "#333333" }, mode: null })
    reportLocation("/elsewhere")
    await frame()
    const root = document.documentElement
    expect(root.style.cursor).toBe("")
    expect(root.style.getPropertyValue("--primary")).toBe("")
    expect(root.classList.contains("dark")).toBe(false)
    expect(document.body.querySelectorAll(":scope > div").length).toBe(0)
    expect(posted()).toEqual([])

    // Loaded: still nothing until the frame after, when React has hydrated.
    delete (document as { readyState?: unknown }).readyState
    window.dispatchEvent(new Event("load"))
    expect(posted()).toEqual([])
    expect(root.style.cursor).toBe("")
  })

  it("then says it's ready with the page's path, and applies what came meanwhile in order", async () => {
    await frame()
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "ready", path: "/services?from=home" }])
    const root = document.documentElement
    expect(root.style.cursor).toBe("crosshair")
    expect(root.style.getPropertyValue("--primary")).toBe("#333333")
    expect(root.style.getPropertyValue("--accent")).toBe("")
    expect(root.classList.contains("dark")).toBe(false)
    workspace({ type: "edit-mode", enabled: false })
    workspace({ type: "theme", variables: null, mode: null })
    expect(root.style.cursor).toBe("")
    expect(root.style.getPropertyValue("--primary")).toBe("")
    expect(posted()).toEqual([])
  })

  it("starts once", async () => {
    const { startInspector } = await import("../inspector")
    startInspector()
    expect(posted()).toEqual([])
  })

  it("hears nothing from another origin or another window, nor a malformed message", () => {
    fromParent({ channel: "elsewhere", type: "edit-mode", enabled: true })
    fromParent({ channel: "appx-inspector", type: "edit-mode", enabled: true }, { origin: "http://evil.example" })
    fromParent({ channel: "appx-inspector", type: "edit-mode", enabled: true }, { source: window })
    fromParent({ channel: "appx-inspector", type: "edit-mode", enabled: true }, { source: null })
    fromParent({ channel: "appx-inspector", type: "edit-mode", enabled: "yes" })
    expect(document.documentElement.style.cursor).toBe("")
  })

  it("lets the page work while edit mode is off", () => {
    const pressed = vi.fn()
    $("#press").addEventListener("click", pressed)
    $("#press").click()
    expect(pressed).toHaveBeenCalledTimes(1)
    $("#press").removeEventListener("click", pressed)
    expect(posted()).toEqual([])
  })

  it("turns edit mode on: a crosshair, and the page's own presses are blocked", () => {
    workspace({ type: "edit-mode", enabled: true })
    expect(document.documentElement.style.cursor).toBe("crosshair")
    const pressed = vi.fn()
    $("#press").addEventListener("pointerdown", pressed)
    $("#press").addEventListener("click", pressed)
    $("#press").addEventListener("auxclick", pressed)
    const down = pointer("pointerdown", $("#press"))
    expect(down.defaultPrevented).toBe(true)
    const middle = pointer("auxclick", $("#press"))
    expect(middle.defaultPrevented).toBe(true)
    $("#press").click()
    expect(pressed).not.toHaveBeenCalled()
    $("#press").removeEventListener("pointerdown", pressed)
    $("#press").removeEventListener("auxclick", pressed)
    $("#press").removeEventListener("click", pressed)
    posted()
  })

  it("reports the hovered element at most once a frame, and only when its source changes", async () => {
    pointer("pointermove", $("#press"))
    pointer("pointermove", $("#press"))
    expect(posted()).toEqual([])
    await frame()
    expect(posted()).toEqual([
      {
        channel: "appx-inspector",
        type: "hover",
        element: { source: `${PAGE}:5:HeroSplit`, tag: "HeroSplit", rect: { x: 0, y: 0, width: 0, height: 0 } },
      },
    ])
    pointer("pointermove", $("#hero"))
    await frame()
    expect(posted()).toEqual([])
    pointer("pointermove", $(".row"))
    pointer("pointermove", $("#press"))
    await frame()
    expect(posted()).toEqual([])
    pointer("pointermove", document.body)
    await frame()
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "hover", element: null }])
  })

  it("posts nothing for a click on an unstamped spot while nothing is selected", () => {
    workspace({ type: "clear-selection" })
    posted()
    document.body.click()
    expect(posted()).toEqual([])
  })

  it("picks the closest stamped element on a click, with its version", () => {
    $("#press").click()
    expect(posted()).toEqual([
      {
        channel: "appx-inspector",
        type: "element-selected",
        element: {
          source: `${PAGE}:5:HeroSplit`,
          version: VERSION,
          tag: "HeroSplit",
          rect: { x: 0, y: 0, width: 0, height: 0 },
          label: "Book a visit",
          instances: 1,
          hasParent: true,
        },
      },
    ])
  })

  it("clears the selection on a click on an unstamped spot, once", () => {
    document.body.click()
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "element-selected", element: null }])
    document.body.click()
    expect(posted()).toEqual([])
    $("#press").click()
    posted()
  })

  it("counts the elements that share a stamp", () => {
    $(".row").click()
    expect(posted()).toMatchObject([{ type: "element-selected", element: { source: `${PAGE}:9:p`, instances: 2, label: "One" } }])
  })

  it("selects the parent, and stops at the top", () => {
    workspace({ type: "select-parent" })
    expect(posted()).toMatchObject([{ type: "element-selected", element: { source: `${PAGE}:4:main`, hasParent: false } }])
    workspace({ type: "select-parent" })
    expect(posted()).toEqual([])
  })

  it("finds the selection again by its source when it's drawn again, and reports a new version", async () => {
    $("#press").click()
    posted()
    const fresh = document.createElement("section")
    fresh.id = "hero"
    fresh.dataset.afSource = `${PAGE}:5:HeroSplit`
    fresh.dataset.afVersion = "89abcdef"
    fresh.textContent = "Book now"
    $("#hero").replaceWith(fresh)
    await frame()
    await frame()
    expect(posted()).toMatchObject([
      { type: "element-selected", element: { source: `${PAGE}:5:HeroSplit`, version: "89abcdef", label: "Book now" } },
    ])
    await frame()
    expect(posted()).toEqual([])
  })

  it("keeps a selection through a save's reload, whose stamps vanish for a moment, and reports its new version", async () => {
    const hero = $("#hero")
    const box = selectionBox()
    expect(box.style.display).toBe("block")
    hero.removeAttribute("data-af-source")
    hero.removeAttribute("data-af-version")
    for (let i = 0; i < 5; i++) await frame()
    expect(posted()).toEqual([])
    expect(box.style.display).toBe("none")

    hero.dataset.afSource = `${PAGE}:5:HeroSplit`
    hero.dataset.afVersion = "fedcba98"
    await frame()
    await frame()
    expect(posted()).toMatchObject([
      { type: "element-selected", element: { source: `${PAGE}:5:HeroSplit`, version: "fedcba98", label: "Book now" } },
    ])
    expect(box.style.display).toBe("block")
    await frame()
    expect(posted()).toEqual([])
  })

  it("drops a selection that's gone once its grace runs out", async () => {
    const start = Date.now()
    const now = vi.spyOn(Date, "now").mockReturnValue(start)
    try {
      $("#hero").remove()
      await frame()
      await frame()
      now.mockReturnValue(start + SELECTION_GRACE_MS - 1)
      await frame()
      await frame()
      expect(posted()).toEqual([])
      now.mockReturnValue(start + SELECTION_GRACE_MS)
      await frame()
      await frame()
      expect(posted()).toEqual([{ channel: "appx-inspector", type: "element-selected", element: null }])
      await frame()
      expect(posted()).toEqual([])
    } finally {
      now.mockRestore()
    }
  })

  it("ends the grace at once when the selection is cleared", async () => {
    const main = $("main")
    main.click()
    expect(posted()).toMatchObject([{ type: "element-selected", element: { source: `${PAGE}:4:main` } }])
    main.removeAttribute("data-af-source")
    await frame()
    await frame()
    expect(posted()).toEqual([])
    workspace({ type: "clear-selection" })
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "element-selected", element: null }])
    main.dataset.afSource = `${PAGE}:4:main`
    await frame()
    await frame()
    expect(posted()).toEqual([])
  })

  it("ends the grace at once on a click on another element", async () => {
    const main = $("main")
    main.click()
    posted()
    main.removeAttribute("data-af-source")
    await frame()
    await frame()
    $(".row").click()
    expect(posted()).toMatchObject([{ type: "element-selected", element: { source: `${PAGE}:9:p`, label: "One" } }])
    main.dataset.afSource = `${PAGE}:4:main`
    await frame()
    await frame()
    expect(posted()).toEqual([])
    workspace({ type: "clear-selection" })
    posted()
  })

  it("clears the selection when asked", () => {
    $(".row").click()
    posted()
    workspace({ type: "clear-selection" })
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "element-selected", element: null }])
    workspace({ type: "clear-selection" })
    expect(posted()).toEqual([])
  })

  it("finds a list row drawn again as the row nearest where the selection was", async () => {
    const at = (element: HTMLElement, y: number) => {
      element.getBoundingClientRect = () => ({ x: 0, y, width: 100, height: 20 }) as DOMRect
      return element
    }
    const [one, two] = [...document.querySelectorAll<HTMLElement>(".row")]
    at(one, 0)
    at(two, 40)
    two.click()
    expect(posted()).toMatchObject([{ type: "element-selected", element: { label: "Two", rect: { y: 40 } } }])
    for (const [row, y, text] of [
      [one, 2, "One again"],
      [two, 42, "Two again"],
    ] as const) {
      const fresh = at(row.cloneNode() as HTMLElement, y)
      fresh.dataset.afVersion = "89abcdef"
      fresh.textContent = text
      row.replaceWith(fresh)
    }
    await frame()
    await frame()
    expect(posted()).toMatchObject([
      { type: "element-selected", element: { version: "89abcdef", label: "Two again", rect: { y: 42 } } },
    ])
    workspace({ type: "clear-selection" })
    posted()
  })

  it("posts edit-escape on Escape, and swallows keys meanwhile", () => {
    const typed = vi.fn()
    document.body.addEventListener("keydown", typed)
    const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    document.body.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(true)
    expect(typed).not.toHaveBeenCalled()
    document.body.removeEventListener("keydown", typed)
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "edit-escape" }])
  })

  it("turns edit mode off: no crosshair, the selection cleared and presses work again", () => {
    $(".row").click()
    posted()
    workspace({ type: "edit-mode", enabled: false })
    expect(document.documentElement.style.cursor).toBe("")
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "element-selected", element: null }])
    const pressed = vi.fn()
    $(".row").addEventListener("click", pressed)
    $(".row").click()
    expect(pressed).toHaveBeenCalledTimes(1)
    expect(posted()).toEqual([])
  })

  it("sets a theme's variables and mode on the page, and puts the site's own back", () => {
    const root = document.documentElement
    root.style.setProperty("--radius", "4px")
    workspace({ type: "theme", variables: { "--primary": "#112233", "--accent": "oklch(0.7 0.1 200)" }, mode: "dark" })
    expect(root.style.getPropertyValue("--primary")).toBe("#112233")
    expect(root.style.getPropertyValue("--accent")).toBe("oklch(0.7 0.1 200)")
    expect(root.style.colorScheme).toBe("dark")
    expect(root.classList.contains("dark")).toBe(true)

    workspace({ type: "theme", variables: { "--primary": "#445566" }, mode: "light" })
    expect(root.style.getPropertyValue("--primary")).toBe("#445566")
    expect(root.style.getPropertyValue("--accent")).toBe("")
    expect(root.style.colorScheme).toBe("light")
    expect(root.classList.contains("dark")).toBe(false)

    workspace({ type: "theme", variables: null, mode: null })
    expect(root.style.getPropertyValue("--primary")).toBe("")
    expect(root.style.getPropertyValue("--radius")).toBe("4px")
    expect(root.style.colorScheme).toBe("")
    expect(root.classList.contains("dark")).toBe(false)
  })

  it("puts back the site's own dark mode", () => {
    const root = document.documentElement
    root.classList.add("dark")
    workspace({ type: "theme", variables: null, mode: "light" })
    expect(root.classList.contains("dark")).toBe(false)
    workspace({ type: "theme", variables: null, mode: null })
    expect(root.classList.contains("dark")).toBe(true)
    root.classList.remove("dark")
  })

  it("refuses a theme value that isn't a colour", () => {
    workspace({ type: "theme", variables: { "--primary": "url(https://evil.example/x)" }, mode: null })
    expect(document.documentElement.style.getPropertyValue("--primary")).toBe("")
  })

  it("reports where the page went, on back and forward and on router transitions", () => {
    history.pushState(null, "", "/about")
    window.dispatchEvent(new PopStateEvent("popstate"))
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "location", path: "/about" }])
    reportLocation("/contact?x=1#form")
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "location", path: "/contact?x=1" }])
    reportLocation(`${location.origin}/team`)
    expect(posted()).toEqual([{ channel: "appx-inspector", type: "location", path: "/team" }])
    reportLocation("https://elsewhere.example/x")
    expect(posted()).toEqual([])
  })
})
