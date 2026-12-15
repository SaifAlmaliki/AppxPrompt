import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Read when their modules load, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("APP_INTEGRATIONS", "")
  vi.stubEnv("TAVILY_API_KEY", "")
  vi.stubEnv("DEFAULT_SCREEN_COUNT", "")
  vi.stubEnv("IMAGEKIT_ENABLED", "")
  vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
})

vi.mock("@openai/agents", () => ({
  Agent: class {
    constructor(public config: unknown) {}
  },
  assistant: (content: string) => ({ role: "assistant", content }),
  user: (content: string) => ({ role: "user", content }),
  run: vi.fn(),
  tool: (config: { name: string }) => ({ type: "function", ...config }),
}))
vi.mock("@/lib/agent/config", () => ({ configureAgents: vi.fn(), DEFAULT_SCREEN_COUNT: 3, BUILDER_MODEL: "builder-model", PLANNER_MODEL: "planner-model" }))

import type { AgentInputItem } from "@openai/agents"

import type { PlannedServerRoute } from "@/lib/agent-protocol"
import { buildServerRoute, type SelfTestHooks, type ServerRouteContext } from "@/lib/agent/server-builder"
import { validateServerRoute } from "@/lib/agent/validate-server-route"
import { DIAGNOSTIC_HEADER, encodeDiagnostic, type CallDiagnostic } from "@/lib/sandbox/diagnostic"
import { SandboxUnavailableError, type SandboxResponse, type SandboxRunner } from "@/lib/sandbox/runner"
import { selfTestRoute, type SelfTestClock, type SelfTestInput, type SelfTestResult } from "@/lib/server-routes/self-test"

import { MOBILE_PLAN_WITH_BACKEND } from "./fixtures"

const START = Date.parse("2026-12-01T10:00:00.000Z")

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(START) })
  vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000000")
  lastTimeout = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// validateServerRoute
// ---------------------------------------------------------------------------

const ROUTE_PATH = "app/api/habits/tips+api.ts"

const CTX = {
  path: ROUTE_PATH,
  credentialNames: ["OPENAI_API_KEY", "OPENAI_ORG_ID"],
  allowedHosts: ["api.openai.com", "auth.cloudhike.test"],
  helperPaths: ["server/openai.ts"],
}

const route = (body: string, imports = "") =>
  `${imports}\nexport async function POST(request: Request): Promise<Response> {\n${body}\n  return new Response("ok")\n}\n`

// Built from parts so the file itself never holds a credential-shaped string.
const KEY = "sk-proj-" + "a".repeat(40)

type Case = { name: string; code: string; ctx?: Partial<typeof CTX> }

/** One file per rule `validateServerRoute` enforces, in the order it checks them, then files that break several. */
const CORPUS: Case[] = [
  {
    name: "valid function",
    code: `// testBody: {"habit": "Drink water"}
import { ok, withErrors } from "@/server/respond"
import { rows } from "../../../server/data"
import { askOpenAI } from "@/server/openai"

export const POST = withErrors(async (request: Request) => {
  const body = (await request.json()) as { habit: string }
  const key = process.env.OPENAI_API_KEY
  const mode = process.env.NODE_ENV
  const habits = await rows("habits")
  const res = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { authorization: \`Bearer \${key}\` }, body: JSON.stringify({ habit: body.habit, mode, habits }) })
  return ok(await askOpenAI(await res.json()))
})
`,
  },
  {
    name: "valid agent route",
    ctx: { path: "app/api/assistant+api.ts", helperPaths: ["server/openai.ts", "server/agent-loop.ts", "app/api/habits/tips+api.ts"] },
    code: `import { runAgentLoop } from "@/server/agent-loop"
import { POST as tips } from "@/app/api/habits/tips+api"
import { withErrors } from "@/server/respond"

export const POST = withErrors(async (request: Request) => {
  return runAgentLoop(request, { tools: { tips }, key: process.env["OPENAI_API_KEY"] })
})
`,
  },
  {
    name: "valid helper",
    ctx: { path: "server/openai.ts", helperPaths: [] },
    code: `export async function askOpenAI(input: unknown): Promise<string> {
  const res = await fetch("https://api.openai.com/v1/responses", { method: "POST", body: JSON.stringify(input) })
  return String((await res.json()).output_text)
}
`,
  },
  { name: "valid instructions file", ctx: { path: "server/agents/assistant.instructions.ts" }, code: 'export const instructions = "Be helpful."\n' },
  { name: "valid code with rule words in prose", code: route('const note = "Could not process. Function not found, eval and require(x) and import(y)"\n// http://example.com and https://evil.example.com\n/* process.env.OTHER */') },

  // The path
  { name: "path: a system file", ctx: { path: "server/data.ts" }, code: "export const x = 1\n" },
  { name: "path: not a server file", ctx: { path: "app/index.tsx" }, code: "export const x = 1\n" },

  // 1. compile
  { name: "compile: doesn't compile", code: "export async function POST( {\n" },

  // 2. handler
  { name: "handler: a route without one", code: "export const x = 1\n" },
  { name: "handler: a helper with one", ctx: { path: "server/openai.ts" }, code: "export async function POST() { return new Response() }\n" },

  // 3. imports
  { name: "imports: an npm package", code: route("", 'import OpenAI from "openai"') },
  { name: "imports: a node built-in", code: route("", 'import fs from "node:fs"') },
  { name: "imports: a helper that isn't there", code: route("", 'import { x } from "@/server/missing"\nimport { y } from "../../../server/other"') },
  { name: "imports: a side-effect import without spaces", code: route("", 'import"polyfill"') },

  // 4. env
  { name: "env: a name that isn't a credential", code: route("const k = process.env.STRIPE_SECRET_KEY") },
  { name: "env: an APPXPROMPT_ value", code: route("const k = process.env.APPXPROMPT_SERVER_KEY") },
  { name: "env: a name that isn't literal", code: route("const name = 'X'\nconst k = process.env[name]") },
  { name: "env: process used as a value", code: route("const { A } = process.env\nconst p = process") },

  // 5. url
  { name: "url: http://", code: route('await fetch("http://api.openai.com/v1/responses")') },
  { name: "url: a host that isn't listed", code: route('await fetch("https://evil.example.com/x")') },

  // 6. keys
  { name: "keys: a credential literal", code: route(`const k = "${KEY}"`) },

  // 7. forbidden, one per entry
  { name: "forbidden: eval", code: route('eval("1")') },
  { name: "forbidden: eval through brackets", code: route('const e = tools["eval"]') },
  { name: "forbidden: new Function", code: route('new Function("x")') },
  { name: "forbidden: Function", code: route("const F = Function") },
  { name: "forbidden: Function through brackets", code: route('const F = tools["Function"]') },
  { name: "forbidden: require(", code: route('const m = require("fs")') },
  { name: "forbidden: import(", code: route('const m = await import("x")') },
  { name: "forbidden: process.binding", code: route('process.binding("fs")') },
  { name: "forbidden: process.dlopen", code: route('process.dlopen(module, "x")') },
  { name: "forbidden: globalThis.fetch =", code: route("globalThis.fetch = async () => new Response()") },
  { name: "forbidden: .constructor.constructor", code: route('({}).constructor.constructor("return 1")()') },
  { name: "forbidden: .constructor(", code: route('(async () => {}).constructor("return 1")()') },
  { name: "forbidden: [constructor]", code: route('[].filter["constructor"]("return 1")()') },
  { name: "forbidden: Reflect", code: route("const r = Reflect") },
  { name: "forbidden: computed access on globalThis", code: route("const f = globalThis[name]") },

  // Several at once: the order of the checks shows
  {
    name: "combined: every check after compile",
    code: route(
      [
        'const r = Reflect.get(globalThis, "x")',
        'const m = require("fs")',
        'eval("1")',
        `const k = "${KEY}"`,
        'await fetch("https://evil.example.com/x")',
        'await fetch("http://plain.example.com/x")',
        "const a = process.env.STRIPE_SECRET_KEY",
        "const b = process.env.APPXPROMPT_SERVER_KEY",
        "const p = process",
      ].join("\n"),
      'import OpenAI from "openai"\nimport fs from "node:fs"'
    ),
  },
  { name: "combined: compile, handler and forbidden", code: 'const x = eval("1"\nimport OpenAI from "openai"\n' },
  {
    name: "combined: a helper with a handler, an import and a forbidden name",
    ctx: { path: "server/openai.ts" },
    code: 'import OpenAI from "openai"\nexport async function POST() { return new Response(String(Function)) }\n',
  },
  {
    name: "combined: forbidden names written in reverse order",
    code: route(
      [
        "const g = this[0]",
        "const r = Reflect",
        'const c = []["constructor"]',
        "x.constructor(1)",
        "y.constructor.constructor",
        "globalThis.fetch = f",
        'process.dlopen(m, "x")',
        'process.binding("fs")',
        'await import("x")',
        'require("fs")',
        "const F = Function",
        'new Function("x")',
        'eval("1")',
      ].join("\n")
    ),
  },
  {
    name: "combined: repeated names and hosts",
    code: route(
      [
        "const a = process.env.B_NAME",
        "const b = process.env.A_NAME",
        "const c = process.env.B_NAME",
        'await fetch("https://b.example.com/1")',
        'await fetch("https://a.example.com/1")',
        'await fetch("https://b.example.com/2")',
      ].join("\n"),
      'import x from "zeta"\nimport y from "alpha"\nimport z from "zeta"'
    ),
  },
  {
    name: "combined: no credentials and no hosts",
    ctx: { credentialNames: [], allowedHosts: [], helperPaths: [] },
    code: route('const k = process.env.OPENAI_API_KEY\nawait fetch("https://api.openai.com/v1")', 'import { x } from "@/server/openai"'),
  },
]

describe("mobile validateServerRoute", () => {
  it("keeps every rule's problems, in order", () => {
    const results = CORPUS.map(({ name, code, ctx }) => [name, validateServerRoute(code, { ...CTX, ...ctx })] as const)
    expect(results).toMatchSnapshot()
  })
})

// ---------------------------------------------------------------------------
// buildServerRoute
// ---------------------------------------------------------------------------

const TIPS_ROUTE = MOBILE_PLAN_WITH_BACKEND.serverRoutes![0]!

const OPENAI = {
  slug: "openai",
  name: "OpenAI",
  notes: "Responses: POST https://api.openai.com/v1/responses",
  allowedHosts: ["api.openai.com"],
  credentialNames: ["OPENAI_API_KEY", "OPENAI_ORG_ID"],
}

const buildContext = (route: PlannedServerRoute = TIPS_ROUTE): ServerRouteContext => ({
  plan: MOBILE_PLAN_WITH_BACKEND,
  route,
  current: null,
  request: null,
  services: [OPENAI],
  helpers: [],
  dataHosts: ["auth.cloudhike.test"],
})

const TIPS_BODY = `import { ok, withErrors } from "@/server/respond"

export const POST = withErrors(async (request: Request) => {
  const key = process.env.OPENAI_API_KEY
  const res = await fetch("https://api.openai.com/v1/responses", { method: "POST", body: String(key) })
  return ok(await res.json())
})
`
const withBody = (body: string, code = TIPS_BODY) => `// testBody: ${body}\n${code}`
const FIRST = withBody('{"habit": "Drink water"}')
const FIXED = withBody('{"habit": "Read"}', TIPS_BODY.replace("v1/responses", "v1/responses?fixed=1"))
const FIXED_AGAIN = withBody('{"habit": "Walk"}', TIPS_BODY.replace("v1/responses", "v1/responses?fixed=2"))
const INVALID = TIPS_BODY.replace("import { ok", 'import OpenAI from "openai"\nimport { ok')

const FAILURE: SelfTestResult = {
  status: "failed",
  httpStatus: 500,
  diagnostic: { ms: 5, fetches: [{ host: "api.openai.com", status: 401, ms: 4 }], thrown: { name: "Error", message: "Bad key" } },
}
const PASSED: SelfTestResult = { status: "passed", httpStatus: 200 }

/** `timesOut` stands for the fix running past its stop: the stop fires and the call throws. */
type GenerateStep = string | { timesOut: true }

/** The stop signal of the last `AbortSignal.timeout`, so a scripted model can fire it. */
let lastTimeout: AbortController | null = null

/** A scripted model: each call takes the next answer and records what it was sent. */
function scriptedModel(...answers: GenerateStep[]) {
  const sent: { input: AgentInputItem[]; stop: { aborted: boolean } | null }[] = []
  const generate = async (input: AgentInputItem[], stop?: AbortSignal) => {
    sent.push({ input: structuredClone(input), stop: stop ? { aborted: stop.aborted } : null })
    const answer = answers.shift()
    if (answer === undefined) throw new Error("The model was called more times than scripted.")
    if (typeof answer !== "string") {
      lastTimeout?.abort()
      throw new DOMException("The operation was aborted.", "TimeoutError")
    }
    return answer
  }
  return { generate, sent }
}

function scriptedSelfTest(results: (SelfTestResult | Error)[], timeLeft?: number[]) {
  const runs: { code: string; testBody: Record<string, unknown> }[] = []
  const hooks: SelfTestHooks = {
    run: async (code, testBody) => {
      runs.push({ code, testBody: structuredClone(testBody) })
      const next = results.shift() ?? PASSED
      if (next instanceof Error) throw next
      return next
    },
    ...(timeLeft ? { timeLeftMs: () => timeLeft.shift() ?? 0 } : {}),
  }
  return { hooks, runs }
}

async function runBuild(
  model: ReturnType<typeof scriptedModel>,
  selfTest: ReturnType<typeof scriptedSelfTest> | null,
  { route, extra }: { route?: PlannedServerRoute; extra?: boolean } = {}
) {
  const timeouts: number[] = []
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    timeouts.push(ms)
    lastTimeout = new AbortController()
    return lastTimeout.signal
  })
  const errors = vi.spyOn(console, "error").mockImplementation(() => {})
  const savedHelpers: unknown[] = []
  let checks = 0
  const result = await buildServerRoute(buildContext(route), {
    generate: model.generate,
    saveHelper: async (...args) => {
      savedHelpers.push(args)
    },
    onChecking: () => checks++,
    ...(selfTest ? { selfTest: selfTest.hooks } : {}),
    ...(extra
      ? {
          extraPrompt: "EXTRA AGENT RULES",
          extraHelperPaths: ["server/agent-loop.ts"],
          extraValidate: (code: string) => (code.includes("runAgentLoop") ? [] : ["It doesn't run the agent loop."]),
        }
      : {}),
  })
  return {
    sent: model.sent,
    runs: selfTest?.runs ?? null,
    timeouts,
    checks,
    savedHelpers,
    errors: errors.mock.calls,
    result,
  }
}

describe("mobile buildServerRoute", () => {
  it("keeps a route whose first file fails its self-test and whose fix passes", async () => {
    const build = await runBuild(scriptedModel(FIRST, FIXED), scriptedSelfTest([FAILURE, PASSED]))
    expect(build.sent).toHaveLength(2)
    expect(build.result).toEqual({ code: FIXED, selfTest: { status: "passed", detail: null } })
    expect(build.sent[0]!.input).toMatchSnapshot("the prompt")
    expect(build.sent[1]!.input.at(-1)).toMatchSnapshot("the fix message")
    expect(build).toMatchSnapshot("the whole build")
  })

  it("keeps the rewrite for problems before the self-test", async () => {
    expect(await runBuild(scriptedModel(withBody('{"habit": "x"}', INVALID), FIRST), scriptedSelfTest([PASSED]))).toMatchSnapshot()
  })

  it("keeps the problems after two invalid answers", async () => {
    expect(await runBuild(scriptedModel(INVALID, INVALID), scriptedSelfTest([]))).toMatchSnapshot()
  })

  it("keeps a route with no self-test hooks", async () => {
    expect(await runBuild(scriptedModel(FIRST), null)).toMatchSnapshot()
  })

  it("keeps the stop after two fix rounds", async () => {
    expect(await runBuild(scriptedModel(FIRST, FIXED, FIXED_AGAIN), scriptedSelfTest([FAILURE, FAILURE, FAILURE]))).toMatchSnapshot()
  })

  it("keeps the checked file when a fix breaks the rules", async () => {
    expect(await runBuild(scriptedModel(FIRST, withBody('{"habit": "x"}', INVALID)), scriptedSelfTest([FAILURE]))).toMatchSnapshot()
  })

  it("keeps a skipped route, and a fix that turns into a skip", async () => {
    expect(await runBuild(scriptedModel(withBody("skip")), scriptedSelfTest([]))).toMatchSnapshot("skip")
    expect(await runBuild(scriptedModel(FIRST, withBody("skip", FIXED.split("\n").slice(1).join("\n"))), scriptedSelfTest([FAILURE]))).toMatchSnapshot(
      "fix skips"
    )
  })

  it("keeps an agent route untried, with the agent options", async () => {
    const agent: PlannedServerRoute = { ...TIPS_ROUTE, id: "assistant", path: "app/api/assistant+api.ts", kind: "agent" }
    const code = TIPS_BODY.replace("import { ok", 'import { runAgentLoop } from "@/server/agent-loop"\nimport { ok').replace(
      "return ok(await res.json())",
      "return ok(await runAgentLoop(await res.json()))"
    )
    expect(await runBuild(scriptedModel(TIPS_BODY, code), scriptedSelfTest([]), { route: agent, extra: true })).toMatchSnapshot()
  })

  it("keeps a route with no sample request, and a fix that drops it", async () => {
    expect(await runBuild(scriptedModel(TIPS_BODY), scriptedSelfTest([]))).toMatchSnapshot("no sample")
    expect(await runBuild(scriptedModel(FIRST, TIPS_BODY.replace("v1/responses", "v1/responses?x=1")), scriptedSelfTest([FAILURE, PASSED]))).toMatchSnapshot(
      "fix keeps the earlier sample"
    )
  })

  it("keeps the time checks", async () => {
    expect(await runBuild(scriptedModel(FIRST), scriptedSelfTest([], [59_000]))).toMatchSnapshot("no time to try")
    expect(await runBuild(scriptedModel(FIRST, FIXED), scriptedSelfTest([FAILURE], [300_000, 100_000]))).toMatchSnapshot("no time to fix")
    expect(await runBuild(scriptedModel(FIRST, FIXED), scriptedSelfTest([FAILURE, PASSED], [300_000, 300_000, 30_000]))).toMatchSnapshot(
      "no time to try the fix"
    )
    expect(await runBuild(scriptedModel(FIRST, { timesOut: true }), scriptedSelfTest([FAILURE], [300_000, 150_000]))).toMatchSnapshot(
      "the fix runs out of time"
    )
  })

  it("keeps a try that breaks", async () => {
    expect(await runBuild(scriptedModel(FIRST), scriptedSelfTest([new TypeError("db down")]))).toMatchSnapshot()
  })
})

// ---------------------------------------------------------------------------
// selfTestRoute
// ---------------------------------------------------------------------------

const json = (status: number, body: unknown, diagnostic?: CallDiagnostic): SandboxResponse => ({
  status,
  headers: { "content-type": "application/json", ...(diagnostic ? { [DIAGNOSTIC_HEADER]: encodeDiagnostic(diagnostic) } : {}) },
  body: JSON.stringify(body),
})

const errorBody = (code: string, message: string) => ({ error: { code, message } })

/** Time stands still; a wait with no signal is the retry pause, and passes at once. */
function frozenClock() {
  let now = 0
  const waits: number[] = []
  const clock: SelfTestClock = {
    now: () => now,
    delay: (ms, signal) => {
      waits.push(ms)
      if (!signal) {
        now += ms
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
    },
  }
  return { clock, waits }
}

async function runSelfTest(answers: (SandboxResponse | Error)[], input: Partial<SelfTestInput> = {}) {
  const queue = [...answers]
  const runner: SandboxRunner & { invoke: ReturnType<typeof vi.fn> } = {
    invoke: vi.fn(async () => {
      const next = queue.shift()
      if (!next) throw new Error("The runner was called more times than scripted.")
      if (next instanceof Error) throw next
      return next
    }),
    reload: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  }
  const { clock, waits } = frozenClock()
  const result = await selfTestRoute({ projectId: "proj-guard", path: ROUTE_PATH, testBody: { habit: "Drink water" }, runner, clock, ...input })
  return { result, invoked: runner.invoke.mock.calls, waits }
}

describe("mobile selfTestRoute", () => {
  it("keeps a passed answer", async () => {
    expect(await runSelfTest([json(200, { tips: ["Start small"] })])).toMatchSnapshot()
  })

  it("keeps a handled sign_in answer", async () => {
    expect(await runSelfTest([json(401, errorBody("sign_in", "Sign in to see your tips."))])).toMatchSnapshot()
  })

  it("keeps a failed answer", async () => {
    const diagnostic: CallDiagnostic = { ms: 120, fetches: [{ host: "api.openai.com", status: 429, ms: 100 }], thrown: { name: "Error", message: "Too many" } }
    expect(await runSelfTest([json(500, errorBody("unavailable", "Something went wrong."), diagnostic)])).toMatchSnapshot()
  })

  it("keeps the other handled codes, and a code that isn't handled", async () => {
    expect(await runSelfTest([json(400, errorBody("not_connected", "Connect OpenAI first."))])).toMatchSnapshot("not_connected")
    expect(await runSelfTest([json(400, errorBody("bad_request", "Say which habit."))])).toMatchSnapshot("bad_request")
    expect(await runSelfTest([json(409, errorBody("conflict", "That time was just taken."))])).toMatchSnapshot("conflict")
  })

  it("keeps a route on an index path, a skip, and a retried start", async () => {
    expect(await runSelfTest([{ status: 204, headers: {}, body: "" }], { path: "app/api/habits/index+api.ts" })).toMatchSnapshot("index path")
    expect(await runSelfTest([], { usesServices: ["openai", "backend"], connectedServices: ["openai"], backendConnected: false })).toMatchSnapshot("not connected")
    expect(await runSelfTest([new SandboxUnavailableError("starting"), json(200, {})])).toMatchSnapshot("retried start")
  })
})
