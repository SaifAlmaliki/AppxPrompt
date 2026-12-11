// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest"

const realParent = Object.getOwnPropertyDescriptor(window, "parent")
const parent = { postMessage: vi.fn() }

function editMode() {
  window.dispatchEvent(
    Object.assign(new Event("message"), {
      data: { channel: "appx-inspector", type: "edit-mode", enabled: true },
      origin: "http://localhost:4000",
      source: window.parent,
    }),
  )
}

afterEach(() => {
  if (realParent) Object.defineProperty(window, "parent", realParent)
  vi.doUnmock("../../lib/site-hosts.json")
  vi.resetModules()
  parent.postMessage.mockClear()
  document.documentElement.style.cursor = ""
})

describe("the inspector stays inert", () => {
  it("with the template's own lib/site-hosts.json, which names no parent", async () => {
    Object.defineProperty(window, "parent", { configurable: true, value: parent })
    const { startInspector, reportLocation } = await import("../inspector")
    startInspector()
    editMode()
    reportLocation("/about")
    expect(parent.postMessage).not.toHaveBeenCalled()
    expect(document.documentElement.style.cursor).toBe("")
  })

  it("when the page isn't framed", async () => {
    vi.doMock("../../lib/site-hosts.json", () => ({
      default: { connect: [], frameAncestors: ["http://localhost:4000"], images: [] },
    }))
    const posted = vi.spyOn(window, "postMessage")
    const { startInspector, reportLocation } = await import("../inspector")
    startInspector()
    editMode()
    reportLocation("/about")
    expect(posted).not.toHaveBeenCalled()
    expect(document.documentElement.style.cursor).toBe("")
    posted.mockRestore()
  })

  it("when the only frame ancestor is a wildcard", async () => {
    vi.doMock("../../lib/site-hosts.json", () => ({
      default: { connect: [], frameAncestors: ["https://*.example.com"], images: [] },
    }))
    Object.defineProperty(window, "parent", { configurable: true, value: parent })
    const { startInspector } = await import("../inspector")
    startInspector()
    editMode()
    expect(parent.postMessage).not.toHaveBeenCalled()
    expect(document.documentElement.style.cursor).toBe("")
  })
})
