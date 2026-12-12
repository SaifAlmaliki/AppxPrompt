// The generated hooks and SignedInOnly, server-rendered and then hydrated for real in happy-dom.
import { Window } from "happy-dom"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { SITE_BACKEND_COPY, siteBackendFiles } from "@/lib/generated-site/generate/backend"
import { siteSchemaFiles, siteTypesFile } from "@/lib/generated-site/generate/data"
import type { SiteFile } from "@/lib/generated-site/files"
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
  win = new Window({ url: "http://localhost/account/bookings" })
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

const plan = SITE_PLAN_FIXTURE
const SEED = "First assessment,Follow-up treatment"

const PAGE = `"use client";
import { getBackend, useAuth, useCollection } from "@/lib/backend";
export { getBackend };
export const renders: string[] = [];
export default function Page() {
  const { items, loading } = useCollection("services");
  const { user, loading: reading } = useAuth();
  const text = [items.map((item) => item.name).join(","), String(loading), user ? user.email : "nobody", String(reading)].join("|");
  renders.push(text);
  return <p>{text}</p>;
}
`

const GUARDED = `"use client";
import { SignedInOnly } from "@/components/appx/signed-in-only";
import { getBackend } from "@/lib/backend";
export { getBackend };
export default function Guarded() {
  return <SignedInOnly><p>Your bookings</p></SignedInOnly>;
}
`

function load(path: string, content: string, site: SitePlan = plan, globals: Record<string, unknown> = {}) {
  const files: SiteFile[] = [
    ...siteBackendFiles(site),
    ...siteSchemaFiles(plan.collections),
    { path: "lib/types.ts", content: siteTypesFile(plan.collections) },
    { path: "components/ui/skeleton.tsx", content: `export function Skeleton(props: { className?: string }) { return <div data-skeleton="" className={props.className} />; }` },
    { path: "components/ui/button.tsx", content: `export const buttonVariants = () => "button";` },
    { path, content },
  ]
  const Link = ({ href, children, ...props }: { href: string; children: unknown }) => React.createElement("a", { href, ...props }, children as never)
  return loadSiteModule(
    files,
    path,
    {
      react: React,
      "react/jsx-runtime": jsxRuntime,
      "next/link": { default: Link, __esModule: true },
      "next/navigation": { usePathname: () => "/account/bookings" },
    },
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

describe("the generated hooks", () => {
  it("hydrates with the seed and no user even when the browser already has data", async () => {
    win.localStorage.clear()
    const page = load("app/page.tsx", PAGE)
    await page.getBackend().collection("services").insert({ name: "Stored", minutes: 30 })
    await page.getBackend().auth.signIn("a@b.c", "pw")
    const Page = page.default
    const stored = `Stored,${SEED}|false|a@b.c|false`

    const server = renderToString(React.createElement(Page))
    expect(server).toBe(`<p>${SEED}|true|nobody|true</p>`)

    // An earlier page already read the data, so the hooks know it before this one hydrates.
    const earlier = container()
    await act(async () => createRoot(earlier).render(React.createElement(Page)))
    await settle()
    expect(earlier.textContent).toBe(stored)

    page.renders.length = 0
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const onRecoverableError = vi.fn()
    const hydrated = container(server)
    await act(async () => {
      hydrateRoot(hydrated, React.createElement(Page), { onRecoverableError })
    })
    await settle()
    expect(onRecoverableError).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
    expect(page.renders[0]).toBe(`${SEED}|true|nobody|true`)
    expect(hydrated.textContent).toBe(stored)

    // A client navigation shows what's known straight away.
    page.renders.length = 0
    await act(async () => createRoot(container()).render(React.createElement(Page)))
    expect(page.renders[0]).toBe(stored)
  })
})

describe("the generated hooks on CloudHike", () => {
  it("never draws the plan's sample records, on the server or while hydrating", async () => {
    win.localStorage.clear()
    win.localStorage.setItem("site:backend:device", "dev1")
    const fetch = vi.fn(async () => new Response(JSON.stringify({ items: [{ id: "real", name: "Real treatment" }] }), { status: 200 }))
    const site = { ...plan, backend: { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [] } } as SitePlan
    const page = load("app/page.tsx", PAGE, site, { fetch, AbortSignal })
    const server = renderToString(React.createElement(page.default))
    expect(server).toBe("<p>|true|nobody|true</p>")
    expect(server).not.toContain("First assessment")

    page.renders.length = 0
    const onRecoverableError = vi.fn()
    const hydrated = container(server)
    await act(async () => {
      hydrateRoot(hydrated, React.createElement(page.default), { onRecoverableError })
    })
    await settle()
    expect(onRecoverableError).not.toHaveBeenCalled()
    expect(page.renders.some((text: string) => text.includes("First assessment"))).toBe(false)
    expect(hydrated.textContent).toBe("Real treatment|false|nobody|false")
  })
})

describe("a session change on CloudHike", () => {
  it("shows a list emptied by the change as loading, never as empty, when it's next drawn", async () => {
    win.localStorage.clear()
    win.localStorage.setItem("site:backend:device", "dev1")
    win.localStorage.setItem("site:auth:token", "tok")
    win.localStorage.setItem("site:auth:user", JSON.stringify({ id: "u1", email: "a@b.c", name: "a" }))
    const fetch = vi.fn(async (url: string) =>
      url.includes("/collections/")
        ? new Response(JSON.stringify({ items: [{ id: "mine", name: "Mine" }] }), { status: 200 })
        : new Response("{}", { status: 404 }),
    )
    const site = { ...plan, backend: { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [] } } as SitePlan
    const page = load("app/page.tsx", PAGE, site, { fetch, AbortSignal })
    const first = createRoot(container())
    await act(async () => first.render(React.createElement(page.default)))
    await settle()
    expect(page.renders.at(-1)).toBe("Mine|false|a@b.c|false")
    await act(async () => first.unmount())

    await act(async () => {
      await page.getBackend().auth.signOut()
    })
    page.renders.length = 0
    await act(async () => createRoot(container()).render(React.createElement(page.default)))
    expect(page.renders[0]).toBe("|true|nobody|false")
    await settle()
    expect(page.renders.at(-1)).toBe("Mine|false|nobody|false")
  })
})

describe("SignedInOnly", () => {
  it("waits on the server, then links a signed-out visitor to sign in and back", async () => {
    win.localStorage.clear()
    const guarded = load("app/(app)/account/bookings/page.tsx", GUARDED)
    const server = renderToString(React.createElement(guarded.default))
    expect(server).toContain('content="noindex, nofollow"')
    expect(server).toContain("data-skeleton")
    expect(server).not.toContain("Your bookings")

    const signedOut = container()
    await act(async () => createRoot(signedOut).render(React.createElement(guarded.default)))
    await settle()
    expect(signedOut.textContent).toContain(SITE_BACKEND_COPY.en.signInTitle)
    expect(signedOut.querySelector("a")?.getAttribute("href")).toBe("/sign-in?next=%2Faccount%2Fbookings")
    expect(signedOut.textContent).not.toContain("Your bookings")
    expect(win.document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow")

    await act(async () => {
      await guarded.getBackend().auth.signIn("a@b.c", "pw")
    })
    await settle()
    expect(signedOut.textContent).toBe("Your bookings")
  })
})
