import { beforeEach, describe, expect, it, vi } from "vitest"

// A query builder that records which client ran each statement, and answers every one with one row.
const s = vi.hoisted(() => {
  const calls: { client: string; op: string }[] = []
  const chain = (client: string, op: string) => {
    calls.push({ client, op })
    const link: Record<string, unknown> = {}
    for (const name of ["from", "where", "orderBy", "set", "values", "onConflictDoUpdate", "onConflictDoNothing"]) link[name] = () => link
    link.returning = async () => [{ path: "p", status: "done" }]
    link.then = (resolve: (rows: unknown[]) => void) => resolve([])
    return link
  }
  const client = (name: string) => ({
    select: () => chain(name, "select"),
    insert: () => chain(name, "insert"),
    update: () => chain(name, "update"),
    delete: () => chain(name, "delete"),
  })
  const tx = client("tx")
  const own = client("own")
  const db = {
    ...client("db"),
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(own)),
  }
  return { calls, tx, db }
})

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: s.db }))

import { finishServerRoute, prepareServerRoutes, saveServerHelper } from "@/lib/server-routes/store"

type Tx = Parameters<typeof finishServerRoute>[4]

beforeEach(() => {
  s.calls.length = 0
  s.db.transaction.mockClear()
})

describe("the server route store's optional transaction", () => {
  it("keeps today's own transaction without one", async () => {
    await finishServerRoute("p1", "app/api/a/route.ts", "code")
    expect(s.db.transaction).toHaveBeenCalledTimes(1)
    expect(s.calls.every((call) => call.client === "own")).toBe(true)

    s.calls.length = 0
    await saveServerHelper("p1", "server/a.ts", "A", "code")
    expect(s.calls).toEqual([{ client: "db", op: "insert" }])

    s.calls.length = 0
    s.db.transaction.mockClear()
    await prepareServerRoutes("p1", { serverRoutes: [] })
    expect(s.db.transaction).toHaveBeenCalledTimes(1)
    // The rows it returns are read after its transaction, as before.
    expect(s.calls.at(-1)).toEqual({ client: "db", op: "select" })
  })

  it("runs in the caller's transaction when given one", async () => {
    const tx = s.tx as unknown as Tx
    await finishServerRoute("p1", "app/api/a/route.ts", "code", null, tx)
    await saveServerHelper("p1", "server/a.ts", "A", "code", tx)
    await prepareServerRoutes("p1", { serverRoutes: [] }, tx)
    expect(s.db.transaction).not.toHaveBeenCalled()
    expect(s.calls.length).toBeGreaterThan(0)
    expect(s.calls.every((call) => call.client === "tx")).toBe(true)
  })
})
