// "Try again" on a website whose build failed: the planner confirms, the build charges only what's unbuilt, starts with
// fresh gate state, and carries on from where the last one left off.

import { beforeEach, describe, expect, it, vi } from "vitest"

const s = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>[]>,
  insertReturning: {} as Record<string, unknown[]>,
  updateReturning: {} as Record<string, unknown[]>,
  inserted: [] as { table: string; values: unknown }[],
}))

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { getTableName } = await import("drizzle-orm")
  type Table = Parameters<typeof getTableName>[0]

  function query(kind: "select" | "insert" | "update" | "delete", table?: Table) {
    let name = table ? getTableName(table) : ""
    let set: Record<string, unknown> | null = null
    const link: Record<string, unknown> = {}
    for (const method of ["where", "orderBy", "limit", "innerJoin", "for", "onConflictDoNothing", "onConflictDoUpdate", "returning"]) {
      link[method] = () => link
    }
    link.from = (from: Table) => {
      name = getTableName(from)
      return link
    }
    link.set = (changes: Record<string, unknown>) => {
      set = changes
      return link
    }
    link.values = (values: unknown) => {
      s.inserted.push({ table: name, values })
      return link
    }
    link.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => {
      // prepareSitePages resets every page that isn't done.
      if (kind === "update" && name === "site_pages" && set) {
        s.rows.site_pages = (s.rows.site_pages ?? []).map((row) => (row.status === "done" ? row : { ...row, ...set }))
      }
      const rows = kind === "select" ? s.rows[name] : kind === "insert" ? s.insertReturning[name] : kind === "update" ? s.updateReturning[name] : []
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

vi.mock("@openai/agents", () => ({
  Agent: class {},
  assistant: (content: string) => ({ role: "assistant", content }),
  user: (content: string) => ({ role: "user", content }),
  tool: (config: object) => config,
  run: vi.fn(),
}))
vi.mock("@/lib/agent/config", () => ({ configureAgents: vi.fn(), BUILDER_MODEL: "builder", PLANNER_MODEL: "planner" }))
vi.mock("@/lib/jobs", () => ({ getJobRun: vi.fn(), startJobRun: vi.fn(async () => "job2"), jobTimeoutSeconds: () => 300 }))
vi.mock("@/lib/server-routes/gate", () => ({ ifIntegrations: async () => [] }))

import type { Project } from "@/db"
import { startBuild } from "@/lib/agent/builds"
import { nextSiteStep } from "@/lib/agent/web/build-step"
import type { SitePageRow } from "@/lib/agent/web/pages-store"
import { webPlannerTools, type WebPlannerContext } from "@/lib/agent/web/planner"
import { chargeForBuild } from "@/lib/billing/credits"
import { translatorFor } from "@/lib/i18n/server"
import { pageFilePath, type SitePlan } from "@/lib/site-protocol"

import { rowsFrom, sitePlanFixture } from "./fixtures"

const PROJECT_ID = "33333333-3333-4333-8333-333333333333"
const BUILD = { id: "b2", projectId: PROJECT_ID, status: "active", lastSeq: 0, jobId: null, creditsCharged: 10 }

const plan: SitePlan = { ...sitePlanFixture(), buildSteps: { foundation: true, shell: true } }
const project = { id: PROJECT_ID, userId: 7, platform: "web", status: "failed", chatLanguage: "en", plan } as unknown as Project

type TestTool = { name: string; execute: (input: unknown, runContext: unknown) => Promise<string> }

function confirm(pageRows: { slug: string; code: string | null }[]) {
  const ctx = {
    project,
    projectId: PROJECT_ID,
    run: { emit: vi.fn() },
    pageRows,
    status: "failed",
    plan,
    builtPages: pageRows.filter((row) => row.code).length,
    assetNames: [],
    account: { plan: "free", credits: 100 },
    locale: "en",
    proposedPlan: null,
    confirmed: false,
    changes: null,
    priorAssistantReplies: 4,
    latestUserMessage: "try again",
    interviewBlocked: false,
    turnStartedAt: Date.now(),
  } as unknown as WebPlannerContext
  const tool = (webPlannerTools() as unknown as TestTool[]).find((candidate) => candidate.name === "confirm_plan")!
  return { ctx, answer: tool.execute({}, { context: ctx }) }
}

const fileOf = (pageId: string) => ({ path: pageFilePath(plan.pages.find((page) => page.id === pageId)!), content: `// ${pageId}` })

/** A fresh site_builds row: only its build id is set, so every gate field has its default. */
const freshBuild = { gateRounds: 0, gatePassed: false, gateStep: null, gateFailure: null, vmUnavailable: false }

beforeEach(() => {
  s.rows = {}
  s.insertReturning = { builds: [BUILD] }
  s.updateReturning = { builds: [BUILD], users: [{ credits: 90, monthlyCredits: 0 }] }
  s.inserted = []
})

describe("trying a failed website build again", () => {
  it("confirms, charges only the unbuilt page, resets it and writes it next", async () => {
    const [home, services, admin] = rowsFrom(plan, PROJECT_ID)
    s.rows.site_pages = [
      { ...home, status: "done", stage: "done" },
      { ...services, status: "failed", stage: "check", fixRounds: 2 },
      { ...admin, status: "done", stage: "done" },
    ]
    s.rows.site_files = [fileOf("home"), fileOf("admin")]

    const { ctx, answer } = confirm([
      { slug: "home", code: "// home" },
      { slug: "services", code: null },
      { slug: "admin", code: "// admin" },
    ])
    expect(await answer).toMatch(/^Confirmed\./)
    expect(ctx.confirmed).toBe(true)

    const charge = await chargeForBuild(project, plan, "free", translatorFor("en", "errors"))
    expect(charge.credits).toBe(10)
    const spent = s.inserted.find((row) => row.table === "credit_transactions")?.values as { amount: number }[]
    expect(spent.map((row) => row.amount)).toEqual([-10])

    await startBuild(project, plan, [], charge)
    expect(s.inserted.find((row) => row.table === "site_builds")?.values).toEqual({ buildId: "b2" })
    const pages = s.rows.site_pages as unknown as SitePageRow[]
    expect(pages.map((row) => [row.pageId, row.status, row.stage, row.fixRounds])).toEqual([
      ["home", "done", "done", 0],
      ["services", "pending", "write", 0],
      ["admin", "done", "done", 0],
    ])

    const filePaths = new Set((s.rows.site_files as { path: string }[]).map((file) => file.path))
    expect(nextSiteStep({ plan, pages, filePaths, serverRows: [], build: freshBuild })).toEqual({ kind: "page", pageId: "services", stage: "write" })
  })

  it("runs the gate again, for nothing, when every page is built and only the gate failed", async () => {
    s.rows.site_pages = rowsFrom(plan, PROJECT_ID).map((row) => ({ ...row, status: "done", stage: "done" }))
    s.rows.site_files = plan.pages.map((page) => fileOf(page.id))

    const { answer } = confirm(plan.pages.map((page) => ({ slug: page.id, code: `// ${page.id}` })))
    expect(await answer).toMatch(/^Confirmed\./)

    const charge = await chargeForBuild(project, plan, "free", translatorFor("en", "errors"))
    expect(charge.credits).toBe(0)
    expect(s.inserted.some((row) => row.table === "credit_transactions")).toBe(false)

    await startBuild(project, plan, [], charge)
    const pages = s.rows.site_pages as unknown as SitePageRow[]
    const filePaths = new Set(plan.pages.map((page) => pageFilePath(page)))
    expect(nextSiteStep({ plan, pages, filePaths, serverRows: [], build: freshBuild })).toEqual({ kind: "gate" })
  })
})
