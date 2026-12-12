import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { JobsError, startJobRun } from "@/lib/jobs"

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  vi.stubEnv("JOBS_API_URL", "https://jobs.example.com")
  vi.stubEnv("JOBS_API_KEY", "key")
  vi.stubEnv("JOBS_PUBLIC_URL", "https://appxprompt.com")
  vi.stubEnv("JOBS_TIMEOUT_SECONDS", "")
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body as string)

describe("startJobRun", () => {
  it("sends a delay and a timeout of the caller's", async () => {
    fetchMock.mockResolvedValue(Response.json({ id: "run_1", status: "queued", error: null }, { status: 202 }))
    expect(await startJobRun({ path: "/api/jobs/site-publish", body: { a: 1 }, retries: 2, delaySeconds: 15, timeoutSeconds: 120 })).toBe("run_1")
    expect(sent()).toMatchObject({ url: "https://appxprompt.com/api/jobs/site-publish", body: { a: 1 }, retries: 2, delaySeconds: 15, timeoutSeconds: 120 })
  })

  it("leaves out a zero delay and defaults the timeout as before", async () => {
    vi.stubEnv("JOBS_TIMEOUT_SECONDS", "600")
    fetchMock.mockResolvedValue(Response.json({ id: "run_1", status: "queued", error: null }, { status: 202 }))
    await startJobRun({ path: "/api/jobs/build-step", body: {}, retries: 2, delaySeconds: 0 })
    expect(sent()).not.toHaveProperty("delaySeconds")
    expect(sent().timeoutSeconds).toBe(600)
  })

  it("throws a JobsError carrying the status Jobs answered", async () => {
    fetchMock.mockResolvedValue(new Response("slow down", { status: 429 }))
    const error = await startJobRun({ path: "/x", body: {}, retries: 0 }).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(JobsError)
    expect(error).toMatchObject({ status: 429, name: "JobsError" })
  })
})
