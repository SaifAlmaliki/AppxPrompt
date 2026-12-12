import { parse } from "@babel/parser"
import * as zodModule from "zod"
import { afterEach, describe, expect, it, vi } from "vitest"

import { SITE_ENV_VARS, SITE_HTTP_FILE, siteEnvFile, siteHostsFile } from "@/lib/generated-site/generate/server"

import { loadSiteModule } from "./load"

// Never answers until its signal aborts, like a service that hangs.
function hangingFetch(_input: unknown, init?: RequestInit) {
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))
  })
}

function loadHttp(globals: Record<string, unknown> = {}) {
  return loadSiteModule(
    [{ path: "server/http.ts", content: SITE_HTTP_FILE }],
    "server/http.ts",
    { "server-only": {}, zod: zodModule },
    globals,
  )
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("SITE_HTTP_FILE", () => {
  it("is server-only TypeScript", () => {
    expect(SITE_HTTP_FILE).toMatch(/^import "server-only";/)
    expect(() => parse(SITE_HTTP_FILE, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
    expect(SITE_HTTP_FILE).not.toMatch(/:\s*any\b|\bas any\b|<any>/)
  })

  it("answers errors as { error: { code, message } }", async () => {
    const http = loadHttp({ fetch: hangingFetch })
    const conflict = http.fail("conflict", "That time was just taken.")
    expect(conflict.status).toBe(409)
    expect(conflict.headers.get("content-type")).toBe("application/json")
    expect(await conflict.json()).toEqual({ error: { code: "conflict", message: "That time was just taken." } })

    const limited = http.fail("rate_limited", "Slow down.", { service: "email", headers: { "retry-after": "30" } })
    expect(limited.status).toBe(429)
    expect(limited.headers.get("retry-after")).toBe("30")
    expect(limited.headers.get("content-type")).toBe("application/json")
    expect(await limited.json()).toEqual({ error: { code: "rate_limited", message: "Slow down.", service: "email" } })

    expect(http.FAIL_STATUS).toEqual({
      bad_request: 400,
      sign_in: 401,
      owner_required: 401,
      forbidden: 403,
      not_found: 404,
      conflict: 409,
      rate_limited: 429,
      not_connected: 503,
      unavailable: 503,
    })

    const created = http.ok({ id: "a" }, 201)
    expect(created.status).toBe(201)
    expect(await created.json()).toEqual({ id: "a" })
    expect(await http.ok(undefined).json()).toBeNull()
  })

  it("turns what's thrown into an answer, without the error's own text", async () => {
    const http = loadHttp({ fetch: hangingFetch })
    const zodError = zodModule.z.object({ email: zodModule.z.email() }).safeParse({ email: "x" }).error
    const invalid = http.jsonError(zodError)
    expect(invalid.status).toBe(400)
    const body = await invalid.json()
    expect(body.error.code).toBe("bad_request")
    expect(body.error.message).toMatch(/^Please check email: /)

    const rootError = zodModule.z.string().safeParse(1).error
    expect((await http.jsonError(rootError).json()).error.message).toMatch(/^Please check the request: /)

    const notJson = http.jsonError(new SyntaxError("Unexpected token b"))
    expect(notJson.status).toBe(400)
    expect(await notJson.json()).toEqual({ error: { code: "bad_request", message: "The request wasn't valid JSON." } })

    const notConnected = http.jsonError(new http.HttpError("not_connected", "Payments aren't set up yet.", "stripe"))
    expect(notConnected.status).toBe(503)
    expect(await notConnected.json()).toEqual({
      error: { code: "not_connected", message: "Payments aren't set up yet.", service: "stripe" },
    })

    const taken = http.fail("conflict", "That time was just taken.", { field: "slot" })
    expect(await taken.json()).toEqual({ error: { code: "conflict", message: "That time was just taken.", field: "slot" } })

    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    const secret = new Error("db password=hunter2")
    const hidden = http.jsonError(secret)
    expect(hidden.status).toBe(500)
    const text = await hidden.text()
    expect(text).not.toContain("hunter2")
    expect(JSON.parse(text)).toEqual({ error: { code: "unavailable", message: "Something went wrong. Try again." } })
    expect(logged).toHaveBeenCalledWith(secret)
  })

  it("answers server/data.ts's errors by their name, without importing it", async () => {
    const http = loadHttp({ fetch: hangingFetch })
    expect(SITE_HTTP_FILE).not.toMatch(/from "@\/server\/data"|from "\.\/data"/)
    const named = (name: string, message: string, extra: object = {}) => Object.assign(Object.assign(new Error(message), { name }), extra)
    const cases: [Error, number, object][] = [
      [named("RecordConflictError", "Taken.", { field: "slot" }), 409, { code: "conflict", message: "Taken.", field: "slot" }],
      [named("RecordConflictError", "Sent before.", { field: 3 }), 409, { code: "conflict", message: "Sent before." }],
      [named("BackendNotConnected", "Connect it."), 503, { code: "not_connected", message: "Connect it.", service: "backend" }],
      [named("SignInRequired", "Sign in."), 401, { code: "sign_in", message: "Sign in." }],
      [named("RecordInputError", "Please check time."), 400, { code: "bad_request", message: "Please check time." }],
    ]
    for (const [error, status, body] of cases) {
      const response = http.jsonError(error)
      expect(response.status, error.name).toBe(status)
      expect(await response.json(), error.name).toEqual({ error: body })
    }
    // Only an Error by that name: a plain object never decides the answer.
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(http.jsonError({ name: "RecordInputError", message: "x" }).status).toBe(500)
  })

  it("wraps handlers with withErrors and parses JSON bodies", async () => {
    const http = loadHttp({ fetch: hangingFetch })
    const forbidden = await http.withErrors(async () => {
      throw new http.HttpError("forbidden", "Owners only.")
    })(new Request("https://x"))
    expect(forbidden.status).toBe(403)
    expect(await forbidden.json()).toEqual({ error: { code: "forbidden", message: "Owners only." } })

    const schema = zodModule.z.object({ a: zodModule.z.number() })
    const handler = http.withErrors(async (r: Request) => http.ok(await http.parseJson(r, schema)))
    const post = (body: string) => handler(new Request("https://x", { method: "POST", body }))

    const bad = await post("{bad")
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toEqual({ code: "bad_request", message: "The request wasn't valid JSON." })

    const wrong = await post('{"a":"one"}')
    expect(wrong.status).toBe(400)
    expect((await wrong.json()).error.message).toMatch(/^Please check a: /)

    const good = await post('{"a":1}')
    expect(good.status).toBe(200)
    expect(await good.json()).toEqual({ a: 1 })

    const withArgs = http.withErrors(async (_r: Request, context: { params: string }) => http.ok(context.params))
    expect(await (await withArgs(new Request("https://x"), { params: "slug" })).json()).toBe("slug")
  })

  it("gives up on a slow service", async () => {
    const http = loadHttp({ fetch: hangingFetch })
    await expect(http.fetchWithTimeout("https://slow", {}, 20)).rejects.toMatchObject({
      code: "unavailable",
      message: "The service took too long to answer.",
    })

    const answered = loadHttp({ fetch: async () => new Response("hi") })
    expect(await (await answered.fetchWithTimeout("https://fast")).text()).toBe("hi")

    // A caller's own abort isn't reported as a timeout.
    const controller = new AbortController()
    const pending = http.fetchWithTimeout("https://slow", { signal: controller.signal }, 10_000)
    controller.abort(new Error("cancelled"))
    await expect(pending).rejects.toThrow("cancelled")
  })
})

describe("siteEnvFile", () => {
  it("validates the site's server variables with @t3-oss/env-nextjs", () => {
    const code = siteEnvFile()
    expect(code).toMatch(/^import "server-only";/)
    expect(code).toContain('import { createEnv } from "@t3-oss/env-nextjs";')
    expect(code).toContain('import { z } from "zod";')
    expect(code).toContain('SITE_URL: z.url().default("http://localhost:3000"),')
    expect(code).toContain("experimental__runtimeEnv: process.env")
    expect(code).toContain("emptyStringAsUndefined: true")
    expect(code).not.toContain("client:")
    expect(() => parse(code, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
    expect(code).toBe(siteEnvFile(SITE_ENV_VARS))
    expect(SITE_ENV_VARS[0]).toEqual({
      name: "SITE_URL",
      schema: 'z.url().default("http://localhost:3000")',
      purpose: "The site's public address, for metadata, the sitemap and robots.txt.",
    })
    expect(SITE_ENV_VARS.map((variable) => variable.name)).toEqual([
      "SITE_URL",
      "APPX_PROJECT_ID",
      "APPX_OWNER_SECRET",
      "APPX_PREVIEW_SECRET",
      "APPXPROMPT_SERVER_KEY",
    ])
    for (const variable of SITE_ENV_VARS.slice(1)) {
      expect(variable.schema, variable.name).toBe("z.string().min(1).optional()")
      expect(code).toContain(`${variable.name}: z.string().min(1).optional(),`)
    }
  })

  it("builds env that reads process.env on the server", () => {
    const createEnv = vi.fn((options: unknown) => options)
    const env = loadSiteModule([{ path: "lib/env.ts", content: siteEnvFile() }], "lib/env.ts", {
      "server-only": {},
      "@t3-oss/env-nextjs": { createEnv },
      zod: zodModule,
    }).env
    expect(env.experimental__runtimeEnv).toBe(process.env)
    expect(env.server.SITE_URL.parse(undefined)).toBe("http://localhost:3000")
  })

  it("only takes server variable names", () => {
    expect(() => siteEnvFile([{ name: "NEXT_PUBLIC_KEY", schema: "z.string()", purpose: "" }])).toThrow()
    expect(() => siteEnvFile([{ name: "lower", schema: "z.string()", purpose: "" }])).toThrow()
    expect(() => siteEnvFile([{ name: "A-B", schema: "z.string()", purpose: "" }])).toThrow()
    expect(() => siteEnvFile([{ name: "__proto__", schema: "z.string()", purpose: "" }])).toThrow()
    expect(() =>
      siteEnvFile([
        { name: "KEY", schema: "z.string()", purpose: "" },
        { name: "KEY", schema: "z.string()", purpose: "" },
      ]),
    ).toThrow()
    const code = siteEnvFile([...SITE_ENV_VARS, { name: "STRIPE_SECRET_KEY", schema: "z.string().min(1)", purpose: "Stripe */ key\nfor payments." }])
    expect(code).toContain("STRIPE_SECRET_KEY: z.string().min(1),")
    expect(() => parse(code, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
  })
})

describe("siteHostsFile", () => {
  it("lists AppxPrompt and ImageKit as https origins and hosts", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com/")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/appx")
    expect(JSON.parse(siteHostsFile())).toEqual({
      connect: ["https://appxprompt.com"],
      frameAncestors: ["https://appxprompt.com"],
      images: ["ik.imagekit.io"],
    })
    expect(siteHostsFile()).toBe(siteHostsFile())
    expect(siteHostsFile()).toBe(
      `{\n  "connect": [\n    "https://appxprompt.com"\n  ],\n  "frameAncestors": [\n    "https://appxprompt.com"\n  ],\n  "images": [\n    "ik.imagekit.io"\n  ]\n}\n`,
    )
  })

  it("leaves out anything that isn't a plain https origin", () => {
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://x.com; script-src *")
    expect(JSON.parse(siteHostsFile()).frameAncestors).toEqual([])
    for (const bad of [
      "http://example.com",
      "http://localhost.evil.com:3000",
      "http://user:pass@localhost:3000",
      "https://x.com;script-src",
      "https://x.com,https://evil.com",
      "https://'unsafe-inline'",
      "https://user:pass@x.com",
      "javascript:alert(1)",
      "not a url",
    ]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", bad)
      vi.stubEnv("IMAGEKIT_URL_ENDPOINT", bad)
      expect(JSON.parse(siteHostsFile()), bad).toEqual({ connect: [], frameAncestors: [], images: [] })
    }
  })

  it("is empty with nothing set", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined)
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", undefined)
    expect(siteHostsFile()).toBe(`{\n  "connect": [],\n  "frameAncestors": [],\n  "images": []\n}\n`)
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://LOCALHOST:8443/path?q=1")
    expect(JSON.parse(siteHostsFile()).connect).toEqual(["https://localhost:8443"])
  })

  it("lets a local AppxPrompt over http frame the preview, and nothing else", () => {
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", undefined)
    for (const [url, origin] of [
      ["http://localhost:3000/", "http://localhost:3000"],
      ["http://127.0.0.1:3000", "http://127.0.0.1:3000"],
      ["http://LOCALHOST", "http://localhost"],
    ]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url)
      expect(JSON.parse(siteHostsFile()), url).toEqual({ connect: [], frameAncestors: [origin], images: [] })
      expect(JSON.parse(siteHostsFile(null, { publish: true })), url).toEqual({ connect: [], frameAncestors: [], images: [] })
    }
  })

  it("gives a published site the same hosts, minus a local AppxPrompt", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/appx")
    const backend = { apiPath: "/api/apps/p1", authUrl: "https://auth.x/api/auth", authKey: null, services: [] }
    expect(siteHostsFile(backend, { publish: true })).toBe(siteHostsFile(backend))
    expect(siteHostsFile(null, { publish: false })).toBe(siteHostsFile(null))
  })
})
