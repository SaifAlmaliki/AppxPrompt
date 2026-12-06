import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Read when their modules load, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("APP_INTEGRATIONS", "")
  vi.stubEnv("TAVILY_API_KEY", "")
  vi.stubEnv("DEFAULT_SCREEN_COUNT", "")
})

const mocks = vi.hoisted(() => ({
  /** What each table's select returns. */
  rows: {} as Record<string, unknown[]>,
  /** Every insert and update, in order. */
  saved: [] as unknown[],
  /** What the model was asked, and what its tools answered. */
  calls: [] as object[],
  /** Each run's abort signal, to see after the turn whether the hard stop fired. */
  signals: [] as AbortSignal[],
  /** One entry per `run(...)`: the model responses of that run. */
  script: [] as Response[][],
  /** Resolved when a `hang` step is reached, so the test can then run the clock. */
  hung: Promise.resolve(),
  reachHang: () => {},
}))

/** `setTime` moves the clock to that moment; `hang` waits forever, like a stuck tool. */
type Step = { reasoning: string } | { text: string } | { call: string; args: unknown } | { setTime: number } | { hang: true }
type Response = Step[]

vi.mock("@openai/agents", () => {
  type Tool = { name: string; execute: (input: unknown, runContext: unknown) => Promise<string> }
  const raw = (data: object) => ({ type: "raw_model_stream_event", data })
  const chunk = (delta: object) => raw({ type: "model", event: { choices: [{ delta }] } })
  return {
    Agent: class {
      constructor(public config: { name: string; model: string; tools: Tool[] }) {}
    },
    assistant: (content: string) => ({ role: "assistant", content }),
    user: (content: string) => ({ role: "user", content }),
    tool: (config: object) => ({ type: "function", ...config }),
    run: async (
      agent: { config: { name: string; model: string; tools: Tool[] } },
      input: unknown,
      options: { stream: boolean; context: unknown; maxTurns: number; errorHandlers?: object; signal?: unknown }
    ) => {
      const responses = mocks.script.shift() ?? []
      const call = {
        agent: { name: agent.config.name, model: agent.config.model, tools: agent.config.tools.map((t) => t.name) },
        input: structuredClone(input),
        stream: options.stream,
        maxTurns: options.maxTurns,
        errorHandlers: Object.keys(options.errorHandlers ?? {}),
        signal: options.signal instanceof AbortSignal,
        toolOutputs: [] as unknown[],
      }
      mocks.calls.push(call)
      mocks.signals.push(options.signal as AbortSignal)
      let finish: () => void = () => {}
      const completed = new Promise<void>((resolve) => (finish = resolve))
      async function* events() {
        for (const response of responses) {
          yield raw({ type: "response_started" })
          const toolCalls: { call: string; args: unknown }[] = []
          for (const step of response) {
            if ("setTime" in step) vi.setSystemTime(step.setTime)
            else if ("hang" in step) {
              mocks.reachHang()
              await new Promise(() => {})
            } else if ("reasoning" in step) yield chunk({ reasoning: step.reasoning })
            else if ("text" in step) {
              yield chunk({ content: step.text })
              yield raw({ type: "output_text_delta", delta: step.text })
            } else {
              yield chunk({ tool_calls: [{ index: toolCalls.length, function: { name: step.call, arguments: "" } }] })
              toolCalls.push(step)
            }
          }
          yield raw({ type: "response_done" })
          for (const { call: name, args } of toolCalls) {
            const found = agent.config.tools.find((t) => t.name === name)!
            yield { type: "run_item_stream_event", name: "tool_called", item: { name } }
            const output = await found.execute(args, { context: options.context })
            call.toolOutputs.push({ name, output })
            yield { type: "run_item_stream_event", name: "tool_output", item: { name, output } }
          }
        }
        finish()
      }
      return { [Symbol.asyncIterator]: events, completed }
    },
  }
})

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { getTableName, is, SQL } = await import("drizzle-orm")
  const { PgDialect } = await import("drizzle-orm/pg-core")
  type Table = Parameters<typeof getTableName>[0]
  const dialect = new PgDialect()
  // Drizzle `sql` chunks become their text and params, so the snapshot shows the SQL that runs.
  const serialize = (value: unknown): unknown => {
    if (is(value, SQL)) {
      const { sql, params } = dialect.sqlToQuery(value)
      return { sql, params }
    }
    if (value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, serialize(inner)]))
    }
    return value
  }

  // The chain helper from tests/agent/follow-build.test.ts, answering by table.
  function chain(rows: () => unknown[], record?: (method: string, arg: unknown) => unknown[] | void) {
    let result: unknown[] | undefined
    const link: Record<string, unknown> = {}
    for (const name of ["from", "where", "orderBy", "limit", "values", "set", "returning", "innerJoin"]) {
      link[name] = (arg: unknown) => {
        result = record?.(name, arg) ?? result
        return link
      }
    }
    link.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
      Promise.resolve(result ?? rows()).then(resolve, reject)
    return link
  }

  return {
    ...schema,
    db: {
      select: () => {
        let table = ""
        return chain(
          () => mocks.rows[table] ?? [],
          (method, arg) => {
            if (method === "from") table = getTableName(arg as Table)
          }
        )
      },
      insert: (table: Table) => {
        const write = { op: "insert", table: getTableName(table), values: {} as Record<string, unknown> }
        mocks.saved.push(write)
        return chain(
          () => [],
          (method, arg) => {
            if (method === "values") write.values = serialize(arg) as Record<string, unknown>
            if (method === "returning") {
              const row = { id: `${write.table}-id-${mocks.saved.length}`, ...write.values }
              return [Object.fromEntries(Object.keys(arg as object).map((key) => [key, row[key as keyof typeof row]]))]
            }
          }
        )
      },
      update: (table: Table) => {
        const write = { op: "update", table: getTableName(table), set: {} as unknown, where: null as unknown }
        mocks.saved.push(write)
        return chain(
          () => [],
          (method, arg) => {
            if (method === "set") write.set = serialize(arg)
            if (method === "where") write.where = serialize(arg)
          }
        )
      },
    },
  }
})
vi.mock("@/lib/agent/config", () => ({ configureAgents: vi.fn(), DEFAULT_SCREEN_COUNT: 3, PLANNER_MODEL: "planner-model" }))
vi.mock("@/lib/cloudhike/backend", () => ({
  getBackendStatus: vi.fn(async () => ({
    available: true,
    accountConnected: false,
    state: "disconnected",
    services: [],
    dashboardUrl: null,
    error: null,
  })),
  setUpBackend: vi.fn(),
}))
vi.mock("@/lib/services/store", () => ({
  addServiceLesson: vi.fn(),
  getServiceNotes: vi.fn(),
  listServiceSummaries: vi.fn(async () => []),
  registerService: vi.fn(),
}))
vi.mock("@/lib/server-routes/store", () => ({ listServerRoutes: vi.fn(async () => []) }))

import type { Project } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import { runPlannerTurn } from "@/lib/agent/planner"
import { ProjectRun } from "@/lib/agent/runs"
import { PLANNER_HARD_STOP_MS, RETRY_MIN_TIME_MS } from "@/lib/agent/turn-budget"

import { MOBILE_PLAN } from "./fixtures"

const PROJECT_ID = "11111111-1111-4111-8111-111111111111"

const PROJECT: Project = {
  id: PROJECT_ID,
  userId: 7,
  title: "Habit tracker",
  prompt: "A habit tracker",
  platform: "ios-android",
  chatLanguage: "en",
  status: "planning",
  plan: null,
  titleByOwner: false,
  isPublic: false,
  createdAt: new Date("2026-12-01T09:00:00.000Z"),
  updatedAt: new Date("2026-12-01T09:00:00.000Z"),
}

/** A thread where the person has answered one question and asked for the plan. */
const THREAD = [
  { role: "user", content: "I want an app to track my daily habits.", plan: null },
  { role: "assistant", content: "Who is it for?\n\n1. Just me\n2. My family", plan: null },
  { role: "user", content: "1. Just build it, you decide the rest.", plan: null },
]

const { themePackage: _themePackage, collections: _collections, components: _components, pendingChanges: _pending, backend: _backend, ...planBasics } =
  MOBILE_PLAN
const PLAN_ARGS = { ...planBasics, serverRoutes: [], confidence: 97, openDecisions: [] }

const PROPOSE_SCRIPT: Response[][] = [
  [
    [
      { reasoning: "They want a habit tracker " },
      { reasoning: "and skipped the questions." },
      { text: "I'll put together " },
      { text: "a plan for Habitly." },
      { call: "propose_plan", args: PLAN_ARGS },
    ],
    [{ text: "Here's the plan: three screens, " }, { text: "with Today and Habits as tabs." }],
  ],
]

const TEXT_SCRIPT: Response[][] = [[[{ text: "Who will use it most: " }, { text: "you, or your whole family?" }]]]

const LEAKED_CALL_SCRIPT: Response[][] = [
  [[{ text: "Drafting the plan now.\n\n<propose" }, { text: '_plan>\n<parameter name="appName">Habitly</parameter>\n</propose_plan>' }]],
  [[{ call: "propose_plan", args: PLAN_ARGS }], [{ text: "The plan is ready for you to check." }]],
]

const UNFIXED_LEAK_SCRIPT: Response[][] = [
  [[{ text: "سأجهّز الخطة.\n\n<invoke name=\"propose_plan\">" }]],
  [[{ text: "<propose_plan>\n<parameter name=\"appName\">Habitly</parameter>" }]],
]

const START = Date.parse("2026-12-01T10:00:00.000Z")

/** The leak comes so late in the turn that there's no time left for a retry. */
const LATE_LEAK_SCRIPT: Response[][] = [
  [
    [
      { setTime: START + PLANNER_HARD_STOP_MS - RETRY_MIN_TIME_MS + 1 },
      { text: "Drafting the plan now.\n\n<propose_plan>\n" },
      { text: '<parameter name="appName">Habitly</parameter>' },
    ],
  ],
  [[{ text: "A retry that must never run." }]],
]

const HANG_SCRIPT: Response[][] = [[[{ text: "Let me look at how habit apps usually track streaks." }, { hang: true }]]]

const SILENT_HANG_SCRIPT: Response[][] = [[[{ reasoning: "Weighing a streak screen" }, { hang: true }]]]

/** An interview answered with a number, after a reply that wrote a tool call out as text. */
const NUMBER_REPLY_THREAD = [
  { role: "user", content: "I want an app to track my daily habits.", plan: null },
  {
    role: "assistant",
    content: 'Who is it for?\n\n1. Just me\n2. My family\n\n<propose_plan>\n<parameter name="appName">Habitly</parameter>\n</propose_plan>',
    plan: null,
  },
  { role: "user", content: "1", plan: null },
]

async function runScriptedTurn(
  script: Response[][],
  { project = PROJECT, thread = THREAD, whileRunning }: { project?: Project; thread?: typeof THREAD; whileRunning?: () => Promise<void> } = {}
) {
  mocks.script = structuredClone(script)
  mocks.rows = { messages: thread, screens: [] }
  const run = new ProjectRun()
  const events: AgentEvent[] = []
  run.subscribe((event) => events.push(event))
  const turn = runPlannerTurn(run, project, ["habit-sketch.png"], { plan: "free", credits: 100 })
  await whileRunning?.()
  const result = await turn
  // What a workspace that attaches after the turn is sent.
  const replay: AgentEvent[] = []
  run.subscribe((event) => replay.push(event))
  const model = mocks.calls.map((call, index) => ({ ...call, aborted: mocks.signals[index]?.aborted }))
  return { events, saved: mocks.saved, model, result, replay }
}

/** Waits for the stuck step, then runs the clock to the hard stop. */
async function untilHardStop() {
  await mocks.hung
  await vi.advanceTimersByTimeAsync(PLANNER_HARD_STOP_MS)
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(START) })
  vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000000")
  mocks.saved = []
  mocks.calls = []
  mocks.signals = []
  mocks.hung = new Promise((resolve) => (mocks.reachHang = resolve))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("mobile planner turn", () => {
  it("keeps the mobile planner turn's events and saved messages", async () => {
    const { events, saved, model, result, replay } = await runScriptedTurn(PROPOSE_SCRIPT)
    expect(replay).toEqual([])
    expect(events.map((e) => e.type)).toMatchSnapshot()
    expect(events).toMatchSnapshot()
    expect(saved).toMatchSnapshot()
    expect(model).toMatchSnapshot()
    expect(result).toMatchSnapshot()
  })

  it("keeps a text-only turn", async () => {
    expect(await runScriptedTurn(TEXT_SCRIPT, { thread: THREAD.slice(0, 1) })).toMatchSnapshot()
  })

  it("keeps the leaked-call retry", async () => {
    expect(await runScriptedTurn(LEAKED_CALL_SCRIPT)).toMatchSnapshot()
  })

  it("keeps a leaked call the retry doesn't fix, in the chat's language", async () => {
    expect(await runScriptedTurn(UNFIXED_LEAK_SCRIPT, { project: { ...PROJECT, chatLanguage: "ar" } })).toMatchSnapshot()
  })

  it("keeps a leaked call with no time left to retry", async () => {
    const turn = await runScriptedTurn(LATE_LEAK_SCRIPT)
    expect(turn.model).toHaveLength(1)
    expect(turn.saved).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ content: "Drafting the plan now.\n\nSorry, I couldn't come up with a reply. Could you say that again?" }) }),
    ])
    expect(turn).toMatchSnapshot()
  })

  it("keeps the hard stop of a run that hangs after some text", async () => {
    const turn = await runScriptedTurn(HANG_SCRIPT, { whileRunning: untilHardStop })
    expect(turn.model.map((call) => call.aborted)).toEqual([true])
    expect(turn.saved).toEqual([
      expect.objectContaining({ values: expect.objectContaining({ content: "Let me look at how habit apps usually track streaks." }) }),
    ])
    expect(turn).toMatchSnapshot()
  })

  it("keeps the hard stop of a run that hangs before any text", async () => {
    const turn = await runScriptedTurn(SILENT_HANG_SCRIPT, { whileRunning: untilHardStop })
    expect(turn.model.map((call) => call.aborted)).toEqual([true])
    expect(turn.saved).toEqual([
      expect.objectContaining({
        values: expect.objectContaining({
          content: 'This step took longer than I can spend in one go. Reply "continue" and I\'ll pick up where I left off.',
        }),
      }),
    ])
    expect(turn).toMatchSnapshot()
  })

  it("keeps how the thread reaches the model: leaked calls scrubbed, number replies expanded", async () => {
    expect(await runScriptedTurn(TEXT_SCRIPT, { thread: NUMBER_REPLY_THREAD })).toMatchSnapshot()
  })
})
