import { describe, expect, it, vi } from "vitest"

vi.mock("@openai/agents", () => ({ Agent: class {}, assistant: vi.fn(), run: vi.fn(), user: vi.fn() }))
vi.mock("@/db", () => ({ db: {}, messages: {}, projects: {}, screens: {} }))
vi.mock("@/lib/agent/changes", () => ({ mergePlan: vi.fn() }))
vi.mock("@/lib/agent/components", () => ({ generateComponents: vi.fn(), writeComponent: vi.fn() }))
vi.mock("@/lib/agent/config", () => ({ BUILDER_MODEL: "test", configureAgents: vi.fn() }))
vi.mock("@/lib/agent/foundation", () => ({ changeCollections: vi.fn(), generateFoundation: vi.fn() }))
vi.mock("@/lib/agent/instructions", () => ({ BUILDER_INSTRUCTIONS: "", builderPrompt: vi.fn() }))
vi.mock("@/lib/agent/builds", () => ({ BuildLostError: class extends Error {} }))
vi.mock("@/lib/agent/validate-screen", () => ({ fatalScreenProblem: vi.fn(), screenProblems: vi.fn(), visibleCode: vi.fn() }))
vi.mock("@/lib/billing/credits", () => ({ refundUnfinishedBuild: vi.fn() }))
vi.mock("@/lib/cloudhike/backend", () => ({ isBackendLinked: vi.fn(), setUpBackend: vi.fn() }))
vi.mock("@/lib/imagekit", () => ({ fillGeneratedImages: vi.fn(), hasGeneratedImages: vi.fn() }))

const { stepTime } = await import("@/lib/agent/builder")

describe("stepTime", () => {
  it("stops the work when the step's time is up", async () => {
    const { signal, timeLeftMs } = stepTime({ signal: new AbortController().signal }, 20)
    expect(signal.aborted).toBe(false)
    expect(timeLeftMs()).toBeLessThanOrEqual(20)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(signal.aborted).toBe(true)
    expect(timeLeftMs()).toBeLessThan(0)
  })

  it("stops the work with the build's own reason when another execution takes over", () => {
    const takeover = new AbortController()
    const { signal } = stepTime({ signal: takeover.signal }, 60_000)
    const lost = new Error("Another execution took over this build.")
    takeover.abort(lost)
    expect(signal.aborted).toBe(true)
    expect(signal.reason).toBe(lost)
  })

  it("gives a step the time Jobs allows, less a margin to answer", () => {
    const { timeLeftMs } = stepTime({ signal: new AbortController().signal })
    expect(timeLeftMs()).toBeGreaterThan(280_000)
    expect(timeLeftMs()).toBeLessThanOrEqual(285_000)
  })
})
