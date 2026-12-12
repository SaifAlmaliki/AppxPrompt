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

/**
 * A transaction whose unsafe(sql) records each statement and answers from a script.
 * A script that throws rejects that statement. Statements sent through a savepoint's
 * own sql are also listed in `inSavepoint`, and its failures in `rolledBack`, as postgres.js would.
 */
function fakeTx(script: (sql: string) => unknown[] = () => []) {
  const statements: string[] = []
  const inSavepoint: string[] = []
  const rolledBack: string[] = []
  const run = async (sql: string) => (statements.push(sql), script(sql))
  const tx = {
    unsafe: vi.fn(run),
    savepoint: vi.fn(async (body: (point: { unsafe: typeof run }) => Promise<unknown>) => {
      const point = { unsafe: async (sql: string) => (inSavepoint.push(sql), run(sql)) }
      try {
        return await body(point)
      } catch (error) {
        rolledBack.push(inSavepoint.at(-1)!)
        throw error
      }
    }),
  }
  return { tx: tx as never, statements, inSavepoint, rolledBack }
}

const lookup = (column: typeof slot) =>
  `select 1 from pg_class where relname = '${uniqueIndexName(table, column)}' and relnamespace = current_schema()::regnamespace`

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

  it("builds each index inside a savepoint of its own", async () => {
    const { tx, inSavepoint } = fakeTx()
    await addUniqueIndexes(tx, tables)
    expect(inSavepoint).toEqual([uniqueIndexSql(table, slot), uniqueIndexSql(table, seats)])
    expect((tx as { savepoint: ReturnType<typeof vi.fn> }).savepoint).toHaveBeenCalledTimes(2)
  })

  it("lists a field whose index can't be built, undoes only that, and carries on", async () => {
    const tooLong = Object.assign(new Error("index row size exceeds btree maximum"), { code: "54000" })
    const { tx, statements, rolledBack } = fakeTx((sql) => {
      if (sql === uniqueIndexSql(table, slot)) throw tooLong
      return []
    })
    expect(await addUniqueIndexes(tx, tables)).toEqual(["bookings.slotAt"])
    expect(rolledBack).toEqual([uniqueIndexSql(table, slot)])
    expect(statements.at(-1)).toBe(uniqueIndexSql(table, seats))
  })

  it("looks for an existing index in the current schema only", async () => {
    const { tx, statements } = fakeTx()
    await addUniqueIndexes(tx, tables)
    expect(statements[0]).toMatch(/where relname = 'appxprompt_uq_[0-9a-f]{16}' and relnamespace = current_schema\(\)::regnamespace$/)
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

  it("prefers the index that was hit over the detail", () => {
    const hit = { code: "23505", constraint_name: uniqueIndexName(table, seats), detail: "Key (slot_at)=(x) already exists." }
    expect(uniqueViolation(hit, table)).toEqual({ field: "seats" })
    // A server whose messages aren't in English still names the index.
    expect(uniqueViolation({ code: "23505", constraint_name: uniqueIndexName(table, slot), detail: "Schlüssel (slot_at)=(x) existiert bereits." }, table)).toEqual({
      field: "slotAt",
    })
    expect(uniqueViolation({ code: "23505", constraint_name: uniqueIndexName(table, slot) }, table)).toEqual({ field: "slotAt" })
  })

  it("falls back to the detail for an index that isn't one of the app's", () => {
    expect(uniqueViolation({ code: "23505", constraint_name: "app_bookings_pkey", detail: "Key (id)=(b1) already exists." }, table)).toBeNull()
    expect(uniqueViolation({ code: "23505", constraint_name: "someone_elses", detail: "Key (seats)=(2) already exists." }, table)).toEqual({ field: "seats" })
    expect(uniqueViolation({ code: "23503", constraint_name: uniqueIndexName(table, slot) }, table)).toBeNull()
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
