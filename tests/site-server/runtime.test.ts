import { createHash, createHmac } from "node:crypto"
import { notFound, redirect, unstable_rethrow } from "next/navigation"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { siteHttpFile } from "@/lib/generated-site/generate/server"
import { DIAGNOSTIC_HEADER, decodeDiagnostic } from "@/site-template/lib/appx-server/diagnostic"
import {
  BadRequest,
  Conflict,
  Forbidden,
  RateLimited,
  SITE_ERROR_STATUS,
  ServiceNotConnected,
  SignInRequired,
  SiteError,
} from "@/site-template/lib/appx-server/errors"
import { createServerKit, DRY_RUN_HEADER, type ServerKitConfig, UNSIGNED_EVENT } from "@/site-template/lib/appx-server/runtime"
import { createScrubber } from "@/site-template/lib/appx-server/scrub"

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
const SECRET = "sk-live-SENTINEL1234567890abcd"
const KEY = "server-key-0123456789"
const HOST = "physio.appxprompt.com"
const IP = "203.0.113.7"

type Reply = Response | "hang" | Error
type Options = {
  secrets?: string[]
  allowedHosts?: string[]
  internal?: string
  source?: "preview" | "live"
  reply?: (url: string, init: RequestInit) => Reply | undefined
  callLimitMs?: number
  trustForwardedFor?: boolean
  rethrow?: ServerKitConfig["rethrow"]
}

function hang(signal: AbortSignal | null | undefined) {
  return new Promise<Response>((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason))
  })
}

function setup(options: Options = {}) {
  const deferred: (() => Promise<void>)[] = []
  const calls: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, init })
    const reply = options.reply?.(url, init) ?? new Response(null, { status: 204 })
    if (reply === "hang") return hang(init.signal)
    if (reply instanceof Error) throw reply
    return reply
  }) as typeof fetch
  const kit = createServerKit({
    messages: MESSAGES,
    secrets: () => options.secrets ?? [],
    allowedHosts: () => options.allowedHosts ?? [],
    internalSecret: () => options.internal,
    appUrl: () => "https://app.test",
    projectId: () => "P",
    serverKey: () => KEY,
    trustForwardedFor: options.trustForwardedFor ?? false,
    source: options.source ?? "preview",
    defer: (work) => {
      deferred.push(work)
    },
    rethrow: options.rethrow ?? unstable_rethrow,
    fetch: fetchImpl,
    callLimitMs: options.callLimitMs,
  })
  const flush = async () => {
    for (const work of deferred.splice(0)) await work()
  }
  const to = (path: string) => calls.filter((call) => call.url.endsWith(path))
  return { kit, deferred, calls, flush, to }
}

function req(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Request(`https://${HOST}${path}`, {
    method: init.method ?? "POST",
    headers: { host: HOST, ...init.headers },
    body: init.body,
  })
}

function jsonReq(path: string, body: unknown, headers: Record<string, string> = {}) {
  return req(path, { headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })
}

const INTERNAL = { "x-appxprompt-internal": "i" }

function diagnosticOf(response: Response) {
  return decodeDiagnostic(response.headers.get(DIAGNOSTIC_HEADER))!
}

const spies: ReturnType<typeof vi.spyOn>[] = []
beforeAll(() => {
  for (const method of ["log", "info", "warn", "error", "debug", "trace", "dir", "table"] as const) {
    spies.push(vi.spyOn(console, method).mockImplementation(() => {}))
  }
})
afterAll(() => {
  for (const spy of spies) spy.mockRestore()
})

describe("route: errors and scrubbing", () => {
  it("answers a thrown error generically, with a scrubbed diagnostic only for internal calls", async () => {
    const { kit } = setup({ secrets: [SECRET], allowedHosts: ["api.openai.com"], internal: "i", source: "preview" })
    const POST = kit.route(async () => {
      throw new Error(`bad key ${SECRET} at https://api.openai.com/v1?key=x`)
    })
    const res = await POST(req("/api/chat", { headers: INTERNAL }), {})
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: { code: "unavailable", message: MESSAGES.failed } })
    const d = diagnosticOf(res)
    expect(d.thrown!.message).not.toContain("SENTINEL")
    expect(d.thrown!.message).toContain("api.openai.com")
    expect(d.thrown!.message).not.toContain("key=x")
    expect((await POST(req("/api/chat"), {})).headers.get(DIAGNOSTIC_HEADER)).toBeNull()
  })

  it("never treats an empty or unset internal secret, or a wrong one, as internal", async () => {
    for (const internal of [undefined, ""]) {
      const { kit } = setup({ internal })
      const POST = kit.route(async () => kit.ok({}))
      expect((await POST(req("/api/x", { headers: { "x-appxprompt-internal": "" } }), {})).headers.get(DIAGNOSTIC_HEADER)).toBeNull()
    }
    const { kit } = setup({ internal: "secret-one" })
    const POST = kit.route(async () => kit.ok({}))
    for (const sent of ["secret-two", "secret-on", "secret-one!"]) {
      expect((await POST(req("/api/x", { headers: { "x-appxprompt-internal": sent } }), {})).headers.get(DIAGNOSTIC_HEADER)).toBeNull()
    }
    expect((await POST(req("/api/x", { headers: { "x-appxprompt-internal": "secret-one" } }), {})).headers.get(DIAGNOSTIC_HEADER)).not.toBeNull()
  })

  const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIVATE KEY-----"
  const URLISH = "p@ss/w+rd=Secret123"
  const hex = (text: string) => Buffer.from(text).toString("hex")
  it.each([
    ["raw", SECRET, SECRET],
    ["base64", SECRET, Buffer.from(SECRET).toString("base64")],
    ["base64url", SECRET, Buffer.from(SECRET).toString("base64url")],
    ["hex", SECRET, hex(SECRET)],
    ["url", URLISH, encodeURIComponent(URLISH)],
    ["pem line", PEM, "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw"],
  ])("blocks an answer carrying the secret as %s", async (_form, secret, carried) => {
    const { kit } = setup({ secrets: [secret] })
    const POST = kit.route(async () => kit.ok({ value: `here: ${carried}` }))
    const res = await POST(req("/api/x"), {})
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: { code: "unavailable", message: MESSAGES.failed } })
  })

  it("passes PEM armour and other lines that aren't secret, but still blocks a body line", async () => {
    const pem = `-----BEGIN PRIVATE KEY-----\n\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\nab\n-----END PRIVATE KEY-----`
    const { kit } = setup({ secrets: [pem] })
    for (const harmless of ["-----BEGIN PRIVATE KEY-----", "-----END PRIVATE KEY-----", "ab"]) {
      const res = await kit.route(async () => kit.ok({ value: harmless }))(req("/api/x"), {})
      expect([harmless, res.status]).toEqual([harmless, 200])
    }
    const leaked = await kit.route(async () => kit.ok({ value: "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw" }))(req("/api/x"), {})
    expect(leaked.status).toBe(500)
    const scrubber = createScrubber([pem])
    expect(scrubber.scrubText("-----BEGIN PRIVATE KEY----- MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw")).toBe("-----BEGIN PRIVATE KEY----- [hidden]")
  })

  it("blocks a header carrying a secret, and passes a clean answer with its own diagnostic header removed", async () => {
    const { kit } = setup({ secrets: [SECRET] })
    const leaky = kit.route(async () => new Response("{}", { headers: { "x-debug": SECRET } }))
    expect((await leaky(req("/api/x"), {})).status).toBe(500)
    const clean = kit.route(async () => new Response('{"hello":1}', { status: 201, headers: { "x-own": "yes", [DIAGNOSTIC_HEADER]: "forged" } }))
    const res = await clean(req("/api/x"), {})
    expect(res.status).toBe(201)
    expect(res.headers.get("x-own")).toBe("yes")
    expect(res.headers.get(DIAGNOSTIC_HEADER)).toBeNull()
    expect(await res.json()).toEqual({ hello: 1 })
  })

  it("refuses an answer that isn't a Response or is over 1 MB", async () => {
    const { kit } = setup({ internal: "i" })
    const notResponse = kit.route((async () => ({ ok: true })) as unknown as () => Promise<Response>)
    const big = kit.route(async () => new Response("x".repeat(1_048_577)))
    for (const POST of [notResponse, big]) {
      const res = await POST(req("/api/x", { headers: INTERNAL }), {})
      expect(res.status).toBe(500)
      expect((await res.json()).error.code).toBe("unavailable")
      expect(diagnosticOf(res).thrown?.name).toBe("AnswerRefused")
    }
  })

  it.each([
    [new ServiceNotConnected("openai"), 503, "not_connected", MESSAGES.notConnected],
    [new SignInRequired(), 401, "sign_in", MESSAGES.signIn],
    [new Forbidden(), 403, "forbidden", MESSAGES.forbidden],
    [new Conflict("slot"), 409, "conflict", MESSAGES.taken],
    [new RateLimited(30), 429, "rate_limited", MESSAGES.tooMany],
    [new BadRequest("Pick a time."), 400, "bad_request", "Pick a time."],
  ])("maps %o", async (error, status, code, message) => {
    const { kit } = setup()
    const POST = kit.route(async () => {
      throw error
    })
    const res = await POST(req("/api/x"), {})
    expect(res.status).toBe(status)
    const body = await res.json()
    expect(body.error).toMatchObject({ code, message })
    if (error instanceof RateLimited) expect(res.headers.get("retry-after")).toBe("30")
    if (error instanceof ServiceNotConnected) expect(body.error.service).toBe("openai")
    if (error instanceof Conflict) expect(body.error.field).toBe("slot")
  })

  it.each([
    ["a BadRequest message", () => new BadRequest(`Bad key ${SECRET}`)],
    ["an HttpError message", () => Object.assign(new Error(`Upstream said ${SECRET}`), { name: "HttpError", code: "unavailable" })],
    ["a SiteError message", () => new SiteError("conflict", `Taken by ${SECRET}`)],
    ["a Conflict field", () => new Conflict(SECRET)],
    ["a ServiceNotConnected service", () => new ServiceNotConnected(SECRET)],
  ])("never answers with a secret carried by %s", async (_label, make) => {
    const { kit } = setup({ secrets: [SECRET], internal: "i" })
    const POST = kit.route(async () => {
      throw make()
    })
    for (const headers of [{}, INTERNAL]) {
      const res = await POST(req("/api/x", { headers }), {})
      expect(res.status).toBe(500)
      const text = await res.text()
      expect(JSON.parse(text)).toEqual({ error: { code: "unavailable", message: MESSAGES.failed } })
      expect(text).not.toContain("SENTINEL")
      expect(JSON.stringify([...res.headers])).not.toContain("SENTINEL")
    }
    const d = diagnosticOf(await POST(req("/api/x", { headers: INTERNAL }), {}))
    expect(d.thrown).toBeDefined()
    expect(JSON.stringify(d)).not.toContain("SENTINEL")
  })

  it("answers a SiteError with an unknown code as an unexpected error", async () => {
    const { kit } = setup({ internal: "i" })
    const POST = kit.route(async () => {
      throw new SiteError("teapot" as never, "Short and stout")
    })
    const res = await POST(req("/api/x", { headers: INTERNAL }), {})
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: { code: "unavailable", message: MESSAGES.failed } })
    expect(diagnosticOf(res).thrown?.name).toBe("SiteError")
    const answered = kit.jsonError(new SiteError("teapot" as never, "Short and stout"))
    expect([answered.status, await answered.json()]).toEqual([500, { error: { code: "unavailable", message: MESSAGES.failed } }])
  })

  it("answers a ZodError with badInput", async () => {
    const { kit } = setup()
    const POST = kit.route(async () => {
      z.object({ name: z.string() }).parse({})
      return kit.ok({})
    })
    const res = await POST(req("/api/x"), {})
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: { code: "bad_request", message: MESSAGES.badInput } })
  })

  it("refuses a cross-origin POST without calling the handler", async () => {
    const { kit } = setup()
    const handler = vi.fn(async () => kit.ok({}))
    const POST = kit.route(handler)
    const res = await POST(req("/api/x", { headers: { origin: "https://evil.com" } }), {})
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe("forbidden")
    expect((await POST(req("/api/x", { headers: { origin: "null" } }), {})).status).toBe(403)
    expect(handler).not.toHaveBeenCalled()
    expect((await POST(req("/api/x", { headers: { origin: `https://${HOST}` } }), {})).status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it("refuses a declared body over 1 MB", async () => {
    const { kit } = setup()
    const handler = vi.fn(async () => kit.ok({}))
    const res = await kit.route(handler)(req("/api/x", { headers: { "content-length": "1048577" }, body: "x" }), {})
    expect(res.status).toBe(413)
    expect((await res.json()).error.code).toBe("bad_request")
    expect(handler).not.toHaveBeenCalled()
  })

  it("lets Next's redirect and notFound through", async () => {
    const { kit, deferred } = setup()
    const toThanks = kit.route(async () => redirect("/thanks"))
    const error = await toThanks(req("/api/x"), {}).catch((thrown: unknown) => thrown)
    expect((error as { digest?: string }).digest).toMatch(/^NEXT_REDIRECT/)
    const missing = kit.route(async () => notFound())
    const other = await missing(req("/api/x"), {}).catch((thrown: unknown) => thrown)
    expect((other as { digest?: string }).digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404")
    expect(deferred).toHaveLength(0)
  })

  it("stops a call at the limit", async () => {
    const { kit } = setup({ callLimitMs: 50 })
    const POST = kit.route(() => new Promise<Response>(() => {}))
    const res = await POST(req("/api/x"), {})
    expect(res.status).toBe(504)
    expect(await res.json()).toEqual({ error: { code: "unavailable", message: MESSAGES.tooLong } })
  })
})

describe("readJson, readText and idempotencyKeyOf", () => {
  const Schema = z.object({ name: z.string().min(1) })

  it("refuses text/plain in readJson", async () => {
    const { kit } = setup()
    const POST = kit.route(async (r) => kit.ok(await kit.readJson(r, Schema)))
    const res = await POST(req("/api/x", { headers: { "content-type": "text/plain" }, body: '{"name":"a"}' }), {})
    expect(res.status).toBe(400)
    expect((await res.json()).error.code).toBe("bad_request")
  })

  it("takes only application/json or a +json media type", async () => {
    const { kit } = setup()
    const POST = kit.route(async (r) => kit.ok(await kit.readJson(r, Schema)))
    const FormPOST = kit.route(async (r) => kit.ok(await kit.readForm(r, Schema, { bucket: "contact", limit: 5, windowSeconds: 600 })))
    const send = (handler: typeof POST, type: string) =>
      handler(req("/api/x", { headers: { "content-type": type }, body: '{"name":"a"}' }), {}).then((res) => res.status)
    for (const handler of [POST, FormPOST]) {
      for (const type of ["text/plain;charset=json", "text/json-ish", "application/jsonp", "multipart/form-data; boundary=json"]) {
        expect([type, await send(handler, type)]).toEqual([type, 400])
      }
      for (const type of ["application/json", " Application/JSON ; charset=utf-8", "application/ld+json"]) {
        expect([type, await send(handler, type)]).toEqual([type, 200])
      }
    }
  })

  it("answers bad JSON with badInput and a schema failure with its path", async () => {
    const { kit } = setup()
    const POST = kit.route(async (r) => kit.ok(await kit.readJson(r, Schema)))
    const bad = await POST(req("/api/x", { headers: { "content-type": "application/json" }, body: "{" }), {})
    expect(await bad.json()).toEqual({ error: { code: "bad_request", message: MESSAGES.badInput } })
    const wrong = await POST(jsonReq("/api/x", { name: "" }), {})
    expect(wrong.status).toBe(400)
    const message: string = (await wrong.json()).error.message
    expect(message).toMatch(/^name: /)
    expect(message.length).toBeLessThanOrEqual(200)
    expect(await (await POST(jsonReq("/api/x", { name: "Ann" }), {})).json()).toEqual({ name: "Ann" })
  })

  it("caps readText", async () => {
    const { kit } = setup()
    const POST = kit.route(async (r) => kit.ok({ text: await kit.readText(r, 4) }))
    expect((await POST(req("/api/x", { body: "hello" }), {})).status).toBe(400)
    expect(await (await POST(req("/api/x", { body: "hey" }), {})).json()).toEqual({ text: "hey" })
  })

  it("reads an idempotency key", async () => {
    const { kit } = setup()
    const POST = kit.route(async (r) => kit.ok({ key: kit.idempotencyKeyOf(r) }))
    const good = "abcdEFGH1234_-xy"
    expect(await (await POST(req("/api/x", { headers: { "idempotency-key": good } }), {})).json()).toEqual({ key: good })
    for (const key of ["short", "has space in it 123", "x".repeat(129)]) {
      expect((await POST(req("/api/x", { headers: { "idempotency-key": key } }), {})).status).toBe(400)
    }
    expect((await POST(req("/api/x"), {})).status).toBe(400)
  })
})

describe("serverFetch", () => {
  it("blocks an unlisted host and a redirect to one", async () => {
    const { kit, calls } = setup({
      internal: "i",
      allowedHosts: ["api.openai.com"],
      reply: (url) => (url.startsWith("https://api.openai.com") ? new Response(null, { status: 302, headers: { location: "https://evil.com/steal" } }) : undefined),
    })
    const direct = kit.route(async () => kit.ok(await kit.serverFetch("https://evil.com/x")))
    const res = await direct(req("/api/x", { headers: INTERNAL }), {})
    expect(res.status).toBe(500)
    expect(diagnosticOf(res).fetches).toEqual([expect.objectContaining({ host: "evil.com", error: "blocked" })])
    expect(calls).toHaveLength(0)

    const redirected = kit.route(async () => kit.ok(await kit.serverFetch("https://api.openai.com/v1")))
    const second = await redirected(req("/api/x", { headers: INTERNAL }), {})
    expect(second.status).toBe(500)
    expect(diagnosticOf(second).fetches).toEqual([expect.objectContaining({ host: "evil.com", error: "blocked" })])
    expect(calls.map((call) => call.url)).toEqual(["https://api.openai.com/v1"])

    const plain = kit.route(async () => kit.ok(await kit.serverFetch("http://api.openai.com/v1")))
    expect((await plain(req("/api/x"), {})).status).toBe(500)
  })

  it("keeps the caller's headers on a redirect within the same host", async () => {
    const { kit, calls } = setup({
      allowedHosts: ["a.example.com"],
      reply: (url) =>
        url.endsWith("/start") ? new Response(null, { status: 307, headers: { location: "/next" } }) : new Response("done", { status: 200 }),
    })
    const POST = kit.route(async () => kit.ok({ text: await (await kit.serverFetch("https://a.example.com/start", { headers: { "x-api-key": "k-123" } })).text() }))
    expect(await (await POST(req("/api/x"), {})).json()).toEqual({ text: "done" })
    expect(calls.map((call) => new Headers(call.init.headers).get("x-api-key"))).toEqual(["k-123", "k-123"])
  })

  it("follows an allowed redirect, dropping every caller header across hosts", async () => {
    const { kit, calls } = setup({
      internal: "i",
      allowedHosts: ["a.example.com", "b.example.com"],
      reply: (url) =>
        url.startsWith("https://a.example.com")
          ? new Response(null, { status: 307, headers: { location: "https://b.example.com/next" } })
          : new Response("done", { status: 200 }),
    })
    const POST = kit.route(async () => {
      const answer = await kit.serverFetch("https://a.example.com/start", {
        headers: { authorization: "Bearer t", "x-api-key": "k-123", cookie: "c=1", "x-other": "1" },
      })
      return kit.ok({ text: await answer.text() })
    })
    const res = await POST(req("/api/x", { headers: INTERNAL }), {})
    expect(await res.json()).toEqual({ text: "done" })
    expect(calls.map((call) => call.url)).toEqual(["https://a.example.com/start", "https://b.example.com/next"])
    expect(new Headers(calls[0].init.headers).get("x-api-key")).toBe("k-123")
    expect([...new Headers(calls[1].init.headers)]).toEqual([])
    expect(calls.every((call) => call.init.redirect === "manual")).toBe(true)
    expect(diagnosticOf(res).fetches).toEqual([expect.objectContaining({ host: "a.example.com", status: 200 })])
  })

  it("times out a slow outside call", async () => {
    const { kit } = setup({ internal: "i", allowedHosts: ["slow.example.com"], reply: () => "hang" })
    let failure: unknown
    const POST = kit.route(async () => {
      failure = await kit.serverFetch("https://slow.example.com/x", { timeoutMs: 20 }).catch((error: unknown) => error)
      return kit.ok({})
    })
    const res = await POST(req("/api/x", { headers: INTERNAL }), {})
    expect(failure).toBeInstanceOf(Error)
    expect(diagnosticOf(res).fetches).toEqual([expect.objectContaining({ host: "slow.example.com", error: "timeout" })])
  })

  it("marks a call still running at the limit as timed out", async () => {
    const { kit } = setup({ internal: "i", allowedHosts: ["slow.example.com"], reply: () => "hang", callLimitMs: 50 })
    const POST = kit.route(async () => kit.ok(await kit.serverFetch("https://slow.example.com/x")))
    const res = await POST(req("/api/x", { headers: INTERNAL }), {})
    expect(res.status).toBe(504)
    expect(diagnosticOf(res).fetches).toEqual([expect.objectContaining({ error: "timeout" })])
  })
})

describe("readForm", () => {
  const Schema = z.strictObject({ email: z.string() })
  const limit = { bucket: "contact", limit: 5, windowSeconds: 600 }
  const form = (kit: ReturnType<typeof setup>["kit"], handler = vi.fn()) =>
    kit.route(async (r) => {
      const value = await kit.readForm(r, Schema, limit)
      handler(value)
      return kit.ok({ sent: true })
    })

  it("answers a filled honeypot with silent success and no report", async () => {
    const { kit, deferred } = setup()
    const handler = vi.fn()
    const res = await form(kit, handler)(jsonReq("/api/contact", { email: "a@b.c", website: "https://spam.example" }), {})
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(handler).not.toHaveBeenCalled()
    expect(deferred).toHaveLength(0)
  })

  it("drops an empty honeypot before the schema", async () => {
    const { kit } = setup()
    const handler = vi.fn()
    const res = await form(kit, handler)(jsonReq("/api/contact", { email: "a@b.c", website: "" }), {})
    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalledWith({ email: "a@b.c" })
  })

  it("shows a project-wide limiter refusal as the site being busy, and the visitor's own refusal as tooMany", async () => {
    const projectWide = setup({
      reply: (url) => (url.endsWith("/site-limit") ? Response.json({ busy: true }, { status: 429, headers: { "retry-after": "60" } }) : undefined),
    })
    const busy = await form(projectWide.kit)(jsonReq("/api/contact", { email: "a@b.c" }, { "x-real-ip": IP }), {})
    expect(busy.status).toBe(429)
    const busyBody = (await busy.json()) as { error: { message: string } }
    expect(busyBody.error.message).toBe(MESSAGES.busy)
    expect(busyBody.error.message).not.toBe(MESSAGES.tooMany)

    const own = setup({
      reply: (url) => (url.endsWith("/site-limit") ? Response.json({ allowed: false, retryAfterSeconds: 42 }) : undefined),
    })
    const personal = await form(own.kit)(jsonReq("/api/contact", { email: "a@b.c" }, { "x-real-ip": IP }), {})
    expect((await personal.json()) as { error: { message: string } }).toEqual({ error: { code: "rate_limited", message: MESSAGES.tooMany } })
  })

  it("rate-limits a form", async () => {
    const { kit, to } = setup({ reply: (url) => (url.endsWith("/site-limit") ? Response.json({ allowed: false, retryAfterSeconds: 42 }) : undefined) })
    const handler = vi.fn()
    const res = await form(kit, handler)(jsonReq("/api/contact", { email: "a@b.c" }, { "x-real-ip": IP }), {})
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe("42")
    expect(await res.json()).toEqual({ error: { code: "rate_limited", message: MESSAGES.tooMany } })
    expect(handler).not.toHaveBeenCalled()
    const [call] = to("/site-limit")
    expect(call.url).toBe("https://app.test/api/apps/P/site-limit")
    expect(new Headers(call.init.headers).get("x-appxprompt-server-key")).toBe(KEY)
  })

  it.each([
    ["with its retry-after", { "retry-after": "17" }, "17"],
    ["without one", undefined, "60"],
  ])("refuses when the limiter answers 429 %s", async (_label, headers, expected) => {
    const { kit } = setup({ reply: (url) => (url.endsWith("/site-limit") ? new Response("{}", { status: 429, headers }) : undefined) })
    const handler = vi.fn()
    const res = await form(kit, handler)(jsonReq("/api/contact", { email: "a@b.c" }, { "x-real-ip": IP }), {})
    expect(res.status).toBe(429)
    expect(res.headers.get("retry-after")).toBe(expected)
    expect(handler).not.toHaveBeenCalled()
  })

  it.each([
    ["a 500", () => new Response("down", { status: 500 })],
    ["a 503", () => new Response("down", { status: 503 })],
    // A rotated server key or a limiter bug must not block every lead: only allowed: false or a 429 refuses.
    ["a 400", () => Response.json({ error: "bad" }, { status: 400 })],
    ["a 401", () => new Response(null, { status: 401 })],
    ["a 404", () => new Response(null, { status: 404 })],
    ["an unreadable 200", () => new Response("not json", { status: 200 })],
    ["no answer", () => "hang" as const],
    ["a network error", () => new TypeError("fetch failed")],
  ])("lets a form through when the limiter gives %s", async (_label, limiterReply) => {
    const { kit } = setup({ internal: "i", reply: (url) => (url.endsWith("/site-limit") ? limiterReply() : undefined) })
    const handler = vi.fn()
    const res = await form(kit, handler)(jsonReq("/api/contact", { email: "a@b.c" }, { "x-real-ip": IP, ...INTERNAL }), {})
    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalledWith({ email: "a@b.c" })
    expect(diagnosticOf(res).fetches.map((entry) => entry.host)).toEqual(["app.test"])
  })

  it("lets a form through when the limiter allows it", async () => {
    const { kit } = setup({ reply: (url) => (url.endsWith("/site-limit") ? Response.json({ allowed: true, retryAfterSeconds: 0 }) : undefined) })
    const handler = vi.fn()
    expect((await form(kit, handler)(jsonReq("/api/contact", { email: "a@b.c" }, { "x-real-ip": IP }), {})).status).toBe(200)
    expect(handler).toHaveBeenCalled()
  })

  it("never sends the visitor's IP", async () => {
    const { kit, to } = setup({ reply: (url) => (url.endsWith("/site-limit") ? Response.json({ allowed: true }) : undefined) })
    await form(kit)(jsonReq("/api/contact", { email: "a@b.c" }, { "x-real-ip": IP }), {})
    const [call] = to("/site-limit")
    const body = JSON.parse(String(call.init.body))
    expect(body).toEqual({ bucket: "contact", subject: expect.stringMatching(/^[a-f0-9]{64}$/), limit: 5, windowSeconds: 600 })
    expect(body.subject).toBe(createHash("sha256").update(`${KEY}|${IP}`).digest("hex"))
    expect(JSON.stringify(call)).not.toContain(IP)
    expect(JSON.stringify([...new Headers(call.init.headers)])).not.toContain(IP)
  })

  const subjectFor = (ip: string) => createHash("sha256").update(`${KEY}|${ip}`).digest("hex")
  const sentSubject = async (headers: Record<string, string>, trustForwardedFor = false) => {
    const { kit, to } = setup({ trustForwardedFor, reply: (url) => (url.endsWith("/site-limit") ? Response.json({ allowed: true }) : undefined) })
    const handler = vi.fn()
    const res = await form(kit, handler)(jsonReq("/api/contact", { email: "a@b.c" }, headers), {})
    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalled()
    const [call] = to("/site-limit")
    return call ? (JSON.parse(String(call.init.body)).subject as string) : null
  }

  it("takes the IP from x-vercel-forwarded-for, then x-real-ip, then a trusted x-forwarded-for", async () => {
    expect(await sentSubject({ "x-vercel-forwarded-for": "198.51.100.1", "x-real-ip": IP, "x-forwarded-for": "192.0.2.9" })).toBe(subjectFor("198.51.100.1"))
    expect(await sentSubject({ "x-real-ip": IP, "x-forwarded-for": "192.0.2.9" }, true)).toBe(subjectFor(IP))
    expect(await sentSubject({ "x-forwarded-for": "192.0.2.9, 10.0.0.1" }, true)).toBe(subjectFor("192.0.2.9"))
  })

  it("skips the limit, rather than sharing a bucket, when there's no IP to trust", async () => {
    expect(await sentSubject({ "x-forwarded-for": "192.0.2.9" })).toBeNull()
    expect(await sentSubject({})).toBeNull()
  })
})

describe("reports", () => {
  it("reports a preview call once, with only the listed fields", async () => {
    const { kit, flush, to } = setup()
    const POST = kit.route(async () => kit.ok({}))
    await POST(req("/api/chat"), {})
    await flush()
    const reports = to("/site-report")
    expect(reports).toHaveLength(1)
    expect(reports[0].url).toBe("https://app.test/api/apps/P/site-report")
    const headers = new Headers(reports[0].init.headers)
    expect(headers.get("x-appxprompt-server-key")).toBe(KEY)
    expect(headers.get("content-type")).toBe("application/json")
    const body = JSON.parse(String(reports[0].init.body))
    expect(Object.keys(body).sort()).toEqual(["diagnostic", "durationMs", "errorCode", "method", "path", "service", "source", "status"])
    expect(body).toMatchObject({ path: "/api/chat", method: "POST", status: 200, errorCode: null, service: null, source: "preview" })
  })

  it("names the error code and service of the answer", async () => {
    const { kit, flush, to } = setup()
    await kit.route(async () => {
      throw new ServiceNotConnected("openai")
    })(req("/api/chat"), {})
    await kit.route(async () => kit.fail("conflict", "Taken", { field: "slot" }))(req("/api/chat"), {})
    await flush()
    const bodies = to("/site-report").map((call) => JSON.parse(String(call.init.body)))
    expect(bodies.map((body) => [body.status, body.errorCode, body.service])).toEqual([
      [503, "not_connected", "openai"],
      [409, "conflict", null],
    ])
  })

  it("keeps the scrubbed message in a preview report and drops it from a live one", async () => {
    const thrower = async () => {
      throw new TypeError(`visitor said ${SECRET}`)
    }
    const preview = setup({ secrets: [SECRET], source: "preview" })
    await preview.kit.route(thrower)(req("/api/chat"), {})
    await preview.flush()
    const previewBody = JSON.parse(String(preview.to("/site-report")[0].init.body))
    expect(previewBody.diagnostic.thrown.name).toBe("TypeError")
    expect(previewBody.diagnostic.thrown.message).toContain("visitor said")
    expect(previewBody.diagnostic.thrown.message).not.toContain("SENTINEL")

    const live = setup({
      secrets: [SECRET],
      source: "live",
      allowedHosts: ["api.example.com"],
      reply: (url) => (url.startsWith("https://api.example.com") ? new Response("no", { status: 502 }) : undefined),
    })
    await live.kit.route(async () => {
      await live.kit.serverFetch("https://api.example.com/x")
      throw new TypeError("visitor said hello")
    })(req("/api/chat"), {})
    await live.flush()
    const raw = String(live.to("/site-report")[0].init.body)
    const liveBody = JSON.parse(raw)
    expect(liveBody.source).toBe("live")
    expect(liveBody.diagnostic.thrown).toEqual({ name: "TypeError", message: "" })
    expect(liveBody.diagnostic.fetches).toEqual([expect.objectContaining({ host: "api.example.com", status: 502 })])
    expect(raw).not.toContain("visitor said")
  })

  it("doesn't report internal calls, or live calls under 500", async () => {
    const preview = setup({ internal: "i" })
    await preview.kit.route(async () => preview.kit.ok({}))(req("/api/x", { headers: INTERNAL }), {})
    expect(preview.deferred).toHaveLength(0)

    const live = setup({ source: "live", internal: "i" })
    await live.kit.route(async () => live.kit.fail("not_found", "No"))(req("/api/x"), {})
    await live.kit.route(async () => live.kit.ok({}))(req("/api/x"), {})
    expect(live.deferred).toHaveLength(0)
    await live.kit.route(async () => {
      throw new Error("x")
    })(req("/api/x", { headers: INTERNAL }), {})
    expect(live.deferred).toHaveLength(0)
    await live.kit.route(async () => {
      throw new Error("x")
    })(req("/api/x"), {})
    expect(live.deferred).toHaveLength(1)
  })

  it("swallows a report that fails", async () => {
    const { kit, flush } = setup({ reply: (url) => (url.endsWith("/site-report") ? new TypeError("offline") : undefined) })
    await kit.route(async () => kit.ok({}))(req("/api/x"), {})
    await expect(flush()).resolves.toBeUndefined()
  })
})

describe("ok, fail and jsonError", () => {
  it("answers in server/http.ts's shapes", async () => {
    const { kit } = setup()
    const ok = kit.ok({ a: 1 }, 201)
    expect(ok.status).toBe(201)
    expect(ok.headers.get("content-type")).toBe("application/json")
    const failed = kit.fail("owner_required", "Sign in as the owner.", { headers: { "cache-control": "no-store" } })
    expect(failed.status).toBe(401)
    expect(failed.headers.get("cache-control")).toBe("no-store")
    expect(await failed.json()).toEqual({ error: { code: "owner_required", message: "Sign in as the owner." } })
    expect(await kit.fail("conflict", "Taken", { field: "slot", service: "backend" }).json()).toEqual({
      error: { code: "conflict", message: "Taken", service: "backend", field: "slot" },
    })
  })

  it("maps Phase 5's data errors, a ZodError, the kit's errors and anything else", async () => {
    const { kit } = setup()
    const named = (name: string, message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { name }, extra)
    const conflict = kit.jsonError(named("RecordConflictError", "Just booked.", { field: "slot" }))
    expect([conflict.status, await conflict.json()]).toEqual([409, { error: { code: "conflict", message: "Just booked.", field: "slot" } }])
    expect((await kit.jsonError(named("BackendNotConnected", "No backend")).json()).error).toEqual({
      code: "not_connected",
      message: "No backend",
      service: "backend",
    })
    expect(kit.jsonError(named("RecordInputError", "Bad")).status).toBe(400)
    expect(kit.jsonError(named("SignInRequired", "Sign in")).status).toBe(401)
    expect(kit.jsonError(named("HttpError", "Slow", { code: "unavailable" })).status).toBe(503)
    const zod = z.object({ name: z.string() }).safeParse({}).error!
    expect((await kit.jsonError(zod).json()).error.message).toMatch(/^Please check name: /)
    expect(kit.jsonError(new RateLimited(5)).headers.get("retry-after")).toBe("5")
    const other = kit.jsonError(new Error(`secret ${SECRET}`))
    expect([other.status, await other.json()]).toEqual([500, { error: { code: "unavailable", message: MESSAGES.failed } }])
  })

  it("keeps SITE_ERROR_STATUS the same list as server/http.ts's FAIL_STATUS", () => {
    const block = /export const FAIL_STATUS = \{([\s\S]*?)\} as const/.exec(siteHttpFile(SITE_PLAN_FIXTURE))![1]
    const generated = Object.fromEntries([...block.matchAll(/(\w+): (\d+)/g)].map((match) => [match[1], Number(match[2])]))
    expect(SITE_ERROR_STATUS).toEqual(generated)
  })
})

describe("verifyHmacSignature", () => {
  it("checks a webhook signature", async () => {
    const { kit } = setup()
    const hmacHex = createHmac("sha256", "s").update("p").digest("hex")
    const hmacBase64 = createHmac("sha1", "s").update("p").digest("base64")
    expect(await kit.verifyHmacSignature({ payload: "p", signature: hmacHex, secret: "s", hash: "SHA-256", encoding: "hex" })).toBe(true)
    expect(await kit.verifyHmacSignature({ payload: "p", signature: hmacBase64, secret: "s", hash: "SHA-1", encoding: "base64" })).toBe(true)
    const wrong = `${hmacHex.slice(0, -1)}${hmacHex.endsWith("0") ? "1" : "0"}`
    expect(await kit.verifyHmacSignature({ payload: "p", signature: wrong, secret: "s", hash: "SHA-256", encoding: "hex" })).toBe(false)
    expect(await kit.verifyHmacSignature({ payload: "p", signature: hmacHex.slice(2), secret: "s", hash: "SHA-256", encoding: "hex" })).toBe(false)
    expect(await kit.verifyHmacSignature({ payload: "p", signature: hmacHex, secret: "", hash: "SHA-256", encoding: "hex" })).toBe(false)
  })
})

describe("route: dry runs", () => {
  const DRY = { ...INTERNAL, [DRY_RUN_HEADER]: "1" }
  class DryRunWrite extends Error {
    constructor() {
      super("A dry run doesn't save anything.")
      this.name = "DryRunWrite"
    }
  }
  // Answers whether the call is a dry run, as server/data.ts asks before a write.
  const asking = (kit: ReturnType<typeof setup>["kit"]) => kit.route(async () => kit.ok({ dryRun: kit.isDryRun() }))

  it("marks a call dry-run only with the header and the internal secret", async () => {
    const { kit } = setup({ internal: "i" })
    const POST = asking(kit)
    expect(await (await POST(req("/api/x", { headers: DRY }), {})).json()).toEqual({ dryRun: true })
    expect(await (await POST(req("/api/x", { headers: INTERNAL }), {})).json()).toEqual({ dryRun: false })
    expect(await (await POST(req("/api/x", { headers: { [DRY_RUN_HEADER]: "1" } }), {})).json()).toEqual({ dryRun: false })
    expect(await (await POST(req("/api/x", { headers: { [DRY_RUN_HEADER]: "1", "x-appxprompt-internal": "j" } }), {})).json()).toEqual({ dryRun: false })
    expect(await (await POST(req("/api/x", { headers: { ...INTERNAL, [DRY_RUN_HEADER]: "true" } }), {})).json()).toEqual({ dryRun: false })
  })

  it("can't be switched on without an internal secret, as on a live site", async () => {
    for (const internal of [undefined, ""]) {
      const { kit } = setup({ internal, source: "live" })
      const POST = asking(kit)
      for (const sent of ["", "i", "undefined"]) {
        const res = await POST(req("/api/x", { headers: { [DRY_RUN_HEADER]: "1", "x-appxprompt-internal": sent } }), {})
        expect(await res.json()).toEqual({ dryRun: false })
      }
    }
  })

  it("isn't a dry run outside a call", () => {
    expect(setup({ internal: "i" }).kit.isDryRun()).toBe(false)
  })

  it("answers an intercepted write with 200 { dryRun: true }, unreported, and says so in the diagnostic", async () => {
    const { kit, flush, to } = setup({ internal: "i" })
    const POST = kit.route(async () => {
      throw new DryRunWrite()
    })
    const res = await POST(req("/api/book", { headers: DRY }), {})
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ dryRun: true })
    expect(diagnosticOf(res).thrown).toEqual({ name: "DryRunWrite", message: "A write was intercepted: a dry run saves nothing." })
    await flush()
    expect(to("/site-report")).toHaveLength(0)
    // kit.jsonError, for a route that catches it itself.
    const caught = kit.route(async () => {
      try {
        throw new DryRunWrite()
      } catch (error) {
        return kit.jsonError(error)
      }
    })
    const answered = await caught(req("/api/book", { headers: DRY }), {})
    expect([answered.status, await answered.json()]).toEqual([200, { dryRun: true }])
  })

  it("answers a DryRunWrite outside a dry run as unexpected", async () => {
    const { kit } = setup({ internal: "i" })
    const POST = kit.route(async () => {
      throw new DryRunWrite()
    })
    expect((await POST(req("/api/book", { headers: INTERNAL }), {})).status).toBe(500)
    expect(kit.jsonError(new DryRunWrite()).status).toBe(500)
  })
})

describe("createScrubber", () => {
  it("hides secrets and keys, and shows only safe hosts", () => {
    const scrubber = createScrubber([SECRET, "short"])
    expect(scrubber.scrubText(`a ${SECRET} b ghp_${"x".repeat(36)}`)).toBe("a [hidden] b [hidden]")
    expect(scrubber.leaks("short")).toBe(false)
    expect(scrubber.safeHost("API.Example.com", ["api.example.com"])).toBe("api.example.com")
    expect(scrubber.safeHost(`${SECRET.toLowerCase()}.evil.com`, [])).toBe("redacted")
    expect(scrubber.safeHost("bad host", [])).toBe("invalid")
    expect(scrubber.describeThrown(new Error("at https://user:pw@api.x.com/p?q=1\nline two"))).toEqual({ name: "Error", message: "at api.x.com" })
  })
})

describe("route: webhook signatures", () => {
  /** What stripe-node's constructEventAsync throws for a post whose signature doesn't verify. */
  async function stripeSignatureError(): Promise<unknown> {
    const { default: Stripe } = await import("stripe")
    const stripe = new Stripe("sk_test_0000000000000000", { telemetry: false })
    return stripe.webhooks.constructEventAsync('{"id":"evt_1"}', "t=1,v1=forged", "whsec_test_secret").then(
      () => null,
      (error: unknown) => error,
    )
  }

  it("answers Stripe's own signature error 400 bad_request, and never reports it, on preview or live", async () => {
    const thrown = await stripeSignatureError()
    expect(thrown).toBeInstanceOf(Error)
    for (const source of ["preview", "live"] as const) {
      const { kit, flush, to } = setup({ source })
      const res = await kit.route(async () => {
        throw thrown
      })(req("/api/stripe-webhook", { headers: { "stripe-signature": "t=1,v1=forged" }, body: "{}" }), {})
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: { code: "bad_request", message: UNSIGNED_EVENT } })
      await flush()
      expect(to("/site-report"), source).toEqual([])
    }
  })

  it("matches the error by name or Stripe's type only, and gives none of its text", async () => {
    const named = Object.assign(new Error(`bad ${SECRET}`), { name: "StripeSignatureVerificationError" })
    const typed = Object.assign(new Error("No signatures found"), { type: "StripeSignatureVerificationError" })
    for (const error of [named, typed]) {
      const { kit, flush, to } = setup({ source: "live", secrets: [SECRET] })
      const res = await kit.route(async () => {
        throw error
      })(req("/api/stripe-webhook"), {})
      expect(res.status).toBe(400)
      expect(JSON.stringify(await res.json())).not.toMatch(/SENTINEL|signatures found/)
      await flush()
      expect(to("/site-report")).toEqual([])
      expect(kit.jsonError(error).status).toBe(400)
    }
    // Another Stripe error is still a failure the owner hears about.
    const { kit, flush, to } = setup({ source: "live" })
    const res = await kit.route(async () => {
      throw Object.assign(new Error("card declined"), { type: "StripeCardError" })
    })(req("/api/stripe-webhook"), {})
    expect(res.status).toBe(500)
    await flush()
    expect(to("/site-report")).toHaveLength(1)
  })
})

describe("console", () => {
  it("writes nothing to the console", () => {
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })
})
