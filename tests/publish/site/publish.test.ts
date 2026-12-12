import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePublish } from "@/db/schema"
import type { GateResult } from "@/lib/agent/web/quality-gate"
import type { SiteFile } from "@/lib/generated-site/files"
import { translatorFor } from "@/lib/i18n/server"
import { PublishBlockedError } from "@/lib/publish/builds"
import { applicationFailure, failureText, storeFailure } from "@/lib/publish/errors"
import { BADGE_PATH } from "@/lib/publish/site/bundle"
import type { SitesConfig } from "@/lib/publish/site/config"
import {
  createSitePublisher,
  MAX_STAGE_RETRIES,
  siteNeedsBackend,
  toSiteSummary,
  VM_WAIT_MS,
  type SitePublishDeps,
} from "@/lib/publish/site/publish"
import { publishDay } from "@/lib/publish/site/store"
import { VercelError } from "@/lib/publish/site/vercel"
import { SERVER_KEY_NAME } from "@/lib/services/protocol"
import { siteRuntimeSecrets } from "@/lib/site-sandbox/secrets"
import { siteOwnerSecret } from "@/lib/site-sandbox/token"
import type { SitePlan } from "@/lib/site-protocol"

import { blankSitePublish, fakeClock, fakeJobs, fakeVercel, memorySitePublishStore } from "./fakes"
import { FREE_USER, PRO_USER, SITE_PLAN, SITE_PROJECT } from "./fixtures"

vi.mock("@/lib/services/store", () => ({
  loadProjectEnvironment: vi.fn(async () => ({ env: { APPXPROMPT_SERVER_KEY: "srv_key_from_env_123" } })),
}))

const ID = SITE_PROJECT.id
const CONFIG: SitesConfig = { token: "t", teamId: "team", domain: "appxprompt.com", holdingProject: "prj_holding" }
const START = Date.parse("2026-12-12T10:00:00.000Z")
const OWNER_SECRET = "owner-live-secret-abc"
const SERVER_KEY = "sk_server_123456"
const HOST = "physio-clinic-x7k2.appxprompt.com"
const t = translatorFor("en", "errors")
const text = (key: Parameters<typeof applicationFailure>[0], values?: Record<string, string>) =>
  failureText(storeFailure(applicationFailure(key, values)), t)

const LAYOUT = 'import "./globals.css"\nexport default function L({ children }: { children: React.ReactNode }) {\n  return <html lang="en"><body>{children}</body></html>\n}\n'
const ENV_TS = (server: string) =>
  `import { createEnv } from "@t3-oss/env-nextjs"\nimport { z } from "zod"\nexport const env = createEnv({ server: { ${server} }, client: {}, runtimeEnv: {} })\n`
const TEMPLATE: SiteFile[] = [
  { path: "app/layout.tsx", content: LAYOUT },
  { path: "package.json", content: "{}\n" },
  { path: "lib/env.ts", content: ENV_TS("SITE_URL: z.string().optional(), APPX_OWNER_SECRET: z.string().optional()") },
  { path: "proxy.ts", content: "export {}" },
]
const BINARY = [
  { path: "public/logo.png", data: Buffer.from([1, 2, 3]) },
  { path: "appx/preview.png", data: Buffer.from([4, 5, 6]) },
]
const HOME = { path: "app/(marketing)/page.tsx", content: "export default function Home() {\n  return <main>Hi</main>\n}\n" }

function setup(over: Partial<SitePublishDeps> = {}) {
  const store = memorySitePublishStore()
  const vercel = fakeVercel()
  const clock = fakeClock(START)
  const jobs = fakeJobs(clock)
  const files: SiteFile[] = [HOME]
  const gateResults: GateResult[] = []
  const openResults: ("running" | "starting" | "unavailable")[] = []
  const suffixes: string[] = []
  const deps: SitePublishDeps = {
    store,
    sites: () => ({ vercel: vercel.vercel, config: CONFIG }),
    publishingAvailable: () => true,
    loadProject: async () => SITE_PROJECT,
    siteFiles: async () => files.map((file) => ({ ...file })),
    builtPages: async () => 2,
    template: () => ({ text: TEMPLATE, binary: BINARY }),
    refreshGenerated: vi.fn(async () => {}),
    openVm: vi.fn(async () => openResults.shift() ?? "running"),
    gate: vi.fn(async () => gateResults.shift() ?? { ok: true as const }),
    runtimeSecrets: async () => ({ APPX_OWNER_SECRET: OWNER_SECRET, [SERVER_KEY_NAME]: SERVER_KEY }),
    credentials: async () => ({}),
    ownerPlan: async () => "free",
    agentBusy: async () => false,
    enqueue: jobs.enqueue,
    now: clock.now,
    randomSuffix: () => suffixes.shift() ?? "x7k2",
    ...over,
  }
  const publisher = createSitePublisher(deps)
  const settle = () => jobs.drain(publisher.advance)
  const seed = (values: Partial<SitePublish>) => store.rows.set(ID, { ...blankSitePublish(ID), ...values })
  /** Publishes and takes the deployment live. */
  const goLive = async (user = FREE_USER, project = SITE_PROJECT) => {
    const row = await publisher.start(project, user)
    await settle()
    const id = (await store.get(ID))!.deploymentId!
    vercel.state(id, "ready")
    clock.advance(15_000)
    const live = await publisher.refresh(ID)
    clock.advance(15_000)
    return { row, live: live! }
  }
  return { store, vercel, clock, jobs, files, gateResults, openResults, suffixes, deps, publisher, settle, seed, goLive }
}

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  )
  expect(error).toBeInstanceOf(PublishBlockedError)
  return error as PublishBlockedError
}

let errorLog: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  errorLog.mockRestore()
})

describe("start and advance", () => {
  it("publishes: gate, project, env, upload, production deployment; the address goes live only after READY", async () => {
    const c = setup()
    const row = await c.publisher.start(SITE_PROJECT, FREE_USER)
    expect(row).toMatchObject({ status: "deploying", step: "checking", name: "physio-clinic-x7k2", liveUrl: null })
    expect(c.jobs.queue).toEqual([{ projectId: ID, attemptId: row.attemptId, delayMs: 0 }])
    expect(c.vercel.vercelCalls()).toBe(0)
    await c.settle()
    expect(c.deps.refreshGenerated).toHaveBeenCalledWith(ID)
    expect(c.deps.openVm).toHaveBeenCalledWith(ID, SITE_PROJECT.userId)
    expect(c.deps.gate).toHaveBeenCalledWith(ID, SITE_PLAN)
    expect(c.vercel.calls.ensureProject).toEqual([`site-${ID}`])
    expect(c.vercel.calls.createDeployment).toHaveLength(1)
    expect(c.vercel.calls.createDeployment[0]).toMatchObject({
      projectId: "prj_1",
      name: `site-${ID}`,
      meta: { appxAttempt: row.attemptId, appxProject: ID },
    })
    expect(c.vercel.calls.upsertEnv[0].projectId).toBe("prj_1")
    expect(c.vercel.calls.upsertEnv[0].vars).toContainEqual({ key: SERVER_KEY_NAME, value: SERVER_KEY, secret: true })
    expect(c.vercel.calls.upsertEnv[0].vars).toContainEqual({ key: "SITE_URL", value: `https://${HOST}`, secret: false })
    expect(await c.store.get(ID)).toMatchObject({ status: "deploying", step: "building", deploymentId: "dpl_1", vercelProjectId: "prj_1" })

    expect((await c.publisher.refresh(ID))!.liveUrl).toBeNull()
    c.vercel.state("dpl_1", "ready")
    c.clock.advance(15_000)
    const live = (await c.publisher.refresh(ID))!
    expect(live).toMatchObject({ status: "ready", liveUrl: `https://${HOST}`, step: null })
    expect(live.publishedAt).toEqual(new Date(c.clock.now()))
    expect(c.vercel.calls.addDomain).toEqual([["prj_1", HOST]])
    expect(c.vercel.calls.removeDomain).toContainEqual(["prj_1", `site-${ID}.vercel.app`])
  })

  it("uploads the text files and the published binary files only, never preview code", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const paths = c.vercel.calls.createDeployment[0].files.map((file) => file.file)
    expect(paths).toContain("public/logo.png")
    expect(paths).toContain(HOME.path)
    expect(paths).not.toContain("appx/preview.png")
    expect(paths).not.toContain("proxy.ts")
    expect(c.vercel.deployedText(0, HOME.path)).toBe(HOME.content)
  })

  it("sets the live owner secret in the publish env", async () => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-encryption-key")
    const c = setup({ runtimeSecrets: (id) => siteRuntimeSecrets(id, "live") })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const owner = c.vercel.calls.upsertEnv[0].vars.find((v) => v.key === "APPX_OWNER_SECRET")!
    expect(owner).toMatchObject({ value: siteOwnerSecret(ID, "live"), secret: true })
    expect(owner.value).not.toBe(siteOwnerSecret(ID, "preview"))
    expect(c.vercel.calls.upsertEnv[0].vars).toContainEqual({ key: SERVER_KEY_NAME, value: "srv_key_from_env_123", secret: true })
  })

  it("adds the badge on Free even when the preference is off", async () => {
    const c = setup()
    await c.store.setBadge(ID, false)
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.vercel.calls.createDeployment[0].files.map((file) => file.file)).toContain(BADGE_PATH)
    expect(c.vercel.deployedText(0, "app/layout.tsx")).toContain("<AppxBadge />")
  })

  it("leaves the badge off for a Pro owner who turned it off", async () => {
    const c = setup({ ownerPlan: async () => "pro" })
    await c.store.setBadge(ID, false)
    await c.publisher.start(SITE_PROJECT, PRO_USER)
    await c.settle()
    expect(c.vercel.calls.createDeployment[0].files.map((file) => file.file)).not.toContain(BADGE_PATH)
  })

  it("refuses a second publish while one runs, with one deployment and one counted publish", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    const error = await refusal(c.publisher.start(SITE_PROJECT, FREE_USER))
    expect(error).toMatchObject({ key: "sitePublishRunning", status: 409 })
    await c.settle()
    expect(c.vercel.calls.createDeployment).toHaveLength(1)
    expect(c.store.usage.get(`${FREE_USER.id}:${publishDay(new Date(START))}`)).toBe(1)
  })

  it.each([
    ["the agent is working", { agentBusy: async () => true }, "sitePublishAgentBusy", 409],
    ["nothing is built", { builtPages: async () => 0 }, "sitePublishNothingBuilt", 409],
    ["publishing isn't available", { publishingAvailable: () => false }, "sitePublishUnavailable", 400],
  ] as const)("refuses when %s", async (_, over, key, status) => {
    const c = setup(over as Partial<SitePublishDeps>)
    const error = await refusal(c.publisher.start(SITE_PROJECT, FREE_USER))
    expect(error).toMatchObject({ key, status })
    expect(c.jobs.queue).toEqual([])
    expect(c.store.usage.size).toBe(0)
    expect((await c.store.get(ID))?.status ?? "idle").not.toBe("deploying")
  })

  it("refuses when the site is suspended", async () => {
    const c = setup()
    await c.store.suspend(ID, { by: 1, reason: null, at: new Date(START) })
    expect(await refusal(c.publisher.start(SITE_PROJECT, FREE_USER))).toMatchObject({ key: "siteSuspended", status: 403 })
    expect(c.jobs.queue).toEqual([])
  })

  it("refuses a site that saves data or has sign-in pages without a backend", async () => {
    const withoutBackend: SitePlan = { ...SITE_PLAN, backend: undefined }
    const c = setup()
    const error = await refusal(c.publisher.start({ ...SITE_PROJECT, plan: withoutBackend }, FREE_USER))
    expect(error).toMatchObject({ key: "sitePublishNeedsBackend", status: 409 })
    expect(c.store.usage.size).toBe(0)

    const signIn: SitePlan = {
      ...withoutBackend,
      collections: [],
      pages: [...SITE_PLAN.pages, { ...SITE_PLAN.pages[1], id: "account", path: "/account", access: "signed-in" }],
    }
    expect(siteNeedsBackend(signIn)).toBe(true)
    expect(siteNeedsBackend({ ...withoutBackend, collections: [], pages: [{ ...SITE_PLAN.pages[0], kind: "admin", access: "owner" }] })).toBe(true)
    expect(siteNeedsBackend({ ...withoutBackend, collections: [] })).toBe(false)
    expect(siteNeedsBackend(SITE_PLAN)).toBe(false)
  })

  it("refuses past the daily limit, taking the count back", async () => {
    const c = setup()
    const key = `${FREE_USER.id}:${publishDay(new Date(START))}`
    c.store.usage.set(key, 10)
    const error = await refusal(c.publisher.start(SITE_PROJECT, FREE_USER))
    expect(error).toMatchObject({ key: "sitePublishLimit", status: 429 })
    expect(c.store.usage.get(key)).toBe(10)
    expect((await c.store.get(ID))!.status).toBe("idle")
    expect(c.jobs.queue).toEqual([])
  })

  it("counts publishes per person per UTC day", async () => {
    const c = setup()
    await c.goLive()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    expect(c.store.usage.get(`${FREE_USER.id}:${publishDay(new Date(START))}`)).toBe(2)
  })

  it("retries the generated name when it's taken", async () => {
    const c = setup()
    c.store.rows.set("other", { ...blankSitePublish("other"), name: "physio-clinic-aaaa" })
    c.suffixes.push("aaaa", "bbbb")
    const row = await c.publisher.start(SITE_PROJECT, FREE_USER)
    expect(row.name).toBe("physio-clinic-bbbb")
  })

  it("waits for a VM that's starting, one delivery at a time", async () => {
    const c = setup()
    c.openResults.push("starting", "starting", "running")
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.jobs.delivered.map((job) => job.delayMs)).toEqual([0, 5000, 5000, 0, 0])
    expect(c.vercel.calls.createDeployment).toHaveLength(1)
  })

  it("gives up on a VM that never starts", async () => {
    const c = setup({ openVm: async () => "starting" })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const row = (await c.store.get(ID))!
    expect(row.status).toBe("failed")
    expect(failureText(row.error, t)).toBe(text("sitePublishCheckUnavailable"))
    expect(c.clock.now() - START).toBeGreaterThan(VM_WAIT_MS)
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("fails when the VM is unavailable", async () => {
    const c = setup()
    c.openResults.push("unavailable")
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const row = (await c.store.get(ID))!
    expect(row.status).toBe("failed")
    expect(failureText(row.error, t)).toBe(text("sitePublishCheckUnavailable"))
    expect(c.deps.gate).not.toHaveBeenCalled()
  })

  it("runs the gate again when it couldn't check, then carries on", async () => {
    const c = setup()
    c.gateResults.push({ ok: false, step: "build", output: "The site's VM isn't running.", retry: true })
    c.gateResults.push({ ok: false, step: "build", output: "The site's VM isn't running.", retry: true })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.deps.gate).toHaveBeenCalledTimes(3)
    expect(c.vercel.calls.createDeployment).toHaveLength(1)
  })

  it("stops retrying the gate after three tries", async () => {
    const retry: GateResult = { ok: false, step: "build", output: "The site's VM isn't running.", retry: true }
    const c = setup({ gate: vi.fn(async () => retry) })
    const seen: (string | null)[] = []
    const advance = c.publisher.advance
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.jobs.drain(async (projectId, attemptId) => {
      await advance(projectId, attemptId)
      seen.push((await c.store.get(ID))!.gateStep)
    })
    expect(c.deps.gate).toHaveBeenCalledTimes(MAX_STAGE_RETRIES + 1)
    expect(seen).toEqual(["build", "build:1", "build:2", "build:3", null])
    const row = (await c.store.get(ID))!
    expect(row.status).toBe("failed")
    expect(failureText(row.error, t)).toBe(text("sitePublishCheckUnavailable"))
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("uploads the files as the gate left them", async () => {
    const c = setup()
    const formatted = "export default function Home() {\n\treturn <main>Hi</main>;\n}\n"
    c.deps.gate = vi.fn(async () => {
      c.files[0] = { ...HOME, content: formatted }
      return { ok: true as const }
    })
    const publisher = createSitePublisher(c.deps)
    await publisher.start(SITE_PROJECT, FREE_USER)
    await c.jobs.drain(publisher.advance)
    expect(c.vercel.deployedText(0, HOME.path)).toBe(formatted)
  })

  it("makes no Vercel call when the publish was stopped before the upload", async () => {
    const c = setup()
    c.deps.siteFiles = async () => {
      await c.store.suspend(ID, { by: 1, reason: "abuse", at: new Date(START) })
      return c.files
    }
    const publisher = createSitePublisher(c.deps)
    await publisher.start(SITE_PROJECT, FREE_USER)
    await c.jobs.drain(publisher.advance)
    expect(c.vercel.vercelCalls()).toBe(0)
    expect((await c.store.get(ID))!.status).toBe("suspended")
  })

  it("does nothing for an attempt that isn't the running one", async () => {
    const c = setup()
    const row = await c.publisher.start(SITE_PROJECT, FREE_USER)
    c.store.rows.set(ID, { ...c.store.rows.get(ID)!, attemptId: "22222222-2222-4222-8222-222222222222" })
    await c.settle()
    expect(c.deps.openVm).not.toHaveBeenCalled()
    expect(c.vercel.vercelCalls()).toBe(0)
    expect((await c.store.get(ID))!.step).toBe("checking")

    await c.publisher.advance(ID, row.attemptId!)
    const idle = setup()
    await idle.publisher.advance(ID, row.attemptId!)
    expect(idle.store.rows.size).toBe(0)
  })

  it("ignores a late write from an older attempt", async () => {
    const c = setup()
    const first = await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    // The first one is stale and a second takes over.
    c.clock.advance(31 * 60_000)
    const second = await c.publisher.start(SITE_PROJECT, FREE_USER)
    expect(second.attemptId).not.toBe(first.attemptId)
    await c.publisher.advance(ID, first.attemptId!)
    expect(await c.store.get(ID)).toMatchObject({ attemptId: second.attemptId, step: "checking", deploymentId: null })
  })

  it("fails on the quality gate without calling Vercel and keeps the old address", async () => {
    const c = setup()
    c.seed({ name: "physio-clinic-x7k2", status: "ready", liveUrl: `https://${HOST}`, vercelProjectId: "prj_1" })
    c.gateResults.push({ ok: false, step: "build", output: `Type error: bad key ${SERVER_KEY} in lib/x.ts` })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const row = (await c.store.get(ID))!
    expect(row).toMatchObject({ status: "failed", liveUrl: `https://${HOST}` })
    expect(failureText(row.error, t)).toBe(text("sitePublishBuildFailed"))
    expect(row.errorOutput).toContain("[hidden]")
    expect(row.errorOutput).not.toContain(SERVER_KEY)
    expect(c.vercel.calls.ensureProject).toEqual([])
  })

  it("hides the value of every variable it sends from the build output", async () => {
    const stripe = "stripe_value_9876"
    const c = setup({ credentials: async () => ({ STRIPE_SECRET_KEY: stripe }) })
    const output = [SERVER_KEY, OWNER_SECRET, stripe, `https://${HOST}`, ID].join(" | ")
    c.gateResults.push({ ok: false, step: "build", output })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect((await c.store.get(ID))!.errorOutput).toBe(["[hidden]", "[hidden]", "[hidden]", "[hidden]", "[hidden]"].join(" | "))
  })

  it("refuses missing env names before any Vercel call", async () => {
    const c = setup()
    c.files.push({ path: "lib/env.ts", content: ENV_TS("STRIPE_SECRET_KEY: z.string(), SITE_URL: z.string()") })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const row = (await c.store.get(ID))!
    expect(row.status).toBe("failed")
    expect(failureText(row.error, t)).toBe(text("sitePublishMissingEnv", { names: "STRIPE_SECRET_KEY" }))
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("fails to start on an env file that doesn't parse", async () => {
    const c = setup()
    c.files.push({ path: "lib/env.ts", content: "export const env = createEnv({ server: {" })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const row = (await c.store.get(ID))!
    expect(failureText(row.error, t)).toBe(text("sitePublishStartFailed"))
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("retries a Vercel outage up to three times", async () => {
    const outage = () => new VercelError("POST", "/v11/projects", 503, null, null)
    const c = setup()
    c.vercel.failNext("ensureProject", outage(), outage())
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.vercel.calls.ensureProject).toHaveLength(3)
    expect(c.vercel.calls.createDeployment).toHaveLength(1)

    const down = setup()
    down.vercel.failNext("upsertEnv", outage(), outage(), outage(), outage())
    await down.publisher.start(SITE_PROJECT, FREE_USER)
    await down.settle()
    expect(down.vercel.calls.upsertEnv).toHaveLength(MAX_STAGE_RETRIES + 1)
    const row = (await down.store.get(ID))!
    expect(failureText(row.error, t)).toBe(text("sitePublishStartFailed"))
  })

  it("fails at once on a Vercel refusal, logging no values", async () => {
    const c = setup()
    c.vercel.failNext("upsertEnv", new VercelError("POST", "/v10/projects/prj_1/env", 400, "bad", `value ${SERVER_KEY}`))
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.vercel.calls.upsertEnv).toHaveLength(1)
    expect(failureText((await c.store.get(ID))!.error, t)).toBe(text("sitePublishStartFailed"))
    expect(errorLog).toHaveBeenCalled()
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(SERVER_KEY)
  })

  it("reuses the Vercel project and adopts a deployment a died delivery created", async () => {
    const c = setup()
    c.vercel.projects.set(`site-${ID}`, "prj_existing")
    const row = await c.publisher.start(SITE_PROJECT, FREE_USER)
    c.vercel.addDeployment("dpl_orphan", { projectId: "prj_existing", name: `site-${ID}`, files: [], meta: { appxAttempt: row.attemptId!, appxProject: ID } })
    await c.settle()
    expect(c.vercel.calls.createDeployment).toEqual([])
    expect(await c.store.get(ID)).toMatchObject({ vercelProjectId: "prj_existing", deploymentId: "dpl_orphan", step: "building" })
  })
})

describe("refresh", () => {
  it("returns null without a row, and an idle row as it is", async () => {
    const c = setup()
    expect(await c.publisher.refresh(ID)).toBeNull()
    c.seed({ name: "x-site" })
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "idle" })
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("asks Vercel at most every 15 seconds", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    await c.publisher.refresh(ID)
    c.clock.advance(5_000)
    await c.publisher.refresh(ID)
    expect(c.vercel.calls.getDeployment).toHaveLength(1)
    c.clock.advance(10_001)
    await c.publisher.refresh(ID)
    expect(c.vercel.calls.getDeployment).toHaveLength(2)
  })

  it("fails on a Vercel build error with the scrubbed log tail and keeps the old version", async () => {
    const c = setup()
    const { live } = await c.goLive()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.state("dpl_2", "error", `Command failed with ${OWNER_SECRET}`)
    c.vercel.setLogTail(`npm ci\nError: ${SERVER_KEY} rejected`)
    const row = (await c.publisher.refresh(ID))!
    expect(row).toMatchObject({ status: "failed", liveUrl: live.liveUrl })
    expect(failureText(row.error, t)).toBe(text("sitePublishBuildFailed"))
    expect(row.errorOutput).toContain("Command failed with [hidden]")
    expect(row.errorOutput).toContain("Error: [hidden] rejected")
    expect(row.errorOutput).not.toContain(SERVER_KEY)
    expect(row.errorOutput).not.toContain(OWNER_SECRET)
  })

  it("fails a cancelled deployment", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.state("dpl_1", "canceled")
    const row = (await c.publisher.refresh(ID))!
    expect(row.status).toBe("failed")
    expect(failureText(row.error, t)).toBe(text("sitePublishCancelled"))
  })

  it("leaves the row as it is when Vercel can't be asked", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.failNext("getDeployment", new VercelError("GET", "/v13/deployments/dpl_1", 502, null, null))
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "deploying", step: "building" })
  })

  const uploading = (c: ReturnType<typeof setup>, minutesAgo: number) => {
    const since = START - minutesAgo * 60_000
    c.seed({
      name: "physio-clinic-x7k2",
      status: "deploying",
      step: "uploading",
      attemptId: "33333333-3333-4333-8333-333333333333",
      startedAt: new Date(since - 5 * 60_000),
      gateStep: `upload:0:${since}`,
      vercelProjectId: "prj_1",
    })
  }

  it("resumes after a request died: adopts the deployment it made", async () => {
    const c = setup()
    uploading(c, 11)
    c.vercel.addDeployment("dpl_orphan", {
      projectId: "prj_1",
      name: `site-${ID}`,
      files: [],
      meta: { appxAttempt: "33333333-3333-4333-8333-333333333333", appxProject: ID },
    })
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "deploying", deploymentId: "dpl_orphan", step: "building" })
    expect(c.vercel.calls.createDeployment).toEqual([])
  })

  it("fails a publish that never reached Vercel after 10 minutes of uploading", async () => {
    const c = setup()
    uploading(c, 11)
    const row = (await c.publisher.refresh(ID))!
    expect(row.status).toBe("failed")
    expect(failureText(row.error, t)).toBe(text("sitePublishNeverReached"))
  })

  it("leaves an upload that started recently, and a long check, alone", async () => {
    const c = setup()
    uploading(c, 2)
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "deploying", step: "uploading" })
    c.seed({ name: "physio-clinic-x7k2", status: "deploying", step: "checking", gateStep: "build:2", attemptId: "33333333-3333-4333-8333-333333333333", startedAt: new Date(START - 20 * 60_000) })
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "deploying", step: "checking" })
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("removes the custom domain at the next publish after a downgrade", async () => {
    const c = setup()
    c.seed({ name: "physio-clinic-x7k2", status: "ready", liveUrl: `https://${HOST}`, customDomain: "physio.com" })
    c.vercel.projects.set(`site-${ID}`, "prj_1")
    c.vercel.domains.set("prj_1", [HOST, "physio.com"])
    await c.goLive()
    expect(c.vercel.calls.removeDomain).toContainEqual(["prj_1", "physio.com"])
  })

  it("fails with siteNameStillInUse while another project still holds the address", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.state("dpl_1", "ready")
    c.vercel.failNext("addDomain", new VercelError("POST", "/v10/projects/prj_1/domains", 409, "domain_taken", null))
    const row = (await c.publisher.refresh(ID))!
    expect(row).toMatchObject({ status: "failed", liveUrl: null })
    expect(failureText(row.error, t)).toBe(text("siteNameStillInUse"))
  })

  it("retries going live on the next look after another domain error", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    c.vercel.state("dpl_1", "ready")
    c.vercel.failNext("listDomains", new VercelError("GET", "/v9/projects/prj_1/domains", 500, null, null))
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "deploying", step: "going-live" })
    c.clock.advance(15_000)
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "ready", liveUrl: `https://${HOST}` })
  })
})

describe("rename", () => {
  it("validates the name", async () => {
    const c = setup()
    expect(await refusal(c.publisher.rename(SITE_PROJECT, FREE_USER, "www"))).toMatchObject({ key: "siteNameReserved", status: 400 })
    expect(await refusal(c.publisher.rename(SITE_PROJECT, FREE_USER, "a--b"))).toMatchObject({ key: "siteNameInvalid", status: 400 })
    expect(await refusal(c.publisher.rename(SITE_PROJECT, FREE_USER, "x".repeat(41)))).toMatchObject({ key: "siteNameInvalid", status: 400 })
  })

  it("names a site that has no name yet, normalizing what was typed", async () => {
    const c = setup()
    expect(await c.publisher.rename(SITE_PROJECT, FREE_USER, " Physio-Clinic ")).toMatchObject({ name: "physio-clinic", status: "idle" })
    expect(c.jobs.queue).toEqual([])
  })

  it("refuses while publishing, when suspended, and when the name is taken", async () => {
    const c = setup()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    expect(await refusal(c.publisher.rename(SITE_PROJECT, FREE_USER, "physio-new"))).toMatchObject({ key: "siteNameBusy", status: 409 })
    await c.store.suspend(ID, { by: 1, reason: null, at: new Date(START) })
    expect(await refusal(c.publisher.rename(SITE_PROJECT, FREE_USER, "physio-new"))).toMatchObject({ key: "siteSuspended", status: 403 })

    const taken = setup()
    taken.store.rows.set("other", { ...blankSitePublish("other"), name: "physio-new" })
    taken.seed({ name: "physio-clinic-x7k2" })
    expect(await refusal(taken.publisher.rename(SITE_PROJECT, FREE_USER, "physio-new"))).toMatchObject({ key: "siteNameTaken", status: 409 })
  })

  it("renames a site that was never live without publishing", async () => {
    const c = setup()
    c.seed({ name: "physio-clinic-x7k2", status: "failed" })
    expect(await c.publisher.rename(SITE_PROJECT, FREE_USER, "physio-new")).toMatchObject({ name: "physio-new", status: "failed" })
    expect(c.store.released.get("physio-clinic-x7k2")).toMatchObject({ userId: FREE_USER.id })
    expect(c.jobs.queue).toEqual([])
    expect(c.store.usage.size).toBe(0)
  })

  it("republishes a renamed live site and moves the address only once it's ready", async () => {
    const c = setup()
    await c.goLive()
    const row = await c.publisher.rename(SITE_PROJECT, FREE_USER, "physio-new")
    expect(row).toMatchObject({ status: "deploying", step: "checking", name: "physio-new", liveUrl: `https://${HOST}` })
    await c.settle()
    expect(c.vercel.calls.upsertEnv[1].vars).toContainEqual({ key: "SITE_URL", value: "https://physio-new.appxprompt.com", secret: false })
    expect((await c.publisher.refresh(ID))!.liveUrl).toBe(`https://${HOST}`)
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
    expect(toSiteSummary((await c.store.get(ID))!, "free", CONFIG, t)).toMatchObject({
      address: "https://physio-new.appxprompt.com",
      url: `https://${HOST}`,
    })

    c.vercel.state("dpl_2", "ready")
    c.clock.advance(15_000)
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "ready", liveUrl: "https://physio-new.appxprompt.com" })
    expect(c.vercel.domains.get("prj_1")).toEqual(["physio-new.appxprompt.com"])
  })

  it("doesn't move a ready site whose address differs on its own", async () => {
    const c = setup()
    c.seed({ name: "physio-new", status: "ready", liveUrl: `https://${HOST}`, vercelProjectId: "prj_1" })
    expect(await c.publisher.refresh(ID)).toMatchObject({ status: "ready", liveUrl: `https://${HOST}` })
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("leaves the name as it was when the publish it needs is refused", async () => {
    const c = setup()
    await c.goLive()
    const key = `${FREE_USER.id}:${publishDay(new Date(c.clock.now()))}`
    c.store.usage.set(key, 10)
    expect(await refusal(c.publisher.rename(SITE_PROJECT, FREE_USER, "physio-new"))).toMatchObject({ key: "sitePublishLimit", status: 429 })
    expect((await c.store.get(ID))!.name).toBe("physio-clinic-x7k2")
    expect(c.store.usage.get(key)).toBe(10)

    const busy = setup()
    await busy.goLive()
    busy.deps.agentBusy = async () => true
    const publisher = createSitePublisher(busy.deps)
    expect(await refusal(publisher.rename(SITE_PROJECT, FREE_USER, "physio-new"))).toMatchObject({ key: "sitePublishAgentBusy" })
    expect((await busy.store.get(ID))!.name).toBe("physio-clinic-x7k2")
  })

  it("takes the count back when the new name of a live site is taken", async () => {
    const c = setup()
    await c.goLive()
    c.store.rows.set("other", { ...blankSitePublish("other"), name: "physio-new" })
    const key = `${FREE_USER.id}:${publishDay(new Date(c.clock.now()))}`
    expect(await refusal(c.publisher.rename(SITE_PROJECT, FREE_USER, "physio-new"))).toMatchObject({ key: "siteNameTaken" })
    expect(c.store.usage.get(key)).toBe(1)
  })
})

describe("setBadge", () => {
  it("keeps the badge on Free", async () => {
    const c = setup()
    const error = await refusal(c.publisher.setBadge(SITE_PROJECT, FREE_USER, false))
    expect(error).toMatchObject({ key: "siteBadgeLocked", code: "remove-badge", status: 403 })
    expect(await c.publisher.setBadge(SITE_PROJECT, FREE_USER, true)).toMatchObject({ badge: true })
  })

  it("saves a Pro owner's preference for the next publish, without publishing", async () => {
    const c = setup({ ownerPlan: async () => "pro" })
    expect(await c.publisher.setBadge(SITE_PROJECT, PRO_USER, false)).toMatchObject({ badge: false, status: "idle" })
    expect(c.jobs.queue).toEqual([])
  })
})

describe("teardown", () => {
  it("deletes the Vercel project by name even without a row", async () => {
    const c = setup()
    await c.publisher.teardown(ID)
    expect(c.vercel.calls.deleteProject).toEqual([`site-${ID}`])
  })

  it("frees a suspended site's custom domain from the holding project", async () => {
    const c = setup()
    c.seed({ status: "suspended", customDomain: "physio.com", vercelProjectId: "prj_1" })
    await c.publisher.teardown(ID)
    expect(c.vercel.calls.removeDomain).toEqual([["prj_holding", "physio.com"]])
    expect(c.vercel.calls.deleteProject).toEqual([`site-${ID}`])
    expect(c.store.rows.has(ID)).toBe(true)
  })

  it("refuses when the sites team isn't configured but a project exists", async () => {
    const c = setup({ sites: () => null })
    await c.publisher.teardown(ID)
    c.seed({ name: "x-site" })
    await c.publisher.teardown(ID)
    c.seed({ name: "x-site", vercelProjectId: "prj_1" })
    await expect(c.publisher.teardown(ID)).rejects.toThrow()
  })
})

describe("toSiteSummary", () => {
  const row = (values: Partial<SitePublish>): SitePublish => ({ ...blankSitePublish(ID), name: "physio-x7k2", ...values })
  const stored = storeFailure(applicationFailure("sitePublishBuildFailed"))

  it("is null without a row", () => {
    expect(toSiteSummary(null, "free", CONFIG, t)).toBeNull()
  })

  it("shows the error and build output only when the publish failed", () => {
    const failed = toSiteSummary(row({ status: "failed", error: stored, errorOutput: "Type error" }), "free", CONFIG, t)!
    expect(failed).toMatchObject({ error: text("sitePublishBuildFailed"), buildOutput: "Type error" })
    for (const status of ["ready", "deploying", "idle", "suspended"] as const) {
      expect(toSiteSummary(row({ status, error: stored, errorOutput: "Type error", step: "building" }), "free", CONFIG, t)).toMatchObject({
        error: null,
        buildOutput: null,
      })
    }
  })

  it("has the address, the live url, the step while deploying and the effective badge", () => {
    const publishedAt = new Date(START)
    expect(toSiteSummary(row({ status: "ready", liveUrl: "https://physio-x7k2.appxprompt.com", publishedAt, step: "building", badge: false }), "free", CONFIG, t)).toEqual({
      status: "ready",
      step: null,
      name: "physio-x7k2",
      address: "https://physio-x7k2.appxprompt.com",
      url: "https://physio-x7k2.appxprompt.com",
      error: null,
      buildOutput: null,
      publishedAt: publishedAt.toISOString(),
      badge: true,
      canRemoveBadge: false,
    })
    expect(toSiteSummary(row({ status: "deploying", step: "uploading", badge: false }), "pro", CONFIG, t)).toMatchObject({
      step: "uploading",
      badge: false,
      canRemoveBadge: true,
    })
    expect(toSiteSummary(row({ name: null }), "free", null, t)).toMatchObject({ address: null })
  })
})
