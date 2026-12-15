import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { messageWithElement, messageWithFailure, type AgentEvent } from "@/lib/agent-protocol"
import type { SitePlan } from "@/lib/site-protocol"

const s = vi.hoisted(() => ({
  // What a select from each table answers, by table name.
  rows: {} as Record<string, unknown[]>,
  // What an insert or an update `returning` answers, by table name.
  insertReturning: {} as Record<string, unknown[]>,
  updateReturning: {} as Record<string, unknown[]>,
  inserted: [] as { table: string; values: unknown }[],
  updated: [] as { table: string; set: unknown }[],
  // The events every BuildLog saved.
  events: [] as AgentEvent[],
  // Whether a publish is taking its snapshot of the site.
  snapshot: vi.fn(),
}))

vi.mock("@/lib/publish/site/snapshot", () => ({ publishSnapshotRunning: s.snapshot }))

vi.mock("@/db", async () => {
  const schema = await import("@/db/schema")
  const { getTableName } = await import("drizzle-orm")
  type Table = Parameters<typeof getTableName>[0]

  function query(kind: "select" | "insert" | "update" | "delete", table?: Table) {
    let name = table ? getTableName(table) : ""
    const link: Record<string, unknown> = {}
    for (const method of ["where", "orderBy", "limit", "innerJoin", "for", "onConflictDoNothing", "onConflictDoUpdate", "returning"]) {
      link[method] = () => link
    }
    link.from = (from: Table) => {
      name = getTableName(from)
      return link
    }
    link.set = (set: unknown) => {
      s.updated.push({ table: name, set })
      return link
    }
    link.values = (values: unknown) => {
      s.inserted.push({ table: name, values })
      if (name === "build_events") s.events.push(...(values as { event: AgentEvent }[]).map((row) => row.event))
      return link
    }
    link.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => {
      const rows = kind === "select" ? s.rows[name] : kind === "insert" ? s.insertReturning[name] : kind === "update" ? s.updateReturning[name] : []
      return Promise.resolve(rows ?? []).then(resolve, reject)
    }
    return link
  }

  const db = {
    select: () => query("select"),
    insert: (table: Table) => query("insert", table),
    update: (table: Table) => query("update", table),
    delete: (table: Table) => query("delete", table),
    transaction: async (work: (tx: unknown) => unknown) => work(db),
  }
  return { ...schema, db }
})

vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn(async () => ({ id: 7, plan: "free", credits: 100 })) }))
vi.mock("@/i18n/request", () => ({ requestLocale: async () => "en" }))
vi.mock("@/lib/i18n/server", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/i18n/server")>()
  return {
    ...real,
    serverT: async (namespace: "errors") => real.translatorFor("en", namespace),
    errorResponse: async (key: string, status: number) => Response.json({ key }, { status }),
  }
})
vi.mock("@/lib/jobs", () => ({
  getJobRun: vi.fn(),
  startJobRun: vi.fn(async () => "job1"),
  verifyJobSignature: () => true,
}))
vi.mock("@/lib/agent/planner", () => ({ runPlannerTurn: vi.fn(async () => ({ confirmed: false, plan: null, changes: null })) }))
vi.mock("@/lib/agent/web/planner", () => ({ runWebPlannerTurn: vi.fn(async () => ({ confirmed: false, plan: null, changes: null })) }))
vi.mock("@/lib/agent/builder", () => ({ prepareScreens: vi.fn(async () => []), runBuildStep: vi.fn(async () => false) }))
vi.mock("@/lib/agent/web/build-step", () => ({ runSiteBuildStep: vi.fn(async () => false) }))
vi.mock("@/lib/agent/changes", () => ({ applyAppChanges: vi.fn() }))
vi.mock("@/lib/agent/services-event", () => ({ emitServices: vi.fn() }))
vi.mock("@/lib/services/store", () => ({ listServiceSummaries: vi.fn(async () => []) }))
vi.mock("@/lib/server-routes/gate", () => ({ ifIntegrations: vi.fn(async () => []) }))
const runner = vi.hoisted(() => ({ sync: vi.fn(async () => true), exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })) }))
vi.mock("@/lib/site-sandbox/runner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSiteRunner: () => runner,
}))
vi.mock("@/lib/site-server/routes-store", () => ({
  prepareSiteServerRoutes: vi.fn(async () => ({ rows: [], removed: [] })),
  restoreStoppedSiteServerRoutes: vi.fn(async () => ({ rows: [], files: [] })),
}))
vi.mock("@/lib/server-routes/store", () => ({
  failWaitingServerRoutes: vi.fn(async () => []),
  listServerRoutes: vi.fn(async () => []),
  prepareServerRoutes: vi.fn(async () => []),
}))
vi.mock("@/lib/agent/web/pages-store", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/agent/web/pages-store")>()
  return {
    ...real,
    prepareSitePages: vi.fn(),
    failWaitingSitePages: vi.fn(async () => []),
    sitePageCostRows: vi.fn(async () => []),
  }
})
vi.mock("@/lib/agent/web/build-state", () => ({ ensureSiteBuild: vi.fn(async () => {}) }))
vi.mock("@/lib/agent/web/changes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent/web/changes")>()),
  applySiteChanges: vi.fn(),
}))
vi.mock("@/lib/generated-site/store", () => ({ listSiteFiles: vi.fn(async () => []), readSiteFiles: vi.fn(async () => []) }))
vi.mock("@/lib/agent/builds", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/agent/builds")>()
  return {
    ...real,
    startBuild: vi.fn(real.startBuild),
    failBuild: vi.fn(real.failBuild),
    // A build's stream is its own test (follow-build); these only check what starts it.
    followBuild: vi.fn(async function* () {
      yield { type: "done" } as AgentEvent
    }),
  }
})

import { POST as agentPOST } from "@/app/api/projects/[projectId]/agent/route"
import { POST as workerPOST } from "@/app/api/jobs/build-step/route"
import { prepareScreens, runBuildStep } from "@/lib/agent/builder"
import { failBuild, startBuild } from "@/lib/agent/builds"
import { runPlannerTurn } from "@/lib/agent/planner"
import { ensureSiteBuild } from "@/lib/agent/web/build-state"
import { applySiteChanges, type SiteChanges } from "@/lib/agent/web/changes"
import { runSiteBuildStep } from "@/lib/agent/web/build-step"
import { failWaitingSitePages, prepareSitePages, sitePageCostRows } from "@/lib/agent/web/pages-store"
import { runWebPlannerTurn } from "@/lib/agent/web/planner"
import { listSiteFiles } from "@/lib/generated-site/store"
import { ifIntegrations } from "@/lib/server-routes/gate"
import { failWaitingServerRoutes, prepareServerRoutes } from "@/lib/server-routes/store"
import { prepareSiteServerRoutes, restoreStoppedSiteServerRoutes } from "@/lib/site-server/routes-store"
import type { Project, ServerRoute } from "@/db"

import { rowsFrom, sitePlanFixture } from "./fixtures"

const PROJECT_ID = "11111111-1111-4111-8111-111111111111"
const BUILD = { id: "b1", projectId: PROJECT_ID, status: "active", lastSeq: 100, jobId: "job1", creditsCharged: 0 }

function webProject(overrides: Partial<Project> = {}): Project {
  return {
    id: PROJECT_ID,
    userId: 7,
    title: "Harbour Physio",
    status: "planning",
    platform: "web",
    plan: sitePlanFixture(),
    chatLanguage: "en",
    ...overrides,
  } as Project
}

function mobileProject(overrides: Partial<Project> = {}): Project {
  return webProject({ platform: "ios-android", plan: null, ...overrides })
}

function agent(body: unknown) {
  return agentPOST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ projectId: PROJECT_ID }),
  })
}

function worker() {
  return workerPOST(
    new Request("http://x", {
      method: "POST",
      headers: { "x-cloudhike-signature": "ok", "x-cloudhike-run-id": "job1" },
      body: JSON.stringify({ buildId: "b1", step: 1 }),
    })
  )
}

const inserts = (table: string) => s.inserted.filter((row) => row.table === table).map((row) => row.values)
const updatedTables = () => s.updated.map((row) => row.table)

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  s.rows = {}
  s.insertReturning = {}
  // The build's lease holds, and the person can pay.
  s.updateReturning = { builds: [BUILD], users: [{ credits: 100, monthlyCredits: 0 }] }
  s.inserted = []
  s.updated = []
  s.events = []
  s.snapshot.mockReset()
  s.snapshot.mockResolvedValue(false)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe("agent route", () => {
  it("sends a web project's message to the web planner only", async () => {
    s.rows.projects = [webProject()]
    const response = await agent({ action: "message", content: "A site for my physio clinic" })
    expect(response.status).toBe(200)
    await response.text()
    expect(runWebPlannerTurn).toHaveBeenCalledTimes(1)
    expect(runPlannerTurn).not.toHaveBeenCalled()
  })

  it("sends a mobile project's message to the mobile planner only", async () => {
    s.rows.projects = [mobileProject()]
    const response = await agent({ action: "message", content: "A habit tracker" })
    expect(response.status).toBe(200)
    await response.text()
    expect(runPlannerTurn).toHaveBeenCalledTimes(1)
    expect(runWebPlannerTurn).not.toHaveBeenCalled()
  })

  it("stores a web message with the element picked in the preview, as mobile does, and never a failure beside it", async () => {
    const element = { file: "app/(marketing)/page.tsx", line: 12, label: "Heading", screen: "Home", snippet: '<h1 className="text-5xl">Hi</h1>' }
    s.rows.projects = [webProject()]
    const failure = { path: "/api/x", status: 500, diagnostic: { ms: 1, fetches: [] } }
    await (await agent({ action: "message", content: "Make this bigger", element, failure })).text()
    const [stored] = inserts("messages") as { content: string }[]
    expect(stored.content).toBe(messageWithElement("Make this bigger", element))
    expect(stored.content).toMatch(/^<selected-element file="app\/\(marketing\)\/page\.tsx" line="12" label="Heading" screen="Home">\n/)
    expect(stored.content).not.toContain("server-failure")
    expect(runWebPlannerTurn).toHaveBeenCalledTimes(1)
  })

  it("stores a web Fix it message with its failure block, as mobile does", async () => {
    s.rows.projects = [webProject({ status: "ready" })]
    const failure = { path: "/api/book", status: 500, diagnostic: { ms: 12, fetches: [{ host: "api.openai.com", status: 502, ms: 9 }], thrown: { name: "TypeError", message: "bad input" } } }
    await (await agent({ action: "message", content: "Fix /api/book", failure })).text()
    const [stored] = inserts("messages") as { content: string }[]
    expect(stored.content).toBe(messageWithFailure("Fix /api/book", failure))
    expect(stored.content).toMatch(/^<server-failure path="\/api\/book" status="500">\n\{.*\}\n<\/server-failure>\n\nFix \/api\/book$/)
    expect(runWebPlannerTurn).toHaveBeenCalledTimes(1)
  })

  it("stores a live site's failure, which kept no thrown message, as a clean block", async () => {
    s.rows.projects = [webProject({ status: "ready" })]
    const failure = { path: "/api/book", status: 500, diagnostic: { ms: 3, fetches: [], thrown: { name: "TypeError", message: "" } } }
    await (await agent({ action: "message", content: "Fix /api/book", failure })).text()
    const [stored] = inserts("messages") as { content: string }[]
    expect(stored.content).toBe(
      '<server-failure path="/api/book" status="500">\n{"ms":3,"fetches":[],"thrown":{"name":"TypeError","message":""}}\n</server-failure>\n\nFix /api/book'
    )
    expect(stored.content).not.toMatch(/undefined|null/)
  })

  it("checks a web failure as mobile does, storing the text alone when it's malformed", async () => {
    s.rows.projects = [webProject({ status: "ready" })]
    await (await agent({ action: "message", content: "Fix it", failure: { path: "/api/book", status: 42, diagnostic: { ms: 1, fetches: [] } } })).text()
    await (await agent({ action: "message", content: "Fix it", failure: { path: "/api/book", status: 500 } })).text()
    await (await agent({ action: "message", content: "Fix it" })).text()
    expect((inserts("messages") as { content: string }[]).map((row) => row.content)).toEqual(["Fix it", "Fix it", "Fix it"])
  })

  it("stores a mobile Fix it message with its failure block, as before", async () => {
    s.rows.projects = [mobileProject({ status: "ready" })]
    const failure = { path: "api/book+api.ts", status: 500, diagnostic: { ms: 1, fetches: [] } }
    await (await agent({ action: "message", content: "Fix it", failure })).text()
    const [stored] = inserts("messages") as { content: string }[]
    expect(stored.content).toBe(messageWithFailure("Fix it", failure))
  })

  it("stores a mobile message with its element exactly as before", async () => {
    const element = { file: "components/HomeScreen.tsx", line: 4, label: "Button", screen: "Home", snippet: "<Pressable />" }
    s.rows.projects = [mobileProject()]
    await (await agent({ action: "message", content: "Make it blue", element })).text()
    const [stored] = inserts("messages") as { content: string }[]
    expect(stored.content).toBe(messageWithElement("Make it blue", element))
    expect(runPlannerTurn).toHaveBeenCalledTimes(1)
  })

  it("stores a web message with a malformed element as the text alone", async () => {
    s.rows.projects = [webProject()]
    await (await agent({ action: "message", content: "Hello", element: { file: 3, line: "x" } })).text()
    const [stored] = inserts("messages") as { content: string }[]
    expect(stored.content).toBe("Hello")
  })

  it("confirms a site plan with the page wording", async () => {
    s.rows.projects = [webProject()]
    s.insertReturning.builds = [BUILD]
    s.insertReturning.messages = [{ id: "m2", role: "assistant", content: "On it!", plan: null }]
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(sitePlanFixture(), PROJECT_ID))

    const response = await agent({ action: "confirm" })
    expect(response.status).toBe(200)
    await response.text()

    const contents = inserts("messages").map((values) => (values as { content: string }).content)
    expect(contents).toEqual(["Looks good, build it!", "On it! I'll build the 3 pages one at a time, starting with Home."])
    const [, plan, firstEvents] = vi.mocked(startBuild).mock.calls[0]
    expect(plan).toEqual(sitePlanFixture())
    expect(firstEvents).toEqual([{ type: "site-message", message: { id: "m2", role: "assistant", content: "On it!", plan: null } }])
  })

  it("charges a site confirm for its unbuilt pages", async () => {
    s.rows.projects = [webProject()]
    s.insertReturning.builds = [BUILD]
    s.insertReturning.messages = [{ id: "m2", role: "assistant", content: "On it!", plan: null }]
    // The home page is built already, so only the other two are charged.
    vi.mocked(sitePageCostRows).mockResolvedValueOnce([
      { slug: "home", code: "export default function Home() {}" },
      { slug: "services", code: null },
      { slug: "admin", code: null },
    ])
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(sitePlanFixture(), PROJECT_ID))

    await (await agent({ action: "confirm" })).text()

    expect(sitePageCostRows).toHaveBeenCalledWith(PROJECT_ID)
    const [spent] = inserts("credit_transactions") as { amount: number; reason: string }[][]
    expect(spent.map((row) => [row.amount, row.reason])).toEqual([[-20, "build"]])
    expect(inserts("builds")).toEqual([expect.objectContaining({ creditsCharged: 20 })])
  })

  it("answers a site confirm short of credits as mobile does, before saving anything", async () => {
    s.rows.projects = [webProject()]
    s.updateReturning.users = []
    const response = await agent({ action: "confirm" })
    expect(response.status).toBe(402)
    expect((await response.json()).code).toBe("credits")
    expect(inserts("messages")).toEqual([])
    expect(startBuild).not.toHaveBeenCalled()
  })

  it("answers a site confirm over the page limit with the upgrade prompt", async () => {
    const plan = sitePlanFixture()
    for (const id of ["team", "pricing", "contact"]) {
      plan.pages.push({ id, name: id, path: `/${id}`, purpose: "", keyElements: [], kind: "marketing", access: "public" })
    }
    s.rows.projects = [webProject({ plan })]
    const response = await agent({ action: "confirm" })
    expect(response.status).toBe(403)
    expect((await response.json()).code).toBe("screens")
    expect(startBuild).not.toHaveBeenCalled()
  })

  it("starts a confirmed site plan from the web planner's turn, charged for its pages", async () => {
    s.rows.projects = [webProject()]
    s.insertReturning.builds = [BUILD]
    vi.mocked(runWebPlannerTurn).mockResolvedValueOnce({ confirmed: true, plan: sitePlanFixture(), changes: null })
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(sitePlanFixture(), PROJECT_ID))

    await (await agent({ action: "message", content: "Build it" })).text()

    const [, plan, firstEvents] = vi.mocked(startBuild).mock.calls[0]
    expect(plan).toEqual(sitePlanFixture())
    expect(firstEvents).toEqual([])
    expect(inserts("builds")).toEqual([expect.objectContaining({ creditsCharged: 30 })])
  })

  it("picks up a website's build on start", async () => {
    s.rows.projects = [webProject({ status: "building" })]
    s.insertReturning.builds = [BUILD]
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(sitePlanFixture(), PROJECT_ID))
    await (await agent({ action: "start" })).text()
    expect(vi.mocked(startBuild).mock.calls[0][1]).toEqual(sitePlanFixture())
    expect(vi.mocked(startBuild).mock.calls[0][3]).toBeUndefined()
  })

  it("refuses every action on a website while websites are off, and still serves mobile", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    s.rows.projects = [webProject()]
    for (const action of ["start", "message", "confirm"]) {
      const response = await agent({ action, content: "Hello" })
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ key: "webNotYet" })
    }
    expect(runWebPlannerTurn).not.toHaveBeenCalled()
    expect(startBuild).not.toHaveBeenCalled()

    s.rows.projects = [mobileProject()]
    const response = await agent({ action: "message", content: "A habit tracker" })
    expect(response.status).toBe(200)
    await response.text()
    expect(runPlannerTurn).toHaveBeenCalledTimes(1)
  })
})

describe("agent route while a publish takes its snapshot", () => {
  const sitePublishRunning = { key: "sitePublishRunning" }

  it("refuses a website's message with 409 sitePublishRunning, storing nothing", async () => {
    s.snapshot.mockResolvedValue(true)
    s.rows.projects = [webProject({ status: "ready" })]
    const response = await agent({ action: "message", content: "Add a prices page" })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual(sitePublishRunning)
    expect(s.snapshot).toHaveBeenCalledWith(expect.objectContaining({ id: PROJECT_ID, platform: "web" }))
    expect(inserts("messages")).toEqual([])
    expect(runWebPlannerTurn).not.toHaveBeenCalled()
  })

  it("refuses to confirm a website's plan, charging and building nothing", async () => {
    s.snapshot.mockResolvedValue(true)
    s.rows.projects = [webProject()]
    const response = await agent({ action: "confirm" })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual(sitePublishRunning)
    expect(inserts("credit_transactions")).toEqual([])
    expect(startBuild).not.toHaveBeenCalled()
  })

  it("refuses to pick a website's build back up on start", async () => {
    s.snapshot.mockResolvedValue(true)
    s.rows.projects = [webProject({ status: "building" })]
    const response = await agent({ action: "start" })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual(sitePublishRunning)
    expect(startBuild).not.toHaveBeenCalled()
  })

  it("still attaches to a build that's running", async () => {
    s.snapshot.mockResolvedValue(true)
    s.rows.projects = [webProject({ status: "building" })]
    s.rows.builds = [BUILD]
    const response = await agent({ action: "start" })
    expect(response.status).toBe(200)
    await response.text()
    expect(startBuild).not.toHaveBeenCalled()
  })

  it("saves no chat changes when a publish began its snapshot during the planner's turn", async () => {
    const plan = { ...sitePlanFixture(), buildSteps: { foundation: true, shell: true } }
    s.rows.projects = [webProject({ status: "ready", plan })]
    s.insertReturning.messages = [{ id: "m3", role: "assistant", content: "Your site is being published right now, so these changes weren't made. Send them again once it's live.", plan: null }]
    const next = { ...plan, navigation: { ...plan.navigation, footer: [] } }
    vi.mocked(runWebPlannerTurn).mockImplementationOnce(async () => {
      s.snapshot.mockResolvedValue(true)
      return { confirmed: false, plan: next, changes: { plan: next, removedPageIds: [], removedFiles: [], moves: [], free: true } }
    })
    const sent = (await (await agent({ action: "message", content: "Take the footer links out" })).text())
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AgentEvent)
    const notMade = "Your site is being published right now, so these changes weren't made. Send them again once it's live."
    expect(applySiteChanges).not.toHaveBeenCalled()
    expect(startBuild).not.toHaveBeenCalled()
    expect(inserts("credit_transactions")).toEqual([])
    // Saved as the chat's last word, so it's still there after a reload, and said now too.
    expect(inserts("messages").at(-1)).toEqual({ projectId: PROJECT_ID, role: "assistant", content: notMade })
    expect(sent).toContainEqual({ type: "site-message", message: { id: "m3", role: "assistant", content: notMade, plan: null } })
    expect(sent).toContainEqual({ type: "error", message: notMade })
  })

  it("words the saved refusal in the chat's language", async () => {
    const plan = { ...sitePlanFixture(), buildSteps: { foundation: true, shell: true } }
    s.rows.projects = [webProject({ status: "ready", plan, chatLanguage: "ar" })]
    const next = { ...plan, navigation: { ...plan.navigation, footer: [] } }
    vi.mocked(runWebPlannerTurn).mockImplementationOnce(async () => {
      s.snapshot.mockResolvedValue(true)
      return { confirmed: false, plan: next, changes: { plan: next, removedPageIds: [], removedFiles: [], moves: [], free: true } }
    })
    await (await agent({ action: "message", content: "احذف روابط التذييل" })).text()
    expect((inserts("messages").at(-1) as { content: string }).content).toBe(
      "يجري نشر موقعك الآن، لذا لم تُجرَ هذه التعديلات. أرسلها مرة أخرى بعد أن يصبح منشورًا."
    )
  })

  it("leaves a mobile project alone, never looking for a publish", async () => {
    s.snapshot.mockResolvedValue(true)
    s.rows.projects = [mobileProject()]
    const response = await agent({ action: "message", content: "A habit tracker" })
    expect(response.status).toBe(200)
    await response.text()
    expect(runPlannerTurn).toHaveBeenCalledTimes(1)
    expect(s.snapshot).not.toHaveBeenCalled()
  })

  it("works as usual for a website otherwise", async () => {
    s.rows.projects = [webProject()]
    const response = await agent({ action: "message", content: "A site for my physio clinic" })
    expect(response.status).toBe(200)
    await response.text()
    expect(runWebPlannerTurn).toHaveBeenCalledTimes(1)
    expect(s.snapshot).toHaveBeenCalled()
  })
})

describe("agent route: a website's chat changes", () => {
  const built = () => ({ ...sitePlanFixture(), buildSteps: { foundation: true, shell: true } })
  const events = async (response: Response) =>
    (await response.text())
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AgentEvent)
  const siteConfig = { path: "lib/site-config.ts", content: "export const site = {}" }

  function turnWith(changes: SiteChanges) {
    vi.mocked(runWebPlannerTurn).mockResolvedValueOnce({ confirmed: false, plan: changes.plan, changes })
  }

  it("saves a change to the header, footer or site details free, with no build", async () => {
    const plan = built()
    s.rows.projects = [webProject({ status: "ready", plan })]
    const next = { ...plan, navigation: { ...plan.navigation, footer: [] } }
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [], free: true })
    vi.mocked(applySiteChanges).mockResolvedValueOnce({ plan: next, put: [siteConfig], removed: [] })

    const sent = await events(await agent({ action: "message", content: "Take the footer links out" }))

    expect(applySiteChanges).toHaveBeenCalledWith(PROJECT_ID, expect.objectContaining({ plan: next }))
    expect(inserts("credit_transactions")).toEqual([])
    expect(startBuild).not.toHaveBeenCalled()
    expect(sent).toContainEqual({ type: "site-plan", plan: next })
    expect(sent).toContainEqual({ type: "site-files", put: [siteConfig], removed: [] })
    expect(sent.some((event) => event.type === "project-title")).toBe(false)
  })

  it("renames the project with the site, unless its owner named it", async () => {
    const plan = built()
    const next = { ...plan, siteName: "Leith Physio" }
    s.rows.projects = [webProject({ status: "ready", plan })]
    s.updateReturning.projects = [{ title: "Leith Physio" }]
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [], free: true })
    vi.mocked(applySiteChanges).mockResolvedValueOnce({ plan: next, put: [siteConfig], removed: [] })
    const sent = await events(await agent({ action: "message", content: "We're Leith Physio now" }))
    expect(s.updated).toContainEqual({ table: "projects", set: { title: "Leith Physio" } })
    expect(sent).toContainEqual({ type: "project-title", title: "Leith Physio" })

    s.updated = []
    s.rows.projects = [webProject({ status: "ready", plan, titleByOwner: true })]
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [], free: true })
    vi.mocked(applySiteChanges).mockResolvedValueOnce({ plan: next, put: [siteConfig], removed: [] })
    const kept = await events(await agent({ action: "message", content: "We're Leith Physio now" }))
    expect(s.updated.some((row) => row.table === "projects" && "title" in (row.set as object))).toBe(false)
    expect(kept.some((event) => event.type === "project-title")).toBe(false)
  })

  it("charges a round of page changes, saves it and builds it, with the saved files as the build's first events", async () => {
    const plan = built()
    s.rows.projects = [webProject({ status: "ready", plan })]
    s.insertReturning.builds = [BUILD]
    const next = { ...plan, pendingChanges: { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [] } }
    const moved = { path: "app/(marketing)/treatments/page.tsx", content: "services code" }
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [], free: false })
    vi.mocked(applySiteChanges).mockResolvedValueOnce({ plan: next, put: [moved], removed: ["app/(marketing)/services/page.tsx"] })
    vi.mocked(sitePageCostRows).mockResolvedValueOnce(plan.pages.map((page) => ({ slug: page.id, code: "built" })))
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(next, PROJECT_ID))

    await (await agent({ action: "message", content: "Add the prices to the treatments page" })).text()

    const [spent] = inserts("credit_transactions") as { amount: number; reason: string }[][]
    expect(spent.map((row) => [row.amount, row.reason])).toEqual([[-5, "edit"]])
    expect(vi.mocked(sitePageCostRows).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(applySiteChanges).mock.invocationCallOrder[0])
    const [, buildPlan, firstEvents, charge] = vi.mocked(startBuild).mock.calls[0]
    expect(buildPlan).toBe(next)
    expect(firstEvents).toEqual([
      { type: "site-plan", plan: next },
      { type: "site-files", put: [moved], removed: ["app/(marketing)/services/page.tsx"] },
    ])
    expect(charge).toEqual({ id: expect.any(String), credits: 5 })
  })

  it("charges and builds a move after a failed round, though the round of changes reads the same, so the build moves the page's row", async () => {
    const pendingChanges = { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [] }
    const plan = { ...built(), pendingChanges }
    s.rows.projects = [webProject({ status: "failed", plan })]
    s.insertReturning.builds = [BUILD]
    const next = { ...plan, pages: plan.pages.map((p) => (p.id === "services" ? { ...p, path: "/care" } : p)), pendingChanges: structuredClone(pendingChanges) }
    const move = { id: "services", fromPath: "/services", toPath: "/care", fromFile: "app/(marketing)/services/page.tsx", toFile: "app/(marketing)/care/page.tsx" }
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [move], free: false })
    vi.mocked(applySiteChanges).mockResolvedValueOnce({ plan: next, put: [], removed: [] })
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(next, PROJECT_ID))

    await (await agent({ action: "message", content: "Move Services to /care" })).text()

    expect(applySiteChanges).toHaveBeenCalledTimes(1)
    expect(inserts("credit_transactions")).not.toEqual([])
    expect(startBuild).toHaveBeenCalledTimes(1)
    expect(prepareSitePages).toHaveBeenCalledWith(PROJECT_ID, next)
  })

  it("still builds what was paid for when renaming the project fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const plan = built()
    s.rows.projects = [webProject({ status: "ready", plan })]
    s.insertReturning.builds = [BUILD]
    // A result that can't be read, as a failed update would leave it.
    s.updateReturning.projects = {} as unknown[]
    const next = {
      ...plan,
      siteName: "Leith Physio",
      pendingChanges: { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [] },
    }
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [], free: false })
    vi.mocked(applySiteChanges).mockResolvedValueOnce({ plan: next, put: [], removed: [] })
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(next, PROJECT_ID))

    const sent = await events(await agent({ action: "message", content: "We're Leith Physio, and add the prices" }))

    expect(startBuild).toHaveBeenCalledTimes(1)
    expect(sent.some((event) => event.type === "project-title")).toBe(false)
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/^Renaming the project after its site failed/))
  })

  it("refunds the charge when the changes can't be saved, and starts no build", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const plan = built()
    s.rows.projects = [webProject({ status: "ready", plan })]
    s.rows.users = [{ credits: 95, monthlyCredits: 0 }]
    const next = { ...plan, pendingChanges: { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [] } }
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [], free: false })
    vi.mocked(applySiteChanges).mockRejectedValueOnce(new Error("connection reset"))
    vi.mocked(sitePageCostRows).mockResolvedValue(plan.pages.map((page) => ({ slug: page.id, code: "built" })))

    const sent = await events(await agent({ action: "message", content: "Add the prices" }))

    const reasons = (inserts("credit_transactions") as { reason: string }[][]).flat().map((row) => row.reason)
    expect(reasons).toEqual(["edit", "refund"])
    expect(startBuild).not.toHaveBeenCalled()
    expect(sent.some((event) => event.type === "error")).toBe(true)
    vi.mocked(sitePageCostRows).mockReset()
    vi.mocked(sitePageCostRows).mockResolvedValue([])
  })

  it("leaves the site as it was when the changes can't be paid for", async () => {
    const plan = built()
    s.rows.projects = [webProject({ status: "ready", plan })]
    s.updateReturning.users = []
    const next = { ...plan, pendingChanges: { edits: { services: "Add the prices" }, added: [], updated: ["Treatments"], removed: [] } }
    turnWith({ plan: next, removedPageIds: [], removedFiles: [], moves: [], free: false })

    const sent = await events(await agent({ action: "message", content: "Add the prices" }))

    expect(applySiteChanges).not.toHaveBeenCalled()
    expect(startBuild).not.toHaveBeenCalled()
    expect(sent).toContainEqual({ type: "upgrade", reason: "credits" })
  })
})

describe("site build copy", () => {
  it("words the page count in both languages, with Western digits in Arabic", async () => {
    const { translatorFor } = await import("@/lib/i18n/server")
    const enStatus = translatorFor("en", "status")
    const arStatus = translatorFor("ar", "status")
    expect(enStatus("preparingSite", { count: 1 })).toBe("Getting 1 page ready to build…")
    expect(enStatus("preparingSite", { count: 3 })).toBe("Getting 3 pages ready to build…")
    expect(arStatus("preparingSite", { count: 1 })).toBe("جارٍ تجهيز صفحة واحدة للبناء…")
    expect(arStatus("preparingSite", { count: 2 })).toBe("جارٍ تجهيز صفحتين للبناء…")
    expect(arStatus("preparingSite", { count: 3 })).toBe("جارٍ تجهيز 3 صفحات للبناء…")
    expect(arStatus("preparingSite", { count: 11 })).toBe("جارٍ تجهيز 11 صفحة للبناء…")
  })

  it("says a one-page build plainly and isolates the page name in Arabic", async () => {
    const { translatorFor } = await import("@/lib/i18n/server")
    const { isolate } = await import("@/lib/i18n/activity")
    const en = translatorFor("en", "agentMessages")
    const ar = translatorFor("ar", "agentMessages")
    expect(en("onItSite", { count: 1, name: "Home" })).toBe("On it! I'll build Home now.")
    expect(en("onItSite", { count: 3, name: "Home" })).toBe("On it! I'll build the 3 pages one at a time, starting with Home.")
    expect(ar("onItSite", { count: 1, name: "Home" })).toBe(`حاضر! سأبني صفحة ${isolate("Home")} الآن.`)
    expect(ar("onItSite", { count: 2, name: "Home" })).toBe(`حاضر! سأبني صفحتين واحدة تلو الأخرى، بدءًا بصفحة ${isolate("Home")}.`)
    expect(ar("onItSite", { count: 3, name: "Home" })).toBe(`حاضر! سأبني 3 صفحات واحدة تلو الأخرى، بدءًا بصفحة ${isolate("Home")}.`)
    expect(ar("onItSite", { count: 11, name: "Home" })).toBe(`حاضر! سأبني 11 صفحة واحدة تلو الأخرى، بدءًا بصفحة ${isolate("Home")}.`)
  })
})

describe("startBuild and failBuild", () => {
  it("startBuild prepares pages for a site plan and never touches screens", async () => {
    const plan = sitePlanFixture()
    s.insertReturning.builds = [BUILD]
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(plan, PROJECT_ID))
    vi.mocked(listSiteFiles).mockResolvedValueOnce([
      { path: "app/(marketing)/page.tsx", content: "home code" },
      { path: "app/globals.css", content: "" },
    ])

    await startBuild(webProject(), plan)

    expect(prepareSitePages).toHaveBeenCalledWith(PROJECT_ID, plan)
    expect(ensureSiteBuild).toHaveBeenCalledWith("b1")
    expect(prepareScreens).not.toHaveBeenCalled()
    expect(prepareServerRoutes).not.toHaveBeenCalled()
    expect(s.updated).toContainEqual({ table: "projects", set: { status: "building" } })

    expect(s.events[0]).toEqual({ type: "status", key: "preparingSite", values: { count: 3 } })
    expect(s.events).toContainEqual({ type: "project-status", status: "building" })
    const pages = s.events.find((event) => event.type === "pages")
    expect(pages).toBeDefined()
    expect((pages as Extract<AgentEvent, { type: "pages" }>).pages.map((page) => [page.id, page.filePath, page.code])).toEqual([
      ["home", "app/(marketing)/page.tsx", "home code"],
      ["services", "app/(marketing)/services/page.tsx", null],
      ["admin", "app/(admin)/admin/page.tsx", null],
    ])
    expect(s.events.some((event) => event.type === "screens")).toBe(false)
    // With the integrations off, no routes are prepared, and the list is empty, as on mobile.
    expect(prepareSiteServerRoutes).not.toHaveBeenCalled()
    expect(s.events.filter((event) => event.type === "server-routes")).toEqual([{ type: "server-routes", routes: [] }])
  })

  it("startBuild prepares a site's server routes with the integrations on, and drops the files of removed ones", async () => {
    const plan = sitePlanFixture()
    s.insertReturning.builds = [BUILD]
    vi.mocked(prepareSitePages).mockResolvedValueOnce(rowsFrom(plan, PROJECT_ID))
    vi.mocked(ifIntegrations).mockImplementationOnce(async (read) => read())
    const row = { projectId: PROJECT_ID, path: "app/api/book/route.ts", kind: "function", purpose: "Books", code: null, status: "pending", selfTest: null, selfTestDetail: null } as ServerRoute
    vi.mocked(prepareSiteServerRoutes).mockResolvedValueOnce({ rows: [row], removed: ["app/api/old/route.ts"] })

    await startBuild(webProject(), plan)

    expect(prepareSiteServerRoutes).toHaveBeenCalledWith(PROJECT_ID, plan)
    expect(prepareServerRoutes).not.toHaveBeenCalled()
    expect(s.events).toContainEqual({
      type: "server-routes",
      routes: [{ path: "app/api/book/route.ts", kind: "function", purpose: "Books", status: "pending", code: null, selfTest: null, selfTestDetail: null }],
    })
    expect(s.events).toContainEqual({ type: "site-files", put: [], removed: ["app/api/old/route.ts"] })
  })

  it("failBuild fails a web build's waiting routes, as on mobile", async () => {
    s.rows.projects = [{ chatLanguage: "en", platform: "web" }]
    vi.mocked(ifIntegrations).mockImplementationOnce(async (read) => read())
    const stuck = { projectId: PROJECT_ID, path: "app/api/book/route.ts", kind: "function", purpose: "Books", code: null, status: "failed", selfTest: null, selfTestDetail: null } as ServerRoute
    vi.mocked(failWaitingServerRoutes).mockResolvedValueOnce([stuck])

    await failBuild("b1")

    expect(failWaitingServerRoutes).toHaveBeenCalledWith(PROJECT_ID)
    expect(s.events).toContainEqual({ type: "server-route", route: expect.objectContaining({ path: "app/api/book/route.ts", status: "failed" }) })
  })

  it("failBuild restores a stopped change round's edited route, which isn't failed, and puts its old code in the VM", async () => {
    s.rows.projects = [{ chatLanguage: "en", platform: "web" }]
    vi.mocked(ifIntegrations).mockImplementationOnce(async (read) => read())
    const kept = { projectId: PROJECT_ID, path: "app/api/book/route.ts", kind: "function", purpose: "Books", code: "old", status: "done", selfTest: "passed", selfTestDetail: null } as ServerRoute
    vi.mocked(restoreStoppedSiteServerRoutes).mockResolvedValueOnce({ rows: [kept], files: [{ path: kept.path, content: "old" }] })
    runner.sync.mockClear()
    runner.exec.mockClear()

    await failBuild("b1")

    expect(restoreStoppedSiteServerRoutes).toHaveBeenCalledWith(PROJECT_ID)
    // Restored before the waiting routes fail, so failWaitingServerRoutes no longer finds it.
    expect(vi.mocked(restoreStoppedSiteServerRoutes).mock.invocationCallOrder.at(-1)!).toBeLessThan(vi.mocked(failWaitingServerRoutes).mock.invocationCallOrder.at(-1)!)
    expect(runner.sync).toHaveBeenCalledWith(PROJECT_ID, [{ path: kept.path, content: "old" }])
    expect(runner.exec).not.toHaveBeenCalledWith(PROJECT_ID, "rm", expect.arrayContaining([kept.path]), expect.any(Number))
    expect(s.events).toContainEqual({ type: "server-route", route: expect.objectContaining({ path: kept.path, status: "done", code: "old", selfTest: "passed" }) })
    expect(s.events.slice(-3)).toEqual([
      { type: "project-status", status: "failed" },
      { type: "error", message: expect.any(String) },
      { type: "done" },
    ])
  })

  it("failBuild still fails a brand-new route that was waiting, and takes its attempt from the VM", async () => {
    s.rows.projects = [{ chatLanguage: "en", platform: "web" }]
    vi.mocked(ifIntegrations).mockImplementationOnce(async (read) => read())
    const fresh = { projectId: PROJECT_ID, path: "app/api/quote/route.ts", kind: "function", purpose: "Quotes", code: null, status: "failed", selfTest: null, selfTestDetail: null } as ServerRoute
    vi.mocked(failWaitingServerRoutes).mockResolvedValueOnce([fresh])
    runner.exec.mockClear()

    await failBuild("b1")

    expect(s.events).toContainEqual({ type: "server-route", route: expect.objectContaining({ path: fresh.path, status: "failed", code: null }) })
    expect(runner.exec).toHaveBeenCalledWith(PROJECT_ID, "rm", ["-f", fresh.path], expect.any(Number))
  })

  it("failBuild fails waiting pages of a web build and emits page events", async () => {
    const [, services, admin] = rowsFrom(sitePlanFixture(), PROJECT_ID)
    s.rows.projects = [{ chatLanguage: "en", platform: "web" }]
    vi.mocked(failWaitingSitePages).mockResolvedValueOnce([
      { ...services, status: "failed" },
      { ...admin, status: "failed" },
    ])
    vi.mocked(listSiteFiles).mockResolvedValueOnce([{ path: "app/(marketing)/services/page.tsx", content: "half a page" }])

    await failBuild("b1")

    expect(failWaitingSitePages).toHaveBeenCalledWith(PROJECT_ID)
    expect(failWaitingServerRoutes).not.toHaveBeenCalled()
    expect(updatedTables()).not.toContain("screens")
    expect(s.updated).toContainEqual({ table: "projects", set: { status: "failed" } })

    const pageEvents = s.events.filter((event) => event.type === "page") as Extract<AgentEvent, { type: "page" }>[]
    expect(pageEvents.map((event) => [event.page.id, event.page.status, event.page.code])).toEqual([
      ["services", "failed", "half a page"],
      ["admin", "failed", null],
    ])
    expect(s.events.some((event) => event.type === "screen" || event.type === "server-route")).toBe(false)
    expect(s.events.slice(-3)).toEqual([
      { type: "project-status", status: "failed" },
      { type: "error", message: expect.any(String) },
      { type: "done" },
    ])
  })
})

describe("failBuild when the site's files can't be read", () => {
  it("still fails the pages and ends the build, sending each page without code", async () => {
    const [, services] = rowsFrom(sitePlanFixture(), PROJECT_ID)
    s.rows.projects = [{ chatLanguage: "en", platform: "web" }]
    vi.mocked(failWaitingSitePages).mockResolvedValueOnce([{ ...services, status: "failed" }])
    vi.mocked(listSiteFiles).mockRejectedValueOnce(new Error("connection reset"))

    await failBuild("b1")

    const pageEvents = s.events.filter((event) => event.type === "page") as Extract<AgentEvent, { type: "page" }>[]
    expect(pageEvents.map((event) => [event.page.id, event.page.status, event.page.code])).toEqual([["services", "failed", null]])
    expect(s.updated).toContainEqual({ table: "projects", set: { status: "failed" } })
    expect(s.events.slice(-3)).toEqual([
      { type: "project-status", status: "failed" },
      { type: "error", message: expect.any(String) },
      { type: "done" },
    ])
  })
})

describe("build-step worker", () => {
  it("the worker runs runSiteBuildStep for a web project", async () => {
    s.rows.projects = [webProject({ status: "building" })]
    const response = await worker()
    expect(await response.json()).toEqual({ more: false })
    expect(runSiteBuildStep).toHaveBeenCalledTimes(1)
    expect(vi.mocked(runSiteBuildStep).mock.calls[0][1]).toEqual(webProject({ status: "building" }))
    expect(runBuildStep).not.toHaveBeenCalled()
    expect(s.events.at(-1)).toEqual({ type: "done" })
  })

  it("runs runBuildStep for a mobile project", async () => {
    s.rows.projects = [mobileProject({ status: "building" })]
    const response = await worker()
    expect(await response.json()).toEqual({ more: false })
    expect(runBuildStep).toHaveBeenCalledTimes(1)
    expect(runSiteBuildStep).not.toHaveBeenCalled()
  })

  it("answers a web step that throws with an error, so Jobs retries it as a mobile one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    s.rows.projects = [webProject({ status: "building" })]
    vi.mocked(runSiteBuildStep).mockRejectedValueOnce(new Error("not implemented"))
    const response = await worker()
    expect(response.status).toBe(500)
    expect(failBuild).not.toHaveBeenCalled()
  })

  it.each<[string, () => void]>([
    ["websites are off", () => vi.stubEnv("WEB_PROJECTS", "")],
    ["the website has no plan", () => void (s.rows.projects = [webProject({ status: "building", plan: null })])],
    [
      "the website's plan isn't a site plan",
      () => void (s.rows.projects = [webProject({ status: "building", plan: { appName: "x", screens: [] } as unknown as SitePlan })]),
    ],
  ])("fails the build and refuses, without a retry, when %s", async (_name, arrange) => {
    s.rows.projects = [webProject({ status: "building" })]
    arrange()
    const response = await worker()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ refused: true })
    expect(failBuild).toHaveBeenCalledWith("b1")
    expect(runSiteBuildStep).not.toHaveBeenCalled()
    expect(runBuildStep).not.toHaveBeenCalled()
  })
})
