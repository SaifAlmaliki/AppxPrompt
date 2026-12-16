// The domain records table, rendered for real in happy-dom, with the domain GET stubbed.
import { Window } from "happy-dom"
import { IntlProvider } from "use-intl"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import type { SiteDomainState } from "@/lib/site-domain-protocol"

vi.mock("next-intl", async () => await import("use-intl"))
vi.mock("@/components/billing/upgrade-dialog", () => ({ useUpgradeDialog: () => vi.fn() }))

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let createRoot: typeof import("react-dom/client").createRoot
let SiteDomainSection: typeof import("@/components/workspace/site/site-domain-section").SiteDomainSection
let messages: Record<string, unknown>
let win: Window

const pending: SiteDomainState = {
  state: "pending",
  domain: "physioclinic.com",
  companion: null,
  url: "https://physioclinic.com",
  records: [
    {
      type: "TXT",
      name: "_appxprompt",
      host: "_appxprompt.physioclinic.com",
      value: "appxprompt-site-verification=a-very-long-token-that-must-wrap",
      purpose: "ownership",
      optional: false,
    },
  ],
  checkedAt: "2026-12-16T10:00:00.000Z",
  removeOnNextPublish: false,
  replaces: null,
}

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
  ;({ SiteDomainSection } = await import("@/components/workspace/site/site-domain-section"))
  messages = (await import("@/messages/en.json")).default as Record<string, unknown>
}, 60_000)

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ""
})

const h = (type: unknown, props: Record<string, unknown> | null = null, ...children: React.ReactNode[]) =>
  React.createElement(type as React.FunctionComponent, props, ...children)

function mount() {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  return {
    render: (node: React.ReactNode) => act(() => root.render(h(IntlProvider, { locale: "en", messages, timeZone: "UTC" }, node))),
  }
}

const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })

describe("domain records table", () => {
  it("wraps the name and value cells inside a fixed table", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, json: async () => pending }))
    )
    await mount().render(h(SiteDomainSection, { projectId: "p1", plan: "pro", published: true, open: true }))
    await flush()

    const table = document.querySelector("table")!
    expect(table.className).toContain("table-fixed")
    const cells = [...table.querySelectorAll("tbody td")]
    const name = cells.find((cell) => cell.textContent === "_appxprompt")!
    const value = cells.find((cell) => cell.textContent?.includes("appxprompt-site-verification"))!
    expect(name.className).toContain("whitespace-normal")
    expect(value.className).toContain("whitespace-normal")
  })
})
