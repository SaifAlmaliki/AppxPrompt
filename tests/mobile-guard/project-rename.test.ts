import { describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  project: null as Record<string, unknown> | null,
  sets: [] as unknown[],
  run: undefined as object | undefined,
}))

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { getTableName, is, SQL } = await import("drizzle-orm")
  const { PgDialect } = await import("drizzle-orm/pg-core")
  const dialect = new PgDialect()
  // Drizzle `sql` chunks become their text and params, so the snapshot shows the SQL that runs.
  const serialize = (value: unknown): unknown => {
    if (is(value, SQL)) {
      const { sql, params } = dialect.sqlToQuery(value)
      return { sql, params }
    }
    if (value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, serialize(inner)]))
    }
    return value
  }
  return {
    ...schema,
    db: {
      update: (table: Parameters<typeof getTableName>[0]) => ({
        set: (values: unknown) => ({
          where: async (where: unknown) => {
            mocks.sets.push({ table: getTableName(table), set: serialize(values), where: serialize(where) })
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
import type { AppPlan } from "@/lib/agent-protocol"
import type { ProjectPlatform } from "@/lib/projects"

import { MOBILE_PLAN } from "./fixtures"

const PROJECT_ID = "11111111-1111-4111-8111-111111111111"

async function rename(project: { platform: ProjectPlatform; plan: AppPlan | null }, name: string, { running = false } = {}) {
  mocks.sets = []
  mocks.run = running ? {} : undefined
  mocks.project = {
    id: PROJECT_ID,
    userId: 7,
    title: "Habitly",
    status: "ready",
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
    ...project,
  }
  const response = await PATCH(
    new Request("http://x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }),
    { params: Promise.resolve({ projectId: PROJECT_ID }) }
  )
  return { status: response.status, body: await response.json(), sets: mocks.sets }
}

describe("mobile project rename", () => {
  it("keeps renaming a mobile project with a plan", async () => {
    const { status, body, sets } = await rename({ platform: "ios-android", plan: MOBILE_PLAN }, "  Habit   Tracker ")
    expect([status, body]).toEqual([200, { name: "Habit Tracker" }])
    expect(sets).toMatchSnapshot()
  })

  it("keeps renaming a mobile project without a plan", async () => {
    const { status, body, sets } = await rename({ platform: "ios", plan: null }, "X")
    expect([status, body]).toEqual([200, { name: "X" }])
    expect(sets).toMatchSnapshot()
  })

  it("keeps refusing to rename while the agent is working", async () => {
    const { status, body, sets } = await rename({ platform: "ios-android", plan: MOBILE_PLAN }, "Habit Tracker", { running: true })
    expect([status, body]).toEqual([409, { key: "agentBusyRename" }])
    expect(sets).toEqual([])
  })
})
