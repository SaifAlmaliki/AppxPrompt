// useAdminCollection, server-rendered and then hydrated for real in happy-dom.
import { Window } from "happy-dom"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { SITE_BACKEND_COPY } from "@/lib/generated-site/generate/backend"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { SitePlan } from "@/lib/site-protocol"

import { loadSiteModule } from "./load"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let jsxRuntime: unknown
let renderToString: typeof import("react-dom/server").renderToString
let createRoot: typeof import("react-dom/client").createRoot
let hydrateRoot: typeof import("react-dom/client").hydrateRoot
let win: Window

beforeAll(async () => {
  // React DOM reads the DOM globals when it loads, so they're set before it's imported below.
  win = new Window({ url: "http://localhost/admin" })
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
  jsxRuntime = await import("react/jsx-runtime")
  renderToString = (await import("react-dom/server")).renderToString
  const client = await import("react-dom/client")
  createRoot = client.createRoot
  hydrateRoot = client.hydrateRoot
})

afterAll(async () => {
  await win.happyDOM.close()
})

const COPY = SITE_BACKEND_COPY.en
const SEED = "First assessment,Follow-up treatment"
const CLOUDHIKE = {
  ...SITE_PLAN_FIXTURE,
  backend: { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [] },
} as SitePlan

const PAGE = `"use client";
import { useAdminCollection } from "@/lib/backend/admin";
import { getBackend } from "@/lib/backend";
export { getBackend };
export const renders: string[] = [];
export const hook: { current: ReturnType<typeof useAdminCollection> | null } = { current: null };
export default function Page() {
  const admin = useAdminCollection<{ id: string; name?: string }>("services");
  hook.current = admin;
  const { items, loading, error, empty } = admin;
  const text = [items.map((item) => item.name).join(","), String(loading), error ? error.message : "-", String(empty)].join("|");
  renders.push(text);
  return <p>{text}</p>;
}
`

function load(site: SitePlan, globals: Record<string, unknown> = {}) {
  const files = [...generatedSiteFiles(site), { path: "app/(admin)/admin/page.tsx", content: PAGE }]
  return loadSiteModule(
    files,
    "app/(admin)/admin/page.tsx",
    { react: React, "react/jsx-runtime": jsxRuntime },
    { window: win, localStorage: win.localStorage, process: { env: { NODE_ENV: "development" } }, ...globals },
  )
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)))

function container(html = "") {
  const element = win.document.createElement("div")
  element.innerHTML = html
  win.document.body.appendChild(element)
  return element as unknown as HTMLElement
}

async function hydrate(page: Record<string, any>) {
  const server = renderToString(React.createElement(page.default))
  page.renders.length = 0
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const onRecoverableError = vi.fn()
  const element = container(server)
  await act(async () => {
    hydrateRoot(element, React.createElement(page.default), { onRecoverableError })
  })
  await settle()
  expect(onRecoverableError).not.toHaveBeenCalled()
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
  return { server, element }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

describe("useAdminCollection on CloudHike", () => {
  it("draws nothing on the server, then the owner's records from the admin route", async () => {
    win.localStorage.clear()
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json({ items: [{ id: "s1", name: "Real treatment" }] }))
    const page = load(CLOUDHIKE, { fetch, AbortSignal })
    const { server, element } = await hydrate(page)
    expect(server).toBe("<p>|true|-|false</p>")
    expect(server).not.toContain("First assessment")
    expect(page.renders[0]).toBe("|true|-|false")
    expect(page.renders.some((text: string) => text.includes("First assessment"))).toBe(false)
    expect(element.textContent).toBe("Real treatment|false|-|false")

    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe("/api/appx/admin/services")
    expect(init?.credentials).toBe("same-origin")
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(init?.method).toBe("GET")
  })

  it("sets error to the owner-required copy on a 401 owner_required", async () => {
    win.localStorage.clear()
    const fetch = vi.fn(async () => json({ error: { code: "owner_required", message: "something else" } }, 401))
    const page = load(CLOUDHIKE, { fetch, AbortSignal })
    const { element } = await hydrate(page)
    expect(element.textContent).toBe(`|false|${COPY.ownerRequired}|false`)
    expect(page.hook.current.error.status).toBe(401)
    expect(page.hook.current.error.code).toBe("owner_required")
  })

  it("carries the route's own message, and says the backend is unreachable when it can't be reached", async () => {
    win.localStorage.clear()
    let answer: () => Promise<Response> = async () => json({ error: { code: "not_connected", message: COPY.needsBackend } }, 503)
    const fetch = vi.fn(async () => answer())
    const page = load(CLOUDHIKE, { fetch, AbortSignal })
    const { element } = await hydrate(page)
    expect(element.textContent).toBe(`|false|${COPY.needsBackend}|false`)

    answer = async () => {
      throw new TypeError("Failed to fetch")
    }
    await act(async () => {
      await page.hook.current.reload()
    })
    expect(element.textContent).toBe(`|false|${COPY.unreachable}|false`)
  })

  it("adds, changes and removes records through the admin routes", async () => {
    win.localStorage.clear()
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json({ id: "s2", ...JSON.parse(String(init.body)) }, 201)
      if (init?.method === "PATCH") return url.endsWith("/gone") ? json({ error: { code: "not_found", message: "x" } }, 404) : json({ id: "s1", name: "Renamed" })
      if (init?.method === "DELETE") return json({ ok: true })
      return json({ items: [{ id: "s1", name: "Real treatment" }] })
    })
    const page = load(CLOUDHIKE, { fetch, AbortSignal })
    const { element } = await hydrate(page)

    await act(async () => {
      await page.hook.current.add({ name: "New" })
    })
    expect(element.textContent).toBe("New,Real treatment|false|-|false")
    const post = fetch.mock.calls.find(([, init]) => init?.method === "POST")!
    expect(post[0]).toBe("/api/appx/admin/services")
    expect(JSON.parse(String(post[1]?.body))).toEqual({ name: "New" })
    expect(post[1]?.credentials).toBe("same-origin")
    expect(new Headers(post[1]?.headers).get("content-type")).toBe("application/json")

    await act(async () => {
      expect(await page.hook.current.update("s1", { name: "Renamed" })).toEqual({ id: "s1", name: "Renamed" })
    })
    expect(element.textContent).toBe("New,Renamed|false|-|false")
    await act(async () => {
      expect(await page.hook.current.update("gone", { name: "x" })).toBeNull()
    })

    await act(async () => {
      await page.hook.current.remove("s1")
    })
    expect(element.textContent).toBe("New|false|-|false")
    const removal = fetch.mock.calls.find(([, init]) => init?.method === "DELETE")!
    expect(removal[0]).toBe("/api/appx/admin/services/s1")
    expect(removal[1]?.credentials).toBe("same-origin")
  })

  it("encodes ids, and never sends one no record can have", async () => {
    win.localStorage.clear()
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => (init?.method ? json({ ok: true }) : json({ items: [] })))
    const page = load(CLOUDHIKE, { fetch, AbortSignal })
    await hydrate(page)
    await act(async () => {
      await page.hook.current.remove("a/b?c")
    })
    expect(fetch.mock.calls.at(-1)?.[0]).toBe("/api/appx/admin/services/a%2Fb%3Fc")
    const before = fetch.mock.calls.length
    for (const id of ["", ".", ".."]) {
      await act(async () => {
        expect(await page.hook.current.update(id, { name: "x" })).toBeNull()
        await page.hook.current.remove(id)
      })
    }
    expect(fetch.mock.calls.length).toBe(before)
  })
})

describe("useAdminCollection while AppxPrompt's preview syncs", () => {
  const APP = "https://appx.test"

  /** The site inside AppxPrompt's frame, in development, with the sync timer in the test's hands. */
  function framedGlobals() {
    const parent = { postMessage: vi.fn() }
    type Listener = (event: { source: unknown; origin: string; data: unknown }) => void
    const listeners: Listener[] = []
    const frameWindow = {
      parent,
      addEventListener: (type: string, listener: Listener) => {
        if (type === "message") listeners.push(listener)
      },
    }
    const timers = new Map<number, () => void>()
    let next = 1
    const globals = {
      window: frameWindow,
      setInterval: (run: () => void) => {
        timers.set(next, run)
        return next++
      },
      clearInterval: (id: number) => timers.delete(id),
    }
    const sync = (syncing: boolean) => {
      for (const listener of listeners) listener({ source: parent, origin: APP, data: { type: "appx:syncing", syncing } })
    }
    const tick = () => act(async () => {
      for (const run of timers.values()) run()
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    })
    return { parent, globals, sync, tick }
  }

  it("loads the admin's lists on screen again on each sync, on CloudHike", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", `${APP}/`)
    try {
      win.localStorage.clear()
      let items = [{ id: "s1", name: "Real treatment" }]
      const fetch = vi.fn(async (_url: string, _init?: RequestInit) => json({ items }))
      const frame = framedGlobals()
      const page = load(CLOUDHIKE, { fetch, AbortSignal, ...frame.globals })
      const root = createRoot(container())
      await act(async () => root.render(React.createElement(page.default)))
      await settle()
      expect(frame.parent.postMessage).toHaveBeenCalledWith({ type: "appx:backend-ready" }, APP)
      expect(fetch).toHaveBeenCalledTimes(1)

      frame.sync(true)
      items = [{ id: "s2", name: "Added elsewhere" }, ...items]
      await frame.tick()
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(fetch.mock.calls[1][0]).toBe("/api/appx/admin/services")
      expect(page.renders.at(-1)).toBe("Added elsewhere,Real treatment|false|-|false")

      frame.sync(false)
      await frame.tick()
      expect(fetch).toHaveBeenCalledTimes(2)

      // Off the page, a list isn't loaded again.
      frame.sync(true)
      await act(async () => root.unmount())
      await frame.tick()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("never syncs in production", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", `${APP}/`)
    try {
      win.localStorage.clear()
      const fetch = vi.fn(async () => json({ items: [] }))
      const frame = framedGlobals()
      const page = load(CLOUDHIKE, { fetch, AbortSignal, ...frame.globals, process: { env: { NODE_ENV: "production" } } })
      await act(async () => createRoot(container()).render(React.createElement(page.default)))
      await settle()
      frame.sync(true)
      await frame.tick()
      expect(frame.parent.postMessage).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe("useAdminCollection on the local backend", () => {
  it("reads all of this browser's data, but never draws it on the server", async () => {
    win.localStorage.clear()
    const fetch = vi.fn()
    const page = load(SITE_PLAN_FIXTURE, { fetch })
    await page.getBackend().collection("services").insert({ name: "Stored", minutes: 30 })
    const { server, element } = await hydrate(page)
    expect(server).toBe("<p>|true|-|false</p>")
    expect(page.renders[0]).toBe("|true|-|false")
    expect(element.textContent).toBe(`Stored,${SEED}|false|-|false`)
    expect(fetch).not.toHaveBeenCalled()

    await act(async () => {
      await page.hook.current.add({ name: "Added" })
    })
    expect(element.textContent).toBe(`Added,Stored,${SEED}|false|-|false`)
  })

  it("shows what's known straight away on a later navigation", async () => {
    win.localStorage.clear()
    const page = load(SITE_PLAN_FIXTURE)
    const first = createRoot(container())
    await act(async () => first.render(React.createElement(page.default)))
    await settle()
    page.renders.length = 0
    await act(async () => createRoot(container()).render(React.createElement(page.default)))
    expect(page.renders[0]).toBe(`${SEED}|false|-|false`)
  })
})
