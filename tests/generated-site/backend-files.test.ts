import { parse } from "@babel/parser"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { DataCollection } from "@/lib/agent-protocol"
import { SITE_BACKEND_COPY, siteBackendConfig, siteBackendFiles } from "@/lib/generated-site/generate/backend"
import { siteSchemaFiles, siteTypesFile } from "@/lib/generated-site/generate/data"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import type { SiteFile } from "@/lib/generated-site/files"
import { GENERATED_SITE_PATHS } from "@/lib/generated-site/site-files"
import type { SitePlan } from "@/lib/site-protocol"

import { loadSiteModule } from "./load"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const KEY = "key_0123456789abcdef"
const COPY = SITE_BACKEND_COPY.en
const API = "https://appx.test/api/apps/p1"
const CONFIG = { apiUrl: API, authUrl: "https://auth.x/api/auth", authKey: "ck_pub" }

const bookings: DataCollection = {
  name: "bookings",
  typeName: "Booking",
  fields: [
    { name: "time", type: "string" },
    { name: "slot", type: "string", unique: true },
    { name: "idempotencyKey", type: "string", unique: true },
  ],
  items: [],
}

const services: DataCollection = {
  name: "services",
  typeName: "Service",
  fields: [{ name: "name", type: "string" }],
  items: [{ id: "s1", name: "Massage" }],
}

const plan: SitePlan = { ...SITE_PLAN_FIXTURE, collections: [services, bookings] }

function filesFor(p: SitePlan): SiteFile[] {
  return [...siteBackendFiles(p), ...siteSchemaFiles(p.collections), { path: "lib/types.ts", content: siteTypesFile(p.collections) }]
}

const files = filesFor(plan)

function file(path: string, from = files) {
  const found = from.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

class MemoryStorage {
  values = new Map<string, string>()
  getItem(key: string) {
    return this.values.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.values.set(key, String(value))
  }
  removeItem(key: string) {
    this.values.delete(key)
  }
}

const throwing = {
  getItem() {
    throw new Error("SecurityError")
  },
  setItem() {
    throw new Error("QuotaExceededError")
  },
  removeItem() {
    throw new Error("SecurityError")
  },
}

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

/** A gateway that hands out device ids and lists `items` for every collection. */
function gateway(items: unknown[] = [], extra?: (call: Call) => Response | undefined) {
  return fakeFetch((call) => {
    const answered = extra?.(call)
    if (answered) return answered
    if (call.url === `${API}/devices` && call.method === "POST") return json({ deviceId: "dev1" }, 201)
    if (call.url.startsWith(`${API}/collections/`) && call.method === "GET") return json({ items })
    return json({ message: "Not found." }, 404)
  })
}

const dev = { env: { NODE_ENV: "development" } }
const production = { env: { NODE_ENV: "production" } }

function cloudhike(globals: Record<string, unknown>, config: object = CONFIG, from = files) {
  return loadSiteModule(from, "lib/backend/cloudhike.ts", {}, { AbortSignal, process: dev, ...globals }).createCloudHikeProvider(config)
}

function local(globals: Record<string, unknown> = {}, from = files) {
  return loadSiteModule(from, "lib/backend/local.ts", {}, { process: dev, ...globals }).createLocalProvider()
}

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appx.test/"))
afterEach(() => vi.unstubAllEnvs())

describe("siteBackendConfig", () => {
  it("is local without a backend, and CloudHike's public addresses with one", () => {
    expect(siteBackendConfig(null)).toEqual({ provider: "local" })
    expect(siteBackendConfig(undefined)).toEqual({ provider: "local" })
    expect(siteBackendConfig({ apiPath: "/api/apps/p1", authUrl: "https://auth.x/api/auth", authKey: "ck_pub", services: [] })).toEqual({
      provider: "cloudhike",
      apiUrl: "https://appx.test/api/apps/p1",
      authUrl: "https://auth.x/api/auth",
      authKey: "ck_pub",
    })
  })

  it("never writes anything but the public values into config.ts", () => {
    const backend = { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [], serverKey: "sk_secret", ownerSecret: "owner_secret" }
    const config = file("lib/backend/config.ts", siteBackendFiles({ ...plan, backend } as SitePlan))
    expect(config).not.toContain("sk_secret")
    expect(config).not.toContain("owner_secret")
    const loaded = loadSiteModule(siteBackendFiles({ ...plan, backend } as SitePlan), "lib/backend/config.ts", {})
    expect(loaded.backendConfig).toEqual({ provider: "cloudhike", apiUrl: "https://appx.test/api/apps/p1", authUrl: null, authKey: null })
    expect(loaded.APP_ORIGIN).toBe("https://appx.test")
  })
})

describe("siteBackendFiles", () => {
  it("compiles every generated file", () => {
    for (const p of [plan, { ...plan, locale: "ar" as const }, { ...plan, backend: { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [] } }])
      for (const f of siteBackendFiles(p))
        expect(() => parse(f.content, { sourceType: "module", plugins: ["typescript", "jsx"] }), f.path).not.toThrow()
  })

  it("marks every file as generated", () => {
    expect(siteBackendFiles(plan).every((f) => GENERATED_SITE_PATHS(f.path))).toBe(true)
    expect(GENERATED_SITE_PATHS("components/appx/signed-in-only.tsx")).toBe(true)
  })

  it("uses Arabic copy for an Arabic site", () => {
    const ar = siteBackendFiles({ ...plan, locale: "ar" })
    expect(file("lib/backend/local.ts", ar)).toContain("تحتاج هذه الميزة")
    expect(file("lib/backend/cloudhike.ts", ar)).toContain(SITE_BACKEND_COPY.ar.keyReused)
    expect(file("components/appx/signed-in-only.tsx", ar)).toContain(SITE_BACKEND_COPY.ar.signInTitle)
    expect(file("lib/backend/local.ts")).toContain(COPY.needsBackend)
  })

  it("re-exports what pages import from @/lib/backend", () => {
    const index = loadSiteModule(files, "lib/backend/index.ts", { react: {} }, { process: dev })
    for (const name of ["getBackend", "backend", "BackendError", "describeList", "useCollection", "useStoredValue", "useAuth", "uploadFile", "sendEmailToMe", "authHeaders"])
      expect(index[name], name).toBeDefined()
  })
})

describe("describeList", () => {
  it("is empty only once loaded without an error", () => {
    const { describeList } = loadSiteModule(files, "lib/backend/list-state.ts", {})
    expect(describeList({ items: [], loading: false, error: null }).empty).toBe(true)
    expect(describeList({ items: [], loading: true, error: null }).empty).toBe(false)
    expect(describeList({ items: [], loading: false, error: new Error("x") }).empty).toBe(false)
    expect(describeList({ items: [{ id: "a" }], loading: false, error: null }).empty).toBe(false)
  })
})

describe("siteHostsFile", () => {
  it("lets the browser reach CloudHike Auth", () => {
    expect(JSON.parse(siteHostsFile({ apiPath: "/api/apps/p1", authUrl: "https://auth.x/api/auth", authKey: null, services: [] })).connect).toContain(
      "https://auth.x",
    )
    expect(JSON.parse(siteHostsFile(null)).connect).toEqual(["https://appx.test"])
  })
})

describe("the CloudHike provider", () => {
  it("keeps one device id in localStorage across providers", async () => {
    const localStorage = new MemoryStorage()
    const { fetch, calls } = gateway()
    await cloudhike({ localStorage, fetch }).collection("bookings").list()
    expect(localStorage.getItem("site:backend:device")).toBe("dev1")
    await cloudhike({ localStorage, fetch }).collection("bookings").list()
    expect(calls.filter((call) => call.url.endsWith("/devices"))).toHaveLength(1)
    const lists = calls.filter((call) => call.url.includes("/collections/"))
    expect(lists).toHaveLength(2)
    for (const call of lists) expect(call.headers["x-device-id"]).toBe("dev1")
  })

  it("sends the bearer token instead of the device id when signed in, never a cookie", async () => {
    const localStorage = new MemoryStorage()
    const { fetch, calls } = gateway([], (call) =>
      call.url === "https://auth.x/api/auth/sign-in/email" ? json({ token: "tok", user: { id: "u1", email: "a@b.c" } }) : undefined,
    )
    const backend = cloudhike({ localStorage, fetch })
    expect(await backend.auth.signIn(" a@b.c ", "pw")).toEqual({ id: "u1", email: "a@b.c", name: "a" })
    expect(calls[0].headers["x-api-key"]).toBe("ck_pub")
    expect(calls[0].body).toEqual({ email: "a@b.c", password: "pw" })
    await backend.collection("bookings").list()
    const list = calls.find((call) => call.url.includes("/collections/"))!
    expect(list.headers.authorization).toBe("Bearer tok")
    expect(list.headers).not.toHaveProperty("x-device-id")
    expect(await backend.authHeaders()).toEqual({ authorization: "Bearer tok" })
    expect(await backend.auth.getUser()).toEqual({ id: "u1", email: "a@b.c", name: "a" })
    for (const call of calls) {
      expect(call.init.credentials).not.toBe("include")
      expect(call.init.signal).toBeInstanceOf(AbortSignal)
    }
  })

  it("clears an expired session and retries once as the device", async () => {
    const localStorage = new MemoryStorage()
    localStorage.setItem("site:auth:token", "old")
    localStorage.setItem("site:auth:user", JSON.stringify({ id: "u1", email: "a@b.c", name: "a" }))
    const { fetch, calls } = gateway([{ id: "b1" }], (call) => (call.headers.authorization ? json({ message: "Sign in again to continue." }, 401) : undefined))
    const backend = cloudhike({ localStorage, fetch })
    const signedOut = vi.fn()
    backend.auth.subscribe(signedOut)
    expect(await backend.collection("bookings").list()).toEqual([{ id: "b1" }])
    expect(localStorage.getItem("site:auth:token")).toBeNull()
    expect(localStorage.getItem("site:auth:user")).toBeNull()
    expect(signedOut).toHaveBeenCalledWith(null)
    const lists = calls.filter((call) => call.url.includes("/collections/"))
    expect(lists.map((call) => call.headers.authorization ?? call.headers["x-device-id"])).toEqual(["Bearer old", "dev1"])
  })

  it("retries an expired session only once", async () => {
    const localStorage = new MemoryStorage()
    localStorage.setItem("site:auth:token", "old")
    const { fetch, calls } = gateway([], (call) => (call.url.includes("/collections/") ? json({ message: "No." }, 401) : undefined))
    await expect(cloudhike({ localStorage, fetch }).collection("bookings").list()).rejects.toMatchObject({ status: 401 })
    const lists = calls.filter((call) => call.url.includes("/collections/"))
    expect(lists.map((call) => call.headers.authorization ?? call.headers["x-device-id"])).toEqual(["Bearer old", "dev1"])
  })

  it("rejects list() with a BackendError carrying the status", async () => {
    const localStorage = new MemoryStorage()
    const withMessage = gateway([], (call) => (call.url.includes("/collections/") ? json({ message: "The app's backend isn't reachable right now." }, 503) : undefined))
    const error = await cloudhike({ localStorage, fetch: withMessage.fetch }).collection("bookings").list().catch((e: unknown) => e)
    expect(error).toMatchObject({ name: "BackendError", status: 503, message: "The app's backend isn't reachable right now." })
    const bare = gateway([], (call) => (call.url.includes("/collections/") ? new Response("down", { status: 503 }) : undefined))
    await expect(cloudhike({ localStorage, fetch: bare.fetch }).collection("bookings").list()).rejects.toMatchObject({ status: 503, message: COPY.unreachable })
    const offline = async () => {
      throw new TypeError("fetch failed")
    }
    await expect(cloudhike({ localStorage: new MemoryStorage(), fetch: offline }).collection("bookings").list()).rejects.toMatchObject({
      name: "BackendError",
      status: 0,
      message: COPY.unreachable,
    })
  })

  it("omits x-api-key when authKey is null and refuses sign-in when authUrl is null", async () => {
    const { fetch, calls } = gateway([], (call) =>
      call.url.startsWith("https://auth.x/") ? json({ token: "tok", user: { id: "u1", email: "a@b.c", name: "Ana" } }) : undefined,
    )
    await cloudhike({ localStorage: new MemoryStorage(), fetch }, { ...CONFIG, authKey: null }).auth.signUp("a@b.c", "pw")
    expect(calls[0].url).toBe("https://auth.x/api/auth/sign-up/email")
    expect(calls[0].headers).not.toHaveProperty("x-api-key")
    const before = calls.length
    await expect(cloudhike({ localStorage: new MemoryStorage(), fetch }, { ...CONFIG, authUrl: null }).auth.signIn("a@b.c", "pw")).rejects.toThrow(
      COPY.signInNotSetUp,
    )
    expect(calls).toHaveLength(before)
  })

  describe("a booking sent again with its idempotency key", () => {
    const sent = { time: "09:00", slot: "2026-12-14T09:00", idempotencyKey: KEY }
    const conflict = (field: string) => json({ message: `This bookings record already has that ${field}, such as a time that was just taken.`, code: "unique", field }, 409)

    function retried(stored: unknown[], field = "idempotencyKey") {
      return gateway(stored, (call) => (call.method === "POST" && call.url.endsWith("/collections/bookings") ? conflict(field) : undefined))
    }

    it("returns the first booking when a retry repeats its idempotency key", async () => {
      const first = { id: "b1", createdAt: "2026-12-12T10:00:00Z", updatedAt: "2026-12-12T10:00:00Z", ...sent }
      const { fetch, calls } = retried([first])
      const collection = cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings")
      expect(await collection.insert({ ...sent, notes: undefined })).toEqual(first)
      expect(calls.map((call) => call.method)).toEqual(["POST", "POST", "GET"])
      expect(collection.peek()).toEqual([first])
    })

    it("refuses a repeated idempotency key with different details", async () => {
      const { fetch } = retried([{ id: "b1", ...sent }])
      const error = await cloudhike({ localStorage: new MemoryStorage(), fetch })
        .collection("bookings")
        .insert({ ...sent, time: "10:00" })
        .then(
          () => "booked",
          (e: unknown) => e,
        )
      expect(error).toMatchObject({ name: "BackendError", status: 409, code: "conflict", message: COPY.keyReused })
    })

    it("refuses a repeated key when no record it can see has that key", async () => {
      // Another visitor's, or one past the list's limit: never taken as this visitor's booking.
      const { fetch } = retried([{ id: "b2", ...sent, idempotencyKey: "someone-else" }])
      await expect(cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert(sent)).rejects.toMatchObject({
        status: 409,
        code: "conflict",
        message: COPY.keyReused,
      })
    })

    it("rejects a taken slot with the gateway's message", async () => {
      const { fetch } = retried([{ id: "b2", ...sent, idempotencyKey: "someone-else" }], "slot")
      const error = await cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert(sent).catch((e: unknown) => e)
      expect(error).toMatchObject({
        name: "BackendError",
        status: 409,
        code: "unique",
        field: "slot",
        message: "This bookings record already has that slot, such as a time that was just taken.",
      })
    })

    it("returns the first booking when the gateway names another unique field, such as its slot", async () => {
      // Postgres reports the first unique index it checks, which a retry of the same booking also breaks.
      const first = { id: "b1", ...sent }
      const { fetch } = retried([first], "slot")
      expect(await cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert(sent)).toEqual(first)
    })

    it("refuses a repeated key with different details whatever field the gateway names", async () => {
      const { fetch } = retried([{ id: "b1", ...sent }], "slot")
      await expect(
        cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert({ ...sent, time: "10:00" }),
      ).rejects.toMatchObject({ status: 409, code: "conflict", message: COPY.keyReused })
    })

    it("says the backend couldn't be reached when the retry's list fails, never the bare conflict", async () => {
      for (const field of ["idempotencyKey", "slot"]) {
        const { fetch } = gateway([], (call) => {
          if (call.method === "POST" && call.url.endsWith("/collections/bookings")) return conflict(field)
          if (call.method === "GET" && call.url.endsWith("/collections/bookings")) return new Response("down", { status: 503 })
          return undefined
        })
        await expect(cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert(sent), field).rejects.toMatchObject({
          name: "BackendError",
          status: 503,
          message: COPY.unreachable,
        })
      }
    })

    it("rejects a unique conflict without a key as the gateway said, without listing", async () => {
      const { fetch, calls } = retried([{ id: "b1", ...sent }], "slot")
      const { idempotencyKey: _key, ...withoutKey } = sent
      await expect(cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert(withoutKey)).rejects.toMatchObject({
        status: 409,
        code: "unique",
        field: "slot",
      })
      expect(calls.filter((call) => call.method === "GET")).toHaveLength(0)
    })

    it("matches a first booking the gateway stored a little differently", async () => {
      const cases: [Record<string, unknown>, Record<string, unknown>][] = [
        // A cleared or blank field that the gateway leaves out.
        [{ ...sent, slot: null }, { id: "b1", time: "09:00", idempotencyKey: KEY }],
        [{ ...sent, notes: "" }, { id: "b1", ...sent }],
        // A number sent and a string stored.
        [{ ...sent, guests: 5 }, { id: "b1", ...sent, guests: "5" }],
        [{ ...sent, tags: [1, "a"] }, { id: "b1", ...sent, tags: ["1", "a"] }],
      ]
      for (const [values, stored] of cases) {
        const { fetch } = retried([stored])
        expect(await cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert(values), JSON.stringify(values)).toEqual(stored)
      }
      const different: [Record<string, unknown>, Record<string, unknown>][] = [
        [{ ...sent, time: "10:00" }, { id: "b1", ...sent }],
        [{ ...sent, tags: ["a"] }, { id: "b1", ...sent, tags: ["a", "b"] }],
        [{ ...sent, notes: "Back pain" }, { id: "b1", ...sent }],
      ]
      for (const [values, stored] of different) {
        const { fetch } = retried([stored])
        await expect(cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("bookings").insert(values), JSON.stringify(values)).rejects.toMatchObject({
          code: "conflict",
          message: COPY.keyReused,
        })
      }
    })
  })

  it("shows no sample records before its first list", async () => {
    const { fetch } = gateway([{ id: "b1" }])
    const collection = cloudhike({ localStorage: new MemoryStorage(), fetch }).collection("services")
    expect(collection.peek()).toEqual([])
    await collection.list()
    expect(collection.peek()).toEqual([{ id: "b1" }])
  })

  it("drops a list that answers after the session changed", async () => {
    const localStorage = new MemoryStorage()
    localStorage.setItem("site:auth:token", "tok")
    let answerOld: (response: Response) => void = () => {}
    const { fetch } = gateway([], (call) => {
      if (!call.url.endsWith("/collections/bookings")) return undefined
      if (call.headers.authorization) return new Promise<Response>((resolve) => (answerOld = resolve)) as unknown as Response
      return json({ items: [{ id: "device" }] })
    })
    const backend = cloudhike({ localStorage, fetch })
    const collection = backend.collection("bookings")
    collection.subscribe(() => {})
    const old = collection.list()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await backend.auth.signOut()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(collection.peek()).toEqual([{ id: "device" }])
    answerOld(json({ items: [{ id: "signed-in" }] }))
    await old
    expect(collection.peek()).toEqual([{ id: "device" }])
  })

  it("says clearly that uploads aren't ready, without sending anything", async () => {
    const { fetch, calls } = gateway()
    await expect(cloudhike({ localStorage: new MemoryStorage(), fetch }).storage.upload(new Blob(["hi"]), "a.txt")).rejects.toMatchObject({
      name: "BackendError",
      message: COPY.uploadsNotReady,
    })
    expect(calls).toHaveLength(0)
  })

  it("on an expired session, loads again only the lists on the page and empties the others", async () => {
    const localStorage = new MemoryStorage()
    localStorage.setItem("site:auth:token", "old")
    const { fetch, calls } = gateway([{ id: "mine" }], (call) =>
      call.headers.authorization && call.url.endsWith("/collections/bookings") ? json({ message: "Sign in again to continue." }, 401) : undefined,
    )
    const backend = cloudhike({ localStorage, fetch })
    const offScreen = backend.collection("services")
    await offScreen.list()
    expect(offScreen.peek()).toEqual([{ id: "mine" }])
    const onScreen = backend.collection("enquiries")
    onScreen.subscribe(() => {})
    await onScreen.list()
    calls.length = 0
    await backend.collection("bookings").list()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls.map((call) => `${call.url.slice(API.length)} ${call.headers.authorization ?? call.headers["x-device-id"]}`).sort()).toEqual([
      "/collections/bookings Bearer old",
      "/collections/bookings dev1",
      "/collections/enquiries dev1",
      "/devices undefined",
    ])
    // The previous person's records never show to whoever comes next.
    expect(offScreen.peek()).toEqual([])
  })
})

describe("the local provider", () => {
  it("falls back to memory when localStorage throws", async () => {
    const collection = local({ localStorage: throwing }).collection("bookings")
    const added = await collection.insert({ time: "09:00" })
    expect(await collection.list()).toEqual([added])
  })

  it("treats corrupted stored JSON as empty and uses the seed", async () => {
    const localStorage = new MemoryStorage()
    localStorage.setItem("site:collection:services", "{oops")
    expect(await local({ localStorage }).collection("services").list()).toEqual(services.items)
  })

  it("reloads a collection another tab changed, when this tab never wrote it", async () => {
    const window = new EventTarget()
    const localStorage = new MemoryStorage()
    localStorage.setItem("site:collection:services", JSON.stringify([{ id: "s0" }]))
    const backend = local({ localStorage, window })
    const collection = backend.collection("bookings")
    await collection.list()
    const listener = vi.fn()
    collection.subscribe(listener)
    localStorage.setItem("site:collection:bookings", JSON.stringify([{ id: "b2" }]))
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "site:collection:bookings" }))
    expect(listener).toHaveBeenCalledWith([{ id: "b2" }])
    expect(collection.peek()).toEqual([{ id: "b2" }])

    // A key this tab couldn't write keeps what this tab holds.
    const servicesCollection = backend.collection("services")
    await servicesCollection.list()
    localStorage.setItem = () => {
      throw new Error("QuotaExceededError")
    }
    const mine = await servicesCollection.insert({ name: "Mine" })
    localStorage.values.set("site:collection:services", JSON.stringify([{ id: "theirs" }]))
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "site:collection:services" }))
    window.dispatchEvent(Object.assign(new Event("storage"), { key: null }))
    expect(servicesCollection.peek().map((item: { id: string }) => item.id)).toEqual([mine.id, "s0"])
  })

  it("refuses uploads, as the published site does, until websites have them (UPLOADS-LATER)", async () => {
    for (const blob of [new Blob(["hi"], { type: "text/plain" }), new Blob([new Uint8Array(1_000_001)])]) {
      await expect(local({ localStorage: new MemoryStorage() }).storage.upload(blob, "a.txt")).rejects.toMatchObject({
        name: "BackendError",
        message: COPY.uploadsNotReady,
      })
      await expect(local({ localStorage: new MemoryStorage(), process: production }).storage.upload(blob)).rejects.toMatchObject({
        message: COPY.uploadsNotReady,
      })
    }
  })

  it("needs the backend to send email, and sends no identity headers", async () => {
    const backend = local({ localStorage: new MemoryStorage() })
    await expect(backend.email.sendToMe("s", "t")).rejects.toThrow(COPY.needsBackend)
    expect(await backend.authHeaders()).toEqual({})
  })

  it("has no accounts on a published site, while the preview signs in locally", async () => {
    const localStorage = new MemoryStorage()
    localStorage.setItem("site:auth:user", JSON.stringify({ id: "a@b.c", email: "a@b.c", name: "a" }))
    const published = local({ localStorage, process: production })
    await expect(published.auth.signIn("a@b.c", "pw")).rejects.toThrow(COPY.needsBackend)
    await expect(published.auth.signUp("a@b.c", "pw")).rejects.toThrow(COPY.needsBackend)
    expect(await published.auth.getUser()).toBeNull()
    const preview = local({ localStorage: new MemoryStorage() })
    expect(await preview.auth.signIn("a@b.c", "pw")).toEqual({ id: "a@b.c", email: "a@b.c", name: "a" })
  })
})

describe("getBackend", () => {
  it("only runs in the browser, and `backend` reaches it lazily", async () => {
    const load = (globals: Record<string, unknown>) => loadSiteModule(files, "lib/backend/provider.ts", {}, { process: dev, ...globals })
    const server = load({ window: undefined })
    expect(() => server.getBackend()).toThrow(COPY.clientOnly)
    expect(() => server.backend.collection("services")).toThrow(COPY.clientOnly)

    const window = Object.assign(new EventTarget(), {})
    Object.assign(window, { parent: window })
    const browser = load({ window, localStorage: new MemoryStorage() })
    expect(browser.getBackend()).toBe(browser.getBackend())
    expect(await browser.backend.collection("services").list()).toEqual(services.items)
    expect(await browser.backend.authHeaders()).toEqual({})
  })

  it("lets `backend` be awaited, imported and looked at on the server without starting it", async () => {
    const index = loadSiteModule(files, "lib/backend/index.ts", { react: {} }, { process: dev, window: undefined })
    const imported = await (async () => index)()
    expect(await (async () => imported.backend)()).toBe(index.backend)
    expect(index.backend.then).toBeUndefined()
    expect(index.backend[Symbol.toStringTag]).toBeUndefined()
    expect(index.backend[Symbol.iterator]).toBeUndefined()
    expect("collection" in index.backend).toBe(false)
    expect(Object.keys(index.backend)).toEqual([])
    expect(() => index.backend.collection).toThrow(COPY.clientOnly)
  })

  it("lets `backend` be looked at in the browser like the provider itself", async () => {
    const window = new EventTarget()
    Object.assign(window, { parent: window })
    const { backend, getBackend } = loadSiteModule(files, "lib/backend/provider.ts", {}, { process: dev, window, localStorage: new MemoryStorage() })
    expect(backend.then).toBeUndefined()
    expect(await (async () => backend)()).toBe(backend)
    expect("collection" in backend).toBe(true)
    expect(Object.keys(backend).sort()).toEqual(Object.keys(getBackend()).sort())
    expect({ ...backend }.keyValue).toBe(getBackend().keyValue)
  })

  it("uses the CloudHike provider once the site has a backend", async () => {
    const withBackend = filesFor({ ...plan, backend: { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: [] } })
    const window = new EventTarget()
    Object.assign(window, { parent: window })
    const { fetch, calls } = gateway([{ id: "b1" }])
    const browser = loadSiteModule(withBackend, "lib/backend/provider.ts", {}, { process: dev, window, localStorage: new MemoryStorage(), fetch, AbortSignal })
    expect(await browser.getBackend().collection("bookings").list()).toEqual([{ id: "b1" }])
    expect(calls.at(-1)?.url).toBe(`${API}/collections/bookings`)
  })
})
