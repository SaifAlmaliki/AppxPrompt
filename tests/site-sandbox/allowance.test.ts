import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PLANS } from "@/lib/plans"
import { SITE_PREVIEW_LIMITS } from "@/lib/site-sandbox/runner"
import { setup } from "./site-runner-fakes"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const MIN = 60_000
const { sessionMs, extendByMs } = SITE_PREVIEW_LIMITS

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Gives the project a row with today's usage, as earlier sessions would have left it. */
function seedProject(t: ReturnType<typeof setup>, projectId: string, userId: number, usageMs: number) {
  t.state.rows.set(projectId, {
    userId, sandboxId: null, domain: null, startingUntil: null, sessionStartedAt: null, deadlineAt: null, usageDay: t.day(), usageMs,
  })
}

describe("the plans' preview allowances", () => {
  it("are 45 minutes on Free and 3 h per project, 5 h per person on Pro", () => {
    expect(PLANS.free.sitePreviewDailyMs).toEqual({ project: 45 * MIN, user: 45 * MIN })
    expect(PLANS.pro.sitePreviewDailyMs).toEqual({ project: 3 * 3_600_000, user: 5 * 3_600_000 })
  })
})

describe("starting a session", () => {
  it("charges a whole session to the project and to the person", async () => {
    const t = setup()
    await t.runner.open({ projectId: A, userId: 7, plan: "free" })
    expect(await t.projectUsage(A)).toBe(sessionMs)
    expect(t.userUsage(7)).toBe(sessionMs)
  })

  it("pauses at the project allowance with resumesAt at the next UTC midnight and refunds the charge", async () => {
    const t = setup()
    t.setNow(Date.UTC(2026, 0, 1, 23, 59, 30))
    const allowance = PLANS.free.sitePreviewDailyMs.project
    seedProject(t, A, 7, allowance - sessionMs + 1)
    const status = await t.runner.open({ projectId: A, userId: 7, plan: "free" })
    expect(status).toEqual({ state: "paused", reason: "project", resumesAt: "2026-01-02T00:00:00.000Z" })
    expect(await t.projectUsage(A)).toBe(allowance - sessionMs + 1)
    expect(t.userUsage(7)).toBe(0)
    expect(t.created).toHaveLength(0)
    expect((await t.state.get(A))?.startingUntil).toBeNull()
  })

  it("starts at exactly the allowance", async () => {
    const t = setup()
    seedProject(t, A, 7, PLANS.free.sitePreviewDailyMs.project - sessionMs)
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "free" })).state).toBe("starting")
  })

  it("pauses on the user allowance across two projects", async () => {
    const t = setup()
    const allowance = PLANS.pro.sitePreviewDailyMs.user
    await t.state.addUserUsage(7, allowance - 2 * sessionMs + 1, t.day())
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "pro" })).state).toBe("starting")
    await t.settle()
    const status = await t.runner.open({ projectId: B, userId: 7, plan: "pro" })
    expect(status).toEqual({ state: "paused", reason: "user", resumesAt: "2026-01-02T00:00:00.000Z" })
    expect(await t.projectUsage(B)).toBe(0)
    expect(t.userUsage(7)).toBe(allowance - sessionMs + 1)
    expect(t.created).toHaveLength(1)
    expect((await t.state.get(B))?.startingUntil).toBeNull()
  })

  it("answers busy at the platform ceiling without charging", async () => {
    const t = setup({ maxRunning: 1 })
    await t.runner.open({ projectId: A, userId: 7, plan: "pro" })
    await t.settle()
    const before = t.userUsage(7)
    expect(await t.runner.open({ projectId: B, userId: 8, plan: "pro" })).toEqual({ state: "busy" })
    expect(await t.projectUsage(B)).toBe(0)
    expect(t.userUsage(8)).toBe(0)
    expect(t.userUsage(7)).toBe(before)
    expect(t.created).toHaveLength(1)
    expect((await t.state.get(B))?.startingUntil).toBeNull()
  })

  it("counts the usage day in UTC and starts afresh the next day", async () => {
    const t = setup()
    t.setNow(Date.UTC(2026, 0, 1, 23, 50))
    seedProject(t, A, 7, PLANS.free.sitePreviewDailyMs.project)
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "free" })).state).toBe("paused")
    t.setNow(Date.UTC(2026, 0, 2, 0, 0, 1))
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "free" })).state).toBe("starting")
    expect(await t.projectUsage(A)).toBe(sessionMs)
  })
})

describe("extending a running session", () => {
  async function running(t: ReturnType<typeof setup>, plan: "free" | "pro" = "pro") {
    await t.runner.open({ projectId: A, userId: 7, plan })
    await t.settle()
    expect((await t.runner.open({ projectId: A, userId: 7, plan })).state).toBe("running")
    return [...t.handles.values()][0]
  }

  it("extends a running VM near its deadline and charges both allowances", async () => {
    const t = setup()
    const handle = await running(t)
    const deadline = (await t.state.get(A))!.deadlineAt!.getTime()
    t.advance(sessionMs - 4 * MIN)
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "pro" })).state).toBe("running")
    expect(handle.extended).toEqual([extendByMs])
    expect((await t.state.get(A))!.deadlineAt!.getTime()).toBe(deadline + extendByMs)
    expect(await t.projectUsage(A)).toBe(sessionMs + extendByMs)
    expect(t.userUsage(7)).toBe(sessionMs + extendByMs)
  })

  it("does not extend while there is plenty of time", async () => {
    const t = setup()
    const handle = await running(t)
    t.advance(MIN)
    await t.runner.open({ projectId: A, userId: 7, plan: "pro" })
    expect(handle.extended).toEqual([])
  })

  it("does not extend past maxSessionMs or over the allowance", async () => {
    const t = setup()
    const handle = await running(t)
    const row = (await t.state.get(A))!
    await t.state.saveStarted(A, {
      sandboxId: row.sandboxId!,
      domain: row.domain!,
      sessionStartedAt: new Date(t.now() - SITE_PREVIEW_LIMITS.maxSessionMs + MIN),
      deadlineAt: new Date(t.now() + MIN),
    })
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "pro" })).state).toBe("running")
    expect(handle.extended).toEqual([])
    expect(await t.projectUsage(A)).toBe(sessionMs)
    expect(t.userUsage(7)).toBe(sessionMs)
  })

  it("does not extend over the project allowance, and gives the charge back", async () => {
    const t = setup()
    const handle = await running(t, "free")
    const allowance = PLANS.free.sitePreviewDailyMs.project
    t.state.rows.set(A, { ...t.state.rows.get(A)!, usageMs: allowance - MIN })
    t.advance(sessionMs - 4 * MIN)
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "free" })).state).toBe("running")
    expect(handle.extended).toEqual([])
    expect(await t.projectUsage(A)).toBe(allowance - MIN)
    expect(t.userUsage(7)).toBe(sessionMs)
  })

  it("does not extend over the user allowance, and gives both charges back", async () => {
    const t = setup()
    const handle = await running(t, "free")
    const allowance = PLANS.free.sitePreviewDailyMs.user
    await t.state.addUserUsage(7, allowance - MIN - sessionMs, t.day())
    t.advance(sessionMs - 4 * MIN)
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "free" })).state).toBe("running")
    expect(handle.extended).toEqual([])
    expect(await t.projectUsage(A)).toBe(sessionMs)
    expect(t.userUsage(7)).toBe(allowance - MIN)
  })

  it("gives the charge back when the platform refuses the extension", async () => {
    const t = setup()
    const handle = await running(t)
    handle.extendTimeout = async () => {
      throw new Error("over the plan's limit")
    }
    t.advance(sessionMs - 4 * MIN)
    expect((await t.runner.open({ projectId: A, userId: 7, plan: "pro" })).state).toBe("running")
    expect(await t.projectUsage(A)).toBe(sessionMs)
    expect(t.userUsage(7)).toBe(sessionMs)
  })
})
