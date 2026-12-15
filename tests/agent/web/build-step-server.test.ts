import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Project, ServerRoute } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import type { BuildLog } from "@/lib/agent/builds"
import type { SiteBuildRow } from "@/lib/agent/web/build-state"
import { createSiteBuildStep, GATE_RERUN_ROUNDS, nextSiteStep, type SiteBuildDeps, type SiteStep } from "@/lib/agent/web/build-step"
import type { SitePageRow, SitePendingUpdate } from "@/lib/agent/web/pages-store"
import type { SiteServerRouteContext } from "@/lib/agent/web/server-builder"
import type { SiteFile } from "@/lib/generated-site/files"
import { buildCostParts } from "@/lib/plans"
import { SELF_TEST_BUDGET_MS } from "@/lib/server-routes/self-test"
import type { ServiceDefinition, ServiceSummary } from "@/lib/services/protocol"
import type { RestoredServerFile, SiteServerBlame } from "@/lib/site-server/routes-store"
import { pageFilePath, siteComponentPath, type SitePendingChanges, type SitePlan, type SiteServerRoute } from "@/lib/site-protocol"

import { rowsFrom, sitePlanFixture } from "./fixtures"

const BOOK: SiteServerRoute = { id: "book", path: "app/api/book/route.ts", purpose: "Books a treatment", services: ["backend"], access: "public", kind: "function" }
const QUOTE: SiteServerRoute = { id: "quote", path: "app/api/quote/route.ts", purpose: "Prices a course", services: ["openai"], access: "public", kind: "function" }
const HELPER = "server/availability.ts"

const routeCode = (name: string) => `// testBody: {}\nimport { ok, route } from "@/server/http";\nexport const POST = route(async () => ok({ ${name}: true }));\n`
const pageCode = "export default function Page() {\n  return <main>Page</main>\n}\n"

const OPENAI: ServiceDefinition = {
  slug: "openai",
  name: "OpenAI",
  purpose: "Answers",
  docsUrl: "https://platform.openai.com/docs",
  authKind: "api_key",
  fields: [
    { name: "OPENAI_API_KEY", label: "Key", kind: "secret", help: "" },
    // Refused by siteEnvNameProblem, so the VM never gets it and a route mustn't read it.
    { name: "NODE_OPTIONS", label: "Bad", kind: "secret", help: "" },
  ],
  allowedHosts: ["API.OpenAI.com", "10.0.0.1"],
  oauth: null,
  check: null,
  setupSteps: "",
  notes: "",
}

function summary(slug: string, status: ServiceSummary["status"], allowedHosts: string[]): ServiceSummary {
  return { slug, name: slug, purpose: "", docsUrl: "", authKind: "api_key", allowedHosts, setupSteps: "", status, checkResult: null, checkedAt: null, fields: [], oauthConnected: false }
}

function routeRow(path: string, extra: Partial<ServerRoute> = {}): ServerRoute {
  return {
    projectId: "p1",
    path,
    kind: "function",
    purpose: path,
    code: null,
    status: "pending",
    selfTest: null,
    selfTestDetail: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...extra,
  }
}

/** A two-page site, foundation and shell built, with two server routes waiting. */
function planWithRoutes(extra: Partial<SitePlan> = {}): SitePlan {
  const plan = sitePlanFixture()
  return { ...plan, pages: plan.pages.slice(0, 2), serverRoutes: [BOOK, QUOTE], buildSteps: { foundation: true, shell: true }, ...extra }
}

function harness(start: { plan?: SitePlan; pages?: SitePageRow[]; files?: SiteFile[]; routes?: ServerRoute[]; build?: Partial<SiteBuildRow> } = {}) {
  const plan = start.plan ?? planWithRoutes()
  const state = {
    plan,
    pages: (start.pages ?? rowsFrom(plan)).map((row) => ({ ...row })),
    files: new Map((start.files ?? []).map((file) => [file.path, file.content])),
    routes: (start.routes ?? plan.serverRoutes.map((route) => routeRow(route.path, { purpose: route.purpose }))).map((row) => ({ ...row })),
    build: {
      buildId: "b1",
      gateRounds: 0,
      gatePassed: false,
      gateStep: null,
      gateFailure: null,
      vmWaits: 0,
      vmUnavailable: false,
      ...start.build,
    } as SiteBuildRow,
    status: "building" as string,
  }
  const events: AgentEvent[] = []
  const steps: SiteStep["kind"][] = []
  const setRoute = (path: string, changes: Partial<ServerRoute>) => {
    const index = state.routes.findIndex((row) => row.path === path)
    if (index === -1) throw new Error(`no route ${path}`)
    state.routes[index] = { ...state.routes[index], ...changes }
    return { ...state.routes[index] }
  }
  const listFiles = () => [...state.files].map(([path, content]) => ({ path, content })).sort((a, b) => (a.path < b.path ? -1 : 1))
  const applyPending = (update?: SitePendingUpdate) => {
    if (!update) return
    const { pendingChanges, ...rest } = state.plan
    const next = update(pendingChanges)
    state.plan = { ...rest, ...(next ? { pendingChanges: next } : {}) }
  }
  const unqueue = (path: string) => {
    const pending = state.plan.pendingChanges
    if (!pending?.serverRoutes) return
    const { [path]: _gone, ...serverRoutes } = pending.serverRoutes
    state.plan = { ...state.plan, pendingChanges: { ...pending, serverRoutes } }
  }
  const setPage = (pageId: string, changes: Partial<SitePageRow>) => {
    const index = state.pages.findIndex((row) => row.pageId === pageId)
    state.pages[index] = { ...state.pages[index], ...changes }
    return { ...state.pages[index] }
  }

  const deps = {
    pages: {
      list: vi.fn(async () => state.pages.map((row) => ({ ...row }))),
      set: vi.fn(async (_p: string, pageId: string, changes: Partial<SitePageRow>) => setPage(pageId, changes)),
      failWaiting: vi.fn(async () => []),
      save: vi.fn(async (_p: string, pageId: string, changes: Partial<SitePageRow>, files: { put?: SiteFile[]; remove?: string[] } = {}) => {
        for (const file of files.put ?? []) state.files.set(file.path, file.content)
        for (const path of files.remove ?? []) state.files.delete(path)
        return setPage(pageId, changes)
      }),
    },
    files: {
      list: vi.fn(async () => listFiles()),
      put: vi.fn(async (_p: string, files: SiteFile[]) => void files.forEach((file) => state.files.set(file.path, file.content))),
      remove: vi.fn(async (_p: string, paths: string[]) => void paths.forEach((path) => state.files.delete(path))),
    },
    saveComponent: vi.fn(),
    serverRoutes: {
      list: vi.fn(async () => state.routes.map((row) => ({ ...row }))),
      // As the store does: "generating" clears the self-test, and only startEdit keeps it.
      setStatus: vi.fn(async (_p: string, path: string, status: ServerRoute["status"]) =>
        setRoute(path, { status, ...(status === "generating" ? { selfTest: null, selfTestDetail: null } : {}) }),
      ),
      startEdit: vi.fn(async (_p: string, path: string) => setRoute(path, { status: "generating" })),
      finish: vi.fn(async (_p: string, path: string, code: string, selfTest: { status: string; detail: string | null } | null, pending?: SitePendingUpdate) => {
        state.files.set(path, code)
        // As finishServerRoute: the route's queued change leaves the plan, then the round's note is made.
        unqueue(path)
        applyPending(pending)
        return setRoute(path, { status: "done", code, selfTest: selfTest?.status ?? null, selfTestDetail: selfTest?.detail ?? null })
      }),
      saveHelper: vi.fn(async (_p: string, path: string, purpose: string, code: string, pending?: SitePendingUpdate) => {
        state.files.set(path, code)
        applyPending(pending)
        const row = routeRow(path, { kind: "helper", purpose, code, status: "done" })
        state.routes = [...state.routes.filter((other) => other.path !== path), row]
        return row
      }),
      fail: vi.fn(async (_p: string, blamed: SiteServerBlame, restore?: { files: RestoredServerFile[]; pending?: SitePendingUpdate }) => {
        for (const path of [...blamed.routes, ...blamed.helpers]) state.files.delete(path)
        state.routes = state.routes.filter((row) => !blamed.helpers.includes(row.path))
        const rows = blamed.routes.filter((path) => state.routes.some((row) => row.path === path)).map((path) => setRoute(path, { status: "failed", code: null }))
        for (const file of restore?.files ?? []) {
          state.files.set(file.path, file.content)
          if (file.path.startsWith("app/api/")) {
            unqueue(file.path)
            rows.push(setRoute(file.path, { status: "done", code: file.content, selfTest: file.selfTest?.status ?? null, selfTestDetail: file.selfTest?.detail ?? null }))
          } else setRoute(file.path, { code: file.content })
        }
        applyPending(restore?.pending)
        return rows
      }),
    },
    buildServerRoute: vi.fn(
      async (ctx: SiteServerRouteContext, options: { onChecking?: () => void; selfTest?: { run: (code: string, body: Record<string, unknown>) => Promise<unknown> } }) => {
        options.onChecking?.()
        const code = routeCode(ctx.route.id)
        const tried = (await options.selfTest?.run(code, {})) as { status: "passed" } | undefined
        return { code, selfTest: { status: tried?.status ?? "passed", detail: null } }
      },
    ),
    trySiteRoute: vi.fn(async () => ({ status: "passed" as const })),
    services: {
      definitions: vi.fn(async () => [OPENAI]),
      summaries: vi.fn(async () => [summary("openai", "connected", ["api.openai.com"]), summary("zernio", "missing", ["api.zernio.com"])]),
    },
    build: {
      get: vi.fn(async () => ({ ...state.build })),
      update: vi.fn(async (_b: string, changes: Partial<SiteBuildRow>) => void Object.assign(state.build, changes)),
    },
    mergePlan: vi.fn(async (_p: string, changes: Partial<SitePlan>) => (state.plan = { ...state.plan, ...changes })),
    setProjectStatus: vi.fn(async (_p: string, status: string) => void (state.status = status)),
    saveMessage: vi.fn(async (_p: string, content: string) => ({ id: "m1", role: "assistant" as const, content, plan: null })),
    runner: {
      openForBuild: vi.fn(async () => "running" as const),
      sync: vi.fn(async () => true),
      exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
    },
    checkPage: vi.fn(async () => ({ ok: true as const })),
    runGateStep: vi.fn(async () => ({ ok: true as const })),
    writers: {
      foundation: vi.fn(),
      write: vi.fn(async () => ({ code: pageCode, style: [] as string[] })),
      fix: vi.fn(async (input: { code: string }) => input.code),
      review: vi.fn(async () => [] as string[]),
    },
    fillImages: vi.fn(async (_p: string, value: unknown) => value),
    refund: vi.fn(async () => 0),
    backend: { isLinked: vi.fn(async () => false), setUp: vi.fn(), status: vi.fn(async () => ({ state: "ready" })) },
    sleep: vi.fn(async () => {}),
    now: () => 0,
  }

  const log = { buildId: "b1", signal: new AbortController().signal, emit: (event: AgentEvent) => events.push(event), flush: vi.fn(async () => {}) }
  const project = () => ({ id: "p1", userId: 7, platform: "web", status: "building", chatLanguage: "en", plan: state.plan }) as unknown as Project
  const next = () =>
    nextSiteStep({ plan: state.plan, pages: state.pages, filePaths: new Set(state.files.keys()), serverRows: state.routes, build: state.build }).kind
  const step = () => {
    steps.push(next())
    return createSiteBuildStep(deps as unknown as SiteBuildDeps)(log as unknown as BuildLog, project())
  }
  const runAll = async (max = 40) => {
    for (let n = 1; n <= max; n++) if (!(await step())) return n
    throw new Error("the build never finished")
  }
  const ofType = <T extends AgentEvent["type"]>(type: T) => events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type)
  return { state, deps, events, steps, step, runAll, ofType }
}

beforeEach(() => {
  vi.stubEnv("APP_INTEGRATIONS", "1")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("nextSiteStep with server routes", () => {
  const snapshot = (plan: SitePlan, serverRows: { path: string; status: ServerRoute["status"] }[], files: string[] = []) => ({
    plan,
    pages: rowsFrom(plan),
    filePaths: new Set(files),
    serverRows,
    build: { gateRounds: 0, gatePassed: false, gateFailure: null, vmUnavailable: false, gateStep: null },
  })

  it("puts each waiting route after the components and their changes, and before the first page", () => {
    const component = { name: "BookingForm", feature: "booking", purpose: "Books" }
    const plan = planWithRoutes({ components: [component] })
    const rows = [{ path: BOOK.path, status: "done" as const }, { path: QUOTE.path, status: "pending" as const }]
    expect(nextSiteStep(snapshot(plan, rows))).toEqual({ kind: "component", name: "BookingForm" })
    const changing = { ...plan, pendingChanges: { edits: {}, components: { BookingForm: { purpose: "Books", request: "Bigger" } }, added: [], updated: [], removed: [] } }
    expect(nextSiteStep(snapshot(changing, rows, [siteComponentPath(component)]))).toMatchObject({ kind: "component-edit" })
    expect(nextSiteStep(snapshot(plan, rows, [siteComponentPath(component)]))).toEqual({ kind: "server-route", path: QUOTE.path })
    const built = rows.map((row) => ({ ...row, status: "done" as const }))
    expect(nextSiteStep(snapshot(plan, built, [siteComponentPath(component)]))).toEqual({ kind: "page", pageId: "home", stage: "write" })
  })

  it("writes a route without the VM, whose try is then skipped", () => {
    const plan = planWithRoutes()
    const waiting = snapshot(plan, [{ path: BOOK.path, status: "pending" }])
    expect(nextSiteStep({ ...waiting, build: { ...waiting.build, vmUnavailable: true } })).toEqual({ kind: "server-route", path: BOOK.path })
  })
})

describe("the server route step", () => {
  it("builds server routes after components and before the first page", async () => {
    const component = { name: "BookingForm", feature: "booking", purpose: "Books" }
    const h = harness({ plan: planWithRoutes({ components: [component] }) })
    h.deps.writers.write.mockImplementation(async () => ({ code: pageCode, style: [] }))
    await h.runAll()
    expect(h.steps.slice(0, 4)).toEqual(["component", "server-route", "server-route", "page"])
    expect(h.state.routes.map((row) => [row.path, row.status])).toEqual([
      [BOOK.path, "done"],
      [QUOTE.path, "done"],
    ])
    expect(h.state.status).toBe("ready")
  })

  it("saves a finished route with the site's files, writes it to the VM and says so, with mobile's events", async () => {
    const h = harness()
    expect(await h.step()).toBe(true)

    expect(h.deps.serverRoutes.finish).toHaveBeenCalledWith("p1", BOOK.path, routeCode("book"), { status: "passed", detail: null })
    expect(h.state.files.get(BOOK.path)).toBe(routeCode("book"))
    expect(h.ofType("site-files")).toContainEqual({ type: "site-files", put: [{ path: BOOK.path, content: routeCode("book") }], removed: [] })
    expect(h.deps.runner.sync).toHaveBeenCalledWith("p1", [{ path: BOOK.path, content: routeCode("book") }])

    const routeEvents = h.ofType("server-route").map((event) => [event.route.path, event.route.status, event.route.code])
    expect(routeEvents).toEqual([
      [BOOK.path, "generating", null],
      [BOOK.path, "done", routeCode("book")],
    ])
    const keys = h.ofType("status").map((event) => event.key)
    expect(keys).toEqual(["writingServerFunction", "checkingServerFunction", "tryingServerFunction"])
    expect(h.ofType("status")[0]).toMatchObject({ values: { name: "Books a treatment" } })
  })

  it("keeps a saved route done when writing it to the VM throws", async () => {
    const h = harness()
    h.deps.runner.sync.mockRejectedValueOnce(new Error("the VM hung up"))
    await expect(h.step()).rejects.toThrow("the VM hung up")
    expect(h.state.routes[0]).toMatchObject({ path: BOOK.path, status: "done", code: routeCode("book") })
    expect(h.deps.serverRoutes.setStatus).not.toHaveBeenCalledWith("p1", BOOK.path, "failed")
    // The retried delivery goes on to the next route.
    await h.step()
    expect(h.deps.serverRoutes.finish).toHaveBeenLastCalledWith("p1", QUOTE.path, routeCode("quote"), { status: "passed", detail: null })
  })

  it("tries the route as a dry run within the self-test budget, with the helpers and connected services", async () => {
    const h = harness({
      routes: [routeRow(BOOK.path), routeRow(QUOTE.path), routeRow(HELPER, { kind: "helper", code: "export const a = 1\n", status: "done" })],
      files: [{ path: HELPER, content: "export const a = 2\n" }],
    })
    await h.step()
    expect(h.deps.trySiteRoute).toHaveBeenCalledTimes(1)
    const input = (h.deps.trySiteRoute.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(input).toMatchObject({
      projectId: "p1",
      userId: 7,
      route: BOOK,
      code: routeCode("book"),
      testBody: {},
      connectedServices: ["openai"],
      backendConnected: true,
      // As stored in the site's files, which the formatter may have changed.
      helpers: [{ path: HELPER, code: "export const a = 2\n" }],
    })
    expect(input.budgetMs).toBeGreaterThan(0)
    expect(input.budgetMs).toBeLessThanOrEqual(SELF_TEST_BUDGET_MS)
  })

  it("checks the route against the credential names and hosts the VM gets", async () => {
    const h = harness({ routes: [routeRow(QUOTE.path, { purpose: QUOTE.purpose })], plan: planWithRoutes({ serverRoutes: [QUOTE] }) })
    await h.step()
    const ctx = (h.deps.buildServerRoute.mock.calls[0] as unknown[])[0] as SiteServerRouteContext
    expect(ctx.services.map((service) => [service.slug, service.credentialNames, service.allowedHosts])).toEqual([["openai", ["OPENAI_API_KEY"], ["api.openai.com"]]])
    // Connected services only, cleaned: the zernio service isn't connected.
    expect(ctx.allowedHosts).toEqual(["api.openai.com"])
    expect(ctx.current).toBeNull()
    expect(ctx.request).toBeNull()
  })

  it("saves each helper with the site's files and writes it to the VM", async () => {
    const h = harness()
    h.deps.buildServerRoute.mockImplementationOnce(async (ctx, options) => {
      await (options as unknown as { saveHelper: (path: string, purpose: string, code: string) => Promise<void> }).saveHelper(HELPER, "Open times", "export function f() {}\n")
      return { code: routeCode(ctx.route.id), selfTest: { status: "passed", detail: null } }
    })
    await h.step()
    expect(h.deps.serverRoutes.saveHelper).toHaveBeenCalledWith("p1", HELPER, "Open times", "export function f() {}\n")
    expect(h.state.files.get(HELPER)).toBe("export function f() {}\n")
    expect(h.deps.runner.sync).toHaveBeenCalledWith("p1", [{ path: HELPER, content: "export function f() {}\n" }])
    expect(h.ofType("site-files")[0]).toEqual({ type: "site-files", put: [{ path: HELPER, content: "export function f() {}\n" }], removed: [] })
  })

  it("marks a route that can't be written failed and goes on to the pages", async () => {
    const h = harness()
    h.deps.buildServerRoute.mockResolvedValueOnce({ problems: ["it reads process"] } as never)
    h.deps.buildServerRoute.mockRejectedValueOnce(new Error("the model is down"))
    h.deps.refund.mockResolvedValue(20)

    expect(await h.step()).toBe(true)
    expect(h.state.routes[0]).toMatchObject({ status: "failed", code: null })
    expect(h.state.files.has(BOOK.path)).toBe(false)
    // Its try's attempt goes from the VM, which the stored files don't have.
    expect(h.deps.runner.exec).toHaveBeenCalledWith("p1", "rm", ["-f", BOOK.path], expect.any(Number))
    expect(await h.step()).toBe(true)
    expect(h.state.routes[1]).toMatchObject({ status: "failed" })
    expect(h.ofType("server-route").at(-1)?.route).toMatchObject({ path: QUOTE.path, status: "failed" })

    await h.runAll()
    expect(h.steps.slice(0, 3)).toEqual(["server-route", "server-route", "page"])
    expect(h.state.pages.every((row) => row.status === "done")).toBe(true)
    // As on mobile: a function that couldn't be built fails the build, and its credits go back.
    expect(h.state.status).toBe("failed")
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    expect(h.deps.saveMessage.mock.calls.at(-1)?.[1]).toBe(
      'I built 2 of 2 pages. Books a treatment and Prices a course didn\'t come out right. I returned the 20 credits for what didn\'t finish. Say "try again" and I\'ll retry them, keeping the finished pages.',
    )
  })

  it("prepares and builds no routes with the integrations off", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "")
    const h = harness()
    await h.runAll()
    expect(h.deps.serverRoutes.list).not.toHaveBeenCalled()
    expect(h.deps.buildServerRoute).not.toHaveBeenCalled()
    expect(h.ofType("server-route")).toEqual([])
  })
})

describe("a quality gate that fails on server code", () => {
  const built = () => {
    const plan = planWithRoutes()
    const pages = rowsFrom(plan).map((row) => ({ ...row, status: "done" as const, stage: "done" as const }))
    const files = [
      ...plan.pages.map((page) => ({ path: pageFilePath(page), content: pageCode })),
      { path: BOOK.path, content: `import { openTimes } from "@/server/availability"\n${routeCode("book")}` },
      { path: QUOTE.path, content: routeCode("quote") },
      { path: HELPER, content: "export function openTimes(): string[] { return 1 }\n" },
      { path: "server/availability.test.ts", content: "import { openTimes } from \"@/server/availability\"\n" },
    ]
    const routes = [
      routeRow(BOOK.path, { status: "done", code: "x", purpose: BOOK.purpose }),
      routeRow(QUOTE.path, { status: "done", code: "y", purpose: QUOTE.purpose }),
      routeRow(HELPER, { kind: "helper", status: "done", code: "z" }),
      routeRow("server/availability.test.ts", { kind: "helper", status: "done", code: "t" }),
    ]
    return { plan, pages, files, routes }
  }

  it("fails the routes it names, not the pages, and refunds only what didn't finish", async () => {
    const { plan, pages, files, routes } = built()
    const output = "server/availability.ts(1,50): error TS2322: Type 'number' is not assignable to type 'string[]'."
    const h = harness({ plan, pages, files, routes, build: { gateFailure: { step: "types", output }, gateRounds: 2 } })
    h.deps.refund.mockResolvedValue(10)

    // The server code goes, and the gate runs once more without it.
    expect(await h.step()).toBe(true)
    // The helper with its test, and the route that imports it.
    const blamedServer = { routes: [BOOK.path], helpers: ["server/availability.test.ts", HELPER] }
    expect(h.deps.serverRoutes.fail).toHaveBeenCalledWith("p1", blamedServer)
    expect(h.deps.build.update).toHaveBeenCalledWith("b1", { gateFailure: { step: "types", output, blamedPageIds: [], blamedServer } })
    expect([...h.state.files.keys()].sort()).toEqual([...plan.pages.map(pageFilePath), QUOTE.path].sort())
    expect(h.deps.runner.exec).toHaveBeenCalledWith("p1", "rm", ["-f", BOOK.path, "server/availability.test.ts", HELPER], expect.any(Number))
    expect(h.ofType("site-files")).toContainEqual({ type: "site-files", put: [], removed: [BOOK.path, "server/availability.test.ts", HELPER] })
    expect(h.ofType("server-route").map((event) => [event.route.path, event.route.status])).toEqual([[BOOK.path, "failed"]])

    await h.runAll()
    // No page was blamed, failed or refunded in full (D6): the build fails for the route, and only it is refunded.
    expect(h.state.build.gatePassed).toBe(true)
    expect(h.state.pages.every((row) => row.status === "done")).toBe(true)
    expect(h.deps.pages.save).not.toHaveBeenCalled()
    expect(h.deps.refund).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    expect(h.state.status).toBe("failed")
    expect(h.deps.saveMessage.mock.calls.at(-1)?.[1]).toContain("Books a treatment didn't come out right")
  })

  it("runs the gate once more after a failure only in server code, which blames a page the cut output hid", async () => {
    const { plan, pages, files, routes } = built()
    const home = pageFilePath(plan.pages[0])
    const h = harness({ plan, pages, files, routes, build: { gateFailure: { step: "types", output: `${QUOTE.path}(2,1): error TS2304` }, gateRounds: 2 } })
    h.deps.runGateStep.mockResolvedValueOnce({ ok: false, step: "format", output: `${home}(1,1): error TS1005` } as never)

    expect(await h.step()).toBe(true)
    expect(h.state.build).toMatchObject({ gateStep: null, gateFailure: null, gateRounds: GATE_RERUN_ROUNDS })
    await h.runAll()

    expect(h.steps).toEqual(["finish", "gate", "finish"])
    expect(h.deps.runGateStep).toHaveBeenCalledTimes(1)
    expect(h.deps.writers.fix).not.toHaveBeenCalled()
    expect(h.state.pages.find((row) => row.pageId === "home")?.status).toBe("failed")
    expect(h.deps.serverRoutes.fail).toHaveBeenCalledTimes(1)
    expect(h.state.status).toBe("failed")
  })

  it("runs that extra gate only once, however its next failure falls", async () => {
    const { plan, pages, files, routes } = built()
    const h = harness({ plan, pages, files, routes, build: { gateFailure: { step: "types", output: `${QUOTE.path}(2,1): error TS2304` }, gateRounds: 2 } })
    h.deps.runGateStep.mockResolvedValueOnce({ ok: false, step: "format", output: `${BOOK.path}(3,1): error TS2304` } as never)

    await h.runAll()

    expect(h.steps).toEqual(["finish", "gate", "finish"])
    expect(h.deps.runGateStep).toHaveBeenCalledTimes(1)
    expect(h.deps.serverRoutes.fail.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { routes: [QUOTE.path], helpers: [] },
      { routes: [BOOK.path], helpers: [] },
    ])
    expect(h.state.pages.every((row) => row.status === "done")).toBe(true)
    expect(h.deps.refund).not.toHaveBeenCalledWith("b1", { all: true })
    expect(h.state.status).toBe("failed")
  })

  it("makes the same choice when the finish runs again after its files are gone", async () => {
    const { plan, pages, files, routes } = built()
    const output = `${QUOTE.path}(2,1): error TS2304: Cannot find name 'x'.`
    // The gate has run again already, so this finish ends the build.
    const h = harness({ plan, pages, files, routes, build: { gateFailure: { step: "types", output }, gateRounds: GATE_RERUN_ROUNDS } })
    h.deps.saveMessage.mockRejectedValueOnce(new Error("interrupted"))
    await expect(h.step()).rejects.toThrow("interrupted")
    expect(h.state.files.has(QUOTE.path)).toBe(false)

    expect(await h.step()).toBe(false)
    expect(h.deps.serverRoutes.fail).toHaveBeenLastCalledWith("p1", { routes: [QUOTE.path], helpers: [] })
    expect(h.deps.refund).not.toHaveBeenCalledWith("b1", { all: true })
  })

  it("still blames a page the output names, beside a route", async () => {
    const { plan, pages, files, routes } = built()
    const home = pageFilePath(plan.pages[0])
    const output = `${home}(1,1): error TS1005\n${QUOTE.path}(2,1): error TS2304`
    const h = harness({ plan, pages, files, routes, build: { gateFailure: { step: "types", output }, gateRounds: 2 } })
    expect(await h.step()).toBe(false)
    expect(h.state.pages.find((row) => row.pageId === "home")?.status).toBe("failed")
    expect(h.deps.serverRoutes.fail).toHaveBeenCalledWith("p1", { routes: [QUOTE.path], helpers: [] })
  })
})

describe("a round of changes to server routes", () => {
  const OLD_BOOK = `// testBody: {}\nimport { openTimes } from "@/server/availability"\nexport const POST = 1 // the old booking\n`
  const OLD_HELPER = "export function openTimes(): string[] { return [] }\n"
  const NEW_BOOK = `// testBody: {}\nimport { openTimes } from "@/server/availability"\nexport const POST = 2 // the new booking\n`
  const NEW_HELPER = "export function openTimes(day: string): string[] { return [day] }\n"
  const REQUEST = "re-check the slot"

  /** A built site whose round of changes edits book's route; quote's route is older than the round and untouched. */
  function round(extra: Partial<SitePendingChanges> = {}, routeStatus: ServerRoute["status"] = "pending") {
    const base = planWithRoutes()
    const plan: SitePlan = {
      ...base,
      pendingChanges: { edits: {}, components: {}, serverRoutes: { [BOOK.path]: REQUEST }, added: [], updated: [BOOK.purpose], removed: [], ...extra },
    }
    const pages = rowsFrom(plan).map((row) => ({ ...row, status: "done" as const, stage: "done" as const }))
    const files = [
      ...plan.pages.map((page) => ({ path: pageFilePath(page), content: pageCode })),
      { path: BOOK.path, content: OLD_BOOK },
      { path: QUOTE.path, content: `import { openTimes } from "@/server/availability"\n${routeCode("quote")}` },
      { path: HELPER, content: OLD_HELPER },
    ]
    const routes = [
      // prepareSiteServerRoutes has set book's route waiting again, with its code.
      routeRow(BOOK.path, { status: routeStatus, code: OLD_BOOK, purpose: BOOK.purpose, selfTest: "passed", selfTestDetail: null }),
      routeRow(QUOTE.path, { status: "done", code: routeCode("quote"), purpose: QUOTE.purpose }),
      routeRow(HELPER, { kind: "helper", status: "done", code: OLD_HELPER, purpose: "Open times" }),
    ]
    return { plan, pages, files, routes }
  }

  it("changes an edited route from its code, and notes the code it replaced", async () => {
    const h = harness(round())
    await h.step()
    const ctx = (h.deps.buildServerRoute.mock.calls[0] as unknown[])[0] as SiteServerRouteContext
    expect(ctx.current).toBe(OLD_BOOK)
    expect(ctx.request).toBe(REQUEST)
    expect(h.state.files.get(BOOK.path)).toBe(routeCode("book"))
    expect(h.state.plan.pendingChanges?.serverRoutes).toEqual({})
    expect(h.state.plan.pendingChanges?.serverBuilt).toEqual({
      [BOOK.path]: { request: REQUEST, previousCode: OLD_BOOK, previousSelfTest: { status: "passed", detail: null } },
    })
    // Written again without dropping the old code's self-test, and the workspace isn't shown it while it's written.
    expect(h.deps.serverRoutes.startEdit).toHaveBeenCalledWith("p1", BOOK.path)
    expect(h.deps.serverRoutes.setStatus).not.toHaveBeenCalledWith("p1", BOOK.path, "generating")
    expect(h.ofType("server-route")[0].route).toMatchObject({ path: BOOK.path, status: "generating", selfTest: null })
  })

  it("a change round where a route edit fails its self-test keeps the old code", async () => {
    const h = harness(round())
    h.deps.buildServerRoute.mockResolvedValueOnce({ code: NEW_BOOK, selfTest: { status: "failed", detail: "It answered 500." } } as never)
    h.deps.refund.mockResolvedValue(5)

    expect(await h.step()).toBe(true)
    expect(h.deps.serverRoutes.finish).not.toHaveBeenCalled()
    // Still done with its old code and its old self-test, in the store, the row and the VM; not deleted.
    expect(h.state.routes[0]).toMatchObject({ path: BOOK.path, status: "done", code: OLD_BOOK, selfTest: "passed" })
    expect(h.state.files.get(BOOK.path)).toBe(OLD_BOOK)
    expect(h.deps.runner.sync).toHaveBeenLastCalledWith("p1", [{ path: BOOK.path, content: OLD_BOOK }])
    expect(h.deps.runner.exec).not.toHaveBeenCalledWith("p1", "rm", ["-f", BOOK.path], expect.any(Number))
    expect(h.ofType("server-route").at(-1)?.route).toMatchObject({ path: BOOK.path, status: "done" })
    // Its change stays queued, so a retry makes it again.
    expect(h.state.plan.pendingChanges?.serverRoutes).toEqual({ [BOOK.path]: REQUEST })

    await h.runAll()
    expect(h.state.status).toBe("failed")
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    const [, content, , left] = h.deps.saveMessage.mock.calls.at(-1) as unknown as [string, string, boolean, SitePendingChanges]
    expect(content).toContain(BOOK.purpose)
    expect(left.serverRoutes).toEqual({ [BOOK.path]: REQUEST })
  })

  it("keeps the old code when the edit can't be written, and fails a new route that can't", async () => {
    const h = harness(round({ serverRoutes: { [BOOK.path]: REQUEST, [QUOTE.path]: "" } }))
    h.state.routes[1] = routeRow(QUOTE.path, { status: "pending", purpose: QUOTE.purpose })
    h.state.files.delete(QUOTE.path)
    h.deps.buildServerRoute.mockResolvedValueOnce({ problems: ["it reads process"] } as never)
    h.deps.buildServerRoute.mockRejectedValueOnce(new Error("the model is down"))
    await h.step()
    await h.step()
    expect(h.state.routes[0]).toMatchObject({ status: "done", code: OLD_BOOK })
    expect(h.state.routes[1]).toMatchObject({ status: "failed", code: null })
    expect(h.deps.runner.exec).toHaveBeenCalledWith("p1", "rm", ["-f", QUOTE.path], expect.any(Number))
  })

  it("a gate failure in an edited route restores it", async () => {
    const previousSelfTest = { status: "passed" as const, detail: null }
    const start = round({ serverRoutes: {}, serverBuilt: { [BOOK.path]: { request: REQUEST, previousCode: OLD_BOOK, previousSelfTest } } }, "done")
    const files = start.files.map((file) => (file.path === BOOK.path ? { ...file, content: NEW_BOOK } : file))
    const routes = start.routes.map((row) => (row.path === BOOK.path ? { ...row, code: NEW_BOOK, selfTest: "failed" } : row))
    const output = `${BOOK.path}(3,14): error TS2322: Type 'number' is not assignable to type 'string'.`
    const h = harness({ ...start, files, routes, build: { gateFailure: { step: "types", output }, gateRounds: 2 } })

    expect(await h.step()).toBe(true)
    expect(h.deps.serverRoutes.fail).toHaveBeenCalledWith(
      "p1",
      { routes: [], helpers: [] },
      { files: [{ path: BOOK.path, content: OLD_BOOK, selfTest: previousSelfTest }], pending: expect.any(Function) },
    )
    expect(h.state.files.get(BOOK.path)).toBe(OLD_BOOK)
    expect(h.state.routes[0]).toMatchObject({ status: "done", code: OLD_BOOK, selfTest: "passed" })
    expect(h.deps.runner.sync).toHaveBeenCalledWith("p1", [{ path: BOOK.path, content: OLD_BOOK }])
    expect(h.ofType("site-files")).toContainEqual({ type: "site-files", put: [{ path: BOOK.path, content: OLD_BOOK }], removed: [] })
    // Handed back: its change is queued again and the round no longer counts it as built.
    expect(h.state.plan.pendingChanges?.serverRoutes).toEqual({ [BOOK.path]: REQUEST })
    expect(h.state.plan.pendingChanges?.serverBuilt).toEqual({})

    // The gate runs once more and passes; the round fails with the route on its old code, refunded only in part.
    await h.runAll()
    expect(h.state.status).toBe("failed")
    expect(h.deps.serverRoutes.fail).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).not.toHaveBeenCalledWith("b1", { all: true })
    expect(h.state.routes[0]).toMatchObject({ status: "done", code: OLD_BOOK })
  })

  it("an untouched earlier route is never blamed", async () => {
    const start = round({ serverRoutes: {}, serverBuilt: { [BOOK.path]: { request: REQUEST, previousCode: OLD_BOOK } } }, "done")
    const output = `${QUOTE.path}(2,1): error TS2304: Cannot find name 'x'.`
    const h = harness({ ...start, build: { gateFailure: { step: "types", output }, gateRounds: GATE_RERUN_ROUNDS } })
    await h.runAll()
    expect(h.deps.serverRoutes.fail).not.toHaveBeenCalled()
    expect(h.state.routes[1]).toMatchObject({ path: QUOTE.path, status: "done", code: routeCode("quote") })
    expect(h.state.files.has(QUOTE.path)).toBe(true)
    expect(h.deps.runner.exec).not.toHaveBeenCalledWith("p1", "rm", expect.arrayContaining([QUOTE.path]), expect.any(Number))
  })

  it("restores a blamed shared helper's previous code, with the round's routes that import it, and not an older one", async () => {
    const start = round(
      {
        serverRoutes: {},
        serverBuilt: {
          [HELPER]: { request: "", previousCode: OLD_HELPER },
          [BOOK.path]: { request: REQUEST, previousCode: OLD_BOOK },
        },
      },
      "done",
    )
    const files = start.files.map((file) => (file.path === HELPER ? { ...file, content: NEW_HELPER } : file.path === BOOK.path ? { ...file, content: NEW_BOOK } : file))
    // Quote's route is older than the round; the helper changed under it.
    const output = `${QUOTE.path}(1,10): error TS2554: Expected 1 arguments, but got 0.`
    const h = harness({ ...start, files, build: { gateFailure: { step: "types", output }, gateRounds: 2 } })

    await h.step()
    expect(h.deps.serverRoutes.fail).toHaveBeenCalledWith(
      "p1",
      { routes: [], helpers: [] },
      {
        files: [
          { path: BOOK.path, content: OLD_BOOK },
          { path: HELPER, content: OLD_HELPER },
        ],
        pending: expect.any(Function),
      },
    )
    expect(h.state.files.get(HELPER)).toBe(OLD_HELPER)
    expect(h.state.files.get(BOOK.path)).toBe(OLD_BOOK)
    expect(h.state.files.has(QUOTE.path)).toBe(true)
    expect(h.state.plan.pendingChanges?.serverRoutes).toEqual({ [BOOK.path]: REQUEST })
  })

  it("fails a route the round made when the gate blames it, as in a first build", async () => {
    const start = round({ serverRoutes: {}, serverBuilt: { [BOOK.path]: { request: "", previousCode: null } } }, "done")
    const output = `${BOOK.path}(3,1): error TS2304`
    const h = harness({ ...start, build: { gateFailure: { step: "types", output }, gateRounds: 2 } })
    await h.step()
    expect(h.deps.serverRoutes.fail).toHaveBeenCalledWith("p1", { routes: [BOOK.path], helpers: [] }, { files: [], pending: expect.any(Function) })
    expect(h.state.routes[0]).toMatchObject({ status: "failed", code: null })
    expect(h.state.files.has(BOOK.path)).toBe(false)
  })
})

describe("pricing", () => {
  it("charges and refunds web routes like pages", () => {
    const plan = planWithRoutes()
    expect(buildCostParts(plan, [], [])).toMatchObject({ screens: 20, serverRoutes: 20 })
    expect(buildCostParts(plan, [], [{ path: BOOK.path, code: "built" }, { path: QUOTE.path, code: null }])).toMatchObject({ serverRoutes: 10 })
  })
})
