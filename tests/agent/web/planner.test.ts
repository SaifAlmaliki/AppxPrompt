import { beforeEach, describe, expect, it, vi } from "vitest"

vi.hoisted(() => {
  vi.stubEnv("APP_INTEGRATIONS", "")
})

const mocks = vi.hoisted(() => ({
  /** What each table's select returns. */
  rows: {} as Record<string, unknown[]>,
  /** Every insert and update, in order. */
  saved: [] as { op: string; table: string; values?: Record<string, unknown>; set?: Record<string, unknown>; where?: unknown }[],
  /** What the model was given, and what its tools answered, per run. */
  calls: [] as { input: unknown; toolOutputs: { name: string; output: string }[] }[],
  /** One entry per `run(...)`: the model responses of that run. */
  script: [] as Step[][][],
  pageRows: [] as { slug: string; code: string | null }[],
  sync: vi.fn(async () => true),
  /** The plan mergeSitePlan merges into. */
  stored: null as unknown,
  /** site_files, by path. */
  files: new Map<string, string>(),
  backend: null as unknown,
  webOn: true,
  /** Whether a publish is taking its snapshot of the site. */
  snapshot: vi.fn(async () => false),
}))

vi.mock("@/lib/publish/site/snapshot", () => ({ publishSnapshotRunning: mocks.snapshot }))

type Step = { text: string } | { call: string; args: unknown }

vi.mock("@openai/agents", () => {
  type Tool = { name: string; execute: (input: unknown, runContext: unknown) => Promise<string> }
  const raw = (data: object) => ({ type: "raw_model_stream_event", data })
  return {
    Agent: class {
      constructor(public config: { name: string; tools: Tool[] }) {}
    },
    assistant: (content: string) => ({ role: "assistant", content }),
    user: (content: string) => ({ role: "user", content }),
    tool: (config: object) => ({ type: "function", ...config }),
    run: async (agent: { config: { tools: Tool[] } }, input: unknown, options: { context: unknown }) => {
      const responses = mocks.script.shift() ?? []
      const call = { input: structuredClone(input), toolOutputs: [] as { name: string; output: string }[] }
      mocks.calls.push(call)
      let finish: () => void = () => {}
      const completed = new Promise<void>((resolve) => (finish = resolve))
      async function* events() {
        for (const response of responses) {
          yield raw({ type: "response_started" })
          const toolCalls: { call: string; args: unknown }[] = []
          for (const step of response) {
            if ("text" in step) yield raw({ type: "output_text_delta", delta: step.text })
            else toolCalls.push(step)
          }
          for (const { call: name, args } of toolCalls) {
            const output = await agent.config.tools.find((t) => t.name === name)!.execute(args, { context: options.context })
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
  const serialize = (value: unknown): unknown => {
    if (is(value, SQL)) return dialect.sqlToQuery(value)
    return value
  }
  function chain(rows: () => unknown[], record?: (method: string, arg: unknown) => unknown[] | void) {
    let result: unknown[] | undefined
    const link: Record<string, unknown> = {}
    for (const name of ["from", "where", "orderBy", "limit", "values", "set", "returning"]) {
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
            if (method === "values") write.values = arg as Record<string, unknown>
            if (method === "returning") {
              const row: Record<string, unknown> = { id: "message-1", ...write.values, plan: write.values.sitePlan ?? null }
              return [Object.fromEntries(Object.keys(arg as object).map((key) => [key, row[key]]))]
            }
          }
        )
      },
      update: (table: Table) => {
        const write = { op: "update", table: getTableName(table), set: {} as Record<string, unknown>, where: null as unknown }
        mocks.saved.push(write)
        return chain(
          () => [],
          (method, arg) => {
            if (method === "set") write.set = arg as Record<string, unknown>
            if (method === "where") write.where = serialize(arg)
          }
        )
      },
    },
  }
})
vi.mock("@/lib/agent/config", () => ({ configureAgents: vi.fn(), DEFAULT_SCREEN_COUNT: 3, PLANNER_MODEL: "planner-model" }))
vi.mock("@/lib/agent/web/pages-store", () => ({ sitePageCostRows: vi.fn(async () => mocks.pageRows) }))
vi.mock("@/lib/generated-site/store", () => ({
  putSiteFiles: vi.fn(async (_projectId: string, files: { path: string; content: string }[]) => {
    for (const file of files) mocks.files.set(file.path, file.content)
  }),
  readSiteFiles: vi.fn(async (_projectId: string, paths: string[]) =>
    paths.filter((path) => mocks.files.has(path)).map((path) => ({ path, content: mocks.files.get(path)! }))
  ),
}))
vi.mock("@/lib/site-sandbox/runner", () => ({ getSiteRunner: () => ({ sync: mocks.sync }) }))
vi.mock("@/lib/cloudhike/backend", () => ({
  getBackendStatus: vi.fn(async () => mocks.backend),
  setUpBackend: vi.fn(),
}))
vi.mock("@/lib/web-projects/flags", () => ({ webProjectsEnabled: () => mocks.webOn }))
vi.mock("@/lib/agent/web/site-plan", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/agent/web/site-plan")>()
  return {
    ...actual,
    mergeSitePlan: vi.fn(async (_projectId: string, changes: object) => {
      mocks.stored = { ...(mocks.stored as object), ...changes }
      return mocks.stored
    }),
  }
})

import type { Project } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import { ProjectRun } from "@/lib/agent/runs"
import type { BackendStatus } from "@/lib/backend-protocol"
import { getBackendStatus, setUpBackend } from "@/lib/cloudhike/backend"
import { runWebPlannerTurn, webPlannerTools, type WebPlannerContext } from "@/lib/agent/web/planner"
import { mergeSitePlan, sitePlanTitle, type SitePlanInput } from "@/lib/agent/web/site-plan"
import { DESIGN_DIRECTIONS } from "@/lib/generated-site/directions"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { putSiteFiles } from "@/lib/generated-site/store"
import { chatPieces } from "@/lib/interview-choices"
import { MAX_PROJECT_NAME_LENGTH } from "@/lib/projects"
import type { SitePlan } from "@/lib/site-protocol"

const PROJECT_ID = "22222222-2222-4222-8222-222222222222"

const PROJECT: Project = {
  id: PROJECT_ID,
  userId: 7,
  title: "Website App",
  prompt: "a site for my physiotherapy clinic",
  platform: "web",
  chatLanguage: "en",
  status: "planning",
  plan: null,
  titleByOwner: false,
  isPublic: false,
  createdAt: new Date("2026-12-01T09:00:00.000Z"),
  updatedAt: new Date("2026-12-01T09:00:00.000Z"),
}

type InputPage = SitePlanInput["pages"][number]

const page = (id: string, path: string, extra: Partial<InputPage> = {}): InputPage => ({
  id,
  name: id,
  path,
  purpose: `The ${id} page`,
  keyElements: ["hero"],
  kind: "marketing",
  access: "public",
  ...extra,
})

function planInput(extra: Partial<SitePlanInput> = {}, pages = 3): SitePlanInput {
  const paths = ["/", "/services", "/contact", "/about", "/pricing", "/faq"]
  return {
    siteName: "Harbour Physio",
    tagline: "Physiotherapy in Leith",
    summary: "A physiotherapy clinic in Leith.",
    targetUsers: "Runners",
    design: { direction: "calm-clinical", themeId: "linen" },
    pages: paths.slice(0, pages).map((path, i) => page(i === 0 ? "home" : path.slice(1), path)),
    navigation: { header: [{ label: "Home", path: "/" }], footer: [], signIn: false, headerVariant: null, footerVariant: null },
    contact: { address: null, phone: null, email: null, hours: [] },
    confidence: 97,
    openDecisions: [],
    ...extra,
  }
}

type TestTool = { name: string; execute: (input: unknown, runContext: unknown) => Promise<string> }

function toolNamed(name: string) {
  return (webPlannerTools() as unknown as TestTool[]).find((t) => t.name === name)!
}

const DISCONNECTED: BackendStatus = { available: true, accountConnected: false, state: "disconnected", services: [], dashboardUrl: null, error: null }
const CONNECTED: BackendStatus = { ...DISCONNECTED, accountConnected: true, state: "linked" }

function context(extra: Partial<WebPlannerContext> = {}) {
  const run = { emit: vi.fn() }
  const ctx = {
    project: PROJECT,
    projectId: PROJECT_ID,
    run,
    backend: DISCONNECTED,
    backendRequested: false,
    pageRows: [],
    status: "planning",
    plan: null,
    builtPages: 0,
    assetNames: [],
    account: { plan: "free", credits: 100 },
    locale: "en",
    proposedPlan: null,
    confirmed: false,
    changes: null,
    priorAssistantReplies: 3,
    latestUserMessage: "Runners, mostly.",
    interviewBlocked: false,
    turnStartedAt: Date.now(),
    ...extra,
  } as unknown as WebPlannerContext
  return { ctx, emit: run.emit }
}

async function callTool(name: string, input: unknown, ctx: WebPlannerContext) {
  return toolNamed(name).execute(input, { context: ctx })
}

const projectUpdates = () => mocks.saved.filter((write) => write.op === "update" && write.table === "projects")

function savedPlan(): SitePlan {
  const plan = projectUpdates()[0]?.set?.plan
  if (!plan) throw new Error("no plan saved")
  return plan as SitePlan
}

beforeEach(() => {
  mocks.saved = []
  mocks.calls = []
  mocks.script = []
  mocks.rows = {}
  mocks.pageRows = []
  mocks.stored = null
  mocks.files = new Map()
  mocks.sync.mockClear()
  vi.mocked(putSiteFiles).mockClear()
  vi.mocked(mergeSitePlan).mockClear()
  vi.mocked(setUpBackend).mockReset()
  vi.mocked(getBackendStatus).mockClear()
  mocks.backend = DISCONNECTED
  mocks.webOn = true
  mocks.snapshot.mockReset()
  mocks.snapshot.mockResolvedValue(false)
})

const names = (tools: { name: string }[]) => tools.map((t) => t.name)

describe("webPlannerTools", () => {
  it("has the website tools, in order", () => {
    expect(names(webPlannerTools() as never)).toEqual(["propose_plan", "confirm_plan", "update_app", "set_theme", "setup_backend", "request_backend"])
  })

})

describe("the tools that write, while a publish takes its snapshot", () => {
  const PUBLISHING = /^Nothing changed: the site is being published right now.*send this request again once the site is live\.$/
  const otherTheme = DESIGN_DIRECTIONS["calm-clinical"].themes.find((theme) => theme.id !== "linen")!

  beforeEach(() => mocks.snapshot.mockResolvedValue(true))

  const nothingWritten = () => {
    expect(mocks.saved).toEqual([])
    expect(putSiteFiles).not.toHaveBeenCalled()
    expect(mergeSitePlan).not.toHaveBeenCalled()
  }

  it("propose_plan saves no plan", async () => {
    const { ctx, emit } = context()
    expect(await callTool("propose_plan", planInput(), ctx)).toMatch(PUBLISHING)
    expect(mocks.snapshot).toHaveBeenCalledWith(PROJECT)
    nothingWritten()
    expect(ctx.proposedPlan).toBeNull()
    expect(emit).not.toHaveBeenCalled()
  })

  it("set_theme switches nothing", async () => {
    const plan = proposed({ buildSteps: { foundation: true, shell: true } })
    mocks.stored = plan
    const { ctx, emit } = context({ plan, status: "ready", builtPages: 3 })
    expect(await callTool("set_theme", { direction: null, themeId: otherTheme.id }, ctx)).toMatch(PUBLISHING)
    nothingWritten()
    expect(ctx.plan).toBe(plan)
    expect(emit).not.toHaveBeenCalled()
  })

  it("setup_backend sets nothing up", async () => {
    const { ctx } = context({ plan: proposed(), status: "ready", builtPages: 3, backend: CONNECTED })
    expect(await callTool("setup_backend", {}, ctx)).toMatch(PUBLISHING)
    expect(setUpBackend).not.toHaveBeenCalled()
    nothingWritten()
  })

  it("request_backend marks nothing and opens no dialog", async () => {
    const plan = proposed()
    mocks.stored = plan
    const { ctx, emit } = context({ plan, status: "ready", builtPages: 3 })
    expect(await callTool("request_backend", { reason: "Bookings." }, ctx)).toMatch(PUBLISHING)
    nothingWritten()
    expect(ctx.backendRequested).toBe(false)
    expect(emit).not.toHaveBeenCalled()
  })
})

describe("setup_backend and request_backend work for websites", () => {
  const NOT_YET = "This isn't available for websites yet. Tell the person it arrives in a coming update."

  it("setup_backend sets up the site's backend and keeps the plan it saved", async () => {
    const built = proposed({ buildSteps: { foundation: true, shell: true } })
    const connected = { ...built, backend: { apiPath: `/api/apps/${PROJECT_ID}`, authUrl: null, authKey: null, services: ["postgres" as const] } }
    vi.mocked(setUpBackend).mockResolvedValueOnce({ ok: true, plan: connected, services: [{ type: "postgres", status: "ready" }] })
    mocks.backend = { ...CONNECTED, state: "ready" }
    const { ctx, emit } = context({ plan: built, status: "ready", builtPages: 3, backend: CONNECTED })
    const answer = await callTool("setup_backend", {}, ctx)
    expect(answer).not.toBe(NOT_YET)
    expect(answer).toMatch(/^Done\./)
    expect(answer).toContain("postgres")
    expect(setUpBackend).toHaveBeenCalledWith(PROJECT, { emit: expect.any(Function) })
    // Its events reach the chat.
    vi.mocked(setUpBackend).mock.calls[0][1].emit({ type: "status", label: null })
    expect(emit).toHaveBeenCalledWith({ type: "status", label: null })
    expect(ctx.plan).toEqual(connected)
    expect(ctx.backend).toEqual({ ...CONNECTED, state: "ready" })
  })

  it("setup_backend says why it failed", async () => {
    vi.mocked(setUpBackend).mockResolvedValueOnce({ ok: false, message: "CloudHike is busy." })
    const { ctx } = context({ plan: proposed(), status: "ready", builtPages: 3, backend: CONNECTED })
    expect(await callTool("setup_backend", {}, ctx)).toBe("The backend wasn't set up: CloudHike is busy.")
  })

  it("setup_backend refuses while building, before any page is built, unconnected, or with websites off", async () => {
    const answers = [
      await callTool("setup_backend", {}, context({ plan: proposed(), status: "building", builtPages: 1, backend: CONNECTED }).ctx),
      await callTool("setup_backend", {}, context({ plan: proposed(), status: "planning", builtPages: 0, backend: CONNECTED }).ctx),
      await callTool("setup_backend", {}, context({ plan: proposed(), status: "ready", builtPages: 3 }).ctx),
    ]
    expect(answers[0]).toMatch(/being built/)
    expect(answers[1]).toMatch(/No pages are built yet/)
    expect(answers[2]).toMatch(/Call request_backend/)
    mocks.webOn = false
    expect(await callTool("setup_backend", {}, context({ plan: proposed(), status: "ready", builtPages: 3, backend: CONNECTED }).ctx)).toBe(NOT_YET)
    expect(setUpBackend).not.toHaveBeenCalled()
  })

  it("request_backend marks the plan and opens the Connect Backend dialog", async () => {
    const plan = proposed()
    mocks.stored = plan
    const { ctx, emit } = context({ plan, status: "ready", builtPages: 3 })
    const answer = await callTool("request_backend", { reason: "Bookings need to reach the clinic." }, ctx)
    expect(answer).not.toBe(NOT_YET)
    expect(answer).toMatch(/Connect Backend dialog is open/)
    expect(mergeSitePlan).toHaveBeenCalledWith(PROJECT_ID, { backendNeeded: true })
    expect(ctx.plan?.backendNeeded).toBe(true)
    expect(emit).toHaveBeenCalledWith({ type: "site-plan", plan: ctx.plan })
    expect(emit).toHaveBeenCalledWith({ type: "backend-request", reason: "Bookings need to reach the clinic." })
  })

  it("request_backend before a plan carries over into the plan proposed after it", async () => {
    const { ctx, emit } = context()
    await callTool("request_backend", { reason: "Bookings." }, ctx)
    expect(mergeSitePlan).not.toHaveBeenCalled()
    expect(emit).toHaveBeenCalledWith({ type: "backend-request", reason: "Bookings." })
    await callTool("propose_plan", planInput(), ctx)
    expect(savedPlan().backendNeeded).toBe(true)
  })

  it("request_backend doesn't open the dialog when the backend is connected", async () => {
    const { ctx, emit } = context({ plan: proposed(), backend: CONNECTED })
    expect(await callTool("request_backend", { reason: "x" }, ctx)).toMatch(/already connected/)
    expect(emit).not.toHaveBeenCalled()
  })
})

describe("propose_plan", () => {
  it("saves a valid plan and emits site-plan", async () => {
    const { ctx, emit } = context({ locale: "ar" })
    const answer = await callTool("propose_plan", planInput(), ctx)
    expect(answer).toMatch(/^Plan saved\./)
    expect(projectUpdates()).toHaveLength(1)
    expect(projectUpdates()[0].set).toMatchObject({ status: "planning" })
    const plan = savedPlan()
    expect(plan.locale).toBe("ar")
    expect(plan.buildSteps).toBeUndefined()
    expect(plan.serverRoutes).toEqual([])
    expect(emit).toHaveBeenCalledWith({ type: "site-plan", plan })
    expect(ctx.proposedPlan).toBe(plan)
    expect(ctx.plan).toBe(plan)
  })

  it("only updates a website's row", async () => {
    await callTool("propose_plan", planInput(), context().ctx)
    const where = projectUpdates()[0].where as { sql: string; params: unknown[] }
    expect(where.sql).toContain('"projects"."platform" = ')
    expect(where.params).toEqual([PROJECT_ID, "web"])
  })

  it("refuses six pages on Free and opens the upgrade popup", async () => {
    const { ctx, emit } = context()
    const answer = await callTool("propose_plan", planInput({}, 6), ctx)
    expect(answer).toMatch(/^Plan not saved:/)
    expect(answer).toContain("5 pages per website")
    expect(emit).toHaveBeenCalledWith({ type: "upgrade", reason: "screens" })
    expect(mocks.saved).toEqual([])
  })

  it("needs a sign-in page for a signed-in page, and then shows the sign-in link", async () => {
    const input = planInput()
    input.pages.push(page("account", "/account", { kind: "app", access: "signed-in" }))
    const answer = await callTool("propose_plan", input, context().ctx)
    expect(answer).toMatch(/^Plan not saved: .*"\/sign-in".* Fix it and call propose_plan again\.$/)
    expect(mocks.saved).toEqual([])

    input.pages.push(page("sign-in", "/sign-in", { kind: "app", access: "public" }))
    expect(await callTool("propose_plan", input, context().ctx)).toMatch(/^Plan saved\./)
    expect(savedPlan().navigation.signIn).toBe(true)
  })

  it("keeps the saved plan's backend when the plan is proposed again", async () => {
    const backend = { apiPath: `/api/apps/${PROJECT_ID}`, authUrl: "https://auth.example", authKey: "pk", services: ["postgres" as const, "auth" as const] }
    const { ctx } = context({ plan: proposed({ backend }) })
    expect(await callTool("propose_plan", planInput({ siteName: "Harbour Physio Leith" }), ctx)).toMatch(/^Plan saved\./)
    expect(savedPlan().backend).toEqual(backend)
    expect(ctx.proposedPlan?.backend).toEqual(backend)
  })

  it("refuses before the interview is done", async () => {
    const { ctx, emit } = context({ priorAssistantReplies: 0 })
    const answer = await callTool("propose_plan", planInput(), ctx)
    expect(answer).toMatch(/^Plan not saved\. Ask exactly one question now\./)
    expect(ctx.interviewBlocked).toBe(true)
    expect(mocks.saved).toEqual([])
    expect(emit).not.toHaveBeenCalled()
  })

  it("refuses while building", async () => {
    const answer = await callTool("propose_plan", planInput(), context({ status: "building" }).ctx)
    expect(answer).toContain("being built")
    expect(mocks.saved).toEqual([])
  })

  it("refuses once pages are built", async () => {
    const answer = await callTool("propose_plan", planInput(), context({ builtPages: 1 }).ctx)
    expect(answer).toBe("The site is already built: use update_app to change it.")
    expect(mocks.saved).toEqual([])
  })

  it("names the project from the plan's site name", async () => {
    const { ctx, emit } = context()
    await callTool("propose_plan", planInput({ siteName: "  Physio   Clinic " }), ctx)
    expect(projectUpdates()[0].set).toMatchObject({ title: "Physio Clinic", status: "planning" })
    expect(emit).toHaveBeenCalledWith({ type: "project-title", title: "Physio Clinic" })
  })

  it("keeps a name the owner chose", async () => {
    const { ctx, emit } = context({ project: { ...PROJECT, titleByOwner: true, title: "My Clinic" } })
    await callTool("propose_plan", planInput({ siteName: "Physio Clinic" }), ctx)
    expect(projectUpdates()[0].set).not.toHaveProperty("title")
    expect(emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: "project-title" }))
  })

  it("doesn't rename to the name it already has", async () => {
    const { ctx, emit } = context({ project: { ...PROJECT, title: "Harbour Physio" } })
    await callTool("propose_plan", planInput(), ctx)
    expect(projectUpdates()[0].set).not.toHaveProperty("title")
    expect(emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: "project-title" }))
  })
})

describe("sitePlanTitle", () => {
  it("tidies the site name into a project name", () => {
    expect(sitePlanTitle({ siteName: "  Physio   Clinic " })).toBe("Physio Clinic")
    expect(sitePlanTitle({ siteName: "x".repeat(100) })).toHaveLength(MAX_PROJECT_NAME_LENGTH)
    expect(sitePlanTitle({ siteName: `${"a".repeat(MAX_PROJECT_NAME_LENGTH - 1)} b` })).toBe("a".repeat(MAX_PROJECT_NAME_LENGTH - 1))
    expect(sitePlanTitle({ siteName: "   " })).toBeNull()
  })
})

function proposed(extra: Partial<SitePlan> = {}): SitePlan {
  return { ...savedPlanFrom(planInput()), ...extra }
}

function savedPlanFrom(input: SitePlanInput): SitePlan {
  // The same normalizer propose_plan uses, without a tool call.
  return {
    siteName: input.siteName,
    tagline: input.tagline,
    summary: input.summary,
    targetUsers: input.targetUsers,
    design: { direction: "calm-clinical", themeId: "linen", mode: "light" },
    pages: input.pages.map((p) => ({ ...p })),
    navigation: { header: [{ label: "Home", path: "/" }], footer: [], signIn: false },
    collections: [],
    components: [],
    serverRoutes: [],
    locale: "en",
  }
}

describe("confirm_plan", () => {
  it("checks credits with page costs on confirm", async () => {
    const { ctx, emit } = context({ plan: proposed({ pages: proposed().pages.slice(0, 2) }), account: { plan: "free", credits: 10 } })
    const answer = await callTool("confirm_plan", {}, ctx)
    expect(answer).toMatch(/^Not started:/)
    expect(answer).toContain("This costs 20 credits and the person has 10.")
    expect(emit).toHaveBeenCalledWith({ type: "upgrade", reason: "credits" })
    expect(ctx.confirmed).toBe(false)
  })

  it("counts built pages as paid for", async () => {
    const plan = proposed({ pages: proposed().pages.slice(0, 2) })
    const { ctx } = context({ plan, account: { plan: "free", credits: 10 }, pageRows: [{ slug: plan.pages[0].id, code: "export default function Home() {}" }] })
    expect(await callTool("confirm_plan", {}, ctx)).toMatch(/^Confirmed\./)
    expect(ctx.confirmed).toBe(true)
  })

  it("prices the plan's server routes like pages, counting the built ones as paid for", async () => {
    const route = (id: string) => ({ id, path: `app/api/${id}/route.ts`, purpose: id, services: [], access: "public" as const, kind: "function" as const })
    const plan = { ...proposed({ pages: proposed().pages.slice(0, 1) }), serverRoutes: [route("book"), route("quote")] }
    const unbuilt = context({ plan, account: { plan: "free", credits: 20 }, serverRows: [] })
    expect(await callTool("confirm_plan", {}, unbuilt.ctx)).toContain("This costs 30 credits and the person has 20.")
    const oneBuilt = context({ plan, account: { plan: "free", credits: 20 }, serverRows: [{ path: "app/api/book/route.ts", code: "built" }] })
    expect(await callTool("confirm_plan", {}, oneBuilt.ctx)).toMatch(/^Confirmed\./)
  })

  it("needs a plan, and not one already building", async () => {
    expect(await callTool("confirm_plan", {}, context().ctx)).toContain("no plan")
    expect(await callTool("confirm_plan", {}, context({ plan: proposed(), status: "building" }).ctx)).toContain("already built or being built")
  })
})

describe("set_theme", () => {
  const otherTheme = DESIGN_DIRECTIONS["calm-clinical"].themes.find((theme) => theme.id !== "linen")!

  it("switches to another theme of the direction", async () => {
    const plan = proposed()
    mocks.stored = plan
    const { ctx, emit } = context({ plan })
    expect(await callTool("set_theme", { direction: null, themeId: otherTheme.id }, ctx)).toBe("Done. The whole site now uses this theme.")
    expect(mergeSitePlan).toHaveBeenCalledWith(PROJECT_ID, { design: { direction: "calm-clinical", themeId: otherTheme.id, mode: otherTheme.mode } })
    expect(ctx.plan?.design.themeId).toBe(otherTheme.id)
    expect(emit).toHaveBeenCalledWith({ type: "site-plan", plan: ctx.plan })
  })

  it("switches to another direction and one of its themes", async () => {
    const editorial = DESIGN_DIRECTIONS.editorial.themes[0]
    mocks.stored = proposed()
    const { ctx } = context({ plan: proposed() })
    expect(await callTool("set_theme", { direction: "editorial", themeId: editorial.id }, ctx)).toBe("Done. The whole site now uses this theme.")
    expect(ctx.plan?.design).toEqual({ direction: "editorial", themeId: editorial.id, mode: editorial.mode })
  })

  it("set_theme refuses a theme of another direction", async () => {
    const editorial = DESIGN_DIRECTIONS.editorial.themes[0]
    const { ctx, emit } = context({ plan: proposed() })
    const answer = await callTool("set_theme", { direction: null, themeId: editorial.id }, ctx)
    expect(answer).toMatch(/^Theme not saved:/)
    for (const theme of DESIGN_DIRECTIONS["calm-clinical"].themes) expect(answer).toContain(theme.id)
    expect(mergeSitePlan).not.toHaveBeenCalled()
    expect(emit).not.toHaveBeenCalled()
  })

  it("asks for a theme when only the current direction is named", async () => {
    const answer = await callTool("set_theme", { direction: "calm-clinical", themeId: null }, context({ plan: proposed() }).ctx)
    const ids = DESIGN_DIRECTIONS["calm-clinical"].themes.map((theme) => theme.id).join(", ")
    const { name } = DESIGN_DIRECTIONS["calm-clinical"]
    expect(answer).toBe(`Theme not saved: the site already uses the ${name} direction, so name one of its themes: ${ids}.`)
    expect(mergeSitePlan).not.toHaveBeenCalled()
  })

  it("asks for a theme or a direction when given neither", async () => {
    const answer = await callTool("set_theme", { direction: null, themeId: null }, context({ plan: proposed() }).ctx)
    expect(answer).toMatch(/^Theme not saved: name a theme or a direction\./)
    expect(mergeSitePlan).not.toHaveBeenCalled()
  })

  it("refuses while the site is being built", async () => {
    const { ctx } = context({ plan: proposed(), status: "building" })
    expect(await callTool("set_theme", { direction: null, themeId: otherTheme.id }, ctx)).toBe(
      "The site is being built right now, so theme changes wait until the build finishes."
    )
    expect(mergeSitePlan).not.toHaveBeenCalled()
  })

  it("set_theme rewrites generated files once the shell step has written them", async () => {
    mocks.stored = proposed()
    const before = context({ plan: proposed() })
    await callTool("set_theme", { direction: null, themeId: otherTheme.id }, before.ctx)
    expect(putSiteFiles).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
    expect(before.emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: "site-files" }))

    const built = proposed({ buildSteps: { foundation: true, shell: true } })
    mocks.stored = built
    storeFilesOf(built)
    const after = context({ plan: built })
    await callTool("set_theme", { direction: null, themeId: otherTheme.id }, after.ctx)
    // Only the generated files whose stored content the new plan changes.
    const previous = new Map(generatedSiteFiles(built).map((file) => [file.path, file.content]))
    const files = generatedSiteFiles(after.ctx.plan!).filter((file) => previous.get(file.path) !== file.content)
    expect(files.map((file) => file.path)).toContain("app/globals.css")
    expect(putSiteFiles).toHaveBeenCalledWith(PROJECT_ID, files)
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT_ID, files)
    expect(after.emit).toHaveBeenCalledWith({ type: "site-files", put: files, removed: [] })
  })

  it("set_theme to another direction rewrites its fonts too", async () => {
    const built = proposed({ buildSteps: { foundation: true, shell: true } })
    mocks.stored = built
    storeFilesOf(built)
    const { ctx } = context({ plan: built })
    await callTool("set_theme", { direction: "editorial", themeId: null }, ctx)
    const paths = vi.mocked(putSiteFiles).mock.calls[0][1].map((file) => file.path)
    expect(paths).toEqual(expect.arrayContaining(["app/globals.css", "lib/fonts.ts", "app/layout.tsx"]))
  })

  it("set_theme compares against the stored files, not a plan that went stale during the turn", async () => {
    // The owner switched to sea-glass while this turn ran: the database and globals.css already have it.
    const linen = proposed({ buildSteps: { foundation: true, shell: true } })
    const seaGlass: SitePlan = { ...linen, design: { direction: "calm-clinical", themeId: "sea-glass", mode: "light" } }
    mocks.stored = seaGlass
    storeFilesOf(seaGlass)
    const { ctx } = context({ plan: linen })
    expect(await callTool("set_theme", { direction: null, themeId: "night-shift" }, ctx)).toBe("Done. The whole site now uses this theme.")
    const nightShift = generatedSiteFiles(ctx.plan!)
    expect(ctx.plan!.design.themeId).toBe("night-shift")
    // night-shift pairs with linen, so its stylesheet is linen's: a diff against the stale linen plan would skip it.
    const css = (files: { path: string; content: string }[]) => files.find((file) => file.path === "app/globals.css")!.content
    expect(css(nightShift)).toBe(css(generatedSiteFiles(linen)))
    expect(css(nightShift)).not.toBe(css(generatedSiteFiles(seaGlass)))
    const written = vi.mocked(putSiteFiles).mock.calls[0][1].map((file) => file.path)
    expect(written).toContain("app/globals.css")
    for (const file of nightShift) expect(mocks.files.get(file.path), file.path).toBe(file.content)
  })

  it("set_theme repairs a stale generated file", async () => {
    const built = proposed({ buildSteps: { foundation: true, shell: true } })
    mocks.stored = built
    storeFilesOf(built)
    mocks.files.set("lib/env.ts", "// stale")
    const { ctx } = context({ plan: built })
    await callTool("set_theme", { direction: null, themeId: otherTheme.id }, ctx)
    expect(vi.mocked(putSiteFiles).mock.calls[0][1].map((file) => file.path)).toContain("lib/env.ts")
    expect(mocks.files.get("lib/env.ts")).toBe(generatedSiteFiles(ctx.plan!).find((file) => file.path === "lib/env.ts")!.content)
  })

  it("set_theme is done even when the preview's VM isn't running", async () => {
    mocks.sync.mockRejectedValueOnce(new Error("no VM"))
    const built = proposed({ buildSteps: { foundation: true, shell: true } })
    mocks.stored = built
    storeFilesOf(built)
    const { ctx } = context({ plan: built })
    expect(await callTool("set_theme", { direction: null, themeId: otherTheme.id }, ctx)).toBe("Done. The whole site now uses this theme.")
  })
})

/** The generated files the build wrote for `plan`. */
function storeFilesOf(plan: SitePlan) {
  for (const file of generatedSiteFiles(plan)) mocks.files.set(file.path, file.content)
}
describe("runWebPlannerTurn", () => {
  async function turn(script: Step[][][], thread: { role: string; content: string; plan: SitePlan | null }[], project: Project = PROJECT) {
    mocks.script = script
    mocks.rows = { messages: thread }
    const run = new ProjectRun()
    const events: AgentEvent[] = []
    run.subscribe((event) => events.push(event))
    const result = await runWebPlannerTurn(run, project, [], { plan: "free", credits: 100 })
    const message = mocks.saved.find((write) => write.op === "insert" && write.table === "messages")
    return { events, result, message, tools: mocks.calls.flatMap((call) => call.toolOutputs) }
  }

  it("loads the backend's status, as the mobile planner does", async () => {
    await turn([[[{ text: "Who comes to the clinic?" }]]], [{ role: "user", content: "a site for my clinic", plan: null }])
    expect(getBackendStatus).toHaveBeenCalledWith(PROJECT_ID, PROJECT.userId)
  })

  it("refuses a mobile project", async () => {
    await expect(runWebPlannerTurn(new ProjectRun(), { ...PROJECT, platform: "ios" }, [], { plan: "free", credits: 100 })).rejects.toThrow()
  })

  it("asks first on a new website instead of planning", async () => {
    const question = "Who comes to the clinic most?\n\n1. Runners\n2. Desk workers\n3. Older patients"
    const { events, result, message, tools } = await turn(
      [[[{ call: "propose_plan", args: planInput() }], [{ text: question }]]],
      [{ role: "user", content: "a site for my physiotherapy clinic", plan: null }]
    )
    expect(tools[0].output).toMatch(/^Plan not saved\. Ask exactly one question now\./)
    expect(projectUpdates().filter((write) => write.set && "plan" in write.set)).toEqual([])
    expect(events.map((e) => e.type)).not.toContain("site-plan")
    expect(events.map((e) => e.type)).not.toContain("project-title")
    expect(message?.values).toMatchObject({ projectId: PROJECT_ID, role: "assistant", content: question, sitePlan: null })
    const reply = events.find((e) => e.type === "site-message")
    expect(reply).toEqual({ type: "site-message", message: { id: "message-1", role: "assistant", content: question, plan: null } })
    expect(chatPieces(question, true).some((piece) => piece.type === "choices")).toBe(true)
    expect(result).toEqual({ confirmed: false, plan: null, changes: null })
  })

  it("plans at once when the person says to just build it", async () => {
    const { events, result, message } = await turn(
      [[[{ call: "propose_plan", args: planInput() }], [{ text: "Here's the plan." }]]],
      [{ role: "user", content: "just build it", plan: null }]
    )
    const plan = savedPlan()
    expect(events).toContainEqual({ type: "site-plan", plan })
    expect(events).toContainEqual({ type: "project-title", title: "Harbour Physio" })
    expect(message?.values).toMatchObject({ content: "Here's the plan.", sitePlan: plan })
    expect(result.plan).toEqual(plan)
  })

  it("saves the reply's plan with a theme switched after it in the same turn", async () => {
    const otherTheme = DESIGN_DIRECTIONS["calm-clinical"].themes.find((theme) => theme.id !== "linen")!
    vi.mocked(mergeSitePlan).mockImplementationOnce(async (_projectId, changes) => ({ ...savedPlan(), ...changes }))
    const { message, events } = await turn(
      [[[{ call: "propose_plan", args: planInput() }], [{ call: "set_theme", args: { direction: null, themeId: otherTheme.id } }], [{ text: "Done." }]]],
      [{ role: "user", content: "just build it", plan: null }]
    )
    const sitePlan = message?.values?.sitePlan as SitePlan
    expect(sitePlan.design.themeId).toBe(otherTheme.id)
    expect(sitePlan.pages).toEqual(savedPlan().pages)
    expect(events.find((e) => e.type === "site-message")).toMatchObject({ message: { plan: { design: { themeId: otherTheme.id } } } })
  })

  it("falls back to the site plan copy when the model says nothing after a plan", async () => {
    const { message } = await turn([[[{ call: "propose_plan", args: planInput() }]]], [{ role: "user", content: "just build it", plan: null }])
    expect(message?.values?.content).toBe("Here's the plan for your site. Confirm it to start building, or tell me what to change.")
  })

  it("writes the fallback in the chat's language", async () => {
    const { message } = await turn([[[{ call: "propose_plan", args: planInput() }]]], [{ role: "user", content: "just build it", plan: null }], {
      ...PROJECT,
      chatLanguage: "ar",
    })
    expect(message?.values?.content).toBe("هذه خطة موقعك. أكّدها لبدء البناء، أو أخبرني بما تريد تغييره.")
  })

  it("reads a number reply as the option", async () => {
    await turn(
      [[[{ text: "Thanks. What are your opening hours?" }]]],
      [
        { role: "user", content: "a site for my physiotherapy clinic", plan: null },
        { role: "assistant", content: "How do people book?\n\n1. Online booking\n2. Phone only", plan: null },
        { role: "user", content: "1", plan: null },
      ]
    )
    expect(mocks.calls[0].input).toEqual([
      { role: "user", content: "a site for my physiotherapy clinic" },
      { role: "assistant", content: "How do people book?\n\n1. Online booking\n2. Phone only" },
      { role: "user", content: "Online booking" },
    ])
  })
})
