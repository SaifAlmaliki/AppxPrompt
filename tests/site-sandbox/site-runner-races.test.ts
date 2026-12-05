import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SITE_PREVIEW_LIMITS } from "@/lib/site-sandbox/runner"
import { setup, T0 } from "./site-runner-fakes"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const MIN = 60_000
const SELFCHECK_TIMEOUT_MS = 10_000
const { sessionMs, extendByMs, startClaimMs } = SITE_PREVIEW_LIMITS
const openA = { projectId: A, userId: 7, plan: "pro" as const }

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("the platform ceiling", () => {
  it("counts a start in flight, so another project answers busy without charging", async () => {
    const t = setup({ maxRunning: 1, holdCreate: true })
    expect((await t.runner.open(openA)).state).toBe("starting")
    await t.tick()
    expect(await t.runner.open({ projectId: B, userId: 8, plan: "pro" })).toEqual({ state: "busy" })
    expect(await t.projectUsage(B)).toBe(0)
    expect(t.userUsage(8)).toBe(0)
    expect(t.created).toHaveLength(1)
    expect((await t.state.get(B))?.startingUntil).toBeNull()
    t.releaseCreate(0)
    await t.settle()
  })

  it("doesn't count the caller's own claim", async () => {
    const t = setup({ maxRunning: 1 })
    expect((await t.runner.open(openA)).state).toBe("starting")
    await t.settle()
    expect((await t.runner.open(openA)).state).toBe("running")
  })
})

describe("a start and its claim", () => {
  it("doesn't save once its claim was taken over: it discards its VM and refunds what it didn't use", async () => {
    const t = setup({ holdCreate: true })
    await t.runner.open(openA)
    await t.tick()
    t.advance(startClaimMs + 1_000)
    expect((await t.runner.open(openA)).state).toBe("starting")
    await t.tick()
    const claim2 = (await t.state.get(A))!.startingUntil!
    expect(t.created).toHaveLength(2)
    expect(await t.projectUsage(A)).toBe(2 * sessionMs)

    t.releaseCreate(0)
    await t.tick()
    const [first] = [...t.handles.values()]
    expect(first.stops).toBe(1)
    expect(first.deletes).toBe(1)
    const row = (await t.state.get(A))!
    expect(row.sandboxId).toBeNull()
    expect(row.startingUntil?.getTime()).toBe(claim2.getTime())
    // The first VM ran from its create until it was discarded.
    const firstRan = startClaimMs + 1_000
    expect(await t.projectUsage(A)).toBe(sessionMs + firstRan)
    expect(t.userUsage(7)).toBe(sessionMs + firstRan)
    expect(row.failureCount).toBe(0)

    t.releaseCreate(1)
    await t.settle()
    const second = [...t.handles.values()][1]
    const status = await t.runner.open(openA)
    expect(status.state).toBe("running")
    if (status.state === "running") expect(status.url).toContain(second.name)
    expect(second.stops).toBe(0)
    expect(await t.projectUsage(A)).toBe(sessionMs + firstRan)
  })

  it("leaves a newer claim in place when a stale start fails", async () => {
    const t = setup({ holdCreate: true })
    await t.runner.open(openA)
    await t.tick()
    t.advance(startClaimMs + 1_000)
    await t.runner.open(openA)
    await t.tick()
    const claim2 = (await t.state.get(A))!.startingUntil!

    const ok = t.selfcheck.answer
    t.selfcheck.answer = { body: "null" }
    t.releaseCreate(0)
    await t.tick()
    expect([...t.handles.values()][0].stops).toBe(1)
    expect((await t.state.get(A))!.startingUntil?.getTime()).toBe(claim2.getTime())
    // The failure belonged to a claim that was already gone, so it isn't counted against the newer start.
    expect((await t.state.get(A))!.failureCount).toBe(0)
    expect((await t.runner.open(openA)).state).toBe("starting")
    expect(t.created).toHaveLength(2)

    t.selfcheck.answer = ok
    t.releaseCreate(1)
    await t.settle()
    expect((await t.runner.open(openA)).state).toBe("running")
    expect(await t.projectUsage(A)).toBe(sessionMs + startClaimMs + 1_000)
  })

  it("ends the health wait in time for the self-check to finish before the claim runs out", async () => {
    const t = setup({ neverHealthy: true, createTakesMs: 60_000 })
    await t.runner.open(openA)
    await t.settle()
    const probes = t.fetchCalls.filter((call) => call.url.endsWith("/appx-internal/health"))
    expect(probes.length).toBeGreaterThan(0)
    for (const probe of probes) expect(probe.at).toBeLessThanOrEqual(T0 + startClaimMs - SELFCHECK_TIMEOUT_MS)
    expect([...t.handles.values()][0].deletes).toBe(1)
    expect(await t.projectUsage(A)).toBe(t.now() - T0)
  })

  it("is ended by stop: the start discards its VM and refunds", async () => {
    const t = setup({ holdCreate: true })
    await t.runner.open(openA)
    await t.tick()
    await t.runner.stop(A)
    expect((await t.state.get(A))!.startingUntil).toBeNull()
    t.releaseCreate(0)
    await t.settle()
    const handle = [...t.handles.values()][0]
    expect(handle.stops).toBe(1)
    expect(handle.deletes).toBe(1)
    expect((await t.state.get(A))!.sandboxId).toBeNull()
    expect(await t.projectUsage(A)).toBe(0)
    expect(t.userUsage(7)).toBe(0)
  })

  it("discards its VM when the project was deleted meanwhile", async () => {
    const t = setup({ holdCreate: true })
    await t.runner.open(openA)
    await t.tick()
    t.state.rows.delete(A)
    t.releaseCreate(0)
    await t.settle()
    const handle = [...t.handles.values()][0]
    expect(handle.stops).toBe(1)
    expect(handle.deletes).toBe(1)
    expect(t.state.rows.has(A)).toBe(false)
    expect(t.userUsage(7)).toBe(0)
  })
})

describe("extending", () => {
  it("extends once and charges once when two opens near the deadline race", async () => {
    const t = setup()
    await t.runner.open(openA)
    await t.settle()
    const handle = [...t.handles.values()][0]
    const deadline = (await t.state.get(A))!.deadlineAt!.getTime()
    t.advance(sessionMs - 4 * MIN)
    const [a, b] = await Promise.all([t.runner.open(openA), t.runner.open(openA)])
    expect([a.state, b.state]).toEqual(["running", "running"])
    expect(handle.extended).toEqual([extendByMs])
    expect((await t.state.get(A))!.deadlineAt!.getTime()).toBe(deadline + extendByMs)
    expect(await t.projectUsage(A)).toBe(sessionMs + extendByMs)
    expect(t.userUsage(7)).toBe(sessionMs + extendByMs)
  })

  it("puts the deadline back when the platform refuses the extension", async () => {
    const t = setup()
    await t.runner.open(openA)
    await t.settle()
    const handle = [...t.handles.values()][0]
    handle.extendTimeout = async () => {
      throw new Error("over the plan's limit")
    }
    const deadline = (await t.state.get(A))!.deadlineAt!.getTime()
    t.advance(sessionMs - 4 * MIN)
    await t.runner.open(openA)
    expect((await t.state.get(A))!.deadlineAt!.getTime()).toBe(deadline)
    expect(await t.projectUsage(A)).toBe(sessionMs)
  })
})

describe("refunds across UTC midnight", () => {
  it("gives unused time back to the day it was charged, leaving the new day's charge intact", async () => {
    const t = setup()
    t.setNow(Date.UTC(2026, 0, 1, 23, 55))
    await t.runner.open(openA)
    await t.settle()
    t.setNow(Date.UTC(2026, 0, 2, 0, 1))
    await t.runner.open({ projectId: B, userId: 7, plan: "pro" })
    await t.settle()
    t.setNow(Date.UTC(2026, 0, 2, 0, 2))
    await t.runner.stop(A)
    const row = (await t.state.get(A))!
    expect(row.usageDay).toBe("2026-01-01")
    expect(row.usageMs).toBe(7 * MIN)
    expect(t.userUsage(7, "2026-01-01")).toBe(7 * MIN)
    expect(t.userUsage(7, "2026-01-02")).toBe(sessionMs)
  })

  it("ignores a refund for another day than the project's counted one", async () => {
    const t = setup()
    t.state.rows.set(A, {
      userId: 7, sandboxId: null, domain: null, startingUntil: null, sessionStartedAt: null, deadlineAt: null, usageDay: "2026-01-02", usageMs: sessionMs,
      failureCount: 0, lastFailedAt: null,
    })
    expect(await t.state.addProjectUsage(A, -3 * MIN, "2026-01-01")).toBe(sessionMs)
    expect((await t.state.get(A))!.usageDay).toBe("2026-01-02")
  })
})
