import { beforeEach, describe, expect, it, vi } from "vitest"

const fake = vi.hoisted(() => {
  const state = { insertError: null as unknown, released: [] as unknown[] }
  // Any query builder chain, which resolves to what `result` answers when awaited.
  const chain = (result: () => Promise<unknown>): unknown => {
    const link: object = new Proxy(
      {},
      {
        get: (_target, key) =>
          key === "then" ? (resolve: (v: unknown) => void, reject: (e: unknown) => void) => result().then(resolve, reject) : () => link,
      },
    )
    return link
  }
  const db = {
    select: () => chain(async () => state.released),
    insert: () =>
      chain(async () => {
        if (state.insertError) throw state.insertError
        return [{ projectId: "p1" }]
      }),
    delete: () => chain(async () => []),
  }
  return { state, db }
})

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: fake.db }))

import { dbSitePublishStore } from "@/lib/publish/site/store"

const T0 = new Date("2026-12-01T09:00:00.000Z")

beforeEach(() => {
  fake.state.insertError = null
  fake.state.released = []
})

describe("dbSitePublishStore.claimName", () => {
  it("claims a free name", async () => {
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(true)
  })

  it("answers false on a unique violation, as Postgres or as Drizzle's wrapped error", async () => {
    fake.state.insertError = Object.assign(new Error("duplicate key"), { code: "23505" })
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(false)
    fake.state.insertError = Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("duplicate key"), { code: "23505" }) })
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(false)
  })

  it("throws every other error", async () => {
    fake.state.insertError = Object.assign(new Error("foreign key"), { code: "23503" })
    await expect(dbSitePublishStore.claimName("p1", "physio", 7, T0)).rejects.toThrow("foreign key")
    fake.state.insertError = new Error("connection reset")
    await expect(dbSitePublishStore.claimName("p1", "physio", 7, T0)).rejects.toThrow("connection reset")
  })

  it("refuses a name another person released less than 90 days ago, without trying to insert", async () => {
    fake.state.released = [{ name: "physio", userId: 8, releasedAt: T0 }]
    fake.state.insertError = new Error("should not insert")
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, new Date(T0.getTime() + 1000))).toBe(false)
  })
})
