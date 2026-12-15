import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SITE_BACKEND_COPY } from "@/lib/generated-site/generate/backend"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteOwnerFiles } from "@/lib/generated-site/owner-files"
import { GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { SitePlan } from "@/lib/site-protocol"

import { loadSiteModule } from "./load"
import { SITE_HTTP_EXTERNALS } from "./site-http"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const plan: SitePlan = SITE_PLAN_FIXTURE
const COPY = SITE_BACKEND_COPY.en
const SITE = "https://site.test"
const LIST_ROUTE = "app/api/appx/admin/[collection]/route.ts"
const ONE_ROUTE = "app/api/appx/admin/[collection]/[id]/route.ts"

// server/data.ts's errors, as jsonError tells them apart: by name.
class BackendNotConnected extends Error {
  constructor() {
    super(COPY.needsBackend)
    this.name = "BackendNotConnected"
  }
}
class RecordConflictError extends Error {
  field?: string
  constructor(message: string, field?: string) {
    super(message)
    this.name = "RecordConflictError"
    this.field = field
  }
}
class RecordInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RecordInputError"
  }
}
class SignInRequired extends Error {
  constructor() {
    super(COPY.signInRequired)
    this.name = "SignInRequired"
  }
}

const BOOKING = { id: "b1", serviceId: "assessment", date: "2026-12-14", time: "09:00", name: "Ana", email: "a@b.c" }

let collection: Record<string, ReturnType<typeof vi.fn>>
let asApp: ReturnType<typeof vi.fn>
let asCaller: ReturnType<typeof vi.fn>
let requireOwner: ReturnType<typeof vi.fn>
let denied: Response | null

beforeEach(() => {
  denied = null
  collection = {
    list: vi.fn(async () => [BOOKING]),
    get: vi.fn(async () => BOOKING),
    insert: vi.fn(async (values: Record<string, unknown>) => ({ ...values, id: "b2" })),
    update: vi.fn(async (id: string, changes: Record<string, unknown>) => ({ ...BOOKING, ...changes, id })),
    remove: vi.fn(async () => {}),
    insertOnce: vi.fn(),
  }
  const named = vi.fn(() => collection)
  asApp = vi.fn(() => ({ collection: named }))
  asCaller = vi.fn(() => ({ collection: named }))
  requireOwner = vi.fn(async () => denied)
})

afterEach(() => {
  vi.restoreAllMocks()
})

let http: Record<string, any>

function load(path: string, p: SitePlan = plan) {
  const files = generatedSiteFiles(p)
  // Phase 2's own server/http.ts, the one the routes answer through.
  http = loadSiteModule(files, "server/http.ts", { "server-only": {}, "@/lib/env": { env: {} }, ...SITE_HTTP_EXTERNALS })
  return loadSiteModule(files, path, {
    "server-only": {},
    "@/server/owner": { requireOwner },
    "@/server/data": { data: { asApp, asCaller }, BackendNotConnected, RecordConflictError, RecordInputError, SignInRequired },
    "@/server/http": http,
  })
}

const listRoute = (p?: SitePlan) => load(LIST_ROUTE, p)
const oneRoute = (p?: SitePlan) => load(ONE_ROUTE, p)

function request(method: string, path: string, body?: string) {
  return new Request(`${SITE}/api/appx/admin/${path}`, {
    method,
    headers: { origin: SITE, host: "site.test", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body,
  })
}

const listParams = (name: string) => ({ params: Promise.resolve({ collection: name }) })
const oneParams = (name: string, id: string) => ({ params: Promise.resolve({ collection: name, id }) })

function file(files: SiteFile[], path: string): string {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

const dataCalls = () => asApp.mock.calls.length + asCaller.mock.calls.length

/** Every handler, called for `name` (and `id`), with a body that would otherwise be accepted. */
function everyHandler(name: string, id = "b1") {
  const list = listRoute()
  const one = oneRoute()
  return [
    () => list.GET(request("GET", name), listParams(name)),
    () => list.POST(request("POST", name, JSON.stringify({ name: "Ana" })), listParams(name)),
    () => one.PATCH(request("PATCH", `${name}/${id}`, JSON.stringify({ time: "10:00" })), oneParams(name, id)),
    () => one.DELETE(request("DELETE", `${name}/${id}`), oneParams(name, id)),
  ]
}

describe("the admin data routes", () => {
  it("refuses everything without the owner", async () => {
    for (const handler of everyHandler("bookings")) {
      denied = new Response(JSON.stringify({ error: { code: "owner_required", message: COPY.ownerRequired } }), {
        status: 401,
        headers: { "cache-control": "no-store" },
      })
      const response = await handler()
      expect(response).toBe(denied)
      expect(response.status).toBe(401)
    }
    expect(requireOwner).toHaveBeenCalledTimes(4)
    expect(dataCalls()).toBe(0)
  })

  it("asks requireOwner before it looks at the collection or the body", async () => {
    denied = new Response(null, { status: 403 })
    const list = listRoute()
    const asked = request("POST", "users", "[1]")
    expect(await list.POST(asked, listParams("users"))).toBe(denied)
    expect(requireOwner).toHaveBeenCalledWith(asked)
    expect(asked.bodyUsed).toBe(false)
  })

  it("lists every record in app mode for the owner", async () => {
    const response = await listRoute().GET(request("GET", "bookings"), listParams("bookings"))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ items: [BOOKING] })
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(asApp).toHaveBeenCalled()
    expect(asCaller).not.toHaveBeenCalled()
    expect(asApp.mock.results[0].value.collection).toHaveBeenCalledWith("bookings")
    expect(collection.list).toHaveBeenCalledTimes(1)
  })

  it("adds a record and answers 201 with it", async () => {
    const values = { serviceId: "assessment", date: "2026-12-15", time: "11:00", name: "Bo", email: "b@c.d" }
    const response = await listRoute().POST(request("POST", "bookings", JSON.stringify(values)), listParams("bookings"))
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ ...values, id: "b2" })
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(collection.insert).toHaveBeenCalledWith(values)
  })

  it("changes a record, or answers 404 not_found when there's none", async () => {
    const one = oneRoute()
    const changed = await one.PATCH(request("PATCH", "bookings/b1", JSON.stringify({ time: "10:00" })), oneParams("bookings", "b1"))
    expect(changed.status).toBe(200)
    expect(await changed.json()).toEqual({ ...BOOKING, time: "10:00" })
    expect(changed.headers.get("cache-control")).toBe("no-store")
    expect(collection.update).toHaveBeenCalledWith("b1", { time: "10:00" })

    collection.update.mockResolvedValueOnce(null)
    const missing = await one.PATCH(request("PATCH", "bookings/gone", JSON.stringify({ time: "10:00" })), oneParams("bookings", "gone"))
    expect(missing.status).toBe(404)
    expect((await missing.json()).error.code).toBe("not_found")
    expect(missing.headers.get("cache-control")).toBe("no-store")
  })

  it("removes a record and answers { ok: true }", async () => {
    const response = await oneRoute().DELETE(request("DELETE", "bookings/b1"), oneParams("bookings", "b1"))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(collection.remove).toHaveBeenCalledWith("b1")
  })

  it("404s a collection the plan doesn't have", async () => {
    for (const name of ["users", "__proto__", "constructor", "toString", "hasOwnProperty", "Bookings", ""]) {
      for (const handler of everyHandler(name)) {
        const response = await handler()
        expect(response.status, name).toBe(404)
        const body = await response.json()
        expect(body.error.code, name).toBe("not_found")
        expect(body.error.message).toBe(COPY.notFound)
        expect(response.headers.get("cache-control")).toBe("no-store")
      }
    }
    expect(dataCalls()).toBe(0)
  })

  it("404s an id no record can have, without asking the backend", async () => {
    for (const id of ["", ".", ".."]) {
      const one = oneRoute()
      for (const response of [
        await one.PATCH(request("PATCH", "bookings/x", JSON.stringify({ time: "10:00" })), oneParams("bookings", id)),
        await one.DELETE(request("DELETE", "bookings/x"), oneParams("bookings", id)),
      ]) {
        expect(response.status, JSON.stringify(id)).toBe(404)
        expect((await response.json()).error.code).toBe("not_found")
      }
    }
    expect(dataCalls()).toBe(0)
  })

  it("answers 409 conflict when a slot was just taken", async () => {
    collection.insert.mockRejectedValueOnce(new RecordConflictError("That time was just booked.", "time"))
    const response = await listRoute().POST(request("POST", "bookings", JSON.stringify({ time: "09:00" })), listParams("bookings"))
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.error).toEqual({ code: "conflict", message: "That time was just booked.", field: "time" })
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("answers 503 not_connected before CloudHike is set up", async () => {
    collection.list.mockRejectedValueOnce(new BackendNotConnected())
    const response = await listRoute().GET(request("GET", "bookings"), listParams("bookings"))
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.error.code).toBe("not_connected")
    expect(body.error.message).toBe(COPY.needsBackend)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("answers 400 with the backend's message for values it refuses", async () => {
    collection.update.mockRejectedValueOnce(new RecordInputError("Please give a time."))
    const response = await oneRoute().PATCH(request("PATCH", "bookings/b1", JSON.stringify({ time: "" })), oneParams("bookings", "b1"))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toEqual({ code: "bad_request", message: "Please give a time." })
  })

  it("answers 400 for a body that isn't an object", async () => {
    for (const body of ["[1]", "null", '"text"', "3", "not json", ""]) {
      const list = listRoute()
      const one = oneRoute()
      for (const response of [
        await list.POST(request("POST", "bookings", body), listParams("bookings")),
        await one.PATCH(request("PATCH", "bookings/b1", body), oneParams("bookings", "b1")),
      ]) {
        expect(response.status, body).toBe(400)
        const answer = await response.json()
        expect(answer.error.code).toBe("bad_request")
        expect(answer.error.message).toBe(COPY.badRecord)
        expect(response.headers.get("cache-control")).toBe("no-store")
      }
    }
    expect(collection.insert).not.toHaveBeenCalled()
    expect(collection.update).not.toHaveBeenCalled()
  })

  it("answers 503 unavailable for anything else, logging only its name and the collection", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    collection.insert.mockRejectedValueOnce(new TypeError("secret detail a@b.c"))
    const response = await listRoute().POST(
      request("POST", "bookings", JSON.stringify({ email: "private@b.c" })),
      listParams("bookings"),
    )
    expect(response.status).toBe(503)
    expect((await response.json()).error).toEqual({ code: "unavailable", message: COPY.unreachable })
    expect(response.headers.get("cache-control")).toBe("no-store")
    const logged = errors.mock.calls.flat().map(String).join(" ")
    expect(logged).toContain("TypeError")
    expect(logged).toContain("bookings")
    expect(logged).not.toContain("secret")
    expect(logged).not.toContain("private@b.c")
  })

  it("answers server/data.ts's HttpErrors and any other named error as jsonError does", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    const list = listRoute()
    collection.list.mockRejectedValueOnce(new http.HttpError("unavailable", COPY.unreachable))
    const unreachable = await list.GET(request("GET", "bookings"), listParams("bookings"))
    expect(unreachable.status).toBe(503)
    expect((await unreachable.json()).error).toEqual({ code: "unavailable", message: COPY.unreachable })
    expect(unreachable.headers.get("cache-control")).toBe("no-store")

    collection.list.mockRejectedValueOnce(new SignInRequired())
    const signIn = await list.GET(request("GET", "bookings"), listParams("bookings"))
    expect(signIn.status).toBe(401)
    expect((await signIn.json()).error.code).toBe("sign_in")
    expect(errors).not.toHaveBeenCalled()
  })

  it("only has the methods the admin uses, so Next answers the rest with 405", () => {
    expect(Object.keys(listRoute()).sort()).toEqual(["GET", "POST"])
    expect(Object.keys(oneRoute()).sort()).toEqual(["DELETE", "PATCH"])
  })

  it("speaks the site's language", async () => {
    const ar = { ...plan, locale: "ar" } as SitePlan
    const response = await listRoute(ar).GET(request("GET", "users"), listParams("users"))
    expect((await response.json()).error.message).toBe(SITE_BACKEND_COPY.ar.notFound)
    const bad = await listRoute(ar).POST(request("POST", "bookings", "[1]"), listParams("bookings"))
    expect((await bad.json()).error.message).toBe(SITE_BACKEND_COPY.ar.badRecord)
  })

  it("know only the plan's collections", () => {
    const source = file(siteOwnerFiles(plan), LIST_ROUTE)
    expect(source).toContain('const ADMIN_COLLECTIONS: readonly string[] = ["services","bookings"];')
    const none = file(siteOwnerFiles({ ...plan, collections: [] }), LIST_ROUTE)
    expect(none).toContain("const ADMIN_COLLECTIONS: readonly string[] = [];")
  })

  it("call requireOwner first in every handler, and read data only in app mode", () => {
    for (const path of [LIST_ROUTE, ONE_ROUTE]) {
      const source = file(siteOwnerFiles(plan), path)
      const handlers = source.split(/export async function /).slice(1)
      expect(handlers.length, path).toBe(2)
      for (const handler of handlers) {
        const body = handler.slice(handler.indexOf("{", handler.indexOf(")")))
        expect(body.trimStart().split("\n")[1].trim(), path).toBe("const denied = await requireOwner(request);")
      }
      expect(source).toContain("data.asApp()")
      expect(source).not.toContain("asCaller")
      expect(source).not.toMatch(/process\.env/)
    }
  })
})

describe("useAdminCollection's file", () => {
  it("compiles admin.ts and points it at /api/appx/admin", () => {
    const files = generatedSiteFiles(plan)
    const source = file(files, "lib/backend/admin.ts")
    expect(source.startsWith('"use client";')).toBe(true)
    expect(source).toContain('"/api/appx/admin/"')
    expect(source).toContain('credentials: "same-origin"')
    expect(source).toContain("AbortSignal.timeout(TIMEOUT_MS)")
    expect(source).toContain("const TIMEOUT_MS = 15000;")
    expect(source).toContain("export function useAdminCollection")
    const react = { useCallback: vi.fn(), useEffect: vi.fn(), useSyncExternalStore: vi.fn() }
    const admin = loadSiteModule(files, "lib/backend/admin.ts", { react })
    expect(admin.useAdminCollection).toBeTypeOf("function")
  })

  it("are generated paths", () => {
    const paths = siteOwnerFiles(plan).map((f) => f.path)
    expect(paths).toEqual(expect.arrayContaining([LIST_ROUTE, ONE_ROUTE, "lib/backend/admin.ts"]))
    for (const path of paths) {
      expect(GENERATED_SITE_PATHS(path), path).toBe(true)
      expect(generatedSiteFiles(plan).map((g) => g.path)).toContain(path)
    }
  })

  it("has the admin copy in both languages", () => {
    for (const key of ["notFound", "badRecord"] as const) {
      expect(SITE_BACKEND_COPY.en[key].trim()).not.toBe("")
      expect(SITE_BACKEND_COPY.ar[key].trim()).not.toBe("")
    }
  })
})
