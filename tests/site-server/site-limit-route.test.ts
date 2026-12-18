import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  keyValid: true,
  limited: false,
  take: vi.fn(),
  prune: vi.fn(),
  after: vi.fn(),
}))

vi.mock("@/lib/services/server-key", () => ({
  verifyServerKey: async (_projectId: string, _key: string) => {
    mocks.order.push("verify")
    return mocks.keyValid
  },
}))
vi.mock("@/lib/cloudhike/gateway", () => ({
  isRateLimited: (_projectId: string, address: string) => {
    mocks.order.push(`limit:${address}`)
    return mocks.limited
  },
}))
vi.mock("@/lib/site-server/rate-limit", async () => ({
  ...(await vi.importActual<object>("@/lib/site-server/rate-limit")),
  takeSiteLimit: mocks.take,
  pruneSiteLimits: mocks.prune,
}))
vi.mock("next/server", async () => ({ ...(await vi.importActual<object>("next/server")), after: mocks.after }))

import { POST } from "@/app/api/apps/[projectId]/site-limit/route"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const SUBJECT = "ab".repeat(32)
const valid = { bucket: "contact", subject: SUBJECT, limit: 5, windowSeconds: 600 }

function post(body: unknown, { projectId = PROJECT, key = "good-key" as string | null } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (key !== null) headers["x-appxprompt-server-key"] = key
  const request = new Request(`http://x/api/apps/${projectId}/site-limit`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return POST(request as never, { params: Promise.resolve({ projectId }) })
}

beforeEach(() => {
  mocks.order = []
  mocks.keyValid = true
  mocks.limited = false
  mocks.take.mockReset().mockImplementation(async () => {
    mocks.order.push("take")
    return { allowed: true, retryAfterSeconds: 600 }
  })
  mocks.prune.mockReset().mockResolvedValue(undefined)
  mocks.after.mockReset().mockImplementation((task: () => unknown) => {
    mocks.order.push("after")
    return task()
  })
})

describe("POST /api/apps/[projectId]/site-limit", () => {
  it("404s a project id that isn't a UUID, before anything else", async () => {
    const response = await post(valid, { projectId: "not-a-project" })
    expect(response.status).toBe(404)
    expect(mocks.order).toEqual([])
  })

  it("401s without a valid server key and never reads the body", async () => {
    for (const key of [null, "bad-key"]) {
      mocks.keyValid = false
      const request = new Request(`http://x/api/apps/${PROJECT}/site-limit`, {
        method: "POST",
        headers: key ? { "x-appxprompt-server-key": key } : {},
        body: JSON.stringify(valid),
      })
      const text = vi.spyOn(request, "text")
      const json = vi.spyOn(request, "json")
      const response = await POST(request as never, { params: Promise.resolve({ projectId: PROJECT }) })
      expect(response.status).toBe(401)
      expect(request.bodyUsed).toBe(false)
      expect(text).not.toHaveBeenCalled()
      expect(json).not.toHaveBeenCalled()
    }
    expect(mocks.order).toEqual(["verify"])
    expect(mocks.take).not.toHaveBeenCalled()
  })

  it("answers the whole site's allowance as busy, which is not the visitor's own limit", async () => {
    mocks.limited = true
    const response = await post(valid)
    expect(response.status).toBe(429)
    expect(response.headers.get("retry-after")).toBe("60")
    expect(await response.json()).toEqual({ busy: true })
    expect(mocks.take).not.toHaveBeenCalled()
  })

  it("429s once the server key's own share is used up, before reading the body", async () => {
    mocks.limited = true
    const response = await post(valid)
    expect(response.status).toBe(429)
    expect(mocks.order).toEqual(["verify", "limit:server"])
    expect(mocks.take).not.toHaveBeenCalled()
  })

  it("answers the limiter's decision, uncached, and prunes after the response", async () => {
    mocks.take.mockImplementation(async () => {
      mocks.order.push("take")
      return { allowed: false, retryAfterSeconds: 42 }
    })
    const response = await post(valid)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ allowed: false, retryAfterSeconds: 42 })
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("access-control-allow-origin")).toBeNull()
    expect(mocks.take).toHaveBeenCalledWith(PROJECT, valid)
    expect(mocks.prune).toHaveBeenCalledWith(PROJECT)
    expect(mocks.order).toEqual(["verify", "limit:server", "take", "after"])
  })

  it("400s a bad request", async () => {
    for (const body of [{ ...valid, subject: "203.0.113.7" }, { ...valid, limit: 0 }, "not json", "", [valid]]) {
      const response = await post(body)
      expect(response.status).toBe(400)
    }
    expect(mocks.take).not.toHaveBeenCalled()
  })

  it("400s a body over 2 KB", async () => {
    const response = await post({ ...valid, padding: "x".repeat(2048) })
    expect(response.status).toBe(400)
    expect(mocks.take).not.toHaveBeenCalled()
  })

  it("503s when the limiter can't decide, without logging the subject", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.take.mockRejectedValue(new Error(`Failed query: insert … params: ${PROJECT},contact,${SUBJECT}`))
    const response = await post(valid)
    expect(response.status).toBe(503)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(JSON.stringify(error.mock.calls)).not.toContain(SUBJECT)
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it("never logs the subject when pruning fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.prune.mockRejectedValue(new Error(`Failed query: delete … ${SUBJECT}`))
    const response = await post(valid)
    expect(response.status).toBe(200)
    await vi.waitFor(() => expect(error).toHaveBeenCalled())
    expect(JSON.stringify(error.mock.calls)).not.toContain(SUBJECT)
    error.mockRestore()
  })
})
