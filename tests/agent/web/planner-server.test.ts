import { beforeEach, describe, expect, it, vi } from "vitest"

// The builders' instructions read these when their module loads, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("APP_INTEGRATIONS", "")
  vi.stubEnv("IMAGEKIT_ENABLED", "")
})

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(async () => false),
  notes: vi.fn(async (): Promise<string | null> => "Use the v1 API."),
  lesson: vi.fn(async () => ({ ok: true as const, added: true })),
  register: vi.fn(async () => ({ status: "missing" })),
  summaries: vi.fn(async () => [] as unknown[]),
  stored: null as unknown,
  credentialsChanged: vi.fn((_projectId: string) => {}),
}))

vi.mock("@openai/agents", () => ({
  Agent: class {
    constructor(public config: object) {}
  },
  assistant: (content: string) => ({ role: "assistant", content }),
  user: (content: string) => ({ role: "user", content }),
  tool: (config: object) => ({ type: "function", ...config }),
  run: vi.fn(),
}))
vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: { update: () => ({ set: () => ({ where: async () => [] }) }) } }))
vi.mock("@/lib/agent/config", () => ({ configureAgents: vi.fn(), DEFAULT_SCREEN_COUNT: 3, PLANNER_MODEL: "planner-model", BUILDER_MODEL: "builder" }))
vi.mock("@/lib/agent/web/pages-store", () => ({ sitePageCostRows: vi.fn(async () => []) }))
vi.mock("@/lib/generated-site/store", () => ({ putSiteFiles: vi.fn(), readSiteFiles: vi.fn(async () => []) }))
vi.mock("@/lib/site-sandbox/runner", () => ({ getSiteRunner: () => ({ sync: vi.fn(async () => true) }) }))
vi.mock("@/lib/cloudhike/backend", () => ({ getBackendStatus: vi.fn(), setUpBackend: vi.fn() }))
vi.mock("@/lib/publish/site/snapshot", () => ({ publishSnapshotRunning: mocks.snapshot }))
vi.mock("@/lib/services/store", () => ({
  addServiceLesson: mocks.lesson,
  getServiceNotes: mocks.notes,
  listServiceSummaries: mocks.summaries,
  registerService: mocks.register,
}))
vi.mock("@/lib/site-server/credentials-changed", () => ({ afterSiteCredentialsChanged: mocks.credentialsChanged }))
vi.mock("@/lib/agent/web/site-plan", async (importActual) => ({
  ...(await importActual<object>()),
  mergeSitePlan: vi.fn(async (_projectId: string, changes: object) => (mocks.stored = { ...(mocks.stored as object), ...changes })),
}))

import { siteDataRules } from "@/lib/agent/web/data-rules"
import { planSiteChanges, type SiteChangeRequest } from "@/lib/agent/web/changes"
import { siteComponentInstructions, siteFoundationInstructions, webPlannerInstructions, type WebPlannerState } from "@/lib/agent/web/instructions"
import { webPlannerTools, type WebPlannerContext } from "@/lib/agent/web/planner"
import type { SitePlanInput } from "@/lib/agent/web/site-plan"
import { siteApiRouteUrl } from "@/lib/site-server/paths"
import { pageFilePath, type SitePlan, type SiteServerRoute } from "@/lib/site-protocol"

import { sitePlanFixture } from "./fixtures"

const P = "22222222-2222-4222-8222-222222222222"

function stateWith(extra: Partial<WebPlannerState> = {}): WebPlannerState {
  return { status: "planning", plan: null, builtPages: 0, assetNames: [], account: { plan: "free", credits: 100 }, locale: "en", ...extra }
}

const BOOK: SiteServerRoute = { id: "book", path: "app/api/book/route.ts", purpose: "Books a treatment", services: ["backend"], access: "public", kind: "function" }
const SLOTS: SiteServerRoute = { id: "slots", path: "app/api/slots/route.ts", purpose: "Taken times of a day", services: ["backend"], access: "public", kind: "function" }

type TestTool = { name: string; execute: (input: unknown, runContext: unknown) => Promise<string> }
const toolOf = (name: string, integrations = true) => (webPlannerTools(integrations) as unknown as TestTool[]).find((t) => t.name === name)!

function context(extra: Partial<WebPlannerContext> = {}) {
  const run = { emit: vi.fn() }
  const ctx = {
    project: { id: P, userId: 7, title: "Harbour Physio", titleByOwner: true, platform: "web", status: "planning" },
    projectId: P,
    run,
    backend: { available: true, accountConnected: false, state: "disconnected", services: [], dashboardUrl: null, error: null },
    backendRequested: false,
    pageRows: [],
    serverRows: [],
    status: "planning",
    plan: null,
    builtPages: 0,
    assetNames: [],
    account: { plan: "pro", credits: 100 },
    locale: "en",
    integrations: true,
    services: [],
    research: { searches: 3, pages: 3 },
    proposedPlan: null,
    confirmed: false,
    changes: null,
    priorAssistantReplies: 3,
    latestUserMessage: "Just build it",
    interviewBlocked: false,
    turnStartedAt: Date.now(),
    ...extra,
  } as unknown as WebPlannerContext
  return { ctx, emit: run.emit }
}

function planInput(extra: Partial<SitePlanInput> & { serverRoutes?: unknown[] } = {}) {
  return {
    siteName: "Harbour Physio",
    tagline: "Physiotherapy in Leith",
    summary: "A physiotherapy clinic in Leith.",
    targetUsers: "Runners",
    design: { direction: "calm-clinical", themeId: "linen" },
    pages: [{ id: "home", name: "Home", path: "/", purpose: "Introduce", keyElements: ["hero"], kind: "marketing", access: "public" }],
    navigation: { header: [{ label: "Home", path: "/" }], footer: [], signIn: false, headerVariant: null, footerVariant: null },
    contact: { address: null, phone: null, email: null, hours: [] },
    confidence: 97,
    openDecisions: [],
    serverRoutes: [],
    ...extra,
  }
}

const routeInput = (route: SiteServerRoute, extra: Record<string, unknown> = {}) => ({
  id: route.id,
  purpose: route.purpose,
  services: route.services,
  access: route.access,
  webhook: false,
  ...extra,
})

const STRIPE = {
  slug: "stripe",
  name: "Stripe",
  purpose: "Takes payments for courses",
  docsUrl: "https://docs.stripe.com/api",
  authKind: "api_key",
  fields: [{ name: "STRIPE_SECRET_KEY", label: "Secret key", kind: "secret", help: "Dashboard, Developers, API keys" }],
  allowedHosts: ["api.stripe.com"],
  oauth: null,
  check: null,
  setupSteps: "1. Open the dashboard.",
  notes: "POST /v1/checkout/sessions",
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.snapshot.mockResolvedValue(false)
  mocks.stored = null
})

describe("the website planner's instructions about server functions", () => {
  const on = webPlannerInstructions(stateWith({ integrations: true }))
  const off = webPlannerInstructions(stateWith({ integrations: false }))

  it("teaches the fixed rules with the integrations on", () => {
    expect(on).toContain("idempotencyKey")
    expect(on).toContain("insertOnce")
    expect(on).toContain("<server-failure>")
    expect(on).toContain("add_service_lesson")
    expect(on).toMatch(/holds a key, sees other people's records, takes payment or accepts a public form/)
    expect(on).toMatch(/Admin pages use `owner` routes/)
    expect(on).toContain("paymentEvents")
    expect(on).toMatch(/honeypot field `website`/)
    expect(on).toMatch(/never on load/)
    expect(on).toMatch(/`webhook: true`[^\n]*payment/)
    expect(on).toMatch(/requireCredential/)
    expect(on).toMatch(/Pages never see them/)
    expect(on).toContain(siteDataRules(true))
  })

  it("keeps Phase 5's wording with the integrations off", () => {
    expect(off).not.toContain("<server-failure>")
    expect(off).not.toContain("add_service_lesson")
    expect(off).not.toContain("register_service")
    expect(off).toContain(siteDataRules(false))
    expect(off).toMatch(/server routes \(a later update\)/)
    expect(on).not.toMatch(/server routes \(a later update\)/)
  })

  it("shows the planner the site's routes, so it can edit them by id", () => {
    const plan = { ...sitePlanFixture(), serverRoutes: [BOOK] }
    expect(webPlannerInstructions(stateWith({ integrations: true, plan }))).toContain('"id": "book"')
    expect(webPlannerInstructions(stateWith({ integrations: false, plan }))).not.toContain('"id": "book"')
  })
})

describe("the data rules and the builders, with and without the integrations", () => {
  it("replaces the client-insert booking with server routes only with the integrations on", () => {
    const on = siteDataRules(true)
    const off = siteDataRules(false)
    expect(off).toMatch(/server routes in a later update/)
    expect(off).toMatch(/saved with `useCollection\(\.\.\.\)\.add`/)
    expect(on).not.toMatch(/server routes in a later update/)
    expect(on).not.toMatch(/saved with `useCollection\(\.\.\.\)\.add`/)
    expect(on).toMatch(/data\.asApp\(\)/)
    expect(on).toContain("insertOnce(values, idempotencyKeyOf(request))")
    expect(on).toMatch(/`idempotency-key` header/)
    expect(on).toMatch(/callApi/)
    // Uploads are still Phase 8's.
    expect(on).toMatch(/can't take file uploads yet/)
  })

  it("teaches the component builder to call the route, and the foundation that taken times come from one", () => {
    expect(siteComponentInstructions(false)).toMatch(/const \{ add \} = useCollection\("bookings"\)/)
    expect(siteComponentInstructions(true)).not.toMatch(/const \{ add \} = useCollection\("bookings"\)/)
    expect(siteComponentInstructions(true)).toMatch(/callApi/)
    expect(siteComponentInstructions(true)).toContain(siteDataRules(true))
    expect(siteFoundationInstructions(false)).toMatch(/will come from a server route/)
    expect(siteFoundationInstructions(true)).not.toMatch(/will come from a server route/)
    expect(siteFoundationInstructions(true)).toContain("paymentEvents")
  })
})

describe("webPlannerTools", () => {
  it("has only Phase 3's tools with the integrations off", () => {
    expect(webPlannerTools(false).map((t) => t.name)).toEqual(["propose_plan", "confirm_plan", "update_app", "set_theme", "setup_backend", "request_backend"])
    expect(webPlannerTools(false).map((t) => t.name)).not.toContain("register_service")
  })

  it("adds mobile's service and research tools with the integrations on, Phase 3's first", () => {
    const names = webPlannerTools(true).map((t) => t.name)
    expect(names.slice(0, 6)).toEqual(["propose_plan", "confirm_plan", "update_app", "set_theme", "setup_backend", "request_backend"])
    expect(names).toEqual(expect.arrayContaining(["add_service_lesson", "read_service_notes", "web_search", "read_page", "register_service"]))
  })
})

describe("propose_plan with server routes", () => {
  it("saves the routes, normalised", async () => {
    const { ctx } = context()
    const answer = await toolOf("propose_plan").execute(planInput({ serverRoutes: [routeInput(BOOK)] }), { context: ctx })
    expect(answer).toMatch(/^Plan saved/)
    expect(ctx.plan?.serverRoutes).toEqual([BOOK])
  })

  it("refuses a route id appx-owner in propose_plan", async () => {
    const { ctx } = context()
    const answer = await toolOf("propose_plan").execute(planInput({ serverRoutes: [routeInput({ ...BOOK, id: "appx-owner" })] }), { context: ctx })
    expect(answer).toMatch(/^Plan not saved: appx-owner is kept for the site's own routes/)
    expect(ctx.plan).toBeNull()
  })

  it("refuses a webhook that isn't public, and a service that isn't registered", async () => {
    const { ctx } = context()
    const hook = await toolOf("propose_plan").execute(planInput({ serverRoutes: [routeInput(BOOK, { webhook: true, access: "owner" })] }), { context: ctx })
    expect(hook).toMatch(/is a webhook.*must be public/)
    const unknown = await toolOf("propose_plan").execute(planInput({ serverRoutes: [routeInput(BOOK, { services: ["stripe"] })] }), { context: ctx })
    expect(unknown).toMatch(/Register stripe with register_service/)
  })

  it("marks a payment webhook", async () => {
    const { ctx } = context({ services: [{ slug: "stripe", name: "Stripe", status: "connected", fields: [] }] })
    const hook = { id: "stripe-events", purpose: "Records Stripe's payment events", services: ["stripe", "backend"], access: "public", webhook: true }
    await toolOf("propose_plan").execute(planInput({ serverRoutes: [hook] }), { context: ctx })
    expect(ctx.plan?.serverRoutes[0]).toMatchObject({ id: "stripe-events", webhook: true })
  })
})

describe("planSiteChanges and server routes", () => {
  const built = (): SitePlan => ({ ...sitePlanFixture(), serverRoutes: [BOOK, SLOTS] })
  const request = (extra: Partial<SiteChangeRequest> = {}): SiteChangeRequest => ({
    siteName: null,
    navigation: null,
    contact: null,
    addPages: [],
    editPages: [],
    removePageIds: [],
    addComponents: [],
    editComponents: [],
    ...extra,
  })
  const listed = (route: SiteServerRoute, text = "") => ({ ...routeInput(route), request: text })

  it("queues an edit for a changed route", () => {
    const changes = planSiteChanges(built(), [], request({ serverRoutes: [listed(BOOK, "re-check the slot"), listed(SLOTS)] }), 5, { services: [] })
    if (typeof changes === "string") throw new Error(changes)
    expect(changes.plan.pendingChanges?.serverRoutes?.["app/api/book/route.ts"]).toBe("re-check the slot")
    expect(changes.plan.pendingChanges?.serverRoutes).toEqual({ "app/api/book/route.ts": "re-check the slot" })
    expect(changes.plan.pendingChanges?.updated).toContain(BOOK.purpose)
    expect(changes.free).toBe(false)
  })

  it("queues a new route to be written from its purpose, and removes a dropped one with its callers' links", () => {
    const quote = { id: "quote", purpose: "Prices a course", services: ["backend"], access: "public" as const, webhook: false, request: "" }
    const caller = { path: pageFilePath(built().pages[1]), content: `await callApi("${siteApiRouteUrl(SLOTS.path)}", { day })` }
    const changes = planSiteChanges(built(), [caller], request({ serverRoutes: [listed(BOOK), quote] }), 5, { services: [] })
    if (typeof changes === "string") throw new Error(changes)
    expect(changes.plan.serverRoutes.map((route) => route.id)).toEqual(["book", "quote"])
    expect(changes.plan.pendingChanges?.serverRoutes).toEqual({ "app/api/quote/route.ts": "" })
    expect(changes.removedServerRoutes).toEqual([SLOTS.path])
    expect(changes.plan.pendingChanges?.edits.services).toMatch(/\/api\/slots no longer exists/)
    expect(changes.plan.pendingChanges?.added).toContain("Prices a course")
    expect(changes.plan.pendingChanges?.removed).toContain(SLOTS.purpose)
  })

  it("writes a route whose access changed anew, so its old code is never put back", () => {
    const changes = planSiteChanges(built(), [], request({ serverRoutes: [listed({ ...BOOK, access: "owner" }), listed(SLOTS)] }), 5, { services: [] })
    if (typeof changes === "string") throw new Error(changes)
    expect(changes.unbuiltServerRoutes).toEqual([BOOK.path])
    expect(changes.plan.pendingChanges?.serverRoutes).toEqual({ [BOOK.path]: "" })
  })

  it("keeps the routes as they are when the request doesn't list them", () => {
    const changes = planSiteChanges(built(), [], request({ siteName: "Leith Physio" }), 5)
    if (typeof changes === "string") throw new Error(changes)
    expect(changes.plan.serverRoutes).toEqual([BOOK, SLOTS])
    expect(changes.free).toBe(true)
  })

  it("says so when the listed routes change nothing", () => {
    expect(planSiteChanges(built(), [], request({ serverRoutes: [listed(BOOK), listed(SLOTS)] }), 5, { services: [] })).toMatch(/changes nothing/)
  })
})

describe("update_app with server routes", () => {
  const changes = (extra: object = {}) => ({
    siteName: null,
    navigation: null,
    contact: null,
    addPages: [],
    editPages: [],
    removePageIds: [],
    addComponents: [],
    editComponents: [],
    serverRoutes: null,
    ...extra,
  })

  it("queues a route's fix, checking its services against the registered ones", async () => {
    const plan = { ...sitePlanFixture(), serverRoutes: [BOOK] }
    const { ctx } = context({ plan, status: "ready", builtPages: 3, pageRows: plan.pages.map((page) => ({ slug: page.id, code: "x" })) })
    const fix = changes({ serverRoutes: [{ ...routeInput(BOOK), request: "Answer 409 when the slot is taken" }] })
    expect(await toolOf("update_app").execute(fix, { context: ctx })).toMatch(/^Queued\. The changes start/)
    expect(ctx.changes?.plan.pendingChanges?.serverRoutes).toEqual({ [BOOK.path]: "Answer 409 when the slot is taken" })

    const { ctx: other } = context({ plan, status: "ready", builtPages: 3 })
    const stripe = changes({ serverRoutes: [{ ...routeInput(BOOK, { services: ["stripe"] }), request: "" }] })
    expect(await toolOf("update_app").execute(stripe, { context: other })).toMatch(/^Nothing changed: Register stripe with register_service/)
  })

  it("has no server routes with the integrations off", () => {
    const params = (webPlannerTools(false) as unknown as { name: string; parameters: { shape: object } }[]).find((t) => t.name === "update_app")!.parameters
    expect(Object.keys(params.shape)).not.toContain("serverRoutes")
    const propose = (webPlannerTools(false) as unknown as { name: string; parameters: { shape: object } }[]).find((t) => t.name === "propose_plan")!.parameters
    expect(Object.keys(propose.shape)).not.toContain("serverRoutes")
  })
})

describe("the service tools", () => {
  it("saves a lesson to the service's notes only", async () => {
    const { ctx } = context()
    expect(await toolOf("add_service_lesson").execute({ service: " stripe ", lesson: "Checkout sessions expire after 24 hours." }, { context: ctx })).toBe(
      "Saved. Later server functions for this service will be written with it in mind.",
    )
    expect(mocks.lesson).toHaveBeenCalledWith(P, "stripe", "Checkout sessions expire after 24 hours.")
    expect(mocks.register).not.toHaveBeenCalled()

    mocks.lesson.mockClear()
    const refused = await toolOf("add_service_lesson").execute({ service: "stripe", lesson: "The key sk_" + "live_51Habc123def456ghi789jkl012 works." }, { context: ctx })
    expect(refused).toBe("Lesson not saved: A lesson can't contain credentials.")
    expect(mocks.lesson).not.toHaveBeenCalled()
  })

  it("reads a service's notes, as mobile's tool does", async () => {
    const { ctx } = context()
    expect(await toolOf("read_service_notes").execute({ slug: "stripe" }, { context: ctx })).toBe(
      "Notes saved for stripe:\nUse the v1 API.\n\nWhen you call register_service for it again, keep everything here that's still true and add what you learned.",
    )
    mocks.notes.mockResolvedValueOnce(null)
    expect(await toolOf("read_service_notes").execute({ slug: "nope" }, { context: ctx })).toBe('No service "nope" is registered.')
  })

  it("registers a service and opens its dialog, as mobile's tool does", async () => {
    const { ctx, emit } = context()
    mocks.summaries.mockResolvedValueOnce([{ slug: "stripe", name: "Stripe", status: "missing", fields: [] }])
    const answer = await toolOf("register_service").execute(STRIPE, { context: ctx })
    expect(answer).toMatch(/^The dialog is open\./)
    expect(mocks.register).toHaveBeenCalledWith(P, expect.objectContaining({ slug: "stripe" }))
    expect(emit).toHaveBeenCalledWith({ type: "service-request", slug: "stripe" })
    expect(ctx.services.map((service) => service.slug)).toEqual(["stripe"])
  })

  it("tells the site's preview and live site when it updates a connected service, and only then", async () => {
    // A new service has no values yet, so nothing the site holds changes.
    await toolOf("register_service").execute(STRIPE, { context: context().ctx })
    expect(mocks.credentialsChanged).not.toHaveBeenCalled()

    const connected = [{ slug: "stripe", name: "Stripe", status: "connected", fields: [{ name: "STRIPE_SECRET_KEY", set: true }] }]
    mocks.register.mockResolvedValueOnce({ status: "connected" })
    expect(await toolOf("register_service").execute(STRIPE, { context: context({ services: connected } as never).ctx })).toBe("Already connected.")
    expect(mocks.credentialsChanged).toHaveBeenCalledWith(P)

    // An update that drops the connected service's values disconnects it, which changes what the site holds too.
    mocks.credentialsChanged.mockClear()
    await toolOf("register_service").execute(STRIPE, { context: context({ services: connected } as never).ctx })
    expect(mocks.credentialsChanged).toHaveBeenCalledWith(P)
  })

  it("refuses a slug or a name the website's server keeps, without saving", async () => {
    const { ctx } = context()
    const vercel = { ...STRIPE, slug: "vercel", name: "Vercel", fields: [{ ...STRIPE.fields[0], name: "VERCEL_TOKEN" }] }
    expect(await toolOf("register_service").execute(vercel, { context: ctx })).toMatch(/^Service not saved: The slug vercel/)
    const proxy = { ...STRIPE, fields: [{ ...STRIPE.fields[0], name: "STRIPE_HTTPS_PROXY" }] }
    expect(await toolOf("register_service").execute(proxy, { context: ctx })).toMatch(/^Service not saved: STRIPE_HTTPS_PROXY would change how/)
    expect(mocks.register).not.toHaveBeenCalled()
  })

  it("changes nothing while a publish takes its snapshot", async () => {
    mocks.snapshot.mockResolvedValue(true)
    const { ctx } = context()
    const PUBLISHING = /^Nothing changed: the site is being published right now/
    expect(await toolOf("register_service").execute(STRIPE, { context: ctx })).toMatch(PUBLISHING)
    expect(await toolOf("add_service_lesson").execute({ service: "stripe", lesson: "Slow." }, { context: ctx })).toMatch(PUBLISHING)
    expect(mocks.register).not.toHaveBeenCalled()
    expect(mocks.lesson).not.toHaveBeenCalled()
    // Reading changes nothing, so it still answers.
    expect(await toolOf("read_service_notes").execute({ slug: "stripe" }, { context: ctx })).toMatch(/^Notes saved for stripe/)
  })
})
