import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SITE_PREVIEW_LIMITS } from "@/lib/site-sandbox/runner"
import { setup, T0 } from "./site-runner-fakes"

const P = "11111111-1111-4111-8111-111111111111"
const input = { projectId: P, userId: 7, plan: "pro" as const }
const { sessionMs, failureBackoffMs, maxFailedStarts } = SITE_PREVIEW_LIMITS
const REFUSED = { body: "null" }

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Opens, lets the start fail, and checks it did. */
async function failOnce(t: ReturnType<typeof setup>, open = input) {
  expect((await t.runner.open(open)).state).toBe("starting")
  await t.settle()
  expect((await t.state.get(P))?.sandboxId).toBeNull()
}

describe("a failed start", () => {
  it("backs off: an open within the backoff answers unavailable and creates nothing", async () => {
    const t = setup({ selfcheckAnswer: REFUSED })
    await failOnce(t)
    expect(failureBackoffMs).toBe(30_000)
    expect(await t.runner.open(input)).toEqual({ state: "unavailable" })
    t.advance(failureBackoffMs - 1_000)
    expect(await t.runner.open(input)).toEqual({ state: "unavailable" })
    expect(t.created).toHaveLength(1)
    expect((await t.state.get(P))?.startingUntil).toBeNull()

    t.advance(2_000)
    await failOnce(t)
    expect(t.created).toHaveLength(2)
    // The second backoff is longer than the first.
    t.advance(failureBackoffMs + 1_000)
    expect(await t.runner.open(input)).toEqual({ state: "unavailable" })
    expect(t.created).toHaveLength(2)
    t.advance(failureBackoffMs)
    expect((await t.runner.open(input)).state).toBe("starting")
    await t.settle()
    expect(t.created).toHaveLength(3)
  })

  it("stops starting after three failures in a row, until the owner asks to retry", async () => {
    const t = setup({ selfcheckAnswer: REFUSED })
    expect(maxFailedStarts).toBe(3)
    for (let i = 0; i < maxFailedStarts; i++) {
      await failOnce(t)
      t.advance(10 * 60_000)
    }
    expect((await t.state.get(P))?.failureCount).toBe(3)
    t.advance(24 * 3_600_000)
    expect(await t.runner.open(input)).toEqual({ state: "unavailable" })
    expect(t.created).toHaveLength(3)

    expect((await t.runner.open({ ...input, retry: true })).state).toBe("starting")
    await t.settle()
    expect(t.created).toHaveLength(4)
    expect((await t.state.get(P))?.failureCount).toBe(1)
  })

  it("starts again at once when the owner retries during a backoff", async () => {
    const t = setup({ selfcheckAnswer: REFUSED })
    await failOnce(t)
    t.selfcheck.answer = { body: JSON.stringify({ egressBlocked: true, envKeys: 0 }) }
    expect((await t.runner.open({ ...input, retry: true })).state).toBe("starting")
    await t.settle()
    expect(t.created).toHaveLength(2)
    expect((await t.runner.open(input)).state).toBe("running")
  })

  it("resets the streak on a successful start", async () => {
    const t = setup({ selfcheckAnswer: REFUSED })
    await failOnce(t)
    t.advance(failureBackoffMs + 1_000)
    await failOnce(t)
    expect((await t.state.get(P))?.failureCount).toBe(2)
    t.advance(2 * failureBackoffMs + 1_000)
    t.selfcheck.answer = { body: JSON.stringify({ egressBlocked: true, envKeys: 0 }) }
    expect((await t.runner.open(input)).state).toBe("starting")
    await t.settle()
    const row = (await t.state.get(P))!
    expect(row.sandboxId).not.toBeNull()
    expect(row.failureCount).toBe(0)
    expect(row.lastFailedAt).toBeNull()
  })

  it("is charged only the VM time it used", async () => {
    const t = setup({ selfcheckAnswer: REFUSED, createTakesMs: 20_000 })
    await failOnce(t)
    expect(await t.projectUsage(P)).toBe(20_000)
    expect(t.userUsage(7)).toBe(20_000)
  })

  it("is charged the health wait when the VM never became healthy", async () => {
    const t = setup({ neverHealthy: true })
    await failOnce(t)
    const used = t.now() - T0
    expect(used).toBeGreaterThanOrEqual(SITE_PREVIEW_LIMITS.startWaitMs)
    expect(used).toBeLessThan(sessionMs)
    expect(await t.projectUsage(P)).toBe(used)
    expect(t.userUsage(7)).toBe(used)
  })

  it("is charged nothing when no VM was created, and still backs off", async () => {
    const t = setup({ createTakesMs: 5_000 })
    t.createFailure.on = true
    await failOnce(t)
    expect(await t.projectUsage(P)).toBe(0)
    expect(t.userUsage(7)).toBe(0)
    expect(await t.runner.open(input)).toEqual({ state: "unavailable" })
    expect(t.created).toHaveLength(1)
  })

  it("logs a fixed reason, with no project, VM name or secret in it", async () => {
    const t = setup({ createTakesMs: 5_000 })
    t.createFailure.on = true
    await failOnce(t)
    const calls = vi.mocked(console.warn).mock.calls
    expect(calls).toContainEqual(["[site-sandbox] a start failed: creating the VM"])
    expect(JSON.stringify(calls)).not.toMatch(/11111111|site-1111|refused/)
  })

  it("doesn't count a start that stop ended as a failure", async () => {
    const t = setup({ holdCreate: true })
    await t.runner.open(input)
    await t.tick()
    await t.runner.stop(P)
    t.releaseCreate(0)
    await t.settle()
    expect((await t.state.get(P))?.failureCount).toBe(0)
    expect((await t.runner.open(input)).state).toBe("starting")
    t.releaseCreate(1)
    await t.settle()
  })
})

describe("a slow health probe", () => {
  it("keeps a running VM when one probe times out and the next answers", async () => {
    const t = setup()
    await t.runner.open(input)
    await t.settle()
    const [handle] = [...t.handles.values()]
    handle.slowHealthProbes = 1
    const status = await t.runner.open(input)
    expect(status.state).toBe("running")
    if (status.state === "running") expect(status.url).toContain(handle.name)
    expect(handle.stops).toBe(0)
    expect(t.created).toHaveLength(1)
  })

  it("replaces the VM when the retry times out too", async () => {
    const t = setup()
    await t.runner.open(input)
    await t.settle()
    const [handle] = [...t.handles.values()]
    handle.slowHealthProbes = 2
    expect((await t.runner.open(input)).state).toBe("starting")
    await t.settle()
    expect(handle.stops).toBe(1)
    expect(t.created).toHaveLength(2)
  })
})
