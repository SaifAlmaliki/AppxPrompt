import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  inserted: [] as Record<string, unknown>[],
  deletes: [] as { sql: string; params: unknown[] }[],
  selects: [] as { sql: string; params: unknown[] }[],
  found: [] as unknown[],
  rows: [] as Record<string, unknown>[],
  fail: false,
}))

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { is, SQL, sql } = await import("drizzle-orm")
  const { PgDialect } = await import("drizzle-orm/pg-core")
  const dialect = new PgDialect()
  const serialize = (value: unknown) => (is(value, SQL) ? dialect.sqlToQuery(value as InstanceType<typeof SQL>) : { sql: "", params: [] })
  return {
    ...schema,
    db: {
      insert: () => ({
        values: async (row: Record<string, unknown>) => {
          if (state.fail) throw new Error("db down")
          state.inserted.push(row)
        },
      }),
      select: () => ({
        from: () => ({
          where: (where: unknown) => {
            state.selects.push(serialize(where))
            const query = {
              orderBy: () => query,
              // Both a subquery the delete can embed and a result the caller can await.
              limit: () =>
                Object.assign(sql`(select "id" from "newest")`, {
                  then: (resolve: (rows: unknown[]) => void) => resolve(state.found.length ? state.found : state.rows),
                }),
            }
            return query
          },
        }),
      }),
      delete: () => ({
        where: async (where: unknown) => {
          state.deletes.push(serialize(where))
        },
      }),
    },
  }
})

import { hasRecentLiveCall, listServerCalls, MAX_LIVE_CALLS, recordServerCall, toCallRow, type ServerCallInput } from "@/lib/server-routes/activity"

const PROJECT = "11111111-1111-4111-8111-111111111111"

function input(overrides: Partial<ServerCallInput> = {}): ServerCallInput {
  return { projectId: PROJECT, path: "/api/pay", method: "POST", status: 500, errorCode: "unavailable", service: null, durationMs: 12, ...overrides }
}

beforeEach(() => {
  state.inserted = []
  state.deletes = []
  state.selects = []
  state.found = []
  state.rows = []
  state.fail = false
  vi.spyOn(console, "error").mockImplementation(() => {})
})

describe("a website's call source", () => {
  it("is stored only when given", () => {
    expect(toCallRow(input({ source: "live" })).source).toBe("live")
    expect(toCallRow(input({ source: "preview" })).source).toBe("preview")
    expect("source" in toCallRow(input())).toBe(false)
    expect("source" in toCallRow(input({ source: "prod" as never }))).toBe(false)
  })

  it("lets a website's row keep a site error code an app's row drops", () => {
    expect(toCallRow(input({ errorCode: "conflict", source: "live" })).errorCode).toBe("conflict")
    expect(toCallRow(input({ errorCode: "rate_limited", source: "preview" })).errorCode).toBe("rate_limited")
    expect(toCallRow(input({ errorCode: "forbidden" })).errorCode).toBeNull()
  })

  it("is listed as live only on live rows, so other rows keep their shape", async () => {
    const row = { id: 1, projectId: PROJECT, path: "/api/pay", method: "POST", status: 500, errorCode: null, service: null, durationMs: 3, detail: null, createdAt: new Date(0) }
    state.rows = [
      { ...row, id: 3, source: "live" },
      { ...row, id: 2, source: "preview" },
      { ...row, id: 1, source: null },
    ]
    const calls = await listServerCalls(PROJECT)
    expect(calls[0].source).toBe("live")
    expect("source" in calls[1]).toBe(false)
    expect("source" in calls[2]).toBe(false)
  })
})

describe("recording a live call", () => {
  it("prunes the oldest live rows past the live cap, then the newest 200", async () => {
    expect(MAX_LIVE_CALLS).toBe(100)
    await recordServerCall(input({ source: "live" }))
    expect(state.inserted).toHaveLength(1)
    expect(state.deletes).toHaveLength(2)
    expect(state.deletes[0].sql).toContain(`"server_route_calls"."source" = $`)
    expect(state.deletes[0].params).toContain("live")
  })

  it("prunes only to the newest 200 for any other call", async () => {
    await recordServerCall(input({ source: "preview" }))
    await recordServerCall(input())
    expect(state.deletes).toHaveLength(2)
    for (const query of state.deletes) expect(query.params).not.toContain("live")
  })
})

describe("hasRecentLiveCall", () => {
  it("looks for the same project, path, status, code and thrown name among the last minute's live rows", async () => {
    state.found = [{ id: 9 }]
    const call = input({ source: "live", path: "/api/pay?x=1", diagnostic: { ms: 1, fetches: [], thrown: { name: "TypeError", message: "" } } })
    expect(await hasRecentLiveCall(call)).toBe(true)
    const query = state.selects[0]
    expect(query.params).toEqual(expect.arrayContaining([PROJECT, "live", "/api/pay", 500, "unavailable", "TypeError"]))
    expect(query.sql).toContain("interval '60 seconds'")
    expect(query.sql).toContain(`->'thrown'->>'name'`)
  })

  it("matches a missing code or thrown name as missing", async () => {
    await hasRecentLiveCall(input({ source: "live", errorCode: null }))
    expect(state.selects[0].sql).toContain(`"server_route_calls"."error_code" is null`)
    expect(state.selects[0].sql).toContain(`->'thrown'->>'name' is null`)
  })

  it("finds nothing when there's no such row, or the database fails", async () => {
    expect(await hasRecentLiveCall(input({ source: "live" }))).toBe(false)
    const broken = {
      ...input({ source: "live" }),
      get path(): string {
        throw new Error("bad")
      },
    }
    expect(await hasRecentLiveCall(broken)).toBe(false)
  })
})
