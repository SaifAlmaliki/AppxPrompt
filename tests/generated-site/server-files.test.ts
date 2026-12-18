import { pathToFileURL } from "node:url"

import { parse } from "@babel/parser"
import { notFound, redirect } from "next/navigation"
import * as zodModule from "zod"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { SiteFile } from "@/lib/generated-site/files"
import { SITE_ENV_VARS, SITE_SERVER_MESSAGES, siteEnvFile, siteHostsFile, siteHttpFile } from "@/lib/generated-site/generate/server"
import { generatedSiteServerFiles, siteAuthHost } from "@/lib/generated-site/server-files"
import { PREVIEW_ONLY_ENV } from "@/lib/publish/site/env"
import {
  SITE_PROXY_ENV_NAMES,
  SITE_RESERVED_ENV_NAMES,
  SITE_RESERVED_ENV_PREFIXES,
  siteEnvNameProblem,
} from "@/lib/site-server/env-names"
import { GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { SitePlan } from "@/lib/site-protocol"
import { ServiceNotConnected } from "@/site-template/lib/appx-server/errors"

import { loadSiteModule } from "./load"
import { SITE_HTTP_EXTERNALS } from "./site-http"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"
import { templateRequire } from "./template-deps"

const PLAN = SITE_PLAN_FIXTURE
const SITE_HTTP_FILE = siteHttpFile(PLAN)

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
    { "server-only": {}, zod: zodModule, "@/lib/env": { env: {} }, ...SITE_HTTP_EXTERNALS },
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
      "APPX_ALLOWED_HOSTS",
      "APPX_SECRET_NAMES",
      "APPX_INTERNAL_SECRET",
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

const BACKEND = { apiPath: "/api/apps/p1", authUrl: "https://auth.cloudhike.test/api/auth", authKey: "ck_pub", services: [] }
const CONNECTED: SitePlan = { ...PLAN, backend: BACKEND }

const fileOf = (files: SiteFile[], path: string) => {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

function loadHttpWith(env: Record<string, unknown>, plan: SitePlan = PLAN) {
  return loadSiteModule([{ path: "server/http.ts", content: siteHttpFile(plan) }], "server/http.ts", {
    "server-only": {},
    zod: zodModule,
    "@/lib/env": { env },
    ...SITE_HTTP_EXTERNALS,
  })
}

describe("generatedSiteServerFiles", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const files = generatedSiteServerFiles(PLAN)
  const env = fileOf(files, "lib/env.ts")
  const http = fileOf(files, "server/http.ts")

  it("writes lib/env.ts, server/http.ts, server/auth.ts and lib/api.ts from the plan alone", () => {
    expect(files.map((f) => f.path).sort()).toEqual(["lib/api.ts", "lib/env.ts", "server/auth.ts", "server/http.ts"])
    expect(generatedSiteServerFiles(PLAN)).toEqual(generatedSiteServerFiles(structuredClone(PLAN)))
    expect(generatedSiteServerFiles.length).toBe(1)
    for (const f of files) expect(generatedSiteFiles(PLAN)).toContainEqual(f)
  })

  it("keeps lib/env.ts Phase 2's, with the new system names and no credentials", () => {
    expect(env).toBe(siteEnvFile())
    expect(env).toMatch(/^import "server-only";/)
    expect(env).toContain("SITE_URL")
    for (const name of ["APPX_ALLOWED_HOSTS", "APPX_SECRET_NAMES", "APPX_INTERNAL_SECRET"]) {
      expect(env).toContain(`${name}: z.string().min(1).optional(),`)
    }
    expect(env).not.toMatch(/APPX_APP_URL|OPENAI|SECRET_NAMES\s*=|requireCredential/)
  })

  it("touches process.env only in server/http.ts (credentials and VERCEL) and lib/api.ts (NODE_ENV)", () => {
    const readers = files.filter((f) => f.path !== "lib/env.ts" && f.content.includes("process.env")).map((f) => f.path)
    expect(readers.sort()).toEqual(["lib/api.ts", "server/http.ts"])
    const api = fileOf(files, "lib/api.ts")
    expect([...new Set(api.match(/process\.env[.[][A-Za-z_]*/g))]).toEqual(["process.env.NODE_ENV"])
    expect([...new Set(http.match(/process\.env[.[][A-Za-z_]*/g))].sort()).toEqual([
      "process.env.APPX_SECRET_NAMES",
      "process.env.NODE_ENV",
      "process.env.VERCEL",
      "process.env[name",
    ])
    expect(http).toContain("trustForwardedFor: Boolean(process.env.VERCEL)")
  })

  it("binds the route kit in server/http.ts and keeps Phase 2's exports", () => {
    for (const name of ["ok", "fail", "jsonError", "HttpError", "withErrors", "parseJson", "fetchWithTimeout"]) {
      expect(http).toMatch(new RegExp(`export (?:async )?(?:function|class|const) ${name}\\b`))
    }
    expect(http).toContain('import { unstable_rethrow } from "next/navigation";')
    expect(http).toContain('import { after } from "next/server";')
    expect(http).toContain('import { createServerKit } from "@/lib/appx-server/runtime";')
    expect(http).not.toMatch(/from "@\/server\/data"/)
    const loaded = loadHttpWith({})
    for (const name of ["route", "readJson", "readForm", "readText", "serverFetch", "verifyHmacSignature", "idempotencyKeyOf"]) {
      expect(typeof loaded[name], name).toBe("function")
    }
    for (const name of ["ServiceNotConnected", "Forbidden", "Conflict", "RateLimited", "BadRequest", "HoneypotTripped", "SiteError"]) {
      expect(typeof loaded[name], name).toBe("function")
    }
    // server/data.ts exports SignInRequired; server/http.ts doesn't, so a route never imports two.
    expect(loaded.SignInRequired).toBeUndefined()
    expect(loaded.ServiceNotConnected).toBe(ServiceNotConnected)
  })

  it("bakes AppxPrompt's origin in, and no APPX_APP_URL", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com/")
    expect(siteHttpFile(PLAN)).toContain('const APP_URL: string | null = "https://appxprompt.com";')
    vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined)
    expect(siteHttpFile(PLAN)).toContain("const APP_URL: string | null = null;")
    expect(siteHttpFile(PLAN)).not.toContain("APPX_APP_URL")
  })

  it("withErrors lets redirect and notFound through", async () => {
    const loaded = loadHttpWith({})
    await expect(loaded.withErrors(() => redirect("/x"))(new Request("https://x"))).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;/),
    })
    await expect(loaded.withErrors(() => notFound())(new Request("https://x"))).rejects.toMatchObject({
      digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;404/),
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const failed = await loaded.withErrors(() => {
      throw new Error("x")
    })(new Request("https://x"))
    expect([failed.status, await failed.json()]).toEqual([500, { error: { code: "unavailable", message: SITE_SERVER_MESSAGES.en.failed } }])
  })

  it("lists the secrets by name at call time: the server key and APPX_SECRET_NAMES", () => {
    const loaded = loadHttpWith({})
    vi.stubEnv("APPX_SECRET_NAMES", undefined)
    expect(loaded.secretNames()).toEqual(["APPXPROMPT_SERVER_KEY"])
    vi.stubEnv("APPX_SECRET_NAMES", " OPENAI_API_KEY ,STRIPE_SECRET_KEY,,bad-name,APPXPROMPT_SERVER_KEY")
    expect(loaded.secretNames()).toEqual(["APPXPROMPT_SERVER_KEY", "OPENAI_API_KEY", "STRIPE_SECRET_KEY"])
  })

  it("requireCredential reads process.env when called, and answers 503 not_connected naming the service when unset", async () => {
    const loaded = loadHttpWith({})
    vi.stubEnv("OPENAI_API_KEY", undefined)
    expect(() => loaded.requireCredential("OPENAI_API_KEY", "openai")).toThrow(ServiceNotConnected)
    vi.stubEnv("OPENAI_API_KEY", "")
    let thrown: unknown
    try {
      loaded.requireCredential("OPENAI_API_KEY", "openai")
    } catch (error) {
      thrown = error
    }
    const answered = loaded.jsonError(thrown)
    expect([answered.status, await answered.json()]).toEqual([
      503,
      { error: { code: "not_connected", message: SITE_SERVER_MESSAGES.en.notConnected, service: "openai" } },
    ])
    const routed = await loaded.route(async () => loaded.ok({ key: loaded.requireCredential("OPENAI_API_KEY", "openai") }))(new Request("https://x/api/a"), {})
    expect([routed.status, (await routed.json()).error.service]).toEqual([503, "openai"])

    vi.stubEnv("OPENAI_API_KEY", "sk-test-0123456789")
    expect(loaded.requireCredential("OPENAI_API_KEY", "openai")).toBe("sk-test-0123456789")
    // AppxPrompt's own names are never a service's credential.
    vi.stubEnv("APPXPROMPT_SERVER_KEY", "server-key-0123456789")
    expect(() => loaded.requireCredential("APPXPROMPT_SERVER_KEY", "x")).toThrow()
    expect(() => loaded.requireCredential("APPX_OWNER_SECRET", "x")).toThrow()
  })

  it("bakes in the same refused names as the credential name rules", () => {
    const baked = (name: string) => {
      const found = new RegExp(`const ${name}: readonly string\\[\\] = (\\[.*\\]);`).exec(http)
      if (!found) throw new Error(`No ${name}`)
      return JSON.parse(found[1]) as string[]
    }
    expect(baked("REFUSED_PREFIXES")).toEqual([...SITE_RESERVED_ENV_PREFIXES])
    expect(baked("REFUSED_NAMES")).toEqual([...new Set([...SITE_RESERVED_ENV_NAMES, ...PREVIEW_ONLY_ENV])])
    expect(baked("PROXY_NAMES")).toEqual([...SITE_PROXY_ENV_NAMES])
    for (const name of [...baked("REFUSED_NAMES"), ...baked("PROXY_NAMES")]) expect(siteEnvNameProblem(name), name).not.toBeNull()
  })

  it("requireCredential refuses the names a credential can't take, even when they're set", () => {
    const loaded = loadHttpWith({})
    const refused = [
      "VERCEL_OIDC_TOKEN",
      "AWS_SECRET_KEY",
      "NEXT_RUNTIME",
      "NODE_OPTIONS",
      "PORT",
      "APPX_DIST_DIR",
      "NEXT_TELEMETRY_DISABLED",
      "APPX_PREVIEW_SECRET",
      "APPXPROMPT_SERVER_KEY",
      "HTTPS_PROXY",
      "NO_PROXY",
      "SOCKS_PROXY",
      "lower_case",
    ]
    for (const name of refused) {
      vi.stubEnv(name, "value-0123456789")
      expect(() => loaded.requireCredential(name, "x"), name).toThrow("That isn't the name of a service's credential.")
    }
    vi.stubEnv("OPENAI_API_KEY", "sk-test-0123456789")
    expect(loaded.requireCredential("OPENAI_API_KEY", "openai")).toBe("sk-test-0123456789")
  })

  it("blocks an answer that carries a secret APPX_SECRET_NAMES lists", async () => {
    const loaded = loadHttpWith({})
    vi.stubEnv("APPX_SECRET_NAMES", "OPENAI_API_KEY")
    vi.stubEnv("OPENAI_API_KEY", "sk-test-0123456789")
    const leak = loaded.route(async () => loaded.ok({ key: loaded.requireCredential("OPENAI_API_KEY", "openai") }))
    const response = await leak(new Request("https://x/api/a"), {})
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain("sk-test-0123456789")
    // Not listed, the same value isn't known to be secret.
    vi.stubEnv("APPX_SECRET_NAMES", "")
    expect((await leak(new Request("https://x/api/a"), {})).status).toBe(200)
  })

  it("builds with no credentials set", async () => {
    const { createEnv } = (await import(pathToFileURL(templateRequire.resolve("@t3-oss/env-nextjs")).href)) as {
      createEnv: (options: unknown) => Record<string, unknown>
    }
    const zod = await import(pathToFileURL(templateRequire.resolve("zod")).href)
    const loaded = loadSiteModule(
      [{ path: "lib/env.ts", content: env }],
      "lib/env.ts",
      { "server-only": {}, "@t3-oss/env-nextjs": { createEnv }, zod },
      { process: { env: { NODE_ENV: "production" } } },
    )
    expect(loaded.env.SITE_URL).toBe("http://localhost:3000")
    expect(loaded.env.APPX_ALLOWED_HOSTS).toBeUndefined()
  })

  it("words the kit's answers in the plan's language", () => {
    const ar = fileOf(generatedSiteServerFiles({ ...PLAN, locale: "ar" }), "server/http.ts")
    expect(ar).toContain("حدث خطأ ما")
    expect(SITE_SERVER_MESSAGES.en).toEqual({
      failed: "Something went wrong. Try again.",
      tooLong: "This took too long. Try again.",
      tooMany: "Too many tries. Wait a minute and try again.",
      busy: "This form is busy because the site is getting a lot of submissions. Wait a minute.",
      taken: "That was just taken. Choose another.",
      badInput: "Some details are missing or wrong.",
      notConnected: "This isn't set up yet.",
      signIn: "Sign in to continue.",
      forbidden: "You can't do that.",
    })
    expect(SITE_SERVER_MESSAGES.ar).toEqual({
      failed: "حدث خطأ ما. حاول مرة أخرى.",
      tooLong: "استغرق هذا وقتًا طويلًا. حاول مرة أخرى.",
      tooMany: "محاولات كثيرة. انتظر دقيقة ثم حاول مرة أخرى.",
      busy: "هذا النموذج مشغول لأن الموقع يستقبل الكثير من الطلبات. انتظر دقيقة.",
      taken: "تم حجز هذا للتو. اختر غيره.",
      badInput: "بعض التفاصيل ناقصة أو غير صحيحة.",
      notConnected: "هذه الميزة غير مُعدّة بعد.",
      signIn: "سجّل الدخول للمتابعة.",
      forbidden: "لا يمكنك القيام بذلك.",
    })
  })

  it.each([...files, ...generatedSiteServerFiles({ ...CONNECTED, locale: "ar" })].map((f) => [f.path, f]))("%s parses", (_path, f) => {
    expect(() => parse(f.content, { sourceType: "module", plugins: ["typescript", "jsx"] })).not.toThrow()
    expect(f.content).not.toMatch(/:\s*any\b|\bas any\b|<any>/)
  })

  it("puts plan values into code through JSON.stringify", () => {
    const hostile = { ...BACKEND, authUrl: 'https://auth.x/"; throw 1; "', authKey: 'k"\n; evil()' }
    const auth = fileOf(generatedSiteServerFiles({ ...PLAN, backend: hostile }), "server/auth.ts")
    expect(auth).toContain(`const AUTH_URL: string | null = ${JSON.stringify(hostile.authUrl)};`)
    expect(auth).toContain(`const AUTH_KEY: string | null = ${JSON.stringify(hostile.authKey)};`)
    expect(() => parse(auth, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
    // Only an https sign-in address is called.
    const plain = fileOf(generatedSiteServerFiles({ ...PLAN, backend: { ...BACKEND, authUrl: "http://auth.x" } }), "server/auth.ts")
    expect(plain).toContain("const AUTH_URL: string | null = null;")
  })

  it("treats the new files as generated", () => {
    expect(GENERATED_SITE_PATHS("server/http.ts") && GENERATED_SITE_PATHS("lib/api.ts") && GENERATED_SITE_PATHS("server/auth.ts")).toBe(true)
    expect(GENERATED_SITE_PATHS("server/availability.ts")).toBe(false)
    expect(generatedSiteFiles(PLAN).some((f) => f.path === "server/http.ts")).toBe(true)
  })
})

describe("server/auth.ts", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const ENTRY: SiteFile = {
    path: "entry.ts",
    content: 'export * from "@/server/auth";\nexport { BackendBusy, SignInRequired } from "@/server/data";\n',
  }

  function loadAuth(env: Record<string, unknown> = { APPX_ALLOWED_HOSTS: "auth.cloudhike.test" }, plan: SitePlan = CONNECTED) {
    return loadSiteModule([...generatedSiteFiles(plan), ENTRY], "entry.ts", {
      "server-only": {},
      zod: zodModule,
      "@/lib/env": { env },
      ...SITE_HTTP_EXTERNALS,
    })
  }

  const signedIn = (token = "tok_123") => new Request("https://site.test/api/me", { headers: { authorization: `Bearer ${token}` } })

  it("asks CloudHike Auth whose the bearer token is, through serverFetch", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ user: { id: "u1", email: "ana@example.com", name: "" } }),
    )
    vi.stubGlobal("fetch", fetch)
    const auth = loadAuth()
    expect(await auth.getCaller(signedIn())).toEqual({ id: "u1", email: "ana@example.com", name: "ana" })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe("https://auth.cloudhike.test/api/auth/get-session")
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok_123")
    expect(new Headers(init?.headers).get("x-api-key")).toBe("ck_pub")
    expect(init?.redirect).toBe("manual")
  })

  it("is null when signed out, and requireCaller throws data.ts's SignInRequired", async () => {
    const fetch = vi.fn(async () => Response.json({ message: "no" }, { status: 401 }))
    vi.stubGlobal("fetch", fetch)
    const auth = loadAuth()
    expect(await auth.getCaller(new Request("https://site.test/api/me"))).toBeNull()
    expect(await auth.getCaller(new Request("https://site.test/api/me", { headers: { "x-device-id": "d".repeat(64) } }))).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    expect(await auth.getCaller(signedIn())).toBeNull()
    const error = await auth.requireCaller(signedIn()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(auth.SignInRequired)
    // Without a backend there's nobody to ask.
    expect(await loadAuth(undefined, PLAN).getCaller(signedIn())).toBeNull()
  })

  it("throws when sign-in is down or busy, rather than calling the visitor signed out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 502 })))
    await expect(loadAuth().getCaller(signedIn())).rejects.toThrow("Sign-in answered 502")
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429 })))
    const auth = loadAuth()
    const busy = await auth.getCaller(signedIn()).catch((e: unknown) => e)
    expect(busy).toBeInstanceOf(auth.BackendBusy)
  })

  it("lets go of the answer's body before it throws", async () => {
    for (const status of [429, 500, 503]) {
      const cancel = vi.fn()
      const body = new ReadableStream({ cancel })
      vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })))
      await expect(loadAuth().getCaller(signedIn()), String(status)).rejects.toBeDefined()
      expect(cancel, String(status)).toHaveBeenCalled()
    }
  })

  it("exports the host it calls, from the same address server/auth.ts bakes in", () => {
    const baked = (plan: SitePlan) => {
      const found = /const AUTH_URL: string \| null = (.*);/.exec(fileOf(generatedSiteServerFiles(plan), "server/auth.ts"))
      if (!found) throw new Error("No AUTH_URL")
      const url = JSON.parse(found[1]) as string | null
      return url === null ? null : new URL(url).hostname
    }
    const plans: SitePlan[] = [
      CONNECTED,
      { ...PLAN, backend: { ...BACKEND, authUrl: "https://AUTH.Example.com/api/auth//" } },
      { ...PLAN, backend: { ...BACKEND, authUrl: "http://auth.example.com/api/auth" } },
      { ...PLAN, backend: { ...BACKEND, authUrl: null } },
      { ...PLAN, backend: { ...BACKEND, authUrl: "https://" } },
      PLAN,
    ]
    expect(plans.map(siteAuthHost)).toEqual(["auth.cloudhike.test", "auth.example.com", null, null, null, null])
    for (const plan of plans) expect(siteAuthHost(plan)).toBe(baked(plan))
    expect(fileOf(generatedSiteServerFiles(plans[1]), "server/auth.ts")).toContain(
      'const AUTH_URL: string | null = "https://AUTH.Example.com/api/auth";',
    )
  })

  it("never calls the sign-in host unless it's an allowed host", async () => {
    const fetch = vi.fn(async () => Response.json({ user: { id: "u1", email: "a@b.c" } }))
    vi.stubGlobal("fetch", fetch)
    await expect(loadAuth({}).getCaller(signedIn())).rejects.toThrow(/allowed hosts/)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe("lib/api.ts", () => {
  const HOSTS = { connect: [], frameAncestors: ["https://appxprompt.com"], images: [] }

  function loadApi(options: { fetch: unknown; nodeEnv?: string; framed?: boolean; hosts?: unknown; authHeaders?: () => Promise<Record<string, string>> }) {
    const parent = { postMessage: vi.fn() }
    const window: Record<string, unknown> = {}
    window.parent = options.framed === false ? window : parent
    const api = loadSiteModule(
      [{ path: "lib/api.ts", content: fileOf(generatedSiteServerFiles(PLAN), "lib/api.ts") }],
      "lib/api.ts",
      {
        react: { useState: vi.fn(), useCallback: vi.fn() },
        "@/lib/backend": { authHeaders: options.authHeaders ?? (async () => ({ authorization: "Bearer tok" })) },
        "@/lib/site-hosts.json": { __esModule: true, default: options.hosts ?? HOSTS },
      },
      { fetch: options.fetch, window, process: { env: { NODE_ENV: options.nodeEnv ?? "development" } } },
    )
    return { api, parent }
  }

  const answer = (body: unknown, status = 200) => Response.json(body, { status })

  it("is client code that imports nothing server-only and never the inspector protocol", () => {
    const code = fileOf(generatedSiteServerFiles(PLAN), "lib/api.ts")
    expect(code).toMatch(/^"use client";/)
    expect(code).not.toMatch(/server-only|@\/lib\/env|@\/server\/|inspector-protocol|appx\//)
    expect(code).toContain('import hosts from "@/lib/site-hosts.json";')
  })

  it("POSTs JSON with who's asking and the idempotency key, and returns the answer", async () => {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => answer({ id: "b1" }))
    const { api } = loadApi({ fetch })
    expect(await api.callApi("/api/book", { time: "09:00" }, { idempotencyKey: "k".repeat(32) })).toEqual({ id: "b1" })
    const [path, init] = fetch.mock.calls[0]
    expect(path).toBe("/api/book")
    expect(init.method).toBe("POST")
    expect(init.body).toBe('{"time":"09:00"}')
    expect(init.credentials).toBe("same-origin")
    const headers = new Headers(init.headers)
    expect(headers.get("content-type")).toBe("application/json")
    expect(headers.get("authorization")).toBe("Bearer tok")
    expect(headers.get("idempotency-key")).toBe("k".repeat(32))
    await api.callApi("/api/ping")
    expect(new Headers(fetch.mock.calls[1][1].headers).has("idempotency-key")).toBe(false)
    expect(fetch.mock.calls[1][1].body).toBe("{}")
  })

  it("throws ApiError in the route's own words", async () => {
    const fetch = vi.fn(async () => answer({ error: { code: "conflict", message: "Taken.", field: "slot" } }, 409))
    const { api } = loadApi({ fetch })
    const error = await api.callApi("/api/book", {}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(api.ApiError)
    expect(error).toMatchObject({ status: 409, code: "conflict", message: "Taken.", field: "slot" })

    const down = loadApi({
      fetch: async () => {
        throw new TypeError("network")
      },
    }).api
    await expect(down.callApi("/api/book")).rejects.toMatchObject({ status: 0, code: "unavailable", message: SITE_SERVER_MESSAGES.en.failed })
    const garbled = loadApi({ fetch: async () => new Response("<html>", { status: 502 }) }).api
    await expect(garbled.callApi("/api/book")).rejects.toMatchObject({ status: 502, code: "unavailable", message: SITE_SERVER_MESSAGES.en.failed })
  })

  it("only calls the site's own routes", async () => {
    const fetch = vi.fn()
    const { api } = loadApi({ fetch })
    for (const path of ["https://evil.test/api", "//evil.test/api", "api/book", "/\\evil.test"]) {
      await expect(api.callApi(path), path).rejects.toThrow(TypeError)
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it("asks the framing workspace to connect a service, in development only", async () => {
    const notConnected = async () => answer({ error: { code: "not_connected", message: "x", service: "openai" } }, 503)
    const dev = loadApi({ fetch: notConnected })
    await expect(dev.api.callApi("/api/write")).rejects.toMatchObject({ code: "not_connected", service: "openai" })
    expect(dev.parent.postMessage).toHaveBeenCalledWith({ channel: "appx-inspector", type: "service-needed", slug: "openai" }, "https://appxprompt.com")

    for (const quiet of [
      loadApi({ fetch: notConnected, nodeEnv: "production" }),
      loadApi({ fetch: notConnected, framed: false }),
      loadApi({ fetch: notConnected, hosts: { frameAncestors: ["https://*.example.com"] } }),
      loadApi({ fetch: notConnected, hosts: { frameAncestors: [] } }),
      loadApi({ fetch: async () => answer({ error: { code: "not_connected", message: "x", service: "../x" } }, 503) }),
    ]) {
      await expect(quiet.api.callApi("/api/write")).rejects.toMatchObject({ code: "not_connected" })
      expect(quiet.parent.postMessage).not.toHaveBeenCalled()
    }
  })

  it("makes idempotency keys the kit accepts", () => {
    const code = fileOf(generatedSiteServerFiles(PLAN), "lib/api.ts")
    expect(code).toContain("export function useIdempotencyKey(): { key: string; reset(): void }")
    const react = {
      useState: <T,>(init: () => T) => [init(), vi.fn()],
      useCallback: <T,>(fn: T) => fn,
    }
    const api = loadSiteModule([{ path: "lib/api.ts", content: code }], "lib/api.ts", {
      react,
      "@/lib/backend": { authHeaders: async () => ({}) },
      "@/lib/site-hosts.json": { __esModule: true, default: HOSTS },
    })
    const { key } = api.useIdempotencyKey()
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
    expect(api.useIdempotencyKey().key).not.toBe(key)
  })
})
