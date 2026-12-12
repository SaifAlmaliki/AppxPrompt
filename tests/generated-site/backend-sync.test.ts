import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { siteBackendFiles } from "@/lib/generated-site/generate/backend"
import { siteTypesFile } from "@/lib/generated-site/generate/data"
import type { SiteFile } from "@/lib/generated-site/files"
import { isSiteBackendReady, SITE_BACKEND_READY, SITE_SYNC_INTERVAL_MS, SITE_SYNC_MESSAGE } from "@/lib/site-backend-protocol"

import { loadSiteModule } from "./load"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const APP = "https://appx.test"

let files: SiteFile[]

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", `${APP}/`)
  files = [...siteBackendFiles(SITE_PLAN_FIXTURE), { path: "lib/types.ts", content: siteTypesFile(SITE_PLAN_FIXTURE.collections) }]
})
afterEach(() => vi.unstubAllEnvs())

/** A site inside AppxPrompt's frame: its parent, the message listeners it adds, and a clock it can be moved by. */
function framed(options: { nodeEnv?: string; topLevel?: boolean } = {}) {
  const parent = { postMessage: vi.fn() }
  type Listener = (event: { source: unknown; origin: string; data: unknown }) => void
  const listeners: Listener[] = []
  const window = {
    parent: parent as unknown,
    addEventListener: (type: string, listener: Listener) => {
      if (type === "message") listeners.push(listener)
    },
  }
  if (options.topLevel) window.parent = window
  const timers = new Map<number, () => void>()
  let next = 1
  const setInterval = vi.fn((run: () => void, ms: number) => {
    expect(ms).toBe(SITE_SYNC_INTERVAL_MS)
    timers.set(next, run)
    return next++
  })
  const clearInterval = vi.fn((id: number) => timers.delete(id))
  const module = loadSiteModule(files, "lib/backend/provider.ts", {}, {
    window,
    setInterval,
    clearInterval,
    localStorage: null,
    process: { env: { NODE_ENV: options.nodeEnv ?? "development" } },
  })
  const backend = module.getBackend()
  const refresh = vi.spyOn(backend, "refresh")
  const send = (data: unknown, from: { source?: unknown; origin?: string } = {}) => {
    for (const listener of listeners) listener({ source: from.source ?? parent, origin: from.origin ?? APP, data })
  }
  const tick = () => {
    for (const run of timers.values()) run()
  }
  return { parent, listeners, timers, setInterval, clearInterval, refresh, send, tick }
}

describe("the site's backend in AppxPrompt's preview", () => {
  it("announces itself to AppxPrompt's origin when created in a frame", () => {
    const site = framed()
    expect(site.parent.postMessage).toHaveBeenCalledTimes(1)
    expect(site.parent.postMessage).toHaveBeenCalledWith({ type: SITE_BACKEND_READY }, APP)
    expect(isSiteBackendReady(site.parent.postMessage.mock.calls[0][0])).toBe(true)
    expect(isSiteBackendReady({ type: "other" })).toBe(false)
    expect(isSiteBackendReady(null)).toBe(false)
  })

  it("refreshes every 5 s while syncing and stops when told", () => {
    const site = framed()
    site.send({ type: SITE_SYNC_MESSAGE, syncing: true })
    site.send({ type: SITE_SYNC_MESSAGE, syncing: true })
    expect(site.setInterval).toHaveBeenCalledTimes(1)
    site.tick()
    site.tick()
    expect(site.refresh).toHaveBeenCalledTimes(2)
    site.send({ type: SITE_SYNC_MESSAGE, syncing: false })
    expect(site.clearInterval).toHaveBeenCalledTimes(1)
    expect(site.timers.size).toBe(0)
    site.send({ type: SITE_SYNC_MESSAGE, syncing: true })
    expect(site.setInterval).toHaveBeenCalledTimes(2)
  })

  it("ignores sync messages from another origin or another window", () => {
    const site = framed()
    site.send({ type: SITE_SYNC_MESSAGE, syncing: true }, { origin: "https://evil.test" })
    site.send({ type: SITE_SYNC_MESSAGE, syncing: true }, { source: {} })
    site.send({ type: SITE_SYNC_MESSAGE, syncing: "yes" })
    site.send({ type: "appx:other", syncing: true })
    site.send(null)
    expect(site.setInterval).not.toHaveBeenCalled()
  })

  it("does nothing in production or outside a frame", () => {
    for (const site of [framed({ nodeEnv: "production" }), framed({ topLevel: true })]) {
      expect(site.parent.postMessage).not.toHaveBeenCalled()
      expect(site.listeners).toHaveLength(0)
      site.send({ type: SITE_SYNC_MESSAGE, syncing: true })
      expect(site.setInterval).not.toHaveBeenCalled()
    }
  })

  it("does nothing when AppxPrompt's address isn't known", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "")
    files = siteBackendFiles(SITE_PLAN_FIXTURE)
    const site = framed()
    expect(site.parent.postMessage).not.toHaveBeenCalled()
    expect(site.listeners).toHaveLength(0)
  })
})
