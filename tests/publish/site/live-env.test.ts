// The live site's environment at each publish: credentials as sensitive production variables, synced so a removed
// one goes, the size limit, scrubbing, and the file manifest each upload records and READY promotes.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { translatorFor } from "@/lib/i18n/server"
import { applicationFailure, failureText, storeFailure } from "@/lib/publish/errors"
import { SITE_ENV_MAX_BYTES, siteEnvBytes, syncSiteEnv, type PublishedSiteServices } from "@/lib/publish/site/env"
import { createVercelSites, VercelError, type SiteEnvVar, type VercelSites } from "@/lib/publish/site/vercel"

import { FREE_USER, SITE_PROJECT } from "./fixtures"
import { CONFIG, ID, publisherHarness, START } from "./harness"

const SENTINEL = "sk-live-SENTINEL1234567890abcd"
const PUBLIC_VALUE = "maps-public-id-123"
const SITE = `site-${ID}`
const HOSTS = ["api.openai.com", "auth.cloudhike.dev"]
const SERVICES: PublishedSiteServices = {
  credentials: { OPENAI_API_KEY: SENTINEL, MAPS_PUBLIC_ID: PUBLIC_VALUE },
  allowedHosts: HOSTS,
  secretNames: ["OPENAI_API_KEY"],
}
const t = translatorFor("en", "errors")
const text = (key: Parameters<typeof applicationFailure>[0]) => failureText(storeFailure(applicationFailure(key)), t)

const withServices = (services: PublishedSiteServices = SERVICES) => publisherHarness({ services: async () => services })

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

/** Every byte the publish put in a deployment: its request and each file the team was sent. */
function deployedText(vercel: ReturnType<typeof withServices>["vercel"]): string {
  return [JSON.stringify(vercel.calls.createDeployment), ...[...vercel.uploads.values()].map((data) => data.toString("utf8"))].join("\n")
}

describe("the live site's variables", () => {
  it("sends credentials only as sensitive production variables", async () => {
    const c = withServices()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const vars = c.vercel.calls.upsertEnv[0].vars
    expect(vars).toContainEqual({ key: "OPENAI_API_KEY", value: SENTINEL, secret: true })
    // A public field is still sent as a sensitive variable; only APPX_SECRET_NAMES leaves it out.
    expect(vars).toContainEqual({ key: "MAPS_PUBLIC_ID", value: PUBLIC_VALUE, secret: true })
    expect(vars).toContainEqual({ key: "APPX_ALLOWED_HOSTS", value: "api.openai.com,auth.cloudhike.dev", secret: false })
    expect(vars).toContainEqual({ key: "APPX_SECRET_NAMES", value: "OPENAI_API_KEY", secret: false })
    expect(vars.some((v) => v.key === "APPX_APP_URL")).toBe(false)
    // The sentinel is in the env request and nowhere else.
    expect(c.vercel.calls.createDeployment).toHaveLength(1)
    expect(deployedText(c.vercel)).not.toContain(SENTINEL)
    expect(JSON.stringify(c.store.rows.get(ID))).not.toContain(SENTINEL)
  })

  it("sends each credential to Vercel as type sensitive, target production", async () => {
    const bodies: unknown[] = []
    const impl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const method = init.method ?? "GET"
      if (method === "POST") bodies.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify(method === "GET" ? [] : { failed: [] }), { status: 200 })
    }) as typeof fetch
    const vars: SiteEnvVar[] = [
      { key: "OPENAI_API_KEY", value: SENTINEL, secret: true },
      { key: "APPX_SECRET_NAMES", value: "OPENAI_API_KEY", secret: false },
    ]
    await syncSiteEnv(createVercelSites(CONFIG, impl), SITE, vars)
    expect(bodies).toEqual([
      [
        { key: "OPENAI_API_KEY", value: SENTINEL, type: "sensitive", target: ["production"] },
        { key: "APPX_SECRET_NAMES", value: "OPENAI_API_KEY", type: "encrypted", target: ["production"] },
      ],
    ])
  })

  it("removes variables the site no longer has, never Vercel's own", async () => {
    const c = withServices({ ...SERVICES, credentials: { OPENAI_API_KEY: SENTINEL } })
    c.vercel.seedEnv(SITE, "OPENAI_API_KEY")
    c.vercel.seedEnv(SITE, "OLD_KEY")
    c.vercel.seedEnv(SITE, "VERCEL_GIT_COMMIT_SHA")
    c.vercel.seedEnv(SITE, "SOMETHING_SYSTEM", { system: true })
    const oldId = c.vercel.envs.get(SITE)!.find((entry) => entry.key === "OLD_KEY")!.id
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.vercel.calls.removeEnv).toEqual([{ projectId: SITE, ids: [oldId] }])
    const left = c.vercel.envs.get(SITE)!.map((entry) => entry.key)
    expect(left).toContain("VERCEL_GIT_COMMIT_SHA")
    expect(left).toContain("SOMETHING_SYSTEM")
    expect(left).toContain("OPENAI_API_KEY")
    expect(left).not.toContain("OLD_KEY")
  })

  it("removes a credential's variable once the service is gone, at the next publish", async () => {
    let services = SERVICES
    const c = publisherHarness({ services: async () => services })
    await c.goLive()
    expect(c.vercel.envs.get(SITE)!.map((entry) => entry.key)).toContain("OPENAI_API_KEY")
    services = { credentials: {}, allowedHosts: ["auth.cloudhike.dev"], secretNames: [] }
    await c.goLive()
    const keys = c.vercel.envs.get(SITE)!.map((entry) => entry.key)
    expect(keys).not.toContain("OPENAI_API_KEY")
    expect(keys).not.toContain("MAPS_PUBLIC_ID")
    expect(keys).not.toContain("APPX_SECRET_NAMES")
    expect(keys).toContain("APPX_ALLOWED_HOSTS")
  })

  it("makes no removal when nothing is stale", async () => {
    const c = withServices()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.vercel.calls.listEnv).toEqual([SITE])
    expect(c.vercel.calls.removeEnv).toEqual([])
  })

  it("leaves out names Vercel or Next would misuse", async () => {
    const c = withServices({ ...SERVICES, credentials: { NEXT_PUBLIC_X: "v-123456" } })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.vercel.calls.upsertEnv.flatMap((call) => call.vars.map((v) => v.key))).not.toContain("NEXT_PUBLIC_X")
    expect((await c.store.get(ID))!.status).toBe("failed")
  })

  it("refuses an environment over 60 KB, in plain words, before any Vercel call", async () => {
    const c = withServices({ ...SERVICES, credentials: { BIG_CERTIFICATE: "x".repeat(SITE_ENV_MAX_BYTES) } })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const row = (await c.store.get(ID))!
    expect(row.status).toBe("failed")
    expect(failureText(row.error, t)).toBe(text("sitePublishEnvTooLarge"))
    expect(failureText(row.error, translatorFor("ar", "errors"))).not.toBe(text("sitePublishEnvTooLarge"))
    expect(row.errorOutput).toBeNull()
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("counts an environment's size as its names and values in UTF-8", () => {
    expect(SITE_ENV_MAX_BYTES).toBe(60_000)
    expect(siteEnvBytes([{ key: "AB", value: "é", secret: true }, { key: "C", value: "d", secret: false }])).toBe(2 + 2 + 1 + 1)
  })

  it("wraps Vercel errors without what was sent", async () => {
    const impl = (async (_input: RequestInfo | URL, init: RequestInit = {}) => {
      const sent = String(init.body ?? "")
      return new Response(JSON.stringify({ error: { code: "bad_request", message: `Invalid ${sent}` } }), { status: 400 })
    }) as typeof fetch
    const error = await syncSiteEnv(createVercelSites(CONFIG, impl), SITE, [{ key: "OPENAI_API_KEY", value: SENTINEL, secret: true }]).catch(
      (cause: unknown) => cause,
    )
    expect(error).toBeInstanceOf(VercelError)
    expect(String(error)).not.toContain(SENTINEL)
    expect(JSON.stringify(error)).not.toContain(SENTINEL)
    expect((error as VercelError).message).not.toContain(SENTINEL)

    const c = withServices()
    c.vercel.failNext("upsertEnv", new VercelError("POST", "/v10/projects/:project/env", 400, "bad_request", null))
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(failureText((await c.store.get(ID))!.error, t)).toBe(text("sitePublishStartFailed"))
    expect(errorLog).toHaveBeenCalled()
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(SENTINEL)
  })

  it("touches Vercel only while the upload holds its claim", async () => {
    const c = publisherHarness({
      services: async () => {
        await c.store.suspend(ID, { by: 1, reason: null, at: new Date(START) })
        return SERVICES
      },
    })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("hides every credential from the build output, and leaves the hosts and secret names readable", async () => {
    const output = `${SENTINEL} | ${PUBLIC_VALUE} | ${HOSTS.join(",")} | OPENAI_API_KEY`
    const c = publisherHarness({ services: async () => SERVICES, gate: vi.fn(async () => ({ ok: false as const, step: "build" as const, output })) })
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    expect((await c.store.get(ID))!.errorOutput).toBe(`[hidden] | [hidden] | ${HOSTS.join(",")} | OPENAI_API_KEY`)
  })
})

describe("syncSiteEnv", () => {
  function recording(listed: { id: string; key: string; system: boolean }[]) {
    const order: string[] = []
    const vercel: Pick<VercelSites, "upsertEnv" | "listEnv" | "removeEnv"> = {
      upsertEnv: vi.fn(async () => {
        order.push("upsert")
      }),
      listEnv: vi.fn(async () => {
        order.push("list")
        return listed
      }),
      removeEnv: vi.fn(async (_project: string, ids: string[]) => {
        order.push(`remove ${ids.join(",")}`)
      }),
    }
    return { vercel, order }
  }

  it("upserts first, then removes every listed key it didn't send, except Vercel's", async () => {
    const { vercel, order } = recording([
      { id: "env_1", key: "OPENAI_API_KEY", system: false },
      { id: "env_2", key: "OLD_KEY", system: false },
      { id: "env_3", key: "VERCEL_URL", system: false },
      { id: "env_4", key: "SYS", system: true },
      { id: "env_5", key: "OLDER_KEY", system: false },
    ])
    await syncSiteEnv(vercel, SITE, [{ key: "OPENAI_API_KEY", value: SENTINEL, secret: true }])
    expect(order).toEqual(["upsert", "list", "remove env_2,env_5"])
    expect(vercel.upsertEnv).toHaveBeenCalledWith(SITE, [{ key: "OPENAI_API_KEY", value: SENTINEL, secret: true }])
  })

  it("lists even when it sends nothing, so the last variable can go", async () => {
    const { vercel, order } = recording([{ id: "env_2", key: "OLD_KEY", system: false }])
    await syncSiteEnv(vercel, SITE, [])
    expect(order).toEqual(["upsert", "list", "remove env_2"])
  })

  it.each(["prj_1", "appxprompt", "site-abc", ""])("refuses a project that isn't a site's (%j) before any call", async (target) => {
    const { vercel, order } = recording([])
    await expect(syncSiteEnv(vercel, target, [])).rejects.toMatchObject({ code: "protected_project" })
    expect(order).toEqual([])
  })
})

describe("the live file manifest", () => {
  it("records the upload's files, and makes them the live ones only at READY", async () => {
    const c = publisherHarness()
    await c.publisher.start(SITE_PROJECT, FREE_USER)
    await c.settle()
    const building = (await c.store.get(ID))!
    const files = c.vercel.calls.createDeployment[0].files
    expect(files.length).toBeGreaterThan(0)
    expect(building.uploadFiles).toEqual(files)
    expect(building.liveFiles).toBeNull()

    c.vercel.state(building.deploymentId!, "ready")
    c.clock.advance(15_000)
    const live = (await c.publisher.refresh(ID))!
    expect(live.status).toBe("ready")
    expect(live.liveFiles).toEqual(files)
    expect(live.uploadFiles).toBeNull()
  })

  it("keeps the live manifest when a later publish fails, and starts each attempt without one", async () => {
    const c = publisherHarness()
    await c.goLive()
    const liveFiles = (await c.store.get(ID))!.liveFiles
    expect(liveFiles).not.toBeNull()

    c.deps.siteFiles = async () => [{ path: "app/(marketing)/page.tsx", content: "export default function Home() {\n  return <main>Changed</main>\n}\n" }]
    const second = await c.publisher.start(SITE_PROJECT, FREE_USER)
    expect(second.uploadFiles).toBeNull()
    await c.settle()
    const uploaded = (await c.store.get(ID))!
    expect(uploaded.uploadFiles).not.toEqual(liveFiles)
    c.vercel.state(uploaded.deploymentId!, "error", "Build failed")
    c.clock.advance(15_000)
    const failed = (await c.publisher.refresh(ID))!
    expect(failed.status).toBe("failed")
    expect(failed.liveFiles).toEqual(liveFiles)
    expect(failed.uploadFiles).toBeNull()
  })

  it("records only for the running attempt and its claimed stage", async () => {
    const c = publisherHarness()
    const row = await c.publisher.start(SITE_PROJECT, FREE_USER)
    const files = [{ file: "a.txt", sha: "abc", size: 1 }]
    expect(await c.store.recordUploadFiles(ID, "22222222-2222-4222-8222-222222222222", files)).toBeNull()
    expect(await c.store.recordUploadFiles(ID, row.attemptId!, files, { gateStep: "upload:0:0@1" })).toBeNull()
    expect((await c.store.get(ID))!.uploadFiles).toBeNull()
    expect((await c.store.recordUploadFiles(ID, row.attemptId!, files, { gateStep: null }))!.uploadFiles).toEqual(files)
  })
})
