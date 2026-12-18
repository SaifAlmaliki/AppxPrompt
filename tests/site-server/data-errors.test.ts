import { unstable_rethrow } from "next/navigation"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import * as zodModule from "zod"
import { z } from "zod"

import { SITE_BACKEND_COPY } from "@/lib/generated-site/generate/backend"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { SitePlan } from "@/lib/site-protocol"
import { SignInRequired } from "@/site-template/lib/appx-server/errors"
import { createServerKit, type ServerKitConfig } from "@/site-template/lib/appx-server/runtime"

import { loadSiteModule } from "../generated-site/load"
import { SITE_HTTP_EXTERNALS } from "../generated-site/site-http"
import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const MESSAGES = {
  failed: "Something went wrong. Try again.",
  tooLong: "This took too long. Try again.",
  tooMany: "Too many tries. Wait a minute and try again.",
  busy: "This form is busy because the site is getting a lot of submissions. Wait a minute.",
  taken: "That was just taken. Choose another.",
  badInput: "Some details are missing or wrong.",
  notConnected: "This isn't set up yet.",
  signIn: "Sign in to continue.",
  forbidden: "You can't do that.",
}
const COPY = SITE_BACKEND_COPY.en
const API = "https://appx.test/api/apps/p1"
const HOST = "physio.appxprompt.com"
const KEY = "booking-key-0123456789"
const OTHER_KEY = "booking-key-abcdefghij"
const BACKEND = { apiPath: "/api/apps/p1", authUrl: "https://auth.cloudhike.test/api/auth", authKey: "ck_pub", services: [] }

// The fixture's bookings, with the slot and the idempotency key unique as Phase 5 has them.
const PLAN: SitePlan = {
  ...SITE_PLAN_FIXTURE,
  backend: BACKEND,
  collections: (SITE_PLAN_FIXTURE.collections ?? []).map((collection) =>
    collection.name === "bookings"
      ? {
          ...collection,
          fields: [
            ...collection.fields,
            { name: "slot", type: "string", unique: true },
            { name: "idempotencyKey", type: "string", unique: true },
          ],
        }
      : collection,
  ),
}

const UNIQUE = ["slot", "idempotencyKey"]

type Reply = { status: number; body: unknown }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** AppxPrompt's data API for one site: it keeps its records, and refuses a repeated unique value as the gateway does. */
function fakeGateway(override?: (url: string, init: RequestInit) => Reply | undefined) {
  const records = new Map<string, Record<string, unknown>[]>()
  const stored = (name: string) => records.get(name) ?? []
  let next = 1
  const fetch = async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input)
    const forced = override?.(url, init)
    if (forced) return json(forced.body, forced.status)
    // Two requests in flight interleave here, as they would on the network.
    await Promise.resolve()
    const name = decodeURIComponent(url.slice(`${API}/collections/`.length).split("/")[0])
    const method = init.method ?? "GET"
    if (method === "GET") return json({ items: stored(name) })
    if (method === "POST") {
      const values = JSON.parse(String(init.body)) as Record<string, unknown>
      for (const field of UNIQUE) {
        if (values[field] === undefined) continue
        if (stored(name).some((record) => record[field] === values[field])) {
          // The gateway names the field, never the value.
          return json({ message: `This ${name} record already has that ${field}.`, code: "unique", field }, 409)
        }
      }
      const record = { id: `r${next++}`, ...values }
      records.set(name, [...stored(name), record])
      return json(record, 201)
    }
    return json({ message: "Not found." }, 404)
  }
  return { fetch, stored }
}

const ENTRY: SiteFile = { path: "entry.ts", content: 'export * from "@/server/data";\n' }

function loadData(fetch: unknown, plan: SitePlan = PLAN) {
  return loadSiteModule(
    [...generatedSiteFiles(plan), ENTRY],
    "entry.ts",
    { "server-only": {}, zod: zodModule, "@/lib/env": { env: { APPXPROMPT_SERVER_KEY: "server-key" } }, ...SITE_HTTP_EXTERNALS },
    { fetch, AbortSignal },
  ).data
}

function setup(options: { source?: "preview" | "live" } = {}) {
  const deferred: (() => Promise<void>)[] = []
  const config: ServerKitConfig = {
    messages: MESSAGES,
    secrets: () => [],
    allowedHosts: () => [],
    internalSecret: () => "i",
    appUrl: () => "https://app.test",
    projectId: () => "P",
    serverKey: () => "server-key",
    trustForwardedFor: false,
    source: options.source ?? "preview",
    defer: (work) => {
      deferred.push(work)
    },
    rethrow: unstable_rethrow,
    fetch: (async () => new Response(null, { status: 204 })) as typeof fetch,
  }
  return { kit: createServerKit(config), deferred }
}

const Schema = z.object({
  serviceId: z.string(),
  date: z.string(),
  time: z.string(),
  name: z.string(),
  email: z.string(),
})

function bookReq(key: string, time = "09:00", extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return new Request(`https://${HOST}/api/book`, {
    method: "POST",
    headers: { host: HOST, "content-type": "application/json", "idempotency-key": key, ...headers },
    body: JSON.stringify({ serviceId: "assessment", date: "2026-12-07", time, name: "Aisha", email: "aisha@example.com", ...extra }),
  })
}

type Data = ReturnType<typeof loadData>

/** The booking route a builder writes: one booking per key, its slot unique. */
function bookingRoute(kit: ReturnType<typeof setup>["kit"], data: Data, read: "json" | "form" = "json") {
  return kit.route(async (request) => {
    const booking =
      read === "json"
        ? await kit.readJson(request, Schema)
        : await kit.readForm(request, Schema, { bucket: "booking", limit: 5, windowSeconds: 600 })
    const values = { ...booking, slot: `${booking.date}T${booking.time}` }
    const { record } = await data.asCaller(request).collection("bookings").insertOnce(values, kit.idempotencyKeyOf(request))
    return kit.ok(record)
  })
}

const spies: ReturnType<typeof vi.spyOn>[] = []
beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appx.test/")
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}))
  }
})
afterAll(() => {
  vi.unstubAllEnvs()
  for (const spy of spies) spy.mockRestore()
})

describe("route: Phase 5's data errors and idempotent creates", () => {
  it("a double-clicked booking makes one record and both answers return it", async () => {
    const fake = fakeGateway()
    const data = loadData(fake.fetch)
    const { kit } = setup()
    const POST = bookingRoute(kit, data)
    const [a, b] = await Promise.all([POST(bookReq(KEY), {}), POST(bookReq(KEY), {})])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(fake.stored("bookings")).toHaveLength(1)
    const [first, second] = [await a.json(), await b.json()]
    expect(first.id).toBe(second.id)
    expect(first.id).toBe(fake.stored("bookings")[0].id)
  })

  it("another visitor taking the same slot gets conflict with a plain message", async () => {
    const fake = fakeGateway()
    const data = loadData(fake.fetch)
    const { kit } = setup()
    const POST = bookingRoute(kit, data)
    expect((await POST(bookReq(KEY), {})).status).toBe(200)
    const response = await POST(bookReq(OTHER_KEY), {})
    expect(response.status).toBe(409)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ error: { code: "conflict", message: MESSAGES.taken, field: "slot" } })
    expect(text).not.toContain("2026-12-07")
    expect(text).not.toContain("09:00")
    expect(fake.stored("bookings")).toHaveLength(1)
  })

  it("refuses a repeated key with different details", async () => {
    const fake = fakeGateway()
    const data = loadData(fake.fetch)
    const { kit } = setup()
    const POST = bookingRoute(kit, data)
    expect((await POST(bookReq(KEY, "09:00"), {})).status).toBe(200)
    const response = await POST(bookReq(KEY, "10:00"), {})
    expect(response.status).toBe(409)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ error: { code: "conflict", message: COPY.keyReused, field: "idempotencyKey" } })
    // The stored booking is never sent back.
    const stored = fake.stored("bookings")
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ time: "09:00" })
    expect(text).not.toContain(String(stored[0].id))
    expect(text).not.toContain("09:00")
    expect(text).not.toContain("aisha@example.com")
  })

  it("maps BackendNotConnected to not_connected for the backend", async () => {
    const fake = fakeGateway()
    const data = loadData(fake.fetch, { ...PLAN, backend: undefined })
    const { kit } = setup()
    const response = await bookingRoute(kit, data)(bookReq(KEY), {})
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: { code: "not_connected", message: MESSAGES.notConnected, service: "backend" } })
  })

  it("maps SignInRequired and RecordInputError", async () => {
    const signIn = fakeGateway(() => ({ status: 401, body: { message: "Unauthorized" } }))
    const { kit } = setup()
    const asCaller = await bookingRoute(kit, loadData(signIn.fetch))(bookReq(KEY), {})
    expect(asCaller.status).toBe(401)
    expect(await asCaller.json()).toEqual({ error: { code: "sign_in", message: MESSAGES.signIn } })
    // The kit's own SignInRequired answers the same.
    const own = await kit.route(async () => {
      throw new SignInRequired()
    })(bookReq(KEY), {})
    expect([own.status, await own.json()]).toEqual([401, { error: { code: "sign_in", message: MESSAGES.signIn } }])

    const refused = fakeGateway((_, init) =>
      init.method === "POST" ? { status: 400, body: { message: "Please check time: Invalid input" } } : undefined,
    )
    const input = await bookingRoute(kit, loadData(refused.fetch))(bookReq(KEY), {})
    expect(input.status).toBe(400)
    expect(await input.json()).toEqual({ error: { code: "bad_request", message: "Please check time: Invalid input" } })
  })

  it("answers the gateway's 429 as unavailable with tooMany, never as a reported 500", async () => {
    for (const source of ["preview", "live"] as const) {
      const busy = fakeGateway(() => ({ status: 429, body: { message: "Too many requests. Try again in a minute." } }))
      const { kit, deferred } = setup({ source })
      const response = await bookingRoute(kit, loadData(busy.fetch))(bookReq(KEY), {})
      expect(response.status, source).toBe(503)
      expect(await response.json(), source).toEqual({ error: { code: "unavailable", message: MESSAGES.tooMany } })
      // Live, only failures are reported, and a busy backend isn't the site's to fix.
      expect(deferred, source).toHaveLength(source === "preview" ? 1 : 0)
    }
    const { kit } = setup()
    const busy = fakeGateway(() => ({ status: 429, body: {} }))
    const error = await loadData(busy.fetch).asApp().collection("bookings").list().catch((e: unknown) => e)
    const answered = kit.jsonError(error)
    expect([answered.status, await answered.json()]).toEqual([503, { error: { code: "unavailable", message: MESSAGES.tooMany } }])
  })

  it("names the gateway's 429 BackendBusy, which the kit matches by name", async () => {
    const busy = fakeGateway(() => ({ status: 429, body: {} }))
    const error = await loadData(busy.fetch).asApp().collection("bookings").list().catch((e: unknown) => e)
    expect(error).toMatchObject({ name: "BackendBusy", status: 429, message: COPY.unreachable })
    const { kit } = setup()
    for (const thrown of [
      Object.assign(new Error("Busy."), { name: "BackendBusy" }),
      // What sites generated before BackendBusy throw.
      new Error("The backend answered 429"),
    ]) {
      const answered = kit.jsonError(thrown)
      expect([answered.status, await answered.json()]).toEqual([503, { error: { code: "unavailable", message: MESSAGES.tooMany } }])
    }
  })

  it("answers a booking whose honeypot is filled with silent success", async () => {
    const fake = fakeGateway()
    const { kit } = setup()
    const POST = bookingRoute(kit, loadData(fake.fetch), "form")
    const response = await POST(bookReq(KEY, "09:00", { website: "https://spam.example" }), {})
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(fake.stored("bookings")).toHaveLength(0)
    // A person's empty honeypot books as usual.
    const person = await POST(bookReq(OTHER_KEY, "10:00", { website: "" }), {})
    expect(person.status).toBe(200)
    expect(fake.stored("bookings")).toHaveLength(1)
    expect(fake.stored("bookings")[0]).not.toHaveProperty("website")
  })
})
