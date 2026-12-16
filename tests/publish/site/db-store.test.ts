import { beforeEach, describe, expect, it, vi } from "vitest"

// A recording fake of drizzle's query builder: every awaited query logs "<op> <table>", and `respond` answers it.
const fake = await vi.hoisted(async () => {
  const { getTableName, is, SQL } = await import("drizzle-orm")
  const { PgDialect, PgTable } = await import("drizzle-orm/pg-core")
  const dialect = new PgDialect()
  const state = {
    log: [] as string[],
    wheres: [] as string[],
    values: [] as unknown[],
    sets: [] as Record<string, unknown>[],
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
            if (key === "values") state.values.push(args[0])
            if (key === "set") {
              const set = args[0] as Record<string, unknown>
              state.sets.push(Object.fromEntries(Object.entries(set).map(([field, value]) => [field, is(value, SQL) ? `sql:${dialect.sqlToQuery(value).sql}` : value])))
            }
            if (key === "where" && is(args[0], SQL)) {
              const { sql, params } = dialect.sqlToQuery(args[0])
              state.wheres.push(`${sql} ${JSON.stringify(params)}`)
            }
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

import { dbSiteDomainStore, dbSitePublishStore } from "@/lib/publish/site/store"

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
  fake.state.wheres = []
  fake.state.values = []
  fake.state.sets = []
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
    expect(fake.state.values).toEqual([{ name: "physio", userId: 7, releasedAt: T0 }])
  })

  it("holds a suspended site's name for no one, as the row was when it was deleted", async () => {
    respond({ "select site_publishes": [{ name: "physio" }], "delete site_publishes": [{ projectId: "p1", status: "suspended" }] })
    await dbSitePublishStore.releaseAndForget("p1", 7, T0)
    expect(fake.state.log).toEqual(["begin", "select site_publishes", lock("physio"), "delete site_publishes", "insert released_site_names", "commit"])
    expect(fake.state.values).toEqual([{ name: "physio", userId: null, releasedAt: T0 }])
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

describe("dbSitePublishStore stage guards", () => {
  it("adds the expected gate_step to an attempt's writes", async () => {
    await dbSitePublishStore.updateAttempt("p1", "att-1", { gateStep: "open:0:0@1" }, { gateStep: "open:0:0~0" })
    await dbSitePublishStore.updateAttempt("p1", "att-1", { gateStep: "open:0:0@1" }, { gateStep: null })
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "failed", error: "e", errorOutput: null }, { gateStep: "build:0:0@1" })
    await dbSitePublishStore.updateAttempt("p1", "att-1", {})
    const [cas, casNull, finish, plain] = fake.state.wheres
    expect(cas).toContain('"site_publishes"."gate_step" = $')
    expect(cas).toContain('"open:0:0~0"')
    expect(casNull).toContain('"site_publishes"."gate_step" is null')
    expect(finish).toContain('"build:0:0@1"')
    expect(plain).not.toContain("gate_step")
  })

  it("records an upload's files only for the running attempt and its claimed stage", async () => {
    const files = [{ file: "app/page.tsx", sha: "abc", size: 3 }]
    expect(await dbSitePublishStore.recordUploadFiles("p1", "att-1", files, { gateStep: "upload:0:0@1" })).toBeNull()
    expect(fake.state.sets[0]).toMatchObject({ uploadFiles: files })
    expect(Object.keys(fake.state.sets[0]).sort()).toEqual(["updatedAt", "uploadFiles"])
    expect(fake.state.wheres[0]).toContain('"site_publishes"."attempt_id" = $')
    expect(fake.state.wheres[0]).toContain('"site_publishes"."status" = $')
    expect(fake.state.wheres[0]).toContain('"upload:0:0@1"')
  })

  it("promotes the upload's files to the live ones in the same guarded write that finishes READY, and only then", async () => {
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "ready", liveUrl: "https://a.appxprompt.com", publishedAt: T0 })
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "failed", error: "e", errorOutput: null }, { gateStep: "build:0:0@1" })
    const [ready, failed] = fake.state.sets
    expect(ready).toMatchObject({ status: "ready", liveFiles: 'sql:"site_publishes"."upload_files"', uploadFiles: null })
    expect(failed).toMatchObject({ status: "failed", uploadFiles: null })
    expect(failed).not.toHaveProperty("liveFiles")
    expect(fake.state.wheres).toHaveLength(2)
    for (const where of fake.state.wheres) expect(where).toContain('"site_publishes"."attempt_id" = $')
  })

  it("starts each attempt without an upload's files", async () => {
    await dbSitePublishStore.beginAttempt("p1", { attemptId: "att-2", startedAt: T0 })
    expect(fake.state.values[0]).toMatchObject({ uploadFiles: null, step: "checking", gateStep: null })
  })

  it("starts a redeploy at the stage it's given, in the same conditional upsert", async () => {
    await dbSitePublishStore.beginAttempt("p1", { attemptId: "att-2", startedAt: T0, stage: { step: "uploading", gateStep: "redeploy:0:0~1" } })
    expect(fake.state.values[0]).toMatchObject({ status: "deploying", step: "uploading", gateStep: "redeploy:0:0~1", uploadFiles: null })
  })
})

describe("dbSitePublishStore env_stale and the redeploy count", () => {
  it("clears env_stale only for the running attempt and its claimed stage", async () => {
    expect(await dbSitePublishStore.clearEnvStale("p1", "att-1", { gateStep: "redeploy:0:0@1" })).toBeNull()
    expect(fake.state.sets[0]).toMatchObject({ envStale: false })
    expect(fake.state.wheres[0]).toContain('"site_publishes"."attempt_id" = $')
    expect(fake.state.wheres[0]).toContain('"redeploy:0:0@1"')
  })

  it("marks env_stale while a publish runs, or on any row, and says whether it did", async () => {
    expect(await dbSitePublishStore.markEnvStale("p1", { whileDeploying: true })).toBe(false)
    expect(fake.state.sets[0]).toMatchObject({ envStale: true })
    expect(fake.state.wheres[0]).toContain('"site_publishes"."status" = $')
    expect(fake.state.wheres[0]).toContain('"deploying"')
    fake.state.respond = (label) => (label === "update site_publishes" ? [{ projectId: "p1" }] : [])
    expect(await dbSitePublishStore.markEnvStale("p1", { whileDeploying: false })).toBe(true)
    expect(fake.state.wheres[1]).not.toContain("status")
  })

  it("counts a redeploy in one guarded update: a new day starts at one, and a full day refuses", async () => {
    expect(await dbSitePublishStore.countRedeploy("p1", "2026-12-12", 10)).toBe(false)
    expect(fake.state.sets[0]).toMatchObject({ redeployDay: "2026-12-12" })
    expect(String(fake.state.sets[0].redeployCount)).toContain("case when")
    expect(fake.state.wheres[0]).toContain('"site_publishes"."redeploy_count" < $')
    expect(fake.state.wheres[0]).toContain('"site_publishes"."redeploy_day" is null')
    expect(fake.state.wheres[0]).toContain("[\"p1\",\"2026-12-12\",10]")
    fake.state.respond = (label) => (label === "update site_publishes" ? [{ projectId: "p1" }] : [])
    expect(await dbSitePublishStore.countRedeploy("p1", "2026-12-12", 10)).toBe(true)
  })

  it("takes a redeploy back only on its day, never below zero", async () => {
    await dbSitePublishStore.uncountRedeploy("p1", "2026-12-12")
    expect(String(fake.state.sets[0].redeployCount)).toContain("greatest(0")
    expect(fake.state.wheres[0]).toContain('"site_publishes"."redeploy_day" = $')
  })

  it("marks a row checked only when it's due, and says whether it did", async () => {
    expect(await dbSitePublishStore.markChecked("p1", new Date(T0.getTime() + 15_000))).toBe(false)
    expect(fake.state.wheres[0]).toContain('"site_publishes"."checked_at" is null')
    expect(fake.state.wheres[0]).toContain('"site_publishes"."checked_at" <= $')
    expect(fake.state.wheres[0]).toContain(JSON.stringify(T0.toISOString()))
    fake.state.respond = (label) => (label === "update site_publishes" ? [{ projectId: "p1" }] : [])
    expect(await dbSitePublishStore.markChecked("p1", T0)).toBe(true)
  })

  it("stops only a deploying row", async () => {
    await dbSitePublishStore.stopAttempt("p1")
    expect(fake.state.log).toEqual(["update site_publishes"])
    expect(fake.state.wheres[0]).toContain('"site_publishes"."status" = $')
    expect(fake.state.wheres[0]).toContain('"deploying"')
    expect(fake.state.sets[0]).toMatchObject({ envFingerprint: null })
  })
})

describe("dbSitePublishStore env_fingerprint", () => {
  it("records what the running attempt synced, only while it holds its claimed stage", async () => {
    expect(await dbSitePublishStore.recordEnvFingerprint("p1", "att-1", "f".repeat(64), { gateStep: "upload:0:0@1" })).toBeNull()
    expect(fake.state.sets[0]).toMatchObject({ envFingerprint: "f".repeat(64) })
    expect(Object.keys(fake.state.sets[0]).sort()).toEqual(["envFingerprint", "updatedAt"])
    expect(fake.state.wheres[0]).toContain('"site_publishes"."attempt_id" = $')
    expect(fake.state.wheres[0]).toContain('"upload:0:0@1"')
  })

  it("forgets it when a publish fails or the site is suspended, and keeps it when one goes live", async () => {
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "ready", liveUrl: "https://a.appxprompt.com", publishedAt: T0 })
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "failed", error: "e", errorOutput: null })
    const [ready, failed] = fake.state.sets
    expect(ready).not.toHaveProperty("envFingerprint")
    expect(failed).toMatchObject({ envFingerprint: null })
    fake.state.respond = (label) => (label === "insert site_publishes" ? [{ projectId: "p1" }] : [])
    await dbSitePublishStore.suspend("p1", { by: 1, reason: null, at: T0 })
    expect(fake.state.values.at(-1)).toMatchObject({ envFingerprint: null })
  })
})

describe("dbSitePublishStore files_fingerprint (Ruling DRAFTS)", () => {
  it("records the stored files the running attempt shipped, only while it holds its claimed stage", async () => {
    expect(await dbSitePublishStore.recordFilesFingerprint("p1", "att-1", "e".repeat(64), { gateStep: "upload:0:0@1" })).toBeNull()
    expect(fake.state.sets[0]).toMatchObject({ filesFingerprint: "e".repeat(64) })
    expect(Object.keys(fake.state.sets[0]).sort()).toEqual(["filesFingerprint", "updatedAt"])
    expect(fake.state.wheres[0]).toContain('"site_publishes"."attempt_id" = $')
    expect(fake.state.wheres[0]).toContain('"upload:0:0@1"')
  })

  it("forgets it when a publish fails, is stopped or the site is suspended, and keeps it when one goes live", async () => {
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "ready", liveUrl: "https://a.appxprompt.com", publishedAt: T0 })
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "failed", error: "e", errorOutput: null })
    await dbSitePublishStore.stopAttempt("p1")
    const [ready, failed, stopped] = fake.state.sets
    expect(ready).not.toHaveProperty("filesFingerprint")
    expect(failed).toMatchObject({ filesFingerprint: null })
    expect(stopped).toMatchObject({ filesFingerprint: null })
    fake.state.respond = (label) => (label === "insert site_publishes" ? [{ projectId: "p1" }] : [])
    await dbSitePublishStore.suspend("p1", { by: 1, reason: null, at: T0 })
    expect(fake.state.values.at(-1)).toMatchObject({ filesFingerprint: null })
  })
})

describe("dbSitePublishStore going live after a downgrade (P8-R1)", () => {
  it("clears the custom domain and its status in the same guarded write, only when asked", async () => {
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "ready", liveUrl: "https://a.appxprompt.com", publishedAt: T0, dropCustomDomain: true })
    await dbSitePublishStore.finishAttempt("p1", "att-1", { status: "ready", liveUrl: "https://a.appxprompt.com", publishedAt: T0 })
    const [dropped, kept] = fake.state.sets
    expect(dropped).toMatchObject({ status: "ready", customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null })
    expect(fake.state.wheres[0]).toContain('"site_publishes"."attempt_id" = $')
    expect(kept).not.toHaveProperty("customDomain")
    expect(kept).not.toHaveProperty("customDomainStatus")
    expect(kept).not.toHaveProperty("pendingDomain")
  })
})

describe("dbSiteDomainStore", () => {
  it("finds another project that has proved the domain as its custom or pending one, case-insensitively", async () => {
    respond({ "select site_publishes": [{ projectId: "p2" }] })
    expect(await dbSiteDomainStore.projectUsingDomain("Physio.com", "p1")).toBe("p2")
    const where = fake.state.wheres.at(-1)!
    expect(where).toContain('lower("site_publishes"."custom_domain") in ($')
    expect(where).toContain('"site_publishes"."custom_domain_status" <> $')
    expect(where).toContain('lower("site_publishes"."pending_domain") in ($')
    expect(where).toContain('"site_publishes"."pending_domain_status" <> $')
    expect(where).toContain('"site_publishes"."project_id" <> $')
    expect(where).toContain('"physio.com"')
    expect(where).toContain('"verifying-ownership"')
    respond({ "select site_publishes": [] })
    expect(await dbSiteDomainStore.projectUsingDomain("physio.com", "p1")).toBeNull()
  })

  it("claims a proven domain in one transaction under the pair's lock: refuses a proven holder, else writes, then clears unproven claims", async () => {
    const lockDomain = (apex: string) => `execute select pg_advisory_xact_lock(hashtext('site-domain:' || $1::text)) ${JSON.stringify([apex])}`
    const next = { customDomain: "www.physio.com", customDomainStatus: "pending", pendingDomain: null, pendingDomainStatus: null }
    const expect0 = { customDomain: null, pendingDomain: null }

    respond({ "update site_publishes": [{ projectId: "p1" }] })
    expect(await dbSiteDomainStore.claimDomain("p1", expect0, next, ["www.physio.com", "Physio.com"])).toBe("done")
    expect(fake.state.log).toEqual(["begin", lockDomain("physio.com"), "select site_publishes", "update site_publishes", "update site_publishes", "update site_publishes", "commit"])
    const [, clearCustom, clearPending] = fake.state.wheres.slice(-3)
    expect(clearCustom).toContain('lower("site_publishes"."custom_domain") in ($')
    expect(clearCustom).toContain('"site_publishes"."custom_domain_status" is null')
    expect(clearCustom).toContain('"site_publishes"."project_id" <> $')
    expect(clearPending).toContain('lower("site_publishes"."pending_domain") in ($')
    expect(fake.state.sets.at(-2)).toMatchObject({ customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null })
    expect(fake.state.sets.at(-1)).toMatchObject({ pendingDomain: null, pendingDomainStatus: null })
    expect(fake.state.sets.at(-1)).not.toHaveProperty("customDomain")

    fake.state.log = []
    respond({ "select site_publishes": [{ projectId: "p2" }], "update site_publishes": [{ projectId: "p1" }] })
    expect(await dbSiteDomainStore.claimDomain("p1", expect0, next, ["www.physio.com", "physio.com"])).toBe("in-use")
    expect(fake.state.log).toEqual(["begin", lockDomain("physio.com"), "select site_publishes", "commit"])

    fake.state.log = []
    respond({ "update site_publishes": [] })
    expect(await dbSiteDomainStore.claimDomain("p1", expect0, next, ["www.physio.com", "physio.com"])).toBe("stale")
    // Nothing else is cleared when this row moved.
    expect(fake.state.log.filter((label) => label === "update site_publishes")).toHaveLength(1)

    respond({ "update site_publishes": unique() })
    expect(await dbSiteDomainStore.claimDomain("p1", expect0, next, ["www.physio.com", "physio.com"])).toBe("in-use")
    expect(fake.state.log.at(-1)).toBe("rollback")
  })

  it("writes the domain columns only while both are what was read and the site isn't suspended", async () => {
    respond({ "update site_publishes": [{ projectId: "p1" }] })
    const next = { customDomain: "physio.com", customDomainStatus: "verifying-ownership", pendingDomain: null, pendingDomainStatus: null }
    expect(await dbSiteDomainStore.updateDomains("p1", { customDomain: null, pendingDomain: null }, next)).toBe("done")
    expect(fake.state.sets.at(-1)).toMatchObject(next)
    const where = fake.state.wheres.at(-1)!
    expect(where).toContain('"site_publishes"."custom_domain" is null')
    expect(where).toContain('"site_publishes"."pending_domain" is null')
    expect(where).toContain('"site_publishes"."status" <> $')

    await dbSiteDomainStore.updateDomains("p1", { customDomain: "physio.com", pendingDomain: "book.physio.org" }, next)
    expect(fake.state.wheres.at(-1)).toContain('"site_publishes"."custom_domain" = $')
    expect(fake.state.wheres.at(-1)).toContain('"site_publishes"."pending_domain" = $')

    respond({ "update site_publishes": [] })
    expect(await dbSiteDomainStore.updateDomains("p1", { customDomain: null, pendingDomain: null }, next)).toBe("stale")
    respond({ "update site_publishes": unique() })
    expect(await dbSiteDomainStore.updateDomains("p1", { customDomain: null, pendingDomain: null }, next)).toBe("in-use")
    respond({ "update site_publishes": new Error("connection reset") })
    await expect(dbSiteDomainStore.updateDomains("p1", { customDomain: null, pendingDomain: null }, next)).rejects.toThrow("connection reset")
  })
})
