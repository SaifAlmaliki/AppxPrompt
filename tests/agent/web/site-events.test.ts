import { describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ deletes: 0 }))

vi.mock("@/db", () => ({
  siteFiles: { projectId: "projectId", path: "path", content: "content" },
  db: {
    delete: () => {
      state.deletes++
      return { where: async () => {} }
    },
  },
}))

import type { AgentEvent } from "@/lib/agent-protocol"
import { ProjectRun } from "@/lib/agent/runs"
import { deleteSiteFiles } from "@/lib/generated-site/store"

describe("ProjectRun with a website's reply", () => {
  it("ends the streamed text on a site message, so a late subscriber doesn't see it again", () => {
    const run = new ProjectRun()
    run.emit({ type: "reasoning-delta", delta: "Thinking" })
    run.emit({ type: "text-delta", delta: "Here's the plan" })
    run.emit({ type: "site-message", message: { id: "m1", role: "assistant", content: "Here's the plan", plan: null } })
    const seen: AgentEvent[] = []
    run.subscribe((event) => seen.push(event))
    expect(seen).toEqual([])
  })
})

describe("deleteSiteFiles", () => {
  it("does nothing for no paths, and deletes otherwise", async () => {
    await deleteSiteFiles("p1", [])
    expect(state.deletes).toBe(0)
    await deleteSiteFiles("p1", ["app/(marketing)/services/page.tsx"])
    expect(state.deletes).toBe(1)
  })
})
