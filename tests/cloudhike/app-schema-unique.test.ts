import { describe, expect, it } from "vitest"

import { appTables, duplicateValuesSql, uniqueIndexName, uniqueIndexSql } from "@/lib/cloudhike/app-schema"

describe("unique fields in the app schema", () => {
  it("makes only string and number fields unique, with an index of their own", () => {
    const tables = appTables([
      {
        name: "bookings",
        typeName: "Booking",
        items: [],
        fields: [
          { name: "slot", type: "string", unique: true },
          { name: "seats", type: "number", unique: true },
          { name: "tags", type: "string[]", unique: true },
          { name: "done", type: "boolean", unique: true },
          { name: "note", type: "string" },
        ],
      },
    ])
    const t = tables.get("bookings")!
    expect(t.columns.filter((c) => c.unique).map((c) => c.field)).toEqual(["slot", "seats"])
    expect(uniqueIndexName(t, t.columns[0])).toMatch(/^appxprompt_uq_[0-9a-f]{16}$/)
    expect(uniqueIndexName(t, t.columns[0])).not.toBe(uniqueIndexName(t, t.columns[1]))
    expect(uniqueIndexSql(t, t.columns[0])).toBe(`create unique index if not exists "${uniqueIndexName(t, t.columns[0])}" on "app_bookings" ("slot")`)
    expect(duplicateValuesSql(t, t.columns[0])).toContain(`where "slot" is not null group by "slot" having count(*) > 1`)
    expect(duplicateValuesSql(t, t.columns[0])).toBe(`select 1 from "app_bookings" where "slot" is not null group by "slot" having count(*) > 1 limit 1`)
  })

  it("leaves a field without unique, or with unique off, as it was", () => {
    const t = appTables([
      { name: "habits", typeName: "Habit", items: [], fields: [{ name: "title", type: "string" }, { name: "streak", type: "number", unique: false }] },
    ]).get("habits")!
    expect(t.columns.map((c) => c.unique)).toEqual([false, false])
  })
})
