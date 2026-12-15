// The credential leak sweep for website server functions. One OpenAI key, SENTINEL, is saved in the project's vault
// (sealed project_credentials rows, read through the real services store over an in-memory database), and the whole
// path runs on it: the planner, a route build with its self-test, the preview VM, the quality gate, a publish, a
// credential redeploy and the site's failure reports. Every producer below must hold neither the key nor any of its
// usual encodings. The only places it may go are the VM's stdin and the live site's sensitive Vercel variables.
//
// A failure here is a real leak: fix the producer, never this test.

import { inspect } from "node:util"

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  tables: new Map<object, Record<string, unknown>[]>(),
  serverKey: "appx-server-key-" + "k".repeat(32),
  console: [] as unknown[][],
}))

// The database, in memory: each table's rows, read whole (a test project is the only one), written by insert.
vi.mock("@/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db")>()
  const { getTableColumns } = await import("drizzle-orm")
  const rowsOf = (table: object) => {
    let rows = mocks.tables.get(table)
    if (!rows) mocks.tables.set(table, (rows = []))
    return rows
  }
  const project = (table: object, fields: Record<string, unknown> | undefined, rows: Record<string, unknown>[]) => {
    if (!fields) return rows.map((row) => ({ ...row }))
    const columns = Object.entries(getTableColumns(table as never) as Record<string, unknown>)
    return rows.map((row) => Object.fromEntries(Object.entries(fields).map(([key, column]) => [key, row[columns.find(([, c]) => c === column)?.[0] ?? key]])))
  }
  const chain = (result: () => unknown, from?: (table: object) => void): object => {
    const proxy: object = new Proxy(
      {},
      {
        get(_target, key) {
          if (key === "then") {
            return (resolve: (value: unknown) => void, reject: (error: unknown) => void) => {
              try {
                resolve(result())
              } catch (error) {
                reject(error)
              }
            }
          }
          if (typeof key === "symbol") return undefined
          if (key === "from" && from) return (table: object) => (from(table), proxy)
          return () => proxy
        },
      },
    )
    return proxy
  }
  let nextId = 1
  const fake = {
    select(fields?: Record<string, unknown>) {
      let table: object | null = null
      return chain(
        () => (table ? project(table, fields, rowsOf(table)) : []),
        (t) => (table = t),
      )
    },
    insert(table: object) {
      return {
        values(values: Record<string, unknown> | Record<string, unknown>[]) {
          const added = (Array.isArray(values) ? values : [values]).map((value) => ({ id: nextId++, createdAt: new Date(), updatedAt: new Date(), ...value }))
          rowsOf(table).push(...added)
          return chain(() => added)
        },
      }
    },
    update: () => chain(() => []),
    delete: () => chain(() => []),
    execute: async () => [],
    async transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      return work(fake)
    },
  }
  return { ...real, db: fake }
})
vi.mock("@/lib/services/server-key", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureServerKey: async () => {},
  verifyServerKey: async (_projectId: string, given: string) => given === mocks.serverKey,
}))
vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCurrentUser: async () => ({ id: 7, name: "Sam", email: "sam@example.com" }),
}))
vi.mock("@/lib/project-access", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProjectAccess: async (projectId: string) => ({ role: "owner", project: { id: projectId } }),
}))

import { GET as GET_activity } from "@/app/api/projects/[projectId]/activity/route"
import { GET as GET_services } from "@/app/api/projects/[projectId]/services/route"
import { POST as POST_siteReport } from "@/app/api/apps/[projectId]/site-report/route"
import { db, projectCredentials, projects, projectServices, serverRouteCalls, serverRoutes, type Project, type ServerRoute } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import type { BuildLog } from "@/lib/agent/builds"
import { createSiteBuildStep, type SiteBuildDeps } from "@/lib/agent/web/build-step"
import { webPlannerInstructions } from "@/lib/agent/web/instructions"
import { createPageChecker } from "@/lib/agent/web/page-check"
import { createGateStep } from "@/lib/agent/web/quality-gate"
import { SITE_SERVER_BUILDER_INSTRUCTIONS, siteServerBuilderPrompt, type SiteServerRouteContext } from "@/lib/agent/web/server-builder"
import { siteOutputSecrets } from "@/lib/agent/web/tool-output"
import { seal } from "@/lib/cloudhike/crypto"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteServerFiles } from "@/lib/generated-site/server-files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { publishFiles } from "@/lib/publish/site/bundle"
import { siteProjectName } from "@/lib/publish/site/config"
import { publishedSiteCredentials, publishedSiteServices } from "@/lib/publish/site/env"
import { createVercelSites, type SiteEnvVar } from "@/lib/publish/site/vercel"
import { scrubSecrets } from "@/lib/services/key-patterns"
import { SERVER_KEY_HEADER, SERVER_KEY_NAME, SYSTEM_SERVICE_SLUG, type ServiceDefinition } from "@/lib/services/protocol"
import { credentialHint, plannerServices } from "@/lib/services/status"
import { listServiceDefinitions, listServiceSummaries } from "@/lib/services/store"
import type { SiteRunner } from "@/lib/site-sandbox/runner"
import { siteRuntimeSecrets } from "@/lib/site-sandbox/secrets"
// Loaded here, before any flow imports it lazily: two lazy imports at once can miss the database mock.
import "@/lib/site-server/credentials"
import { trySiteRoute } from "@/lib/site-server/self-test"
import type { SitePlan, SiteServerRoute } from "@/lib/site-protocol"

import { rowsFrom, sitePlanFixture } from "../agent/web/fixtures"
import { CONFIG, publisherHarness } from "../publish/site/harness"
import { FREE_USER, SITE_PROJECT } from "../publish/site/fixtures"
import { setup as vmSetup } from "../site-sandbox/site-runner-fakes"

const SENTINEL = "sk-live-SENTINEL1234567890abcd"
const P = SITE_PROJECT.id

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const BYTES = Buffer.from(SENTINEL)
/** SENTINEL as written, base64 (padded and not), base64url, hex (both cases) and URL-encoded. */
const FORMS = [
  ...new Set([
    SENTINEL,
    BYTES.toString("base64"),
    BYTES.toString("base64").replace(/=+$/, ""),
    BYTES.toString("base64url"),
    BYTES.toString("hex"),
    BYTES.toString("hex").toUpperCase(),
    encodeURIComponent(SENTINEL),
  ]),
]
const SENTINEL_FORMS = new RegExp(FORMS.map(escapeRegExp).join("|"))
/** What a careless route or build prints: every form of the key, one per line. */
const NOISY = FORMS.map((form, i) => `line ${i}: the key is ${form}`).join("\n")

const OPENAI: ServiceDefinition = {
  slug: "openai",
  name: "OpenAI",
  purpose: "Drafts replies to enquiries",
  docsUrl: "https://platform.openai.com/docs",
  authKind: "api_key",
  fields: [{ name: "OPENAI_API_KEY", label: "API key", kind: "secret", help: "" }],
  allowedHosts: ["api.openai.com"],
  oauth: null,
  check: null,
  setupSteps: "",
  notes: "",
}

const ROUTE: SiteServerRoute = { id: "reply", path: "app/api/reply/route.ts", purpose: "Drafts a reply to an enquiry", services: ["openai"], access: "public", kind: "function" }
const ROUTE_CODE = [
  '// testBody: {"question":"Do you treat knee pain?"}',
  'import { ok, readJson, requireCredential, route, serverFetch } from "@/server/http"',
  "",
  "export const POST = route(async (request) => {",
  "  const { question } = (await readJson(request)) as { question: string }",
  '  const key = requireCredential("OPENAI_API_KEY", "openai")',
  '  const answer = await serverFetch("https://api.openai.com/v1/responses", {',
  '    method: "POST",',
  '    headers: { authorization: "Bearer " + key, "content-type": "application/json" },',
  '    body: JSON.stringify({ model: "gpt-5-mini", input: question }),',
  "  })",
  '  return ok({ reply: ((await answer.json()) as { output_text?: string }).output_text ?? "" })',
  "})",
  "",
].join("\n")
const TEST_BODY = { question: "Do you treat knee pain?" }

const PLAN: SitePlan = {
  ...sitePlanFixture(),
  pages: sitePlanFixture().pages.slice(0, 2),
  serverRoutes: [ROUTE],
  buildSteps: { foundation: true, shell: true },
  backend: { apiPath: `/api/apps/${P}`, authUrl: "https://auth.cloudhike.dev", authKey: "pk_test_publishable", services: [] },
}
const PROJECT: Project = { ...SITE_PROJECT, plan: PLAN }

/** What each producer gave, filled in by the flows below. */
const seen = {
  builderPrompts: [] as string[],
  builderContexts: [] as SiteServerRouteContext[],
  plannerInstructions: "",
  buildPlan: null as SitePlan | null,
  storedFiles: [] as SiteFile[],
  storedRoutes: [] as ServerRoute[],
  buildEvents: [] as AgentEvent[],
  selfTestRequests: [] as { path: string; init: unknown }[],
  selfTestResults: [] as unknown[],
  vm: null as null | { created: unknown; writes: unknown; outside: unknown; stdin: string },
  gateOutputs: [] as unknown[],
  publish: null as null | ReturnType<typeof publisherHarness>,
  redeployFrom: 0,
  failedOutputs: [] as unknown[],
  activity: "",
  services: "",
  errors: [] as unknown[],
}

const vercelUploads = (c: ReturnType<typeof publisherHarness>) => [...c.vercel.uploads.values()].map((data) => data.toString("utf8"))

function seedVault() {
  mocks.tables.set(projects, [{ ...PROJECT }])
  mocks.tables.set(projectServices, [
    { projectId: P, slug: OPENAI.slug, definition: OPENAI, approvedHosts: [...OPENAI.allowedHosts], checkResult: "ok", checkedAt: new Date(), createdAt: new Date(), updatedAt: new Date() },
  ])
  mocks.tables.set(projectCredentials, [
    { projectId: P, name: "OPENAI_API_KEY", serviceSlug: OPENAI.slug, kind: "secret", value: seal(SENTINEL), hint: credentialHint(SENTINEL, "secret") },
    { projectId: P, name: SERVER_KEY_NAME, serviceSlug: SYSTEM_SERVICE_SLUG, kind: "secret", value: seal(mocks.serverKey), hint: null },
  ])
  mocks.tables.set(serverRoutes, [])
  mocks.tables.set(serverRouteCalls, [])
}

/** A route handler's call, as Sentry's onRequestError would see what it throws. */
async function handled<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    seen.errors.push(error)
    throw error
  }
}

/** The preview VM as a self-test reaches it: every request it's sent is kept, and it answers as the route would. */
function selfTestVm(): SiteRunner {
  return {
    sync: vi.fn(async () => true),
    openForBuild: vi.fn(async () => "running" as const),
    exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
    request: vi.fn(async (_projectId: string, path: string, init?: unknown) => {
      seen.selfTestRequests.push({ path, init })
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ reply: "Yes, we treat knee pain." }) }
    }),
  } as unknown as SiteRunner
}

/** One route build step of the real step machine, with the services read from the vault. */
async function buildTheRoute() {
  const state = {
    plan: PLAN,
    files: new Map<string, string>(),
    routes: [{ projectId: P, path: ROUTE.path, kind: "function", purpose: ROUTE.purpose, code: null, status: "pending", selfTest: null, selfTestDetail: null, createdAt: new Date(0), updatedAt: new Date(0) }] as ServerRoute[],
  }
  const setRoute = (path: string, changes: Partial<ServerRoute>) => {
    const index = state.routes.findIndex((row) => row.path === path)
    state.routes[index] = { ...state.routes[index], ...changes }
    return { ...state.routes[index] }
  }
  const vm = selfTestVm()
  const deps = {
    pages: { list: vi.fn(async () => rowsFrom(state.plan, P)), set: vi.fn(), failWaiting: vi.fn(async () => []), save: vi.fn() },
    files: {
      list: vi.fn(async () => [...state.files].map(([path, content]) => ({ path, content }))),
      put: vi.fn(async (_p: string, files: SiteFile[]) => void files.forEach((file) => state.files.set(file.path, file.content))),
      remove: vi.fn(async (_p: string, paths: string[]) => void paths.forEach((path) => state.files.delete(path))),
    },
    saveComponent: vi.fn(),
    serverRoutes: {
      list: vi.fn(async () => state.routes.map((row) => ({ ...row }))),
      setStatus: vi.fn(async (_p: string, path: string, status: ServerRoute["status"]) => setRoute(path, { status })),
      startEdit: vi.fn(async (_p: string, path: string) => setRoute(path, { status: "generating" })),
      finish: vi.fn(async (_p: string, path: string, code: string, selfTest: { status: string; detail: string | null } | null) => {
        state.files.set(path, code)
        return setRoute(path, { status: "done", code, selfTest: selfTest?.status ?? null, selfTestDetail: selfTest?.detail ?? null })
      }),
      saveHelper: vi.fn(),
      fail: vi.fn(async () => []),
    },
    // The model's part: it's given the prompt a real build gives it, and writes the route above.
    buildServerRoute: vi.fn(async (ctx: SiteServerRouteContext, options: { onChecking?: () => void; selfTest?: { run: (code: string, body: Record<string, unknown>) => Promise<{ status: string; reason?: string }> } }) => {
      seen.builderContexts.push(ctx)
      seen.builderPrompts.push(siteServerBuilderPrompt(ctx))
      options.onChecking?.()
      const tried = await options.selfTest!.run(ROUTE_CODE, TEST_BODY)
      seen.selfTestResults.push(tried)
      return { code: ROUTE_CODE, selfTest: { status: tried.status, detail: tried.reason ?? null } }
    }),
    trySiteRoute: (input: Parameters<typeof trySiteRoute>[0]) => trySiteRoute({ ...input, runner: vm }),
    services: { definitions: listServiceDefinitions, summaries: listServiceSummaries },
    build: { get: vi.fn(async () => ({ buildId: "b1", gateRounds: 0, gatePassed: false, gateStep: null, gateFailure: null, vmWaits: 0, vmUnavailable: false })), update: vi.fn() },
    mergePlan: vi.fn(async (_p: string, changes: Partial<SitePlan>) => (state.plan = { ...state.plan, ...changes })),
    setProjectStatus: vi.fn(),
    saveMessage: vi.fn(async (_p: string, content: string) => ({ id: "m1", role: "assistant" as const, content, plan: null })),
    runner: vm,
    checkPage: vi.fn(async () => ({ ok: true as const })),
    runGateStep: vi.fn(async () => ({ ok: true as const })),
    writers: { foundation: vi.fn(), write: vi.fn(), fix: vi.fn(), review: vi.fn(async () => []) },
    fillImages: vi.fn(async (_p: string, value: unknown) => value),
    refund: vi.fn(async () => 0),
    backend: { isLinked: vi.fn(async () => true), setUp: vi.fn(), status: vi.fn(async () => ({ state: "ready" })) },
    sleep: vi.fn(async () => {}),
    now: () => 0,
  }
  const log = { buildId: "b1", signal: new AbortController().signal, emit: (event: AgentEvent) => seen.buildEvents.push(event), flush: vi.fn(async () => {}) }
  const project = { ...PROJECT, status: "building", plan: state.plan } as Project
  await createSiteBuildStep(deps as unknown as SiteBuildDeps)(log as unknown as BuildLog, project)
  seen.buildPlan = state.plan
  seen.storedFiles = [...state.files].map(([path, content]) => ({ path, content }))
  seen.storedRoutes = state.routes
}

/** The preview VM started with the site's files and its runtime secrets, as the production runner starts it. */
async function startTheVm(files: SiteFile[]) {
  const t = vmSetup({ credentials: await siteRuntimeSecrets(P, "preview"), files })
  await t.runner.open({ projectId: P, userId: 7, plan: "pro" })
  await t.settle()
  const handle = t.handles.get((await t.state.get(P))!.sandboxId!)!
  seen.vm = {
    created: t.created,
    writes: handle.writes,
    outside: { runArgs: handle.runArgs && { ...handle.runArgs, stdin: undefined }, commands: handle.commands, fetches: t.fetchCalls, saved: t.saved, state: await t.state.get(P) },
    stdin: handle.stdin,
  }
}

/** The quality gate and the page check on output that prints the key, cleaned as a fix prompt gets it. */
async function checkWhatTheVmPrints() {
  const runner = {
    exec: vi.fn(async (_p: string, cmd: string) => {
      if (cmd === "wc") return { exitCode: 0, stdout: "0", stderr: "" }
      // next dev's log, as the page check reads it.
      if (cmd === "tail") return { exitCode: 0, stdout: `Error: the page failed in app/page.tsx\n${NOISY}`, stderr: "" }
      return { exitCode: 2, stdout: NOISY, stderr: NOISY }
    }),
    sync: vi.fn(async () => true),
    format: vi.fn(async (_p: string, files: SiteFile[]) => files),
    request: vi.fn(async () => ({ status: 500, headers: {}, body: `<html><body id="__next_error__">${NOISY}</body></html>` })),
  }
  const gate = createGateStep({ runner: runner as never, files: async () => seen.storedFiles, replace: async () => true, secrets: siteOutputSecrets })
  for (const step of ["types", "tests", "build"] as const) seen.gateOutputs.push(await gate(P, step, { build: true, plan: PLAN }))
  seen.gateOutputs.push(await createPageChecker(runner as never, siteOutputSecrets)(P, "/", ["app/page.tsx"]))
}

/**
 * The publisher's production sources for the project and its secrets: siteRuntimeSecrets(id, "live") and
 * publishedSiteServices. Run one at a time only because Vitest can hand two lazy imports of the database at once the
 * real module instead of its mock.
 */
function livePublishDeps(files: SiteFile[]) {
  let last: Promise<unknown> = Promise.resolve()
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work)
    last = next.catch(() => {})
    return next
  }
  return {
    loadProject: async () => PROJECT,
    siteFiles: async () => files,
    runtimeSecrets: (id: string) => oneAtATime(() => siteRuntimeSecrets(id, "live")),
    services: (id: string) => oneAtATime(() => publishedSiteServices(id)),
  }
}

/** A publish with the vault's services, then a credential redeploy of the live site. */
async function publishAndRedeploy(files: SiteFile[]) {
  const c = publisherHarness(livePublishDeps(files))
  await c.goLive(FREE_USER)
  seen.redeployFrom = c.vercel.calls.createDeployment.length
  expect(await c.publisher.redeploy(P)).not.toBeNull()
  await c.settle()
  c.vercel.state((await c.store.get(P))!.deploymentId!, "ready")
  c.clock.advance(15_000)
  await c.publisher.refresh(P)
  seen.publish = c
}

/** Publishes whose build fails, printing the key: in the gate's next build, and in Vercel's build log. */
async function failedPublishes(files: SiteFile[]) {
  const base = livePublishDeps(files)
  const gated = publisherHarness({ ...base, gate: vi.fn(async () => ({ ok: false as const, step: "build" as const, output: NOISY })) })
  await gated.publisher.start(PROJECT, FREE_USER)
  await gated.settle()
  seen.failedOutputs.push(await gated.store.get(P))

  const built = publisherHarness(base)
  await built.publisher.start(PROJECT, FREE_USER)
  await built.settle()
  built.vercel.setLogTail(NOISY)
  built.vercel.state((await built.store.get(P))!.deploymentId!, "error", `Build failed: ${SENTINEL}`)
  built.clock.advance(15_000)
  seen.failedOutputs.push(await built.publisher.refresh(P))
}

function report(source: "preview" | "live", message: string, host = "api.openai.com") {
  return {
    path: "/api/reply",
    method: "POST",
    status: 500,
    errorCode: "unavailable",
    service: null,
    durationMs: 40,
    diagnostic: { ms: 40, fetches: [{ host, status: 401, ms: 30 }], thrown: { name: "Error", message } },
    source,
  }
}

function postReport(body: unknown, key: string | null = mocks.serverKey) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (key !== null) headers[SERVER_KEY_HEADER] = key
  const request = new Request(`https://appxprompt.com/api/apps/${P}/site-report`, { method: "POST", headers, body: JSON.stringify(body) })
  return handled(() => POST_siteReport(request as never, { params: Promise.resolve({ projectId: P }) }))
}

/** The site's reports, as its kit would send them had it failed to scrub: a live one first, then one preview per form. */
async function reportFailures() {
  expect((await postReport(report("live", `OpenAI refused ${SENTINEL}`))).status).toBe(204)
  for (const form of FORMS) {
    expect((await postReport(report("preview", `OpenAI refused ${form}`))).status).toBe(204)
    expect((await postReport(report("preview", "OpenAI refused it", `${form.toLowerCase()}.example.com`))).status).toBe(204)
  }
}

const ownerRequest = () => new Request(`https://appxprompt.com/api/projects/${P}/x`)
const ctx = { params: Promise.resolve({ projectId: P }) }

beforeAll(async () => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.stubEnv("APP_INTEGRATIONS", "1")
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void mocks.console.push(args))
  }
  seedVault()

  seen.plannerInstructions = webPlannerInstructions({
    status: "ready",
    plan: PLAN,
    builtPages: 2,
    assetNames: [],
    account: { plan: "pro", credits: 100 },
    locale: "en",
    integrations: true,
    services: plannerServices(await listServiceSummaries(P)),
  })
  await buildTheRoute()
  // As the site's files are stored after the build: the route, and the generated files a refresh writes.
  const stored = [...seen.storedFiles, ...generatedSiteFiles(PLAN)]
  mocks.tables.set(serverRoutes, seen.storedRoutes.map((row) => ({ ...row, projectId: P })))
  await startTheVm(stored)
  await checkWhatTheVmPrints()
  await publishAndRedeploy(stored)
  await failedPublishes(stored)
  await reportFailures()
  seen.activity = await (await handled(() => GET_activity(ownerRequest(), ctx))).text()
  seen.services = await (await handled(() => GET_services(ownerRequest(), ctx))).text()
}, 120_000)

afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const producers: Record<string, () => unknown | Promise<unknown>> = {
  // What the models are given.
  builderPrompt: () => [SITE_SERVER_BUILDER_INSTRUCTIONS, ...seen.builderPrompts, JSON.stringify(seen.builderContexts)].join("\n"),
  plannerInstructions: () => seen.plannerInstructions,
  plan: () => JSON.stringify([PLAN, seen.buildPlan, mocks.tables.get(projects)]),
  generatedFiles: () => JSON.stringify([generatedSiteServerFiles(PLAN), generatedSiteFiles(PLAN)]),
  // A route build: what's saved with the site's files, what the workspace is sent, and the self-test's call.
  storedSiteFiles: () => JSON.stringify([seen.storedFiles, seen.storedRoutes, seen.buildEvents]),
  selfTestRequest: () => JSON.stringify([seen.selfTestRequests, seen.selfTestResults]),
  // The preview VM: its files and everything about its start but stdin.
  vmFiles: () => JSON.stringify(seen.vm!.writes),
  runnerCreateOptions: () => JSON.stringify([seen.vm!.created, seen.vm!.outside]),
  // What the gate, the page check and a failed publish show the owner and Fix it sends the agent.
  gateAndBuildOutput: () => JSON.stringify([seen.gateOutputs, seen.failedOutputs]),
  // Publishing: the bundle, the deployments and every uploaded file.
  publishFiles: () => JSON.stringify(publishFiles(PLAN, seen.storedFiles, { badge: true })),
  deploymentBody: () => JSON.stringify([seen.publish!.vercel.calls.createDeployment.slice(0, seen.redeployFrom), vercelUploads(seen.publish!)]),
  redeployDeploymentBody: () => JSON.stringify(seen.publish!.vercel.calls.createDeployment.slice(seen.redeployFrom)),
  // publishedSiteCredentials' values go to the env upsert and nowhere else the publisher reaches.
  liveCredentialsElsewhere: async () => {
    const c = seen.publish!
    const { upsertEnv: _env, ...calls } = c.vercel.calls
    return JSON.stringify([Object.keys(await publishedSiteCredentials(P)), calls, [...c.store.rows.values()], c.jobs.delivered, c.jobs.queue])
  },
  // The site's failure reports, as stored and as the owner reads them.
  siteReportRow: () => JSON.stringify(mocks.tables.get(serverRouteCalls)),
  activityApi: () => seen.activity,
  servicesApi: () => seen.services,
  // Logs, last, after everything above has run.
  console: () => mocks.console.map((args) => args.map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: 8 }))).join(" ")).join("\n"),
  sentry: () =>
    JSON.stringify(
      scrubSecrets({
        breadcrumbs: mocks.console.map((args) => ({ category: "console", message: args.map((arg) => inspect(arg, { depth: 8 })).join(" ") })),
        exceptions: seen.errors.map((error) => inspect(error, { depth: 8 })),
      }),
    ),
}

describe("the credential leak sweep", () => {
  it("ran every flow on the vault's credential", () => {
    // The names reach the model, and the self-test was a dry run.
    expect(seen.builderPrompts).toHaveLength(1)
    expect(seen.builderPrompts[0]).toContain('requireCredential("OPENAI_API_KEY", "openai")')
    expect(seen.selfTestRequests).toHaveLength(1)
    expect(JSON.stringify(seen.selfTestRequests[0].init)).toContain('"x-appxprompt-dry-run":"1"')
    expect(seen.storedFiles.map((file) => file.path)).toContain(ROUTE.path)
    expect(JSON.stringify(seen.vm!.writes)).toContain(ROUTE.path)
    // What printed the key was there, and was cleaned.
    expect(JSON.stringify(seen.gateOutputs).match(/\[redacted\]/g)?.length).toBeGreaterThanOrEqual(FORMS.length)
    expect(JSON.stringify(seen.failedOutputs).match(/\[hidden\]/g)?.length).toBeGreaterThanOrEqual(2 * FORMS.length)
    expect(seen.publish!.vercel.calls.createDeployment.slice(seen.redeployFrom).map((call) => call.meta.appxReason)).toEqual(["credentials"])
    // One live report and two per form from the preview, each stored.
    expect(mocks.tables.get(serverRouteCalls)).toHaveLength(1 + 2 * FORMS.length)
    expect(JSON.parse(seen.activity).calls.length).toBe(1 + 2 * FORMS.length)
  })

  it.each(Object.keys(producers))("%s never holds a credential value", async (name) => {
    const text = String(await producers[name]())
    // Nothing logs on this path, which is the point; every other producer has something to look at.
    if (name !== "console") expect(text.length).toBeGreaterThan(0)
    expect(text).not.toMatch(SENTINEL_FORMS)
  })

  it("keeps no error text on a live row, and refuses a report without the server key", async () => {
    const live = (JSON.parse(seen.activity).calls as { source?: string; detail: { thrown?: { message: string } } | null }[]).filter((call) => call.source === "live")
    expect(live).toHaveLength(1)
    expect(live[0].detail?.thrown?.message ?? "").toBe("")
    expect((await postReport(report("live", SENTINEL), null)).status).toBe(401)
    expect((await postReport(report("live", SENTINEL), "wrong-key")).status).toBe(401)
  })

  it("puts the value only on stdin and in sensitive Vercel variables", async () => {
    expect(seen.vm!.stdin).toContain(SENTINEL)

    const upserts = seen.publish!.vercel.calls.upsertEnv
    // The publish, then the redeploy.
    expect(upserts.length).toBeGreaterThanOrEqual(2)
    for (const { projectId, vars } of upserts) {
      expect(projectId).toBe(siteProjectName(P))
      const carriers = vars.filter((v) => SENTINEL_FORMS.test(v.key) || SENTINEL_FORMS.test(v.value))
      expect(carriers).toEqual([{ key: "OPENAI_API_KEY", value: SENTINEL, secret: true }])
    }

    // As the real Vercel client sends them: the key as a sensitive production variable, and only there.
    const bodies: { key: string; value: string; type: string; target: string[] }[][] = []
    const vercel = createVercelSites(CONFIG, (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response("{}", { status: 201 })
    }) as typeof fetch)
    await vercel.upsertEnv(siteProjectName(P), upserts.at(-1)!.vars as SiteEnvVar[])
    const sent = bodies.flat()
    expect(sent.filter((entry) => SENTINEL_FORMS.test(JSON.stringify(entry)))).toEqual([
      { key: "OPENAI_API_KEY", value: SENTINEL, type: "sensitive", target: ["production"] },
    ])
  })
})

// Keeps the in-memory database's shape honest: the store reads the sealed rows, and a value is never kept unsealed.
describe("the vault the sweep reads", () => {
  it("holds the key sealed, and gives it only to the runtime", async () => {
    expect(JSON.stringify(mocks.tables.get(projectCredentials))).not.toMatch(SENTINEL_FORMS)
    expect((await siteRuntimeSecrets(P, "preview")).OPENAI_API_KEY).toBe(SENTINEL)
    expect(db).toBeDefined()
  })
})
