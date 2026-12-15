import { describe, expect, it, vi } from "vitest"

vi.mock("@openai/agents", () => ({
  Agent: class {
    constructor(public config: unknown) {}
  },
  assistant: (content: string) => ({ role: "assistant", content }),
  user: (content: string) => ({ role: "user", content }),
  run: vi.fn(),
  tool: (config: { name: string }) => ({ type: "function", ...config }),
}))
vi.mock("@/lib/agent/config", () => ({ configureAgents: vi.fn(), DEFAULT_SCREEN_COUNT: 4, BUILDER_MODEL: "test", PLANNER_MODEL: "test" }))

import { user } from "@openai/agents"

import { forbiddenProblems, hasCodeMatch, importSources, literalUrlProblems, scanCode } from "@/lib/agent/code-scan"
import { nextServerRoute, runSelfTestRounds, type Generate, type SelfTestHooks } from "@/lib/agent/server-builder"
import type { SandboxResponse, SandboxRunner } from "@/lib/sandbox/runner"
import { selfTestRoute, type SelfTestResult } from "@/lib/server-routes/self-test"
import type { prepareServerRoutes } from "@/lib/server-routes/store"
import type { SitePlan } from "@/lib/site-protocol"

const PROJECT = "site-1"
const DEFAULT = ["sign_in", "not_connected", "bad_request"]

const json = (status: number, body: unknown): SandboxResponse => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

function fakeRunner() {
  let next: SandboxResponse = json(200, { ok: true })
  const runner: SandboxRunner & { invoke: ReturnType<typeof vi.fn>; answer: (status: number, body: unknown) => void } = {
    invoke: vi.fn(async () => next),
    reload: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    answer: (status, body) => {
      next = json(status, body)
    },
  }
  return runner
}

const runner = fakeRunner()
const base = { projectId: PROJECT, path: "app/api/booking/slots+api.ts", testBody: { day: "2026-12-16" }, runner }

describe("selfTestRoute hooks", () => {
  it("calls the given url", async () => {
    await selfTestRoute({ ...base, path: "app/api/book/route.ts", url: "/api/book" })
    expect(runner.invoke).toHaveBeenCalledWith(PROJECT, expect.objectContaining({ path: "/api/book", method: "POST" }))
  })

  it("passes a handled code it is given", async () => {
    runner.answer(409, { error: { code: "conflict", message: "That time was just taken." } })
    expect((await selfTestRoute({ ...base, handledCodes: [...DEFAULT, "conflict"] })).status).toBe("passed")
    expect((await selfTestRoute(base)).status).toBe("failed")
  })
})

describe("code-scan", () => {
  it("blanks strings for the scanner", () => expect(scanCode('const a = "eval"').blanked).not.toContain("eval"))

  it("matches only in code", () => {
    expect(hasCodeMatch(/\["eval"\]/g, scanCode('const a = x["eval"]'))).toBe(true)
    expect(hasCodeMatch(/\["eval"\]/g, scanCode("const a = '[\"eval\"]'"))).toBe(false)
  })

  it("lists the code imports, not ones in strings or comments", () => {
    const code = 'import a from "a"\nimport{b}from"@/b"\nimport"c"\n// import d from "d"\nconst e = \'import f from "f"\''
    expect(importSources(scanCode(code))).toEqual(["a", "@/b", "c"])
  })

  it("names the forbidden code", () => {
    expect(forbiddenProblems(scanCode('eval("1")\nconst r = Reflect'))).toEqual([
      "It uses eval, which isn't allowed in server code.",
      "It uses Reflect, which isn't allowed in server code. Use plain property access and Object.keys, Object.entries or Object.assign instead.",
    ])
    expect(forbiddenProblems(scanCode('new Function("x")'))).toEqual(["It uses new Function, which isn't allowed in server code."])
    expect(forbiddenProblems(scanCode("const a = 1"))).toEqual([])
  })

  it("refuses http and hosts that aren't listed", () => {
    expect(literalUrlProblems('fetch("http://a.test")\nfetch("https://b.test/x")\nfetch("https://ok.test")', ["ok.test"])).toEqual([
      "It uses http://. Use https:// only.",
      "It calls b.test, which isn't one of this service's hosts: ok.test.",
    ])
  })
})

describe("runSelfTestRounds", () => {
  const prompt = user("Write the booking route.")
  const fixOnce: Generate = vi.fn(async () => '// testBody: {"day": "2026-12-17"}\ny')
  const results: SelfTestResult[] = [{ status: "failed", httpStatus: 500 }, { status: "passed", httpStatus: 200 }]
  const failsThenPasses: SelfTestHooks = { run: vi.fn(async () => results.shift() ?? { status: "passed" as const }) }

  it("runs fix rounds outside buildServerRoute", async () => {
    const result = await runSelfTestRounds({ prompt, code: "// testBody: {}\nx", kind: "function", generate: fixOnce, problemsOf: () => [], selfTest: failsThenPasses })
    expect(result.selfTest.status).toBe("passed")
    expect(result.code).toBe('// testBody: {"day": "2026-12-17"}\ny\n')
    expect(failsThenPasses.run).toHaveBeenNthCalledWith(1, "// testBody: {}\nx", {})
    expect(failsThenPasses.run).toHaveBeenNthCalledWith(2, '// testBody: {"day": "2026-12-17"}\ny\n', { day: "2026-12-17" })
  })

  it("doesn't try an agent", async () => {
    const run = vi.fn()
    expect(await runSelfTestRounds({ prompt, code: "x", kind: "agent", generate: fixOnce, problemsOf: () => [], selfTest: { run } })).toEqual({
      code: "x",
      selfTest: { status: "skipped", detail: "agents aren't tried on their own" },
    })
    expect(run).not.toHaveBeenCalled()
  })
})

describe("prepareServerRoutes", () => {
  it("takes a website's plan", () => {
    const fits = (plan: SitePlan): Parameters<typeof prepareServerRoutes>[1] => plan
    expect(fits).toBeTypeOf("function")
  })
})

describe("nextServerRoute", () => {
  it("works on any planned route shape", () => {
    const planned = [
      { path: "app/api/chat/route.ts", kind: "agent", note: "a" },
      { path: "app/api/book/route.ts", kind: "function", note: "b" },
    ]
    const rows = planned.map((route) => ({ path: route.path, status: "pending" as const }))
    const next: { note: string } | null = nextServerRoute(planned, rows)
    expect(next).toBe(planned[1])
  })
})
