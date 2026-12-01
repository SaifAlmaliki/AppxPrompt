import { beforeEach, describe, expect, it, vi } from "vitest"

// The step's time runs out while the model is answering, which stops the call.
let step = new AbortController()
const run = vi.fn(async (_agent: unknown, _input: unknown, options?: { signal?: AbortSignal }) => {
  step.abort(new Error("The step ran out of time."))
  options?.signal?.throwIfAborted()
  throw new Error("The model answered with something unusable.")
})
vi.mock("@openai/agents", () => ({ Agent: class {}, assistant: vi.fn(), run, user: vi.fn() }))
vi.mock("@/lib/agent/config", () => ({ BUILDER_MODEL: "test", configureAgents: vi.fn() }))
vi.mock("@/lib/agent/instructions", () => ({
  BUILDER_INSTRUCTIONS: "",
  COMPONENT_INSTRUCTIONS: "",
  COMPONENT_LIBRARY_INSTRUCTIONS: "",
  DATA_CHANGE_INSTRUCTIONS: "",
  FOUNDATION_INSTRUCTIONS: "",
  builderPrompt: vi.fn(),
  componentLibraryPrompt: vi.fn(),
  componentPrompt: vi.fn(),
  dataChangePrompt: vi.fn(),
  foundationPrompt: vi.fn(),
}))
vi.spyOn(console, "error").mockImplementation(() => {})

const { generateFoundation, changeCollections } = await import("@/lib/agent/foundation")
const { generateComponents, writeComponent } = await import("@/lib/agent/components")

const plan = {
  design: { mode: "light", primaryColor: "#111111", accentColor: "#222222", backgroundColor: "#ffffff" },
  collections: [{ name: "items", typeName: "Item", fields: [], items: [], shared: false }],
  components: [],
} as never

beforeEach(() => {
  run.mockClear()
  step = new AbortController()
})

describe("when a step runs out of time", () => {
  const stopped = () => step.signal

  it("nothing is tried once the time is already up", async () => {
    step.abort()
    await generateFoundation(plan, { signal: step.signal })
    expect(run).not.toHaveBeenCalled()
  })

  it("the foundation stops trying and falls back to the plan's theme", async () => {
    const foundation = await generateFoundation(plan, { signal: stopped() })
    expect(run).toHaveBeenCalledTimes(1)
    expect(foundation.collections).toEqual([])
    expect(foundation.themePackage.themes.length).toBeGreaterThan(0)
  })

  it("a data change stops trying and keeps the data as it was", async () => {
    expect(await changeCollections(plan, "add a field", { signal: stopped() })).toEqual((plan as { collections: unknown }).collections)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("the shared components stop trying", async () => {
    expect(await generateComponents(plan, { signal: stopped() })).toEqual([])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("a component change stops trying and isn't saved", async () => {
    expect(await writeComponent(plan, { name: "Card", purpose: "A card" }, null, "make it blue", { signal: stopped() })).toBeNull()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("each call is given the signal", async () => {
    const signal = stopped()
    await generateFoundation(plan, { signal })
    expect(run.mock.calls[0][2]).toMatchObject({ signal })
  })
})

describe("without a time limit", () => {
  it("still tries twice", async () => {
    await generateFoundation(plan)
    expect(run).toHaveBeenCalledTimes(2)
  })
})
