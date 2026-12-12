import { beforeEach, describe, expect, it, vi } from "vitest"

// A recording fake of drizzle's query builder: every awaited query logs "<op> <table>", and `respond` answers it.
const fake = await vi.hoisted(async () => {
  const { getTableName, is, SQL } = await import("drizzle-orm")
  const { PgDialect, PgTable } = await import("drizzle-orm/pg-core")
  const dialect = new PgDialect()
  const state = {
    log: [] as string[],
    respond: (_label: string): unknown => [],
  }
  const defaultRespond = (label: string): unknown => (label === "insert site_publishes" || label === "delete site_publishes" ? [{ projectId: "p1" }] : [])

  const chain = (op: string, table?: unknown): unknown => {
    let name = table && is(table, PgTable) ? getTableName(table) : ""
    const link: object = new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") {
            return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
              const label = `${op} ${name}`
              state.log.push(label)
              Promise.resolve()
                .then(() => state.respond(label))
                .then(resolve, reject)
            }
          }
          return (...args: unknown[]) => {
            if (key === "from" && is(args[0], PgTable)) name = getTableName(args[0])
            return link
          }
        },
      },
    )
    return link
  }
  const queries = () => ({
    select: () => chain("select"),
    insert: (table: unknown) => chain("insert", table),
    update: (table: unknown) => chain("update", table),
    delete: (table: unknown) => chain("delete", table),
    execute: async (query: unknown) => {
      if (!is(query, SQL)) throw new Error("not SQL")
      const { sql, params } = dialect.sqlToQuery(query)
      state.log.push(`execute ${sql} ${JSON.stringify(params)}`)
      return []
    },
  })
  const db = {
    ...queries(),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      state.log.push("begin")
      try {
        const result = await run(queries())
        state.log.push("commit")
        return result
      } catch (cause) {
        state.log.push("rollback")
        throw cause
      }
    },
  }
  return { state, db, defaultRespond }
})

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: fake.db }))

import { dbSitePublishStore } from "@/lib/publish/site/store"

const T0 = new Date("2026-12-01T09:00:00.000Z")
const lock = (name: string) => `execute select pg_advisory_xact_lock(hashtext('site-name:' || $1::text)) ${JSON.stringify([name])}`
const unique = () => Object.assign(new Error("duplicate key"), { code: "23505" })

function respond(answers: Record<string, unknown>) {
  fake.state.respond = (label) => {
    if (!(label in answers)) return fake.defaultRespond(label)
    const answer = answers[label]
    if (answer instanceof Error) throw answer
    return answer
  }
}

beforeEach(() => {
  fake.state.log = []
  fake.state.respond = fake.defaultRespond
})

describe("dbSitePublishStore.claimName", () => {
  it("locks the name first, then checks, upserts and commits, in one transaction", async () => {
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(true)
    expect(fake.state.log).toEqual(["begin", lock("physio"), "select released_site_names", "insert site_publishes", "commit"])
  })

  it("ends a hold it was allowed past, inside the same transaction", async () => {
    respond({ "select released_site_names": [{ name: "physio", userId: 7, releasedAt: T0 }] })
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(true)
    expect(fake.state.log).toEqual([
      "begin",
      lock("physio"),
      "select released_site_names",
      "insert site_publishes",
      "delete released_site_names",
      "commit",
    ])
  })

  it("answers false on a unique violation, as Postgres or as Drizzle's wrapped error", async () => {
    respond({ "insert site_publishes": unique() })
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(false)
    expect(fake.state.log.at(-1)).toBe("rollback")
    respond({ "insert site_publishes": Object.assign(new Error("Failed query"), { cause: unique() }) })
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(false)
  })

  it("throws every other error", async () => {
    respond({ "insert site_publishes": Object.assign(new Error("foreign key"), { code: "23503" }) })
    await expect(dbSitePublishStore.claimName("p1", "physio", 7, T0)).rejects.toThrow("foreign key")
    respond({ "insert site_publishes": new Error("connection reset") })
    await expect(dbSitePublishStore.claimName("p1", "physio", 7, T0)).rejects.toThrow("connection reset")
  })

  it("refuses a name another person released less than 90 days ago, without trying to insert", async () => {
    respond({ "select released_site_names": [{ name: "physio", userId: 8, releasedAt: T0 }] })
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, new Date(T0.getTime() + 1000))).toBe(false)
    expect(fake.state.log).not.toContain("insert site_publishes")
  })

  it("refuses a busy row: the upsert changes nothing", async () => {
    respond({ "insert site_publishes": [] })
    expect(await dbSitePublishStore.claimName("p1", "physio", 7, T0)).toBe(false)
    expect(fake.state.log).not.toContain("delete released_site_names")
  })
})

describe("dbSitePublishStore.releaseName", () => {
  it("takes the name's lock before it upserts the release", async () => {
    await dbSitePublishStore.releaseName("physio", 7, T0)
    expect(fake.state.log).toEqual(["begin", lock("physio"), "insert released_site_names", "commit"])
  })
})

describe("dbSitePublishStore.renameSite", () => {
  it("locks both names in sorted order, claims the new one and releases the old one, in one transaction", async () => {
    respond({ "select site_publishes": [{ name: "zeta" }] })
    expect(await dbSitePublishStore.renameSite("p1", "alpha", 7, T0)).toBe(true)
    expect(fake.state.log).toEqual([
      "begin",
      "select site_publishes",
      lock("alpha"),
      lock("zeta"),
      "select released_site_names",
      "insert site_publishes",
      "insert released_site_names",
      "commit",
    ])

    fake.state.log = []
    respond({ "select site_publishes": [{ name: "alpha" }] })
    expect(await dbSitePublishStore.renameSite("p1", "zeta", 7, T0)).toBe(true)
    expect(fake.state.log.slice(2, 4)).toEqual([lock("alpha"), lock("zeta")])
  })

  it("locks one name when there's no old name, or it's the same, and releases nothing", async () => {
    expect(await dbSitePublishStore.renameSite("p1", "physio", 7, T0)).toBe(true)
    expect(fake.state.log).toEqual(["begin", "select site_publishes", lock("physio"), "select released_site_names", "insert site_publishes", "commit"])

    fake.state.log = []
    respond({ "select site_publishes": [{ name: "physio" }] })
    expect(await dbSitePublishStore.renameSite("p1", "physio", 7, T0)).toBe(true)
    expect(fake.state.log).not.toContain("insert released_site_names")
    expect(fake.state.log.filter((entry) => entry.startsWith("execute"))).toEqual([lock("physio")])
  })

  it("releases nothing when the claim is refused", async () => {
    respond({ "select site_publishes": [{ name: "old" }], "select released_site_names": [{ name: "new", userId: 8, releasedAt: T0 }] })
    expect(await dbSitePublishStore.renameSite("p1", "new", 7, T0)).toBe(false)
    expect(fake.state.log).not.toContain("insert site_publishes")
    expect(fake.state.log).not.toContain("insert released_site_names")

    fake.state.log = []
    respond({ "select site_publishes": [{ name: "old" }], "insert site_publishes": [] })
    expect(await dbSitePublishStore.renameSite("p1", "new", 7, T0)).toBe(false)
    expect(fake.state.log).not.toContain("insert released_site_names")
  })

  it("answers false on a unique violation, rolling back", async () => {
    respond({ "select site_publishes": [{ name: "old" }], "insert site_publishes": unique() })
    expect(await dbSitePublishStore.renameSite("p1", "new", 7, T0)).toBe(false)
    expect(fake.state.log.at(-1)).toBe("rollback")
    expect(fake.state.log).not.toContain("insert released_site_names")
  })
})

describe("dbSitePublishStore.releaseAndForget", () => {
  it("locks the name, deletes the row and holds the name, in one transaction", async () => {
    respond({ "select site_publishes": [{ name: "physio" }] })
    await dbSitePublishStore.releaseAndForget("p1", 7, T0)
    expect(fake.state.log).toEqual(["begin", "select site_publishes", lock("physio"), "delete site_publishes", "insert released_site_names", "commit"])
  })

  it("deletes a row with no name without releasing anything", async () => {
    respond({ "select site_publishes": [{ name: null }] })
    await dbSitePublishStore.releaseAndForget("p1", 7, T0)
    expect(fake.state.log).toEqual(["begin", "select site_publishes", "delete site_publishes", "commit"])
  })

  it("does nothing without a row", async () => {
    await dbSitePublishStore.releaseAndForget("p1", 7, T0)
    expect(fake.state.log).toEqual(["begin", "select site_publishes", "commit"])
  })

  it("starts again in a new transaction when the name changed before the lock", async () => {
    let reads = 0
    fake.state.respond = (label) => {
      if (label === "select site_publishes") return [{ name: reads++ === 0 ? "old" : "new" }]
      if (label === "delete site_publishes") return reads === 1 ? [] : [{ projectId: "p1" }]
      return []
    }
    await dbSitePublishStore.releaseAndForget("p1", 7, T0)
    expect(fake.state.log).toEqual([
      "begin",
      "select site_publishes",
      lock("old"),
      "delete site_publishes",
      "commit",
      "begin",
      "select site_publishes",
      lock("new"),
      "delete site_publishes",
      "insert released_site_names",
      "commit",
    ])
  })

  it("gives up when the name keeps changing", async () => {
    let reads = 0
    fake.state.respond = (label) => (label === "select site_publishes" ? [{ name: `name-${reads++}` }] : [])
    await expect(dbSitePublishStore.releaseAndForget("p1", 7, T0)).rejects.toThrow("kept changing")
    expect(fake.state.log).not.toContain("insert released_site_names")
  })
})
