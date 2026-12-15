import { parse } from "@babel/parser"
import * as zodModule from "zod"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { DataCollection } from "@/lib/agent-protocol"
import { SITE_BACKEND_COPY, SITE_HOLDS_SOURCE, SITE_NO_ID_SOURCE, siteBackendFiles } from "@/lib/generated-site/generate/backend"
import { siteOwnerFiles } from "@/lib/generated-site/owner-files"
import { siteSchemaFiles } from "@/lib/generated-site/generate/data"
import { SITE_ENV_VARS, siteEnvFile, siteHttpFile } from "@/lib/generated-site/generate/server"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteFilesForRole } from "@/lib/generated-site/roles"
import { siteServerFiles } from "@/lib/generated-site/server-files"
import { GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { SitePlan } from "@/lib/site-protocol"

import { loadSiteModule } from "./load"
import { SITE_HTTP_EXTERNALS } from "./site-http"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const API = "https://appx.test/api/apps/p1"
const KEY = "key_0123456789abcdef"
const COPY = SITE_BACKEND_COPY.en
const BACKEND = { apiPath: "/api/apps/p1", authUrl: "https://auth.cloudhike.test/api/auth", authKey: "ck_pub", services: [] }

const bookings: DataCollection = {
  name: "bookings",
  typeName: "Booking",
  fields: [
    { name: "time", type: "string" },
    { name: "guests", type: "number" },
    { name: "slot", type: "string", unique: true },
    { name: "idempotencyKey", type: "string", unique: true },
  ],
  items: [],
}

const services: DataCollection = {
  name: "services",
  typeName: "Service",
  fields: [{ name: "name", type: "string" }],
  items: [],
}

const plan: SitePlan = { ...SITE_PLAN_FIXTURE, collections: [services, bookings], backend: BACKEND }

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown; init: RequestInit }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetch = async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url,
      method: init.method ?? "GET",
      headers: { ...((init.headers as Record<string, string>) ?? {}) },
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      init,
    }
    calls.push(call)
    return handler(call)
  }
  return { fetch, calls }
}

// Loads the data access and server/http.ts in one go, so the errors one throws are the ones the other answers.
const ENTRY: SiteFile = {
  path: "entry.ts",
  content: 'export * from "@/server/data";\nexport { HttpError, isDryRun, jsonError, ok, route } from "@/server/http";\n',
}

function filesFor(p: SitePlan): SiteFile[] {
  return [...siteServerFiles(p), ...siteSchemaFiles(p.collections), { path: "server/http.ts", content: siteHttpFile(p) }, ENTRY]
}

function load(fetch: unknown, options: { env?: Record<string, unknown>; plan?: SitePlan; globals?: Record<string, unknown> } = {}) {
  return loadSiteModule(
    filesFor(options.plan ?? plan),
    "entry.ts",
    { "server-only": {}, zod: zodModule, "@/lib/env": { env: options.env ?? { APPXPROMPT_SERVER_KEY: "k" } }, ...SITE_HTTP_EXTERNALS },
    { fetch, AbortSignal, ...options.globals },
  )
}

function dataFile(p: SitePlan = plan): string {
  const found = siteServerFiles(p).find((f) => f.path === "server/data.ts")
  if (!found) throw new Error("No server/data.ts")
  return found.content
}

const conflict = (field: string, message = `This bookings record already has that ${field}.`) =>
  json({ message, code: "unique", field }, 409)

/** A gateway that answers each insert with a conflict on `field`, and lists `stored`. */
function retried(stored: unknown[], field = "idempotencyKey") {
  return fakeFetch((call) => {
    if (call.method === "POST") return conflict(field)
    if (call.method === "GET" && call.url === `${API}/collections/bookings`) return json({ items: stored })
    return json({ message: "Not found." }, 404)
  })
}

async function answer(response: Response) {
  return { status: response.status, body: await response.json() }
}

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appx.test/"))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("siteServerFiles", () => {
  it("writes server/data.ts as server-only code that reads the key through lib/env.ts", () => {
    expect(siteServerFiles(plan).map((f) => f.path)).toEqual(["server/data.ts"])
    const code = dataFile()
    expect(code).toMatch(/^import "server-only";/)
    expect(code).toContain('import { env } from "@/lib/env";')
    expect(code).toContain("env.APPXPROMPT_SERVER_KEY")
    expect(code).not.toContain("process.env")
    expect(code).not.toContain("APPX_OWNER_SECRET")
    expect(code).toContain(`const API_URL: string | null = ${JSON.stringify(API)};`)
    expect(dataFile({ ...plan, backend: undefined })).toContain("const API_URL: string | null = null;")
    expect(() => parse(code, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
    expect(code).not.toMatch(/:\s*any\b|\bas any\b|<any>/)
    expect(siteServerFiles(plan)).toEqual(siteServerFiles(structuredClone(plan)))
    expect(dataFile({ ...plan, locale: "ar" })).toContain(SITE_BACKEND_COPY.ar.keyReused)
    expect(() => parse(dataFile({ ...plan, collections: [] }), { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
  })

  it("compares a repeated insert's details with the same code as the browser", () => {
    const browser = siteBackendFiles(plan).find((f) => f.path === "lib/backend/cloudhike.ts")?.content
    expect(browser).toContain(SITE_HOLDS_SOURCE)
    expect(dataFile()).toContain(SITE_HOLDS_SOURCE)
  })

  it("tells an id no record can have with the same code in server/data.ts and the owner's files", () => {
    const owned = siteOwnerFiles(plan)
    const users = [
      dataFile(),
      owned.find((f) => f.path === "lib/backend/admin.ts")?.content,
      owned.find((f) => f.path.endsWith("[id]/route.ts"))?.content,
    ]
    for (const code of users) {
      expect(code).toContain(SITE_NO_ID_SOURCE)
      expect(code?.match(/const isNoId\b/g)).toHaveLength(1)
    }
  })

  it("is a generated path the owner sees and nobody else", () => {
    const files = generatedSiteFiles(plan)
    expect(files.map((f) => f.path)).toContain("server/data.ts")
    expect(GENERATED_SITE_PATHS("server/data.ts")).toBe(true)
    expect(siteFilesForRole(files, "viewer").map((f) => f.path)).not.toContain("server/data.ts")
    expect(siteFilesForRole(files, "owner").map((f) => f.path)).toContain("server/data.ts")
  })
})

describe("the site's server variables", () => {
  const NAMES = ["APPX_PROJECT_ID", "APPX_OWNER_SECRET", "APPX_PREVIEW_SECRET", "APPXPROMPT_SERVER_KEY"]

  it("are optional server-only strings in lib/env.ts", () => {
    for (const name of NAMES) {
      expect(SITE_ENV_VARS.find((v) => v.name === name)?.schema, name).toBe("z.string().min(1).optional()")
    }
    const code = siteEnvFile()
    expect(code).not.toContain("client:")
    expect(code).not.toContain("NEXT_PUBLIC_")
    expect(code).toContain("emptyStringAsUndefined: true")
    const createEnv = vi.fn((options: unknown) => options)
    const env = loadSiteModule([{ path: "lib/env.ts", content: code }], "lib/env.ts", {
      "server-only": {},
      "@t3-oss/env-nextjs": { createEnv },
      zod: zodModule,
    }).env
    expect(env.client).toBeUndefined()
    for (const name of NAMES) {
      expect(env.server[name].parse(undefined), name).toBeUndefined()
      expect(env.server[name].safeParse("").success, name).toBe(false)
      expect(env.server[name].parse("x"), name).toBe("x")
    }
  })
})

describe("server/data.ts in a dry run", () => {
  const INTERNAL_ENV = { APPXPROMPT_SERVER_KEY: "k", APPX_INTERNAL_SECRET: "i" }
  const dryRequest = (headers: Record<string, string> = { "x-appxprompt-internal": "i", "x-appxprompt-dry-run": "1" }) =>
    new Request("https://site.test/api/book", { method: "POST", headers: { host: "site.test", ...headers } })
  type Write = (bookings: { [method: string]: (...args: unknown[]) => Promise<unknown> }) => Promise<unknown>
  const WRITES: [string, Write][] = [
    ["insert", (bookings) => bookings.insert({ time: "09:00" })],
    ["insertOnce", (bookings) => bookings.insertOnce({ time: "09:00" }, KEY)],
    ["update", (bookings) => bookings.update("b1", { time: "10:00" })],
    ["remove", (bookings) => bookings.remove("b1")],
  ]

  it("imports isDryRun from server/http.ts, which never imports it back", () => {
    expect(dataFile()).toContain('import { HttpError, isDryRun } from "@/server/http";')
    expect(siteHttpFile(plan)).not.toContain("@/server/data")
    expect(siteHttpFile(plan)).toMatch(/export const \{[^}]*\bisDryRun\b[^}]*\} = kit;/)
  })

  it.each(WRITES)("%s throws DryRunWrite and never reaches the gateway, and the route answers { dryRun: true }", async (_name, write) => {
    const { fetch, calls } = fakeFetch(() => json({ id: "b1", time: "09:00" }, 201))
    const mod = load(fetch, { env: INTERNAL_ENV })
    let thrown: unknown
    const POST = mod.route(async () => {
      thrown = await write(mod.data.asApp().collection("bookings")).catch((error: unknown) => error)
      throw thrown
    })
    const response: Response = await POST(dryRequest(), {})
    expect(thrown).toBeInstanceOf(mod.DryRunWrite)
    expect(thrown).toMatchObject({ name: "DryRunWrite" })
    expect([response.status, await response.json()]).toEqual([200, { dryRun: true }])
    expect(calls).toHaveLength(0)
  })

  it("still reads in a dry run", async () => {
    const { fetch, calls } = fakeFetch(() => json({ items: [{ id: "b1", time: "09:00" }] }))
    const mod = load(fetch, { env: INTERNAL_ENV })
    const POST = mod.route(async () => mod.ok({ items: await mod.data.asApp().collection("bookings").list(), dryRun: mod.isDryRun() }))
    expect(await (await POST(dryRequest(), {})).json()).toEqual({ items: [{ id: "b1", time: "09:00" }], dryRun: true })
    expect(calls.map((call) => call.method)).toEqual(["GET"])
  })

  it("writes as usual without the header, with a wrong secret, or with no internal secret (a live site)", async () => {
    const cases: [Record<string, string>, Record<string, string>][] = [
      [INTERNAL_ENV, { "x-appxprompt-internal": "i" }],
      [INTERNAL_ENV, { "x-appxprompt-internal": "j", "x-appxprompt-dry-run": "1" }],
      [{ APPXPROMPT_SERVER_KEY: "k" }, { "x-appxprompt-internal": "i", "x-appxprompt-dry-run": "1" }],
      [{ APPXPROMPT_SERVER_KEY: "k" }, { "x-appxprompt-internal": "", "x-appxprompt-dry-run": "1" }],
    ]
    for (const [env, headers] of cases) {
      const { fetch, calls } = fakeFetch(() => json({ id: "b1", time: "09:00" }, 201))
      const mod = load(fetch, { env })
      const POST = mod.route(async () => mod.ok(await mod.data.asApp().collection("bookings").insert({ time: "09:00" })))
      expect((await POST(dryRequest(headers), {})).status).toBe(200)
      expect(calls.map((call) => call.method)).toEqual(["POST"])
    }
  })

  it("answers DryRunWrite with server/http.ts's jsonError too, only in a dry run", async () => {
    const mod = load(fakeFetch(() => json({})).fetch, { env: INTERNAL_ENV })
    const POST = mod.route(async () => mod.jsonError(new mod.DryRunWrite()))
    expect([(await POST(dryRequest(), {})).status]).toEqual([200])
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(mod.jsonError(new mod.DryRunWrite()).status).toBe(500)
  })
})

describe("server/data.ts", () => {
  it("lists as the app with the server key and app mode", async () => {
    const { fetch, calls } = fakeFetch(() => json({ items: [{ id: "b1", time: "09:00" }] }))
    const timeout = vi.spyOn(AbortSignal, "timeout")
    const mod = load(fetch)
    expect(await mod.data.asApp().collection("bookings").list()).toEqual([{ id: "b1", time: "09:00" }])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`${API}/collections/bookings`)
    expect(calls[0].method).toBe("GET")
    expect(calls[0].headers).toEqual({ "x-appxprompt-server-key": "k", "x-appxprompt-as": "app" })
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal)
    expect(timeout).toHaveBeenCalledWith(10_000)
    expect(calls[0].init.redirect).toBe("error")
    expect(calls[0].init.cache).toBe("no-store")
  })

  it("forwards the caller's token and device id, and never app mode", async () => {
    const { fetch, calls } = fakeFetch(() => json({ id: "b1", time: "09:00" }, 201))
    const request = new Request("https://site.test/api/book", {
      headers: {
        authorization: "Bearer tok",
        "x-device-id": "dev1",
        "x-appxprompt-as": "app",
        "x-appxprompt-server-key": "forged",
        cookie: "a=b",
      },
    })
    await load(fetch).data.asCaller(request).collection("bookings").insert({ time: "09:00" })
    expect(calls[0].headers).toEqual({
      "x-appxprompt-server-key": "k",
      authorization: "Bearer tok",
      "x-device-id": "dev1",
      "content-type": "application/json",
    })
    expect(calls[0].body).toEqual({ time: "09:00" })

    const anonymous = fakeFetch(() => json({ items: [] }))
    await load(anonymous.fetch).data.asCaller(new Request("https://site.test/")).collection("bookings").list()
    expect(anonymous.calls[0].headers).toEqual({ "x-appxprompt-server-key": "k" })
  })

  it("throws BackendNotConnected without a backend or a key", async () => {
    const { fetch, calls } = fakeFetch(() => json({ items: [] }))
    for (const mod of [
      load(fetch, { plan: { ...plan, backend: undefined } }),
      load(fetch, { env: {} }),
      load(fetch, { env: { APPXPROMPT_SERVER_KEY: "" } }),
    ]) {
      const error = await mod.data.asApp().collection("bookings").list().catch((e: unknown) => e)
      expect(error).toBeInstanceOf(mod.BackendNotConnected)
      expect(error).toBeInstanceOf(Error)
      expect(await answer(mod.jsonError(error))).toEqual({
        status: 503,
        body: { error: { code: "not_connected", message: COPY.needsBackend, service: "backend" } },
      })
    }
    expect(calls).toHaveLength(0)
  })

  it("turns a 409 into RecordConflictError with the gateway's message and field", async () => {
    const { fetch } = fakeFetch(() => conflict("slot", "That time was just taken."))
    const mod = load(fetch)
    const error = await mod.data.asApp().collection("bookings").insert({ time: "09:00", slot: "s1" }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(mod.RecordConflictError)
    expect(error).toMatchObject({ name: "RecordConflictError", message: "That time was just taken.", field: "slot" })
    expect(await answer(mod.jsonError(error))).toEqual({
      status: 409,
      body: { error: { code: "conflict", message: "That time was just taken.", field: "slot" } },
    })
  })

  it("insertOnce returns the existing record for a repeated key", async () => {
    const { fetch, calls } = retried([{ id: "b1", idempotencyKey: KEY, time: "09:00" }])
    const result = await load(fetch).data.asApp().collection("bookings").insertOnce({ time: "09:00" }, KEY)
    expect(result).toEqual({ record: { id: "b1", idempotencyKey: KEY, time: "09:00" }, created: false })
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"])
    expect(calls[0].body).toEqual({ time: "09:00", idempotencyKey: KEY })
  })

  it("insertOnce refuses a repeated key with different details", async () => {
    const { fetch } = retried([{ id: "b1", idempotencyKey: KEY, time: "09:00" }])
    const mod = load(fetch)
    const outcome = await mod.data
      .asApp()
      .collection("bookings")
      .insertOnce({ time: "10:00" }, KEY)
      .then(
        () => "booked",
        (e: unknown) => e,
      )
    expect(outcome).toBeInstanceOf(mod.RecordConflictError)
    expect(outcome).toMatchObject({ message: COPY.keyReused, field: "idempotencyKey" })
    const { status, body } = await answer(mod.jsonError(outcome))
    expect(status).toBe(409)
    expect(body.error).toMatchObject({ code: "conflict", message: COPY.keyReused })
  })

  it("insertOnce creates once when two calls race", async () => {
    const stored = new Map<string, Record<string, unknown>>()
    const { fetch } = fakeFetch(async (call) => {
      await Promise.resolve()
      if (call.method === "POST") {
        const values = call.body as Record<string, unknown>
        const key = values.idempotencyKey as string
        if (stored.has(key)) return conflict("idempotencyKey")
        const record = { id: `b${stored.size + 1}`, ...values }
        stored.set(key, record)
        return json(record, 201)
      }
      return json({ items: [...stored.values()] })
    })
    const bookingsCollection = load(fetch).data.asCaller(new Request("https://site.test/")).collection("bookings")
    const results = await Promise.all([
      bookingsCollection.insertOnce({ time: "09:00" }, KEY),
      bookingsCollection.insertOnce({ time: "09:00" }, KEY),
    ])
    expect(stored.size).toBe(1)
    expect(results.map((r: { record: { id: string } }) => r.record.id)).toEqual(["b1", "b1"])
    expect(results.map((r: { created: boolean }) => r.created).sort()).toEqual([false, true])
  })

  it("insertOnce throws RecordConflictError for a taken slot", async () => {
    const { fetch } = retried([{ id: "b2", idempotencyKey: "someone-else", time: "09:00", slot: "s1" }], "slot")
    const mod = load(fetch)
    const error = await mod.data.asApp().collection("bookings").insertOnce({ time: "09:00", slot: "s1" }, KEY).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(mod.RecordConflictError)
    expect(error).toMatchObject({ field: "slot", message: "This bookings record already has that slot." })
  })

  it("insertOnce looks the key up whichever unique field the gateway names", async () => {
    // Postgres names the first unique index it checks, which a retry of the same booking also breaks.
    const first = { id: "b1", idempotencyKey: KEY, time: "09:00", slot: "s1" }
    const same = retried([first], "slot")
    expect(await load(same.fetch).data.asApp().collection("bookings").insertOnce({ time: "09:00", slot: "s1" }, KEY)).toEqual({
      record: first,
      created: false,
    })

    const different = retried([first], "slot")
    await expect(
      load(different.fetch).data.asApp().collection("bookings").insertOnce({ time: "10:00", slot: "s1" }, KEY),
    ).rejects.toMatchObject({ name: "RecordConflictError", message: COPY.keyReused, field: "idempotencyKey" })
  })

  it("insertOnce refuses a taken key it can't see as reused", async () => {
    const { fetch } = retried([{ id: "b2", idempotencyKey: "someone-else", time: "09:00" }])
    await expect(load(fetch).data.asApp().collection("bookings").insertOnce({ time: "09:00" }, KEY)).rejects.toMatchObject({
      name: "RecordConflictError",
      message: COPY.keyReused,
      field: "idempotencyKey",
    })
  })

  it("insertOnce says why when the lookup's list fails", async () => {
    for (const field of ["idempotencyKey", "slot"]) {
      const { fetch } = fakeFetch((call) => (call.method === "POST" ? conflict(field) : new Response("down", { status: 503 })))
      const error = await load(fetch).data.asApp().collection("bookings").insertOnce({ time: "09:00" }, KEY).catch((e: unknown) => e)
      expect(error, field).toBeInstanceOf(Error)
      expect((error as Error).name, field).not.toBe("RecordConflictError")
      expect((error as Error).message, field).toBe("The backend answered 503")
    }
  })

  it("insertOnce matches a first record the gateway stored a little differently", async () => {
    const cases: [Record<string, unknown>, Record<string, unknown>][] = [
      // A cleared or blank field the gateway leaves out.
      [{ time: "09:00", slot: null }, { id: "b1", time: "09:00", idempotencyKey: KEY }],
      [{ time: "09:00", slot: "" }, { id: "b1", time: "09:00", idempotencyKey: KEY }],
      // A number sent and the same number stored as text.
      [{ time: 9 }, { id: "b1", time: "9", idempotencyKey: KEY }],
    ]
    for (const [values, stored] of cases) {
      const { fetch } = retried([stored])
      const result = await load(fetch).data.asApp().collection("bookings").insertOnce(values, KEY)
      expect(result, JSON.stringify(values)).toEqual({ record: stored, created: false })
    }
    const { fetch } = retried([{ id: "b1", time: "09:00", idempotencyKey: KEY }])
    await expect(load(fetch).data.asApp().collection("bookings").insertOnce({ time: "09:00", guests: 2 }, KEY)).rejects.toMatchObject({
      message: COPY.keyReused,
    })
  })

  it("insertOnce answers a created record as created", async () => {
    const { fetch } = fakeFetch((call) => json({ id: "b1", ...(call.body as object) }, 201))
    expect(await load(fetch).data.asApp().collection("bookings").insertOnce({ time: "09:00" }, KEY)).toEqual({
      record: { id: "b1", time: "09:00", idempotencyKey: KEY },
      created: true,
    })
  })

  it("turns a 400 into RecordInputError and a 404 on get into null", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.method === "POST") return json({ message: "Please check time: Invalid input" }, 400)
      if (call.method === "GET" && call.url.endsWith("/missing")) return json({ message: "Not found." }, 404)
      if (call.method === "GET") return json({ id: "b 1", time: "09:00" })
      if (call.method === "PATCH") return json({ message: "Not found." }, 404)
      return new Response(null, { status: 204 })
    })
    const mod = load(fetch)
    const collection = mod.data.asApp().collection("bookings")
    const error = await collection.insert({ time: 9 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(mod.RecordInputError)
    expect(error).toMatchObject({ message: "Please check time: Invalid input" })
    expect(await answer(mod.jsonError(error))).toEqual({
      status: 400,
      body: { error: { code: "bad_request", message: "Please check time: Invalid input" } },
    })
    expect(await collection.get("missing")).toBeNull()
    expect(await collection.get("b 1")).toEqual({ id: "b 1", time: "09:00" })
    expect(calls.at(-1)?.url).toBe(`${API}/collections/bookings/b%201`)
    expect(await collection.update("missing", { time: "10:00" })).toBeNull()
    await expect(collection.remove("b1")).resolves.toBeUndefined()
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", url: `${API}/collections/bookings/b1` })
  })

  it("answers anything else as the bare status", async () => {
    const { fetch } = fakeFetch(() => json({ message: "db password=hunter2" }, 500))
    const mod = load(fetch, { env: { APPXPROMPT_SERVER_KEY: KEY } })
    const error = await mod.data.asApp().collection("bookings").list().catch((e: unknown) => e)
    expect(error).toMatchObject({ message: "The backend answered 500" })
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const response = mod.jsonError(error)
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain("hunter2")
    const printed = JSON.stringify(logged.mock.calls.map((args) => args.map((a) => (a instanceof Error ? a.message : a))))
    expect(printed).not.toContain("hunter2")
    expect(printed).not.toContain(KEY)
  })

  it("accepts a record without its cleared or missing fields", async () => {
    // A cancelled booking: its slot was cleared, and the gateway leaves null columns out.
    const { fetch } = fakeFetch(() => json({ items: [{ id: "b1", time: "09:00" }, { id: "b2" }, { id: "b3", slot: null }] }))
    expect(await load(fetch).data.asApp().collection("bookings").list()).toEqual([
      { id: "b1", time: "09:00" },
      { id: "b2" },
      { id: "b3", slot: null },
    ])
  })

  it("answers unavailable when the gateway sends data that doesn't match the schema", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    for (const body of [{ items: [{ id: 1 }] }, { items: [{ id: "b1", time: "secret-time", guests: "many-guests" }] }, [{ id: "b1" }], null]) {
      const { fetch } = fakeFetch(() => json(body))
      const mod = load(fetch, { env: { APPXPROMPT_SERVER_KEY: KEY } })
      const error = await mod.data.asApp().collection("bookings").list().catch((e: unknown) => e)
      expect(error, JSON.stringify(body)).toBeInstanceOf(mod.HttpError)
      expect(error).toMatchObject({ code: "unavailable", message: COPY.unreachable })
      expect(error).not.toBeInstanceOf(zodModule.ZodError)
      expect(await answer(mod.jsonError(error))).toEqual({
        status: 503,
        body: { error: { code: "unavailable", message: COPY.unreachable } },
      })
    }
    const { fetch } = fakeFetch(() => json({ id: "b1", time: 5 }))
    const mod = load(fetch)
    await expect(mod.data.asApp().collection("bookings").get("b1")).rejects.toBeInstanceOf(mod.HttpError)
    const printed = JSON.stringify(logged.mock.calls)
    expect(printed).toContain("bookings")
    expect(printed).not.toContain("many-guests")
    expect(printed).not.toContain("secret-time")
    expect(printed).not.toContain(KEY)
  })

  it("treats a rejected server key in app mode as not connected", async () => {
    const { fetch } = fakeFetch(() => json({ message: "Unauthorized" }, 401))
    const mod = load(fetch)
    await expect(mod.data.asApp().collection("bookings").list()).rejects.toBeInstanceOf(mod.BackendNotConnected)
    const error = await mod.data.asCaller(new Request("https://site.test/")).collection("bookings").list().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(mod.SignInRequired)
    expect(await answer(mod.jsonError(error))).toEqual({
      status: 401,
      body: { error: { code: "sign_in", message: COPY.signInRequired } },
    })
  })

  it("answers unavailable when the gateway can't be reached", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const mod = load(async () => {
      throw new TypeError("fetch failed")
    }, { env: { APPXPROMPT_SERVER_KEY: KEY } })
    const error = await mod.data.asApp().collection("bookings").list().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(mod.HttpError)
    expect(error).toMatchObject({ code: "unavailable", message: COPY.unreachable })
    expect(JSON.stringify(logged.mock.calls)).not.toContain(KEY)
  })

  it("never sends the key to any host but the gateway", async () => {
    const { fetch, calls } = fakeFetch((call) => {
      if (call.method === "POST") return conflict("idempotencyKey")
      if (call.method === "GET" && call.url.endsWith("/bookings")) return json({ items: [{ id: "b1", idempotencyKey: KEY }] })
      if (call.method === "GET") return json({ id: "x" })
      return json({ id: "x" })
    })
    const mod = load(fetch)
    const request = new Request("https://evil.test/", { headers: { host: "evil.test", authorization: "Bearer t" } })
    for (const scope of [mod.data.asApp(), mod.data.asCaller(request)]) {
      for (const name of ["bookings", "..", ".", "", "../../elsewhere", "https://evil.test/x", "%2e%2e"]) {
        const collection = scope.collection(name)
        await collection.list().catch(() => {})
        await collection.insertOnce({}, KEY).catch(() => {})
        for (const id of ["x", "..", ".", "", "../../x", "//evil.test", "%2e%2e"]) {
          await collection.get(id).catch(() => {})
          await collection.update(id, {}).catch(() => {})
          await collection.remove(id).catch(() => {})
        }
      }
    }
    expect(calls.length).toBeGreaterThan(10)
    for (const call of calls) {
      expect(call.url.startsWith(`${API}/collections/bookings`), call.url).toBe(true)
      const url = new URL(call.url)
      expect(url.origin).toBe("https://appx.test")
      expect(url.pathname === "/api/apps/p1/collections/bookings" || url.pathname.startsWith("/api/apps/p1/collections/bookings/"), call.url).toBe(true)
      expect(call.init.redirect).toBe("error")
    }
    // An id that can't be a record's is never asked for.
    expect(await mod.data.asApp().collection("bookings").get("..")).toBeNull()
    await expect(mod.data.asApp().collection("..").list()).rejects.toThrow()
  })
})
