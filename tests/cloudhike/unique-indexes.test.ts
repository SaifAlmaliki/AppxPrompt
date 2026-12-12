import { describe, expect, it, vi } from "vitest"

import { appTables, duplicateValuesSql, uniqueIndexName, uniqueIndexSql } from "@/lib/cloudhike/app-schema"
import { addUniqueIndexes, uniqueViolation } from "@/lib/cloudhike/gateway"

vi.mock("@/db", () => ({ db: {}, projectBackends: {}, projects: {} }))

const SECRET = "2026-12-07 10:00"

const tables = appTables([
  {
    name: "bookings",
    typeName: "Booking",
    items: [{ id: "b1", slotAt: SECRET }],
    fields: [
      { name: "slotAt", type: "string", unique: true },
      { name: "seats", type: "number", unique: true },
      { name: "note", type: "string" },
    ],
  },
])
const table = tables.get("bookings")!
const [slot, seats] = table.columns

/** A transaction whose unsafe(sql) records each statement and answers from a script. */
function fakeTx(script: (sql: string) => unknown[] = () => []) {
  const statements: string[] = []
  const tx = { unsafe: vi.fn(async (sql: string) => (statements.push(sql), script(sql))) }
  return { tx: tx as never, statements }
}

const lookup = (column: typeof slot) => `select 1 from pg_class where relname = '${uniqueIndexName(table, column)}'`

describe("addUniqueIndexes", () => {
  it("creates the index when no values repeat", async () => {
    const { tx, statements } = fakeTx()
    expect(await addUniqueIndexes(tx, tables)).toEqual([])
    expect(statements).toEqual([
      lookup(slot),
      duplicateValuesSql(table, slot),
      uniqueIndexSql(table, slot),
      lookup(seats),
      duplicateValuesSql(table, seats),
      uniqueIndexSql(table, seats),
    ])
    expect(statements.at(-1)).toBe(uniqueIndexSql(table, seats))
  })

  it("skips a column whose values already repeat and carries on", async () => {
    const { tx, statements } = fakeTx((sql) => (sql === duplicateValuesSql(table, slot) ? [{ "?column?": 1 }] : []))
    expect(await addUniqueIndexes(tx, tables)).toEqual(["bookings.slotAt"])
    expect(statements).not.toContain(uniqueIndexSql(table, slot))
    expect(statements).toContain(uniqueIndexSql(table, seats))
  })

  it("does nothing for an index that already exists", async () => {
    const { tx, statements } = fakeTx((sql) => (sql.includes("pg_class") ? [{ "?column?": 1 }] : []))
    expect(await addUniqueIndexes(tx, tables)).toEqual([])
    expect(statements).toEqual([lookup(slot), lookup(seats)])
  })

  it("never puts a stored value in the returned list or the statements", async () => {
    const { tx, statements } = fakeTx((sql) => (sql.startsWith("select 1 from \"app_") ? [{ "?column?": 1 }] : []))
    const skipped = await addUniqueIndexes(tx, tables)
    expect(skipped).toEqual(["bookings.slotAt", "bookings.seats"])
    expect(JSON.stringify([skipped, statements])).not.toContain(SECRET)
    expect(JSON.stringify([skipped, statements])).not.toContain("2026")
  })

  it("runs nothing for tables without a unique field", async () => {
    const { tx, statements } = fakeTx()
    const plain = appTables([{ name: "habits", typeName: "Habit", items: [], fields: [{ name: "title", type: "string" }] }])
    expect(await addUniqueIndexes(tx, plain)).toEqual([])
    expect(statements).toEqual([])
  })
})

describe("uniqueViolation", () => {
  it("names the field of the column in a unique violation", () => {
    expect(uniqueViolation({ code: "23505", detail: `Key (slot_at)=(${SECRET}) already exists.` }, table)).toEqual({ field: "slotAt" })
  })

  it("names a field that lost unique in the plan but kept its index", () => {
    expect(uniqueViolation({ code: "23505", detail: "Key (note)=(abc) already exists." }, table)).toEqual({ field: "note" })
  })

  it("reads a quoted column", () => {
    expect(uniqueViolation({ code: "23505", detail: `Key ("slot_at")=(${SECRET}) already exists.` }, table)).toEqual({ field: "slotAt" })
  })

  it("isn't fooled by a value that looks like a column", () => {
    expect(uniqueViolation({ code: "23505", detail: "Key (seats)=(slot_at)=(x) already exists." }, table)).toEqual({ field: "seats" })
  })

  it("only counts code 23505", () => {
    expect(uniqueViolation({ code: "23503" }, table)).toBeNull()
    expect(uniqueViolation({ code: "23503", detail: "Key (slot_at)=(x) is not present in table." }, table)).toBeNull()
  })

  it("ignores a violation it can't place", () => {
    expect(uniqueViolation({ code: "23505" }, table)).toBeNull()
    expect(uniqueViolation({ code: "23505", detail: 42 }, table)).toBeNull()
    expect(uniqueViolation({ code: "23505", detail: "Key (owner_id, slot_at)=(a, b) already exists." }, table)).toBeNull()
    expect(uniqueViolation({ code: "23505", detail: "Key (id)=(abc) already exists." }, table)).toBeNull()
    expect(uniqueViolation(null, table)).toBeNull()
    expect(uniqueViolation("23505", table)).toBeNull()
  })
})
