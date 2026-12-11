import { beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePageRow } from "@/lib/agent/web/pages-store"

const state = vi.hoisted(() => ({ rows: [] as SitePageRow[], files: new Map<string, string>(), reads: [] as unknown[] }))

/** Just enough of a transaction for prepareSitePages: the rows of one project. */
vi.mock("@/db", async () => {
  const schema = await vi.importActual<object>("@/db/schema")
  const rows = () => [...state.rows].sort((a, b) => a.position - b.position)
  const select = () => {
    const query = { from: () => query, where: () => query, orderBy: async () => rows() }
    return query
  }
  const tx = {
    select,
    delete: () => ({
      where: async () => {
        state.rows = []
      },
    }),
    insert: () => ({
      values: async (values: Partial<SitePageRow>[]) => {
        state.rows = values.map((value) => ({ reviewNotes: null, previousCode: null, updatedAt: new Date(0), ...value }) as SitePageRow)
      },
    }),
    // Only prepareSitePages' own update: the pages that aren't done start again.
    update: () => ({
      set: (changes: Partial<SitePageRow>) => ({
        where: async () => {
          state.rows = state.rows.map((row) => (row.status === "done" ? row : { ...row, ...changes }))
        },
      }),
    }),
  }
  return { ...schema, db: { transaction: async (run: (t: typeof tx) => Promise<unknown>) => run(tx) } }
})
vi.mock("@/lib/generated-site/store", () => ({
  readSiteFiles: async (_projectId: string, paths: string[], tx?: unknown) => {
    state.reads.push(tx)
    return paths.filter((path) => state.files.has(path)).map((path) => ({ path, content: state.files.get(path)! }))
  },
  putSiteFiles: vi.fn(),
  deleteSiteFiles: vi.fn(),
}))

import { prepareSitePages } from "@/lib/agent/web/pages-store"
import { rowsFrom, sitePlanFixture } from "./fixtures"

const plan = sitePlanFixture()
const done = (row: SitePageRow): SitePageRow => ({ ...row, status: "done", stage: "done" })

beforeEach(() => {
  state.rows = rowsFrom(plan).map(done)
  state.files = new Map([
    ["app/(marketing)/page.tsx", "home code"],
    ["app/(marketing)/services/page.tsx", "services code"],
    ["app/(admin)/admin/page.tsx", "admin code"],
  ])
  state.reads = []
})

describe("prepareSitePages", () => {
  it("keeps a moved done page done: its file moved with it", async () => {
    state.files.set("app/(marketing)/treatments/page.tsx", state.files.get("app/(marketing)/services/page.tsx")!)
    const moved = { ...plan, pages: plan.pages.map((p) => (p.id === "services" ? { ...p, path: "/treatments" } : p)) }
    const rows = await prepareSitePages("p1", moved)
    expect(rows.map((r) => [r.pageId, r.path, r.status])).toEqual([
      ["home", "/", "done"],
      ["services", "/treatments", "done"],
      ["admin", "/admin", "done"],
    ])
  })

  it("sends an edited done page back to writing with its code kept to restore, in the same transaction", async () => {
    const edited = { ...plan, pendingChanges: { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [] } }
    const rows = await prepareSitePages("p1", edited)
    expect(rows.map((r) => [r.pageId, r.status, r.stage, r.previousCode])).toEqual([
      ["home", "done", "done", null],
      ["services", "pending", "write", "services code"],
      ["admin", "done", "done", null],
    ])
    expect(state.reads.length).toBeGreaterThan(0)
    expect(state.reads.every((tx) => tx !== undefined)).toBe(true)
  })

  it("adds a new page pending and drops the rows of removed pages", async () => {
    const faq = { ...plan.pages[1], id: "faq", name: "FAQ", path: "/faq" }
    const changed = {
      ...plan,
      pages: [plan.pages[0], plan.pages[1], faq],
      pendingChanges: { edits: {}, added: ["FAQ"], updated: [], removed: ["Admin"] },
    }
    const rows = await prepareSitePages("p1", changed)
    expect(rows.map((r) => [r.pageId, r.status])).toEqual([
      ["home", "done"],
      ["services", "done"],
      ["faq", "pending"],
    ])
  })

  it("leaves a page the plan didn't change as it was when only unfinished pages start again", async () => {
    state.rows = state.rows.map((row) => (row.pageId === "admin" ? { ...row, status: "failed", stage: "check", fixRounds: 2 } : row))
    const rows = await prepareSitePages("p1", plan)
    expect(rows.map((r) => [r.pageId, r.status, r.stage])).toEqual([
      ["home", "done", "done"],
      ["services", "done", "done"],
      ["admin", "pending", "write"],
    ])
  })
})
