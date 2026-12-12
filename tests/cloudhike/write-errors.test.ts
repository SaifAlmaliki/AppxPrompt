import { describe, expect, it, vi } from "vitest"

import { RecordInputError, appTables } from "@/lib/cloudhike/app-schema"
import { RecordConflictError, deviceOwner, insertRecord, updateRecord } from "@/lib/cloudhike/gateway"

vi.mock("@/db", () => ({ db: {}, projectBackends: {}, projects: {} }))

const table = appTables([
  { name: "bookings", typeName: "Booking", items: [], fields: [{ name: "slot", type: "string", unique: true }, { name: "note", type: "string" }] },
]).get("bookings")!
const owner = deviceOwner("a".repeat(64))

/** A client whose count query finds no records and whose insert or update rejects with `error`. */
function failingClient(error: unknown) {
  function client(first: unknown, ...values: unknown[]) {
    if (!Array.isArray(first) || !("raw" in first)) return { helper: first }
    const text = (first as unknown as string[]).join("?")
    if (text.includes("count(*)")) return Promise.resolve([{ count: 0 }])
    if (/^\s*(insert|update)/.test(text)) return Promise.reject(error)
    return { fragment: text, values }
  }
  return client as never
}

const taken = { code: "23505", detail: "Key (slot)=(x) already exists." }

describe("a write that hits a unique index", () => {
  it("throws RecordConflictError with the field from insertRecord", async () => {
    const thrown = await insertRecord(failingClient(taken), table, "id1", owner, { slot: "x" }).catch((error) => error)
    expect(thrown).toBeInstanceOf(RecordConflictError)
    expect(thrown.field).toBe("slot")
    expect(thrown.message).toBe("This bookings record already has that slot, such as a time that was just taken.")
  })

  it("throws RecordConflictError with the field from updateRecord", async () => {
    const thrown = await updateRecord(failingClient(taken), table, "id1", owner, { slot: "x" }).catch((error) => error)
    expect(thrown).toBeInstanceOf(RecordConflictError)
    expect(thrown.field).toBe("slot")
  })

  it("still turns a missing link into RecordInputError", async () => {
    const thrown = await insertRecord(failingClient({ code: "23503" }), table, "id1", owner, { note: "y" }).catch((error) => error)
    expect(thrown).toBeInstanceOf(RecordInputError)
  })

  it("passes any other failure through as it was", async () => {
    const other = Object.assign(new Error("connection lost"), { code: "08006" })
    await expect(insertRecord(failingClient(other), table, "id1", owner, { note: "y" })).rejects.toBe(other)
    const unplaced = { code: "23505", detail: "Key (id)=(id1) already exists." }
    await expect(insertRecord(failingClient(unplaced), table, "id1", owner, { note: "y" })).rejects.toBe(unplaced)
  })
})
