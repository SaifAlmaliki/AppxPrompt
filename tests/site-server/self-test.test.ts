import { readFileSync } from "node:fs"

import { describe, expect, it, vi } from "vitest"

import { SandboxUnavailableError } from "@/lib/sandbox/runner"
import type { SiteExecResult, SiteRunner } from "@/lib/site-sandbox/runner"
import {
  SITE_HANDLED_CODES,
  SITE_UNIT_TEST_REPORT,
  siteSelfTestRunner,
  summarizeVitestJson,
  trySiteRoute,
} from "@/lib/site-server/self-test"
import type { SiteServerRoute } from "@/lib/site-protocol"

// Real Vitest 5 reports, written by `vitest run --reporter=json --outputFile=…` in site-template: one passing test
// file; that file and one with a failing test; and a file whose import isn't there.
const fixture = (name: string) => readFileSync(`tests/site-server/fixtures/${name}.json`, "utf8")
const PASSING_VITEST_JSON = fixture("vitest-passing")
const FAILING_VITEST_JSON = fixture("vitest-failing")
const NOT_LOADED_VITEST_JSON = fixture("vitest-not-loaded")
// What Vitest 5 prints with --reporter=json: the report goes to a file.
const REPORT_LINE = "JSON report written to /vercel/sandbox/site/.next-vitest/report.json\n"

const book: SiteServerRoute = { id: "book", path: "app/api/book/route.ts", purpose: "Books a time", services: ["backend"], access: "public", kind: "function" }

const BOOKING_ROUTE = `import { openTimes } from "@/server/availability";
import { data } from "@/server/data";
import { idempotencyKeyOf, ok, readForm, route } from "@/server/http";

export const POST = route(async (request: Request) => {
  const values = await readForm(request, Schema, LIMIT);
  await data.asApp().collection("bookings").insertOnce(values, idempotencyKeyOf(request));
  return ok({ open: openTimes([], []) });
});
`
const READ_ROUTE = `import { ok, route } from "@/server/http";

export const POST = route(async () => ok({ times: ["09:00"] }));
`
const HELPER = { path: "server/availability.ts", code: "export function openTimes(a: string[], b: string[]) { return a.filter((x) => !b.includes(x)); }\n" }
const HELPER_TEST = { path: "server/availability.test.ts", code: 'import { it } from "vitest";\nit("works", () => {});\n' }
const OTHER_TEST = { path: "server/pricing.test.ts", code: 'import { it } from "vitest";\nit("works", () => {});\n' }

const answer = (status: number, body: unknown) => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

function fakeRunner(overrides: Partial<SiteRunner> = {}, reports: { vitest?: string; report?: string } = {}) {
  const exec = vi.fn(async (_projectId: string, cmd: string): Promise<SiteExecResult> => {
    if (cmd === "tail") return { exitCode: 0, stdout: reports.report ?? PASSING_VITEST_JSON, stderr: "" }
    return { exitCode: 0, stdout: reports.vitest ?? REPORT_LINE, stderr: "" }
  })
  const runner = {
    open: vi.fn(),
    sync: vi.fn(async () => true),
    remove: vi.fn(),
    stop: vi.fn(),
    openForBuild: vi.fn(async () => "running" as const),
    request: vi.fn(async () => answer(400, { error: { code: "bad_request", message: "Please check time: Required" } })),
    exec,
    format: vi.fn(),
    ...overrides,
  }
  return runner as typeof runner & SiteRunner
}

// Time stands still: a pause ends at once, and a call's time limit only ends when it's called off.
const clock = {
  now: () => 0,
  delay: (_ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => (signal ? signal.addEventListener("abort", () => resolve(), { once: true }) : resolve())),
}

const tryIt = (runner: SiteRunner, extra: Partial<Parameters<typeof trySiteRoute>[0]> = {}) =>
  trySiteRoute({
    projectId: "P",
    userId: 7,
    route: book,
    code: BOOKING_ROUTE,
    testBody: { slot: "2027-03-01 09:00" },
    helpers: [HELPER, HELPER_TEST, OTHER_TEST],
    connectedServices: [],
    backendConnected: true,
    budgetMs: 40_000,
    runner,
    clock,
    ...extra,
  })

describe("siteSelfTestRunner", () => {
  const request = { method: "POST", path: "/api/book", headers: { "content-type": "application/json" }, body: '{"slot":"2027-03-01 09:00"}' }

  it("maps a starting VM to a retry", async () => {
    const runner = fakeRunner({ openForBuild: vi.fn(async () => "starting" as const) })
    const error = await siteSelfTestRunner(runner, 7).invoke("P", request).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(SandboxUnavailableError)
    expect((error as SandboxUnavailableError).reason).toBe("starting")
    expect(runner.openForBuild).toHaveBeenCalledWith({ projectId: "P", userId: 7 })
    expect(runner.request).not.toHaveBeenCalled()
  })

  it("maps an unavailable VM to disabled, and anything thrown to failed", async () => {
    const off = fakeRunner({ openForBuild: vi.fn(async () => "unavailable" as const) })
    expect(await siteSelfTestRunner(off, 7).invoke("P", request).catch((error: SandboxUnavailableError) => error.reason)).toBe("disabled")
    const broken = fakeRunner({ request: vi.fn(async () => Promise.reject(new Error("not running"))) })
    expect(await siteSelfTestRunner(broken, 7).invoke("P", request).catch((error: SandboxUnavailableError) => error.reason)).toBe("failed")
    const opening = fakeRunner({ openForBuild: vi.fn(async () => Promise.reject(new Error("db"))) })
    expect(await siteSelfTestRunner(opening, 7).invoke("P", request).catch((error: SandboxUnavailableError) => error.reason)).toBe("failed")
  })

  it("posts the test body to the route URL", async () => {
    const runner = fakeRunner()
    await tryIt(runner, { code: READ_ROUTE, helpers: [] })
    expect(runner.request).toHaveBeenCalledWith("P", "/api/book", expect.objectContaining({ method: "POST", body: '{"slot":"2027-03-01 09:00"}' }))
  })
})

describe("trySiteRoute", () => {
  it("syncs the route with the helpers it imports and their tests", async () => {
    const runner = fakeRunner()
    await tryIt(runner)
    expect(runner.sync).toHaveBeenCalledWith("P", [
      { path: "app/api/book/route.ts", content: BOOKING_ROUTE },
      { path: HELPER.path, content: HELPER.code },
      { path: HELPER_TEST.path, content: HELPER_TEST.code },
    ])
  })

  it("runs the unit tests of the helpers the route imports, and reads the report back", async () => {
    const runner = fakeRunner()
    await tryIt(runner)
    expect(runner.exec).toHaveBeenNthCalledWith(
      1,
      "P",
      "node_modules/.bin/vitest",
      ["run", "--reporter=json", `--outputFile=${SITE_UNIT_TEST_REPORT}`, "server/availability.test.ts"],
      40_000,
    )
    expect(runner.exec).toHaveBeenNthCalledWith(2, "P", "tail", ["-c", "+1", SITE_UNIT_TEST_REPORT], expect.any(Number))
  })

  it("gives the unit tests at most 60 seconds", async () => {
    const runner = fakeRunner()
    await tryIt(runner, { budgetMs: 120_000 })
    expect(vi.mocked(runner.exec).mock.calls[0][3]).toBe(60_000)
  })

  it("runs no unit tests for a route that imports no tested helper", async () => {
    const runner = fakeRunner()
    await tryIt(runner, { code: READ_ROUTE })
    expect(runner.exec).not.toHaveBeenCalled()
    expect(runner.request).toHaveBeenCalled()
  })

  it("fails on a failing unit test before calling the route", async () => {
    const runner = fakeRunner({}, { report: FAILING_VITEST_JSON })
    const result = await tryIt(runner)
    expect(result.status).toBe("failed")
    expect(result.reason).toMatch(/^its unit test "returns no slot on Sundays" failed/)
    expect(runner.request).not.toHaveBeenCalled()
  })

  it("fails when Vitest wrote no report", async () => {
    const runner = fakeRunner({}, { vitest: "Error: Cannot find module vitest\n" })
    expect(await tryIt(runner)).toEqual({ status: "failed", reason: "the unit tests couldn't run" })
    expect(runner.request).not.toHaveBeenCalled()
  })

  it("passes a conflict answer as handled", async () => {
    const runner = fakeRunner({ request: vi.fn(async () => answer(409, { error: { code: "conflict", message: "That time was just booked.", field: "slot" } })) })
    expect(await tryIt(runner)).toMatchObject({ status: "passed", httpStatus: 409, errorCode: "conflict" })
  })

  it("passes a route that saves when it refuses its test body", async () => {
    expect(await tryIt(fakeRunner())).toMatchObject({ status: "passed", httpStatus: 400, errorCode: "bad_request" })
  })

  it("fails a route that saves when its test body was saved", async () => {
    const runner = fakeRunner({ request: vi.fn(async () => answer(200, { booked: true })) })
    expect(await tryIt(runner)).toMatchObject({
      status: "failed",
      httpStatus: 200,
      reason: "its test body was saved; give it a testBody the route refuses, or skip",
    })
  })

  it("counts a save in a helper the route imports", async () => {
    const saving = { path: "server/bookings.ts", code: 'import { data } from "@/server/data";\nexport async function save(v: { a: string }) { await data.asApp().collection("bookings").insert(v); }\n' }
    const code = 'import { save } from "@/server/bookings";\nimport { ok, route } from "@/server/http";\n\nexport const POST = route(async () => { await save({ a: "x" }); return ok({}); });\n'
    const runner = fakeRunner({ request: vi.fn(async () => answer(200, {})) })
    expect(await tryIt(runner, { code, helpers: [saving] })).toMatchObject({ status: "failed" })
  })

  it("passes a 2xx from a route that only reads", async () => {
    const runner = fakeRunner({ request: vi.fn(async () => answer(200, { times: ["09:00"] })) })
    expect(await tryIt(runner, { code: READ_ROUTE })).toMatchObject({ status: "passed", httpStatus: 200 })
  })

  it("skips a route whose service isn't connected, and a VM that can't be reached", async () => {
    const runner = fakeRunner()
    expect(await tryIt(runner, { code: READ_ROUTE, route: { ...book, services: ["openai"] } })).toEqual({ status: "skipped", reason: "a service isn't connected" })

    const starting = fakeRunner({ sync: vi.fn(async () => false), openForBuild: vi.fn(async () => "starting" as const) })
    expect(await tryIt(starting)).toEqual({ status: "skipped", reason: "the test server was still starting" })
    expect(starting.exec).not.toHaveBeenCalled()

    const off = fakeRunner({ sync: vi.fn(async () => false), openForBuild: vi.fn(async () => "unavailable" as const) })
    expect(await tryIt(off)).toEqual({ status: "skipped", reason: "the test server isn't running" })
  })

  it("syncs again once a stopped VM is running", async () => {
    const sync = vi.fn<SiteRunner["sync"]>().mockResolvedValueOnce(false).mockResolvedValue(true)
    const runner = fakeRunner({ sync })
    expect(await tryIt(runner)).toMatchObject({ status: "passed" })
    expect(sync).toHaveBeenCalledTimes(2)
  })

  it("uses the website's handled codes", () => {
    expect(SITE_HANDLED_CODES).toEqual(["sign_in", "not_connected", "bad_request", "forbidden", "conflict", "rate_limited"])
  })
})

describe("summarizeVitestJson", () => {
  it("reads real Vitest 5 reports", () => {
    expect(summarizeVitestJson(PASSING_VITEST_JSON)).toBeNull()
    expect(summarizeVitestJson(FAILING_VITEST_JSON)).toBe(`its unit test "returns no slot on Sundays" failed: AssertionError: expected '09:00' to deeply equal`)
    expect(summarizeVitestJson(NOT_LOADED_VITEST_JSON)).toMatch(/^its unit tests in a test file couldn't run: Cannot find package '@\/server\/missing-helper'/)
  })

  it("says the tests couldn't run when it isn't a report", () => {
    expect(summarizeVitestJson("not json")).toBe("the unit tests couldn't run")
    expect(summarizeVitestJson(REPORT_LINE)).toBe("the unit tests couldn't run")
    expect(summarizeVitestJson("{}")).toBe("the unit tests couldn't run")
  })

  it("names at most two failures, each short and plain", () => {
    const report = JSON.parse(FAILING_VITEST_JSON) as { testResults: { assertionResults: { title: string; status: string; failureMessages: string[] }[] }[] }
    const failed = report.testResults[1].assertionResults[0]
    report.testResults[1].assertionResults = [1, 2, 3].map((n) => ({ ...failed, title: `case ${n} [see](https://x.example/a)`, failureMessages: [`Error: ${"x".repeat(400)}`] }))
    const summary = summarizeVitestJson(JSON.stringify(report))!
    expect(summary.split("; ")).toHaveLength(2)
    expect(summary).not.toContain("case 3")
    expect(summary).not.toMatch(/https?:|\[|\]/)
    for (const part of summary.split("; ")) expect(part.length).toBeLessThanOrEqual(200)
  })

  it("names a test file under server/ by its site path", () => {
    const report = JSON.parse(NOT_LOADED_VITEST_JSON) as { testResults: { name: string }[] }
    report.testResults[0].name = "/vercel/sandbox/site/server/availability.test.ts"
    expect(summarizeVitestJson(JSON.stringify(report))).toMatch(/^its unit tests in server\/availability\.test\.ts couldn't run/)
  })
})
