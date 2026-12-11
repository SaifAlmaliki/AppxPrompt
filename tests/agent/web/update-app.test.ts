import { beforeEach, describe, expect, it, vi } from "vitest"

vi.hoisted(() => {
  vi.stubEnv("APP_INTEGRATIONS", "")
})

const mocks = vi.hoisted(() => ({
  rows: {} as Record<string, unknown[]>,
  saved: [] as { op: string; table: string; values?: Record<string, unknown>; set?: Record<string, unknown> }[],
  script: [] as Step[][][],
  pageRows: [] as { slug: string; code: string | null }[],
  /** site_files, by path. */
  files: new Map<string, string>(),
}))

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
    run: async (agent: { config: { tools: Tool[] } }, _input: unknown, options: { context: unknown }) => {
      const responses = mocks.script.shift() ?? []
      let finish: () => void = () => {}
      const completed = new Promise<void>((resolve) => (finish = resolve))
      async function* events() {
        for (const response of responses) {
          yield raw({ type: "response_started" })
          for (const step of response) {
            if ("text" in step) {
              yield raw({ type: "output_text_delta", delta: step.text })
              continue
            }
            const output = await agent.config.tools.find((t) => t.name === step.call)!.execute(step.args, { context: options.context })
            yield { type: "run_item_stream_event", name: "tool_output", item: { name: step.call, output } }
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
  const { getTableName } = await import("drizzle-orm")
  type Table = Parameters<typeof getTableName>[0]
  function chain(rows: () => unknown[], record?: (method: string, arg: unknown) => unknown[] | void) {
    let result: unknown[] | undefined
    const link: Record<string, unknown> = {}
    for (const name of ["from", "where", "orderBy", "limit", "values", "set", "returning"]) {
      link[name] = (arg: unknown) => {
        result = record?.(name, arg) ?? result
        return link
      }
    }
    link.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(result ?? rows()).then(resolve, reject)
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
        const write = { op: "update", table: getTableName(table), set: {} as Record<string, unknown> }
        mocks.saved.push(write)
        return chain(
          () => [],
          (method, arg) => {
            if (method === "set") write.set = arg as Record<string, unknown>
          }
        )
      },
    },
  }
})
vi.mock("@/lib/agent/config", () => ({ configureAgents: vi.fn(), DEFAULT_SCREEN_COUNT: 3, PLANNER_MODEL: "planner-model" }))
vi.mock("@/lib/agent/web/pages-store", () => ({ sitePageCostRows: vi.fn(async () => mocks.pageRows) }))
vi.mock("@/lib/generated-site/store", () => ({
  putSiteFiles: vi.fn(async () => {}),
  readSiteFiles: vi.fn(async (_projectId: string, paths: string[]) =>
    paths.filter((path) => mocks.files.has(path)).map((path) => ({ path, content: mocks.files.get(path)! }))
  ),
}))
vi.mock("@/lib/site-sandbox/runner", () => ({ getSiteRunner: () => ({ sync: vi.fn(async () => true) }) }))

import type { Project } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import type { SiteChangesInput } from "@/lib/agent/web/change-schema"
import { ProjectRun } from "@/lib/agent/runs"
import { runWebPlannerTurn, webPlannerTools, type WebPlannerContext } from "@/lib/agent/web/planner"
import { EDIT_CREDITS } from "@/lib/plans"
import { pageFilePath, type PlannedPage, type SitePlan } from "@/lib/site-protocol"

const PROJECT_ID = "22222222-2222-4222-8222-222222222222"

const home: PlannedPage = { id: "home", name: "Home", path: "/", purpose: "Introduce the clinic", keyElements: ["hero"], kind: "marketing", access: "public" }
const about: PlannedPage = { id: "about", name: "About", path: "/about", purpose: "Meet the team", keyElements: ["story"], kind: "marketing", access: "public" }

const PLAN: SitePlan = {
  siteName: "Harbour Physio",
  tagline: "Physiotherapy in Leith",
  summary: "A physiotherapy clinic in Leith.",
  targetUsers: "Runners",
  design: { direction: "calm-clinical", themeId: "linen", mode: "light" },
  pages: [home, about],
  navigation: {
    header: [
      { label: "Home", path: "/" },
      { label: "About", path: "/about" },
    ],
    footer: [],
    signIn: false,
  },
  collections: [],
  components: [],
  serverRoutes: [],
  locale: "en",
}

const PROJECT: Project = {
  id: PROJECT_ID,
  userId: 7,
  title: "Harbour Physio",
  prompt: "a site for my physiotherapy clinic",
  platform: "web",
  chatLanguage: "en",
  status: "ready",
  plan: PLAN,
  titleByOwner: false,
  isPublic: false,
  createdAt: new Date("2026-12-01T09:00:00.000Z"),
  updatedAt: new Date("2026-12-01T09:00:00.000Z"),
}

const BUILT_ROWS = PLAN.pages.map((page) => ({ slug: page.id, code: `export default function ${page.name}() {}` }))

function input(extra: Partial<SiteChangesInput> = {}): SiteChangesInput {
  return {
    siteName: null,
    navigation: null,
    contact: null,
    addPages: [],
    editPages: [],
    removePageIds: [],
    addComponents: [],
    editComponents: [],
    ...extra,
  }
}

type TestTool = { name: string; execute: (input: unknown, runContext: unknown) => Promise<string> }

function context(extra: Partial<WebPlannerContext> = {}) {
  const run = { emit: vi.fn() }
  const ctx = {
    project: PROJECT,
    projectId: PROJECT_ID,
    run,
    pageRows: BUILT_ROWS,
    status: "ready",
    plan: PLAN,
    builtPages: 2,
    assetNames: [],
    account: { plan: "free", credits: 100 },
    locale: "en",
    proposedPlan: null,
    confirmed: false,
    changes: null,
    priorAssistantReplies: 4,
    latestUserMessage: "Make the About page shorter",
    interviewBlocked: false,
    turnStartedAt: Date.now(),
    ...extra,
  } as unknown as WebPlannerContext
  return { ctx, emit: run.emit }
}

function updateApp(args: SiteChangesInput, ctx: WebPlannerContext) {
  return (webPlannerTools() as unknown as TestTool[]).find((t) => t.name === "update_app")!.execute(args, { context: ctx })
}

const shorterAbout = input({ editPages: [{ ...about, request: "Shorter copy" }] })

beforeEach(() => {
  mocks.saved = []
  mocks.script = []
  mocks.rows = {}
  mocks.pageRows = BUILT_ROWS
  mocks.files = new Map(PLAN.pages.map((page) => [pageFilePath(page), `export default function ${page.name}() {}`]))
})

describe("update_app on a website", () => {
  it("queues the changes and doesn't say they're done", async () => {
    const { ctx } = context()
    const answer = await updateApp(shorterAbout, ctx)
    expect(answer).toBe("Queued. The changes start right after your reply, so don't say they're finished yet.")
    expect(ctx.changes!.plan.pendingChanges).toEqual({ edits: { about: "Shorter copy" }, components: {}, added: [], updated: ["About"], removed: [] })
    expect(mocks.saved).toEqual([])
  })

  it("no longer answers WEB_NOT_YET", async () => {
    const answer = await updateApp(shorterAbout, context().ctx)
    expect(answer).not.toMatch(/isn't available for websites yet/)
  })

  it("queues a change to only the header, footer or site details for free", async () => {
    const { ctx, emit } = context({ account: { plan: "free", credits: 0 } })
    const answer = await updateApp(input({ siteName: "Leith Physio", contact: { address: null, phone: "0131 555 0100", email: null, hours: [] } }), ctx)
    expect(answer).toBe("Queued. The header, footer and site details update right after your reply; no page is rebuilt.")
    expect(ctx.changes!.plan).toMatchObject({ siteName: "Leith Physio", contact: { phone: "0131 555 0100" } })
    expect(ctx.changes!.plan.pendingChanges).toBeUndefined()
    expect(emit).not.toHaveBeenCalled()
  })

  it("passes the component feature and the navigation's layouts through", async () => {
    const { ctx } = context()
    await updateApp(
      input({
        navigation: { ...PLAN.navigation, headerVariant: "split", footerVariant: null },
        addComponents: [{ name: "PriceTable", feature: null, purpose: "Prices", request: "A table" }],
      }),
      ctx
    )
    expect(ctx.changes!.plan.navigation.headerVariant).toBe("split")
    expect(ctx.changes!.plan.navigation).not.toHaveProperty("footerVariant")
    expect(ctx.changes!.plan.components).toEqual([{ name: "PriceTable", purpose: "Prices" }])
  })

  it("returns planSiteChanges' reason as 'Nothing changed: … Fix it and call update_app again.'", async () => {
    const { ctx } = context()
    expect(await updateApp(input({ removePageIds: ["blog"] }), ctx)).toBe(
      "Nothing changed: These pages don't exist: blog. Use the ids in the current plan. Fix it and call update_app again."
    )
    expect(ctx.changes).toBeNull()
  })

  it("refuses while building and before any page is built", async () => {
    expect(await updateApp(shorterAbout, context({ status: "building" }).ctx)).toBe("The site is being built right now, so wait until it finishes.")
    expect(await updateApp(shorterAbout, context({ builtPages: 0 }).ctx)).toBe("No pages are built yet. Plan the site with propose_plan instead.")
    expect(await updateApp(shorterAbout, context({ plan: null }).ctx)).toBe("No pages are built yet. Plan the site with propose_plan instead.")
  })

  it("takes one round of changes per turn", async () => {
    const { ctx } = context()
    await updateApp(shorterAbout, ctx)
    const queued = ctx.changes
    expect(await updateApp(input({ siteName: "Leith Physio" }), ctx)).toBe("The changes are already queued. Tell the person what's being done.")
    expect(ctx.changes).toBe(queued)
  })

  it("stops at the plan's page limit and opens the upgrade popup", async () => {
    const pages = ["a", "b", "c", "d"].map((id) => ({ ...about, id, name: id, path: `/${id}`, linkFrom: ["home"] }))
    const { ctx, emit } = context()
    const answer = await updateApp(input({ addPages: pages }), ctx)
    expect(answer).toMatch(/^Nothing changed: .*5 pages per website/)
    expect(answer).toMatch(/Offer to fold this into an existing page, or to replace a page\.$/)
    expect(emit).toHaveBeenCalledWith({ type: "upgrade", reason: "screens" })
    expect(ctx.changes).toBeNull()
  })

  it("checks the credits for a round of changes", async () => {
    const { ctx, emit } = context({ account: { plan: "free", credits: 0 } })
    expect(await updateApp(shorterAbout, ctx)).toBe(
      `Nothing changed: This costs ${EDIT_CREDITS} credits and the person has 0. The person now sees a popup about upgrading to Pro, so mention it in one short sentence and don't repeat what it says.`
    )
    expect(emit).toHaveBeenCalledWith({ type: "upgrade", reason: "credits" })
    expect(ctx.changes).toBeNull()
  })

  it("asks the pages that link to a removed page to change", async () => {
    mocks.files.set(pageFilePath(home), `<Link href="/about">About us</Link>`)
    const { ctx } = context()
    await updateApp(input({ removePageIds: ["about"] }), ctx)
    expect(ctx.changes!.plan.pendingChanges!.edits).toEqual({ home: "The About page (/about) no longer exists. Remove every link to it." })
    expect(ctx.changes!.removedFiles).toEqual(["app/(marketing)/about/page.tsx"])
  })
})

describe("propose_plan on a built website", () => {
  it("points to update_app", async () => {
    const tool = (webPlannerTools() as unknown as TestTool[]).find((t) => t.name === "propose_plan")!
    expect(await tool.execute({}, { context: context().ctx })).toBe("The site is already built: use update_app to change it.")
  })
})

describe("a turn that changes the site", () => {
  async function turn(script: Step[][][]) {
    mocks.script = script
    mocks.rows = { messages: [{ role: "user", content: "Make the About page shorter", plan: null }] }
    const run = new ProjectRun()
    const events: AgentEvent[] = []
    run.subscribe((event) => events.push(event))
    const result = await runWebPlannerTurn(run, PROJECT, [], { plan: "free", credits: 100 })
    const message = mocks.saved.find((write) => write.op === "insert" && write.table === "messages")
    return { result, message }
  }

  it("returns the queued changes", async () => {
    const { result } = await turn([[[{ call: "update_app", args: shorterAbout }], [{ text: "I'm shortening the About page now." }]]])
    expect(result.changes!.plan.pendingChanges!.edits).toEqual({ about: "Shorter copy" })
  })

  it("says the changes are starting when the model says nothing after queuing them", async () => {
    const { message } = await turn([[[{ call: "update_app", args: shorterAbout }]]])
    expect(message?.values?.content).toBe("On it! I'm making those changes now.")
  })
})
