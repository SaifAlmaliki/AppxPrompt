import { beforeEach, describe, expect, it, vi } from "vitest"

import type { AppTable } from "@/lib/cloudhike/app-schema"

const SLOT = "2026-12-05T10:00"

const state = vi.hoisted(() => ({ calls: [] as string[] }))

vi.mock("@/db", () => ({ db: {}, projectBackends: {}, projects: {} }))
vi.mock("@/lib/cloudhike/gateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cloudhike/gateway")>()
  const table: AppTable = {
    collection: "bookings",
    name: "app_bookings",
    shared: true,
    columns: [{ field: "slot", column: "slot", type: "string", references: null, unique: true }],
    items: [],
  }
  const conflict = () => new actual.RecordConflictError("This bookings record already has that slot, such as a time that was just taken.", "slot")
  return {
    ...actual,
    isRateLimited: () => false,
    getGatewayApp: async () => ({ sql: {}, tables: new Map([["bookings", table]]), env: {} }),
    ensureAppDatabase: async () => {},
    insertRecord: async () => {
      state.calls.push("insert")
      throw conflict()
    },
    updateRecord: async () => {
      state.calls.push("update")
      throw conflict()
    },
  }
})
vi.mock("@/lib/services/server-key", () => ({ verifyServerKey: async () => false }))
vi.mock("@/lib/storage", () => ({ safeFileName: (name: string) => name }))

import { PATCH, POST } from "@/app/api/apps/[projectId]/[...path]/route"

const PROJECT = "11111111-1111-4111-8111-111111111111"

function request(path: string, body: unknown, method = "POST") {
  return new Request(`http://x/api/apps/${PROJECT}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-device-id": "a".repeat(64) },
    body: JSON.stringify(body),
  }) as never
}

const ctx = (path: string) => ({ params: Promise.resolve({ projectId: PROJECT, path: path.split("/").filter(Boolean) }) })

beforeEach(() => {
  state.calls = []
})

describe("the gateway's answer to a taken unique value", () => {
  it("answers 409 with the field when adding a record", async () => {
    const response = await POST(request("/collections/bookings", { slot: SLOT }), ctx("/collections/bookings"))
    expect(state.calls).toEqual(["insert"])
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body).toEqual({ message: expect.stringContaining("slot"), code: "unique", field: "slot" })
    expect(JSON.stringify(body)).not.toContain(SLOT)
  })

  it("answers 409 with the field when changing a record", async () => {
    const response = await PATCH(request("/collections/bookings/b1", { slot: SLOT }, "PATCH"), ctx("/collections/bookings/b1"))
    expect(state.calls).toEqual(["update"])
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body).toEqual({ message: expect.stringContaining("slot"), code: "unique", field: "slot" })
    expect(JSON.stringify(body)).not.toContain(SLOT)
  })
})
