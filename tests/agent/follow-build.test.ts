import { afterEach, describe, expect, it, vi } from "vitest"

const selects: unknown[][] = []
const updates: unknown[][] = []

function chain(rows: unknown[]) {
  const link: Record<string, unknown> = {}
  for (const name of ["from", "where", "orderBy", "limit", "set", "returning", "innerJoin"]) link[name] = () => link
  link.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(rows).then(resolve, reject)
  return link
}

vi.mock("@/db", () => ({
  db: {
    select: () => chain(selects.shift() ?? []),
    update: () => chain(updates.shift() ?? []),
    delete: () => chain([]),
    insert: () => chain([]),
    // Another reader took the lease, so this one's events can't be saved.
    transaction: vi.fn(async () => false),
  },
  buildEvents: {},
  builds: {},
  projects: {},
  screens: {},
}))
vi.mock("@/lib/jobs", () => ({
  getJobRun: vi.fn(async (id: string) => ({ id, status: "failed", error: "No complete response within 300 seconds." })),
  startJobRun: vi.fn(),
}))
vi.mock("@/lib/agent/builder", () => ({ prepareScreens: vi.fn() }))
vi.mock("@/lib/billing/credits", () => ({ refundCharge: vi.fn(), refundUnfinishedBuild: vi.fn(async () => 0) }))
vi.mock("@/lib/i18n/server", () => ({ chatLocale: () => "en", translatorFor: () => (key: string) => key }))
vi.mock("@/lib/server-routes/gate", () => ({ ifIntegrations: async () => [] }))
vi.mock("@/lib/server-routes/store", () => ({ failWaitingServerRoutes: vi.fn(), prepareServerRoutes: vi.fn() }))

import { followBuild } from "@/lib/agent/builds"

afterEach(() => {
  vi.restoreAllMocks()
  selects.length = 0
  updates.length = 0
})

describe("followBuild", () => {
  it("keeps following when another reader fails the stopped build first", async () => {
    let now = 0
    vi.spyOn(Date, "now").mockImplementation(() => (now += 11_000))

    selects.push(
      [], // no events yet
      [{ id: "b1", projectId: "p1", status: "active", jobId: "job1", updatedAt: new Date() }], // the build, for reconciling
      [{ chatLanguage: null }], // the project's chat language, in failBuild
      [
        { seq: 1, event: { type: "error", message: "buildStopped" } },
        { seq: 2, event: { type: "done" } },
      ] // what the other reader saved
    )
    updates.push([{ id: "b1", projectId: "p1", status: "active" }], [], [])

    const events = []
    for await (const event of followBuild("b1")) events.push(event)

    expect(events).toEqual([
      { type: "error", message: "buildStopped" },
      { type: "done" },
    ])
  })
})
