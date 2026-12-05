import { afterEach, describe, expect, it } from "vitest"
import { PENDING_PROMPT_KEY } from "@/lib/social-auth"
import { KEY_REMOVED } from "@/lib/services/key-patterns"
import { parkPendingPrompt, takePendingPrompt } from "@/lib/pending-prompt"

function installStorage(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init))
  const store: Storage = {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key) {
      return data.get(key) ?? null
    },
    key(index) {
      return [...data.keys()][index] ?? null
    },
    removeItem(key) {
      data.delete(key)
    },
    setItem(key, value) {
      data.set(key, String(value))
    },
  }
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get: () => store,
  })
  return data
}

function denyStorage() {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      const error = new Error("sessionStorage is denied for this document")
      error.name = "SecurityError"
      throw error
    },
  })
}

afterEach(() => {
  delete (globalThis as { sessionStorage?: Storage }).sessionStorage
})

describe("pending prompt storage", () => {
  it("round-trips a draft and removes it once read", () => {
    const data = installStorage()
    parkPendingPrompt("a todo app", "ios")
    expect(JSON.parse(data.get(PENDING_PROMPT_KEY) ?? "")).toEqual({
      prompt: "a todo app",
      platform: "ios",
    })
    expect(takePendingPrompt()).toEqual({ prompt: "a todo app", platform: "ios" })
    expect(data.has(PENDING_PROMPT_KEY)).toBe(false)
    expect(takePendingPrompt()).toBeNull()
  })

  it("strips secrets before the draft is stored", () => {
    const data = installStorage()
    const secret = "sk-proj-" + "a".repeat(40)
    parkPendingPrompt(`use ${secret}`, "android")
    expect(data.get(PENDING_PROMPT_KEY)).toContain(KEY_REMOVED)
    expect(data.get(PENDING_PROMPT_KEY)).not.toContain(secret)
  })

  it("does nothing when the document denies sessionStorage", () => {
    denyStorage()
    expect(() => parkPendingPrompt("a todo app", "ios")).not.toThrow()
    expect(takePendingPrompt()).toBeNull()
  })

  it("drops a stored value that is not a draft", () => {
    installStorage({ [PENDING_PROMPT_KEY]: "{" })
    expect(takePendingPrompt()).toBeNull()
    installStorage({ [PENDING_PROMPT_KEY]: JSON.stringify({ prompt: "" }) })
    expect(takePendingPrompt()).toBeNull()
  })
})
