// A round of changes that stops mid-way: failBuild puts back the last verified code of what it was rebuilding.

import { beforeEach, describe, expect, it, vi } from "vitest"

import type { AgentEvent } from "@/lib/agent-protocol"
import type { SitePlan } from "@/lib/site-protocol"

const s = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  updateReturning: {} as Record<string, unknown[]>,
  updated: [] as { table: string; set: Record<string, unknown> }[],
  events: [] as AgentEvent[],
  put: [] as { path: string; content: string }[],
  synced: [] as { path: string; content: string }[][],
  order: [] as string[],
}))

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { getTableName } = await import("drizzle-orm")
  type Table = Parameters<typeof getTableName>[0]

  function query(kind: "select" | "insert" | "update" | "delete", table?: Table) {
    let name = table ? getTableName(table) : ""
    const link: Record<string, unknown> = {}
    for (const method of ["where", "orderBy", "limit", "innerJoin", "for", "onConflictDoNothing", "returning"]) link[method] = () => link
    link.from = (from: Table) => {
      name = getTableName(from)
      return link
    }
    link.set = (set: Record<string, unknown>) => {
      s.updated.push({ table: name, set })
      if (name === "site_pages" && set.stage === "done") s.order.push("restore")
      return link
    }
    link.values = (values: unknown) => {
      if (name === "build_events") s.events.push(...(values as { event: AgentEvent }[]).map((row) => row.event))
      return link
    }
    link.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => {
      const rows = kind === "select" ? s.rows[name] : kind === "update" ? s.updateReturning[name] : []
      return Promise.resolve(rows ?? []).then(resolve, reject)
    }
    return link
  }
  const db = {
    select: () => query("select"),
    insert: (table: Table) => query("insert", table),
    update: (table: Table) => query("update", table),
    delete: (table: Table) => query("delete", table),
    transaction: async (work: (tx: unknown) => unknown) => work(db),
  }
  return { ...schema, db }
})
vi.mock("@/lib/jobs", () => ({ getJobRun: vi.fn(), startJobRun: vi.fn(async () => "job1") }))
vi.mock("@/lib/agent/builder", () => ({ prepareScreens: vi.fn(async () => []) }))
vi.mock("@/lib/server-routes/gate", () => ({ ifIntegrations: async () => [] }))
vi.mock("@/lib/billing/credits", () => ({
  refundCharge: vi.fn(),
  refundUnfinishedBuild: vi.fn(async () => {
    s.order.push("refund")
    return 5
  }),
}))
vi.mock("@/lib/generated-site/store", () => ({
  listSiteFiles: vi.fn(async () => s.put),
  readSiteFiles: vi.fn(async () => []),
  putSiteFiles: vi.fn(async (_projectId: string, files: { path: string; content: string }[]) => void s.put.push(...files)),
  deleteSiteFiles: vi.fn(async () => {}),
}))
vi.mock("@/lib/site-sandbox/runner", () => ({
  getSiteRunner: () => ({ sync: vi.fn(async (_projectId: string, files: { path: string; content: string }[]) => (s.synced.push(files), true)) }),
}))

import { failBuild } from "@/lib/agent/builds"
import { sitePageCosts, stoppedSiteChanges } from "@/lib/agent/web/pages-store"
import { refundUnfinishedBuild } from "@/lib/billing/credits"

import { rowsFrom, sitePlanFixture } from "./fixtures"

const PROJECT_ID = "22222222-2222-4222-8222-222222222222"
const SERVICES = "app/(marketing)/services/page.tsx"
const CARD = "components/shared/card.tsx"
const servicesOld = "export default function ServicesPage() {\n  return <main>Treatments, as the owner wrote them</main>\n}\n"

const card = { name: "Card", feature: "shared", purpose: "A card" }
function planWith(pending: Partial<NonNullable<SitePlan["pendingChanges"]>> = {}): SitePlan {
  return {
    ...sitePlanFixture(),
    components: [card],
    buildSteps: { foundation: true, shell: true },
    pendingChanges: { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [], ...pending },
  }
}

function rows() {
  const [home, services, admin] = rowsFrom(sitePlanFixture(), PROJECT_ID)
  return [
    { ...home, status: "done" as const, stage: "done" as const },
    { ...services, status: "generating" as const, stage: "check" as const, previousCode: servicesOld },
    { ...admin, status: "done" as const, stage: "done" as const },
  ]
}

beforeEach(() => {
  s.rows = {}
  s.updateReturning = { builds: [{ id: "b1", projectId: PROJECT_ID, status: "active", lastSeq: 0, jobId: "job1" }] }
  s.updated = []
  s.events = []
  s.put = []
  s.synced = []
  s.order = []
  vi.clearAllMocks()
})

describe("a stopped round of changes", () => {
  it("puts an edited page's old code back, in the store and the VM, marks it done and keeps its edit, before the refund", async () => {
    const plan = planWith()
    s.rows.projects = [{ chatLanguage: "en", platform: "web", plan }]
    s.rows.site_pages = rows()

    await failBuild("b1")

    expect(s.put).toEqual([{ path: SERVICES, content: servicesOld }])
    expect(s.synced).toEqual([[{ path: SERVICES, content: servicesOld }]])
    expect(s.updated).toContainEqual({ table: "site_pages", set: expect.objectContaining({ status: "done", stage: "done" }) })
    // The plan's round of changes isn't touched: the edit stays queued for a retry.
    expect(s.updated.some((row) => row.table === "projects" && "plan" in row.set)).toBe(false)
    expect(s.events).toContainEqual({ type: "site-files", put: [{ path: SERVICES, content: servicesOld }], removed: [] })
    const page = s.events.find((event) => event.type === "page") as Extract<AgentEvent, { type: "page" }>
    expect(page.page).toMatchObject({ id: "services", status: "done", code: servicesOld })
    expect(s.order).toEqual(["restore", "refund"])
    expect(refundUnfinishedBuild).toHaveBeenCalledWith("b1")
  })

  it("puts a component's old file back when it stops mid-check, and marks it failed with its change kept", async () => {
    const plan = planWith({
      edits: {},
      updated: ["Card"],
      components: { Card: { purpose: "A card", request: "Round it", rewrite: { previousCode: "export function Card() { return 1 }\n", checked: ["home"], fixRounds: 1 } } },
    })
    s.rows.projects = [{ chatLanguage: "en", platform: "web", plan }]
    s.rows.site_pages = rows().map((row) => ({ ...row, status: "done" as const, stage: "done" as const, previousCode: null }))

    await failBuild("b1")

    expect(s.put).toEqual([{ path: CARD, content: "export function Card() { return 1 }\n" }])
    expect(s.events).toContainEqual({ type: "site-files", put: [{ path: CARD, content: "export function Card() { return 1 }\n" }], removed: [] })
    const saved = s.updated.find((row) => row.table === "projects" && "plan" in row.set)?.set.plan as SitePlan
    expect(saved.pendingChanges?.components).toEqual({ Card: { purpose: "A card", request: "Round it", failedBuild: "b1" } })
    expect(saved.pendingChanges?.failed).toEqual(["Card"])
  })

  it("refunds the same as before: a page put back counts as built, so only the edit comes back", () => {
    const plan = planWith()
    const stopped = stoppedSiteChanges(rows(), plan, "b1")
    expect(stopped.files).toEqual([{ path: SERVICES, content: servicesOld }])
    expect(stopped.pages.map((row) => [row.pageId, row.status])).toEqual([["services", "done"]])

    // Before: failWaiting would have failed it, still keeping previousCode. After: it's done with that code stored.
    const failedBefore = rows().map((row) => (row.pageId === "services" ? { ...row, status: "failed" as const } : row))
    const files = new Map([
      ["app/(marketing)/page.tsx", "home"],
      ["app/(admin)/admin/page.tsx", "admin"],
    ])
    const after = rows().map((row) => stopped.pages.find((other) => other.pageId === row.pageId) ?? row)
    expect(sitePageCosts(after, new Map([...files, [SERVICES, servicesOld]]))).toEqual(sitePageCosts(failedBefore, files))
  })

  it("leaves a first build alone", () => {
    const plan = { ...sitePlanFixture(), buildSteps: { foundation: true, shell: true } }
    const pending = rowsFrom(plan, PROJECT_ID)
    expect(stoppedSiteChanges(pending, plan, "b1")).toEqual({ pages: [], files: [], pending: undefined })
  })
})
