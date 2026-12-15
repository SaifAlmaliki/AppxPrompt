import { describe, expect, it } from "vitest"

import { describeThrown } from "@/lib/server-routes/activity-protocol"
import ar from "@/messages/ar.json"
import en from "@/messages/en.json"

type Detail = Record<string, string>

/** Fills `{name}` values into a preview.activity.detail message, enough for these plain strings. */
function render(messages: { preview: { activity: { detail: Detail } } }, thrown: { name: string; message: string }) {
  const { key, values } = describeThrown(thrown)
  const text = messages.preview.activity.detail[key]
  return text.replace(/\{(\w+)\}/g, (_match, name: string) => String((values as Record<string, unknown>)[name]))
}

describe("what a call threw, in the Activity tab", () => {
  it("names only the error when no message was kept, as on a live call", () => {
    expect(describeThrown({ name: "TypeError", message: "" })).toEqual({ key: "thrownName", values: { name: "TypeError" } })
    expect(describeThrown({ name: "TypeError", message: "  " }).key).toBe("thrownName")
    for (const messages of [en, ar]) {
      const text = render(messages, { name: "TypeError", message: "" })
      expect(text).toContain("TypeError")
      expect(text.trimEnd()).not.toMatch(/:$/)
    }
    expect(render(en, { name: "TypeError", message: "" })).toBe("The function threw TypeError")
  })

  it("keeps the same words for a call with a message, as every app's call has", () => {
    expect(describeThrown({ name: "Error", message: "upstream said 503" })).toEqual({ key: "thrown", values: { name: "Error", message: "upstream said 503" } })
    expect(render(en, { name: "Error", message: "upstream said 503" })).toBe("The function threw Error: upstream said 503")
    expect(render(ar, { name: "Error", message: "upstream said 503" })).toBe("أطلقت الدالة الخطأ Error: upstream said 503")
  })

  it("has the name-only words in both languages, without a message placeholder", () => {
    for (const messages of [en, ar]) {
      const text = messages.preview.activity.detail.thrownName
      expect(text).toContain("{name}")
      expect(text).not.toContain("{message}")
      expect(text).not.toContain("#")
    }
  })
})
