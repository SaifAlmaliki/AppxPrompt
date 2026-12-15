import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  keyValid: true,
  routeUrls: ["/api/book-slot"] as string[] | null,
  duplicate: false,
  env: {} as Record<string, string>,
  runtime: {} as Record<string, string>,
  secretsFail: false,
  record: vi.fn(),
}))

vi.mock("@/lib/services/server-key", () => ({
  verifyServerKey: async () => {
    mocks.order.push("verify")
    return mocks.keyValid
  },
}))
vi.mock("@/lib/site-server/report", async () => {
  const actual = await vi.importActual<typeof import("@/lib/site-server/report")>("@/lib/site-server/report")
  return {
    ...actual,
    siteReportRouteUrls: async () => {
      mocks.order.push("project")
      return mocks.routeUrls
    },
    takeReportSlot: (projectId: string, now?: number) => {
      mocks.order.push("slot")
      return actual.takeReportSlot(projectId, now)
    },
  }
})
vi.mock("@/lib/services/store", () => ({
  loadProjectEnvironment: async () => {
    mocks.order.push("env")
    if (mocks.secretsFail) throw new Error("db down")
    return { env: mocks.env, secretNames: Object.keys(mocks.env) }
  },
}))
vi.mock("@/lib/site-sandbox/secrets", async () => ({
  ...(await vi.importActual<object>("@/lib/site-sandbox/secrets")),
  siteRuntimeSecrets: async () => {
    mocks.order.push("runtime")
    return mocks.runtime
  },
}))
vi.mock("@/lib/server-routes/activity", () => ({
  hasRecentLiveCall: async () => {
    mocks.order.push("dedupe")
    return mocks.duplicate
  },
  recordServerCall: mocks.record,
}))

import * as route from "@/app/api/apps/[projectId]/site-report/route"
import { siteInternalSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"

const { POST } = route
const PROJECT = "11111111-1111-4111-8111-111111111111"
const OTHER = "22222222-2222-4222-8222-222222222222"
const SENTINEL = "sk-live-SENTINEL1234567890abcd"

function report(overrides: Record<string, unknown> = {}) {
  return {
    path: "/api/book-slot",
    method: "POST",
    status: 500,
    errorCode: "unavailable",
    service: null,
    durationMs: 42,
    diagnostic: { ms: 40, fetches: [{ host: "api.example.com", status: 502, ms: 30 }], thrown: { name: "TypeError", message: "boom" } },
    source: "preview",
    ...overrides,
  }
}

function request(body: unknown, { projectId = PROJECT, key = "good-key" as string | null, method = "POST" } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (key !== null) headers["x-appxprompt-server-key"] = key
  return new Request(`http://x/api/apps/${projectId}/site-report`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  })
}

function post(body: unknown, options: { projectId?: string; key?: string | null } = {}) {
  const projectId = options.projectId ?? PROJECT
  return POST(request(body, options) as never, { params: Promise.resolve({ projectId }) })
}

function stored() {
  expect(mocks.record).toHaveBeenCalledTimes(1)
  return mocks.record.mock.calls[0][0] as Record<string, unknown> & { diagnostic: { thrown?: { name: string; message: string }; fetches: { host: string }[] } }
}

let projectCounter = 0
function freshProject() {
  projectCounter += 1
  return `33333333-3333-4333-8333-${String(projectCounter).padStart(12, "0")}`
}

afterEach(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  // The preview's internal and preview secrets are derived from it.
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef")
  mocks.order = []
  mocks.keyValid = true
  mocks.routeUrls = ["/api/book-slot"]
  mocks.duplicate = false
  mocks.env = {}
  mocks.runtime = {}
  mocks.secretsFail = false
  mocks.record.mockReset().mockResolvedValue(undefined)
})

describe("POST /api/apps/[projectId]/site-report", () => {
  it("404s a project id that isn't a UUID, before anything else", async () => {
    const response = await post(report(), { projectId: "not-a-project" })
    expect(response.status).toBe(404)
    expect(mocks.order).toEqual([])
  })

  it("401s a stranger without reading the body", async () => {
    for (const key of [null, "bad-key"]) {
      mocks.keyValid = false
      const sent = request(report(), { key })
      const text = vi.spyOn(sent, "text")
      const json = vi.spyOn(sent, "json")
      const response = await POST(sent as never, { params: Promise.resolve({ projectId: PROJECT }) })
      expect(response.status).toBe(401)
      expect(sent.bodyUsed).toBe(false)
      expect(text).not.toHaveBeenCalled()
      expect(json).not.toHaveBeenCalled()
    }
    expect(mocks.order).toEqual(["verify"])
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it("404s a mobile project", async () => {
    mocks.routeUrls = null
    const response = await post(report())
    expect(response.status).toBe(404)
    expect(mocks.order).toEqual(["verify", "project"])
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it("drops a report for a path that isn't one of the site's functions", async () => {
    for (const path of ["/api/../admin", "/x"]) {
      const response = await post(report({ path }))
      expect(response.status).toBe(400)
    }
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it("400s a body that isn't JSON or is over 16 KB", async () => {
    expect((await post("not json")).status).toBe(400)
    expect((await post("")).status).toBe(400)
    expect((await post({ ...report(), padding: "x".repeat(16_384) })).status).toBe(400)
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it("hides a credential the site failed to scrub", async () => {
    mocks.env = { STRIPE_SECRET_KEY: SENTINEL, PLAIN_TOKEN: "plain-token-value-1234" }
    mocks.runtime = { APPX_OWNER_SECRET: "owner-secret-abcdef123456", APPX_ALLOWED_HOSTS: "api.example.com" }
    const message = `key ${SENTINEL} token plain-token-value-1234 owner owner-secret-abcdef123456`
    const response = await post(report({ diagnostic: { ms: 1, fetches: [{ host: "api.example.com", status: 502, ms: 1 }], thrown: { name: "Error", message } } }))
    expect(response.status).toBe(204)
    const row = stored()
    const text = JSON.stringify(row)
    expect(row.diagnostic.thrown?.message).toContain("[hidden]")
    expect(text).not.toContain("SENTINEL")
    expect(text).not.toContain("plain-token-value")
    expect(text).not.toContain("owner-secret")
    // The allowed hosts aren't secret, so a host on them is still shown.
    expect(row.diagnostic.fetches[0].host).toBe("api.example.com")
  })

  it("hides the preview VM's internal and preview secrets in a preview report, and leaves its host and secret names readable", async () => {
    const internal = siteInternalSecret(PROJECT)
    const preview = sitePreviewSecret(PROJECT)
    mocks.runtime = { APPX_ALLOWED_HOSTS: "api.example.com", APPX_SECRET_NAMES: "STRIPE_SECRET_KEY" }
    const message = `internal ${internal} preview ${preview} names STRIPE_SECRET_KEY`
    const response = await post(report({ diagnostic: { ms: 1, fetches: [{ host: "api.example.com", status: 502, ms: 1 }], thrown: { name: "Error", message } } }))
    expect(response.status).toBe(204)
    const row = stored()
    const text = JSON.stringify(row)
    expect(text).not.toContain(internal)
    expect(text).not.toContain(preview)
    expect(row.diagnostic.thrown?.message).toContain("STRIPE_SECRET_KEY")
    expect(row.diagnostic.fetches[0].host).toBe("api.example.com")
  })

  it("stores a live report without its message, whatever the site sent", async () => {
    const response = await post(report({ source: "live", diagnostic: { ms: 1, fetches: [{ host: "api.example.com", status: 502, ms: 1 }], thrown: { name: "TypeError", message: "visitor said hello" } } }))
    expect(response.status).toBe(204)
    const row = stored()
    expect(row.source).toBe("live")
    expect(row.diagnostic).toEqual({ ms: 1, fetches: [{ host: "api.example.com", status: 502, ms: 1 }], thrown: { name: "TypeError", message: "" } })
    expect(JSON.stringify(row)).not.toContain("visitor said")
  })

  it("stores only the known fields", async () => {
    await post({ ...report(), headers: { cookie: "a" }, body: "{}", ip: "203.0.113.7" })
    expect(Object.keys(stored()).sort()).toEqual(["diagnostic", "durationMs", "errorCode", "method", "path", "projectId", "service", "source", "status"])
    expect(stored()).toMatchObject({ projectId: PROJECT, path: "/api/book-slot", status: 500, source: "preview" })
  })

  it("drops a live report identical to one stored in the last minute", async () => {
    mocks.duplicate = true
    const response = await post(report({ source: "live" }))
    expect(response.status).toBe(204)
    expect(mocks.record).not.toHaveBeenCalled()
    expect(mocks.order.at(-1)).toBe("dedupe")
  })

  it("drops a live report below 500 without storing it, whatever the site sent", async () => {
    for (const status of [200, 302, 404, 429, 499]) {
      const response = await post(report({ source: "live", status, errorCode: null }))
      expect(response.status).toBe(204)
    }
    expect(mocks.record).not.toHaveBeenCalled()
    expect(mocks.order).not.toContain("env")
    expect(mocks.order).not.toContain("dedupe")
  })

  it("still stores a live 500 and a preview call under 500", async () => {
    await post(report({ source: "live", status: 500 }))
    await post(report({ source: "preview", status: 200, errorCode: null }))
    expect(mocks.record).toHaveBeenCalledTimes(2)
    expect(mocks.record.mock.calls.map(([call]) => [call.source, call.status])).toEqual([
      ["live", 500],
      ["preview", 200],
    ])
  })

  it("doesn't dedupe preview reports", async () => {
    mocks.duplicate = true
    await post(report())
    expect(mocks.order).not.toContain("dedupe")
    expect(mocks.record).toHaveBeenCalledTimes(1)
  })

  it("checks in order: key, project, slot, then secrets, dedupe and record", async () => {
    await post(report({ source: "live" }))
    expect(mocks.order.slice(0, 3)).toEqual(["verify", "project", "slot"])
    expect(mocks.order.slice(-1)).toEqual(["dedupe"])
    expect(new Set(mocks.order.slice(3, -1))).toEqual(new Set(["env", "runtime"]))
    expect(mocks.record).toHaveBeenCalledTimes(1)
  })

  it("rate-limits reports per project", async () => {
    const projectId = freshProject()
    for (let i = 0; i < 60; i++) expect((await post(report(), { projectId })).status).toBe(204)
    const limited = await post(report(), { projectId })
    expect(limited.status).toBe(429)
    expect((await post(report(), { projectId: OTHER })).status).toBe(204)
  })

  it("answers 204 with no body and no CORS header", async () => {
    const response = await post(report())
    expect(response.status).toBe(204)
    expect(await response.text()).toBe("")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("access-control-allow-origin")).toBeNull()
  })

  it("answers 405 to every method but POST", async () => {
    for (const method of ["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const) {
      const handler = (route as Record<string, unknown>)[method] as ((request: Request, context: unknown) => Promise<Response>) | undefined
      expect(handler, method).toBeTypeOf("function")
      const response = await handler!(request(report(), { method }), { params: Promise.resolve({ projectId: PROJECT }) })
      expect(response.status).toBe(405)
      expect(response.headers.get("allow")).toBe("POST")
    }
    expect(mocks.order).toEqual([])
  })

  it("stores the report without its message when the secrets can't be loaded, and never logs the body", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.secretsFail = true
    const response = await post(report({ diagnostic: { ms: 1, fetches: [], thrown: { name: "Error", message: "BODY-MARKER" } } }))
    expect(response.status).toBe(204)
    expect(stored().diagnostic.thrown).toEqual({ name: "Error", message: "" })
    expect(error).toHaveBeenCalled()
    expect(JSON.stringify(error.mock.calls)).not.toContain("BODY-MARKER")
    error.mockRestore()
  })
})
