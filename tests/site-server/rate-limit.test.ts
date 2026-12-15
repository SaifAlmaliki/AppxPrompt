import { beforeEach, describe, expect, it, vi } from "vitest"

// A fake of the database driver itself: every statement drizzle sends is logged in full, and `respond` answers it.
const fake = await vi.hoisted(async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy")
  const schema = await import("@/db/schema")
  const state = {
    log: [] as { sql: string; params: unknown[] }[],
    respond: (): unknown[][] => [],
  }
  const db = drizzle(
    async (sql, params) => {
      state.log.push({ sql, params })
      return { rows: state.respond() }
    },
    { schema },
  )
  return { state, db }
})

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: fake.db }))

import {
  SITE_LIMIT_BOUNDS,
  limitDecision,
  pruneSiteLimits,
  readLimitRequest,
  retryAfterSeconds,
  takeSiteLimit,
} from "@/lib/site-server/rate-limit"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const valid = { bucket: "contact", subject: "a".repeat(64), limit: 5, windowSeconds: 600 }

beforeEach(() => {
  fake.state.log = []
  fake.state.respond = () => []
})

describe("readLimitRequest", () => {
  it("accepts a well-formed request, and keeps only its four fields", () => {
    expect(readLimitRequest({ bucket: "contact", subject: "a".repeat(64), limit: 5, windowSeconds: 600 })).not.toBeNull()
    expect(readLimitRequest({ ...valid, extra: "x" })).toEqual(valid)
    expect(readLimitRequest({ ...valid, bucket: "a", limit: SITE_LIMIT_BOUNDS.maxLimit, windowSeconds: SITE_LIMIT_BOUNDS.minWindowSeconds })).not.toBeNull()
    expect(readLimitRequest({ ...valid, bucket: `a${"b".repeat(39)}`, limit: 1, windowSeconds: SITE_LIMIT_BOUNDS.maxWindowSeconds })).not.toBeNull()
  })

  it.each([
    { bucket: "Contact" },
    { subject: "203.0.113.7" },
    { limit: 0 },
    { limit: 101 },
    { windowSeconds: 5 },
    { windowSeconds: 86_401 },
    { limit: 2.5 },
    { bucket: "1contact" },
    { bucket: `a${"b".repeat(40)}` },
    { bucket: "contact\n" },
    { subject: "A".repeat(64) },
    { subject: "a".repeat(63) },
    { subject: `${"a".repeat(64)}\n` },
    { limit: "5" },
    { limit: Number.NaN },
    { windowSeconds: Number.POSITIVE_INFINITY },
    { windowSeconds: 600.5 },
    { bucket: undefined },
  ])("refuses %o", (p) => expect(readLimitRequest({ ...valid, ...p })).toBeNull())

  it.each([null, undefined, "contact", 5, [], [valid]])("refuses a body that isn't an object: %o", (body) => expect(readLimitRequest(body)).toBeNull())
})

describe("retryAfterSeconds", () => {
  it("rounds up, and is at least 1", () => {
    expect(retryAfterSeconds(new Date("2026-12-05T10:00:00Z"), 600, new Date("2026-12-05T10:09:59.5Z"))).toBe(1)
    expect(retryAfterSeconds(new Date("2026-12-05T10:00:00Z"), 600, new Date("2026-12-05T10:00:00Z"))).toBe(600)
    expect(retryAfterSeconds(new Date("2026-12-05T10:00:00Z"), 600, new Date("2026-12-05T10:05:00.1Z"))).toBe(300)
    expect(retryAfterSeconds(new Date("2026-12-05T10:00:00Z"), 600, new Date("2026-12-05T11:00:00Z"))).toBe(1)
  })

  it("never asks for more than one window", () => {
    expect(retryAfterSeconds(new Date("2026-12-05T10:05:00Z"), 600, new Date("2026-12-05T10:00:00Z"))).toBe(600)
    expect(retryAfterSeconds(new Date(Number.NaN), 600, new Date("2026-12-05T10:00:00Z"))).toBe(600)
  })
})

describe("limitDecision", () => {
  const start = new Date("2026-12-05T10:00:00Z")
  const now = new Date("2026-12-05T10:01:00Z")

  it("allows up to the limit, and refuses past it", () => {
    expect(limitDecision({ count: 1, windowStart: start, now }, valid)).toEqual({ allowed: true, retryAfterSeconds: 540 })
    expect(limitDecision({ count: 5, windowStart: start, now }, valid)).toEqual({ allowed: true, retryAfterSeconds: 540 })
    expect(limitDecision({ count: 6, windowStart: start, now }, valid)).toEqual({ allowed: false, retryAfterSeconds: 540 })
  })
})

describe("takeSiteLimit", () => {
  it("counts in one upsert, starting a new window once the old one is over", async () => {
    fake.state.respond = () => [[3, "2026-12-05 10:00:00", "2026-12-05 10:01:00"]]
    expect(await takeSiteLimit(PROJECT, valid)).toEqual({ allowed: true, retryAfterSeconds: 540 })

    expect(fake.state.log).toHaveLength(1)
    const [{ sql, params }] = fake.state.log
    const expired = `"site_rate_limits"."window_start" <= now() - make_interval(secs => $`
    expect(sql).toMatch(/^insert into "site_rate_limits" \("project_id", "bucket", "subject", "window_start", "count"\) values \(\$1, \$2, \$3, now\(\), \$4\)/)
    expect(sql).toContain(' on conflict ("project_id","bucket","subject") do update set ')
    expect(sql).toContain(`"count" = case when ${expired}`)
    expect(sql).toContain(`then 1 else "site_rate_limits"."count" + 1 end`)
    expect(sql).toContain(`"window_start" = case when ${expired}`)
    expect(sql).toContain(`then now() else "site_rate_limits"."window_start" end`)
    expect(sql).toMatch(/ returning "count", "window_start", now\(\)::timestamp$/)
    expect(params).toEqual([PROJECT, "contact", "a".repeat(64), 1, 600, 600])
  })

  it("refuses past the limit, with the time left in the window by the database's clock", async () => {
    fake.state.respond = () => [[6, "2026-12-05 10:00:00", "2026-12-05 10:09:18.2"]]
    expect(await takeSiteLimit(PROJECT, valid)).toEqual({ allowed: false, retryAfterSeconds: 42 })
  })

  it("throws when the database answers nothing", async () => {
    await expect(takeSiteLimit(PROJECT, valid)).rejects.toThrow()
  })
})

describe("pruneSiteLimits", () => {
  it("deletes only this project's rows older than a day", async () => {
    await pruneSiteLimits(PROJECT)
    expect(fake.state.log).toEqual([
      {
        sql: `delete from "site_rate_limits" where ("site_rate_limits"."project_id" = $1 and "site_rate_limits"."window_start" < now() - interval '1 day')`,
        params: [PROJECT],
      },
    ])
  })
})

// The 5-allowed, 6th-refused, reset-after-the-window case against a real database isn't here: no test writes to one.
