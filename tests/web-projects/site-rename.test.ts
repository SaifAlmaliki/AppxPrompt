import { describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  project: null as Record<string, unknown> | null,
  sets: [] as { table: string; set: unknown; where: unknown }[],
  run: undefined as object | undefined,
}))

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { getTableName, is, SQL } = await import("drizzle-orm")
  const { PgDialect } = await import("drizzle-orm/pg-core")
  const dialect = new PgDialect()
  const serialize = (value: unknown): unknown => (is(value, SQL) ? dialect.sqlToQuery(value) : value)
  return {
    ...schema,
    db: {
      update: (table: Parameters<typeof getTableName>[0]) => ({
        set: (values: unknown) => ({
          where: async (where: unknown) => {
            mocks.sets.push({ table: getTableName(table), set: values, where: serialize(where) })
            return []
          },
        }),
      }),
    },
  }
})
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => ({ id: 7 }) }))
vi.mock("@/lib/project-access", () => ({ getProjectAccess: async () => ({ role: "owner", project: mocks.project }) }))
vi.mock("@/lib/agent/runs", () => ({ getRun: () => mocks.run }))
vi.mock("@/lib/agent/builds", () => ({ activeBuild: async () => null }))
vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number) => Response.json({ key }, { status }),
}))
vi.mock("@/lib/storage", () => ({ deleteObjects: vi.fn() }))

import { PATCH } from "@/app/api/projects/[projectId]/route"
import type { SitePlan } from "@/lib/site-protocol"

import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const PROJECT_ID = "22222222-2222-4222-8222-222222222222"

async function rename(plan: SitePlan | null, name: string, { running = false, status = "ready" } = {}) {
  mocks.sets = []
  mocks.run = running ? {} : undefined
  mocks.project = {
    id: PROJECT_ID,
    userId: 7,
    title: "Harbour Physio",
    status,
    platform: "web",
    plan,
    titleByOwner: false,
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
  }
  const response = await PATCH(
    new Request("http://x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }),
    { params: Promise.resolve({ projectId: PROJECT_ID }) }
  )
  return { status: response.status, body: await response.json(), sets: mocks.sets }
}

describe("website rename", () => {
  it("renaming a website sets titleByOwner and leaves the plan", async () => {
    const { status, body, sets } = await rename(SITE_PLAN_FIXTURE, "  My   Clinic ")
    expect([status, body]).toEqual([200, { name: "My Clinic" }])
    expect(sets.map((write) => write.set)).toEqual([{ title: "My Clinic", titleByOwner: true }])
    expect(sets[0].table).toBe("projects")
    const where = sets[0].where as { sql: string; params: unknown[] }
    expect(where.sql).toContain('"projects"."platform" = ')
    expect(where.params).toEqual([PROJECT_ID, "web"])
  })

  it("renames a website with no plan yet the same way", async () => {
    const { sets } = await rename(null, "My Clinic")
    expect(sets.map((write) => write.set)).toEqual([{ title: "My Clinic", titleByOwner: true }])
  })

  it("keeps every check before the write", async () => {
    expect((await rename(SITE_PLAN_FIXTURE, "   ")).body).toEqual({ key: "nameRequired" })
    expect((await rename(SITE_PLAN_FIXTURE, "x".repeat(81))).body).toEqual({ key: "nameTooLong" })
    expect(await rename(SITE_PLAN_FIXTURE, "My Clinic", { running: true })).toEqual({ status: 409, body: { key: "agentBusyRename" }, sets: [] })
    expect(await rename(SITE_PLAN_FIXTURE, "My Clinic", { status: "building" })).toEqual({ status: 409, body: { key: "agentBusyRename" }, sets: [] })
  })
})
