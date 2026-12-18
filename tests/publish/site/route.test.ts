import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  verified: true,
  webOn: true,
  advance: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock("@/lib/jobs", () => ({ verifyJobSignature: () => mocks.verified }))
vi.mock("@/lib/web-projects/flags", () => ({ webProjectsEnabled: () => mocks.webOn }))
vi.mock("@/lib/publish/site/publish", () => ({
  SITE_PUBLISH_MAX_DURATION_S: 300,
  productionSitePublisher: () => ({ advance: mocks.advance, refresh: mocks.refresh }),
}))

import { maxDuration, POST } from "@/app/api/jobs/site-publish/route"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const ATTEMPT = "22222222-2222-4222-8222-222222222222"

const post = (body: unknown) =>
  POST(
    new Request("https://appxprompt.com/api/jobs/site-publish", {
      method: "POST",
      headers: { "content-type": "application/json", "x-cloudhike-signature": "t=1,v1=x" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  mocks.verified = true
  mocks.webOn = true
  mocks.advance.mockReset()
  mocks.advance.mockResolvedValue(undefined)
  mocks.refresh.mockReset()
  mocks.refresh.mockResolvedValue(null)
})

describe("POST /api/jobs/site-publish", () => {
  it("runs the publish's next stage", async () => {
    const response = await post({ projectId: PROJECT, attemptId: ATTEMPT })
    expect(response.status).toBe(200)
    expect(mocks.advance).toHaveBeenCalledWith(PROJECT, ATTEMPT)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it("a look calls refresh and does not run the stage", async () => {
    const response = await post({ projectId: PROJECT, attemptId: ATTEMPT, look: true })
    expect(response.status).toBe(200)
    expect(mocks.refresh).toHaveBeenCalledWith(PROJECT)
    expect(mocks.advance).not.toHaveBeenCalled()
  })

  it("401 without CloudHike's signature", async () => {
    mocks.verified = false
    expect((await post({ projectId: PROJECT, attemptId: ATTEMPT })).status).toBe(401)
    expect(mocks.advance).not.toHaveBeenCalled()
  })

  it.each([
    ["not JSON", "{"],
    ["no attempt", { projectId: PROJECT }],
    ["a project id that isn't one", { projectId: "p1", attemptId: ATTEMPT }],
    ["an attempt id that isn't one", { projectId: PROJECT, attemptId: 3 }],
    ["anything else", { projectId: PROJECT, attemptId: ATTEMPT, step: 2 }],
    ["null", null],
  ])("400 for %s, which Jobs doesn't retry", async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(mocks.advance).not.toHaveBeenCalled()
  })

  it("does nothing while websites are off, and isn't retried", async () => {
    mocks.webOn = false
    const response = await post({ projectId: PROJECT, attemptId: ATTEMPT })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ refused: true })
    expect(mocks.advance).not.toHaveBeenCalled()
  })

  it("500 when the stage throws, so Jobs retries it", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.advance.mockRejectedValue(new Error("db down"))
    try {
      expect((await post({ projectId: PROJECT, attemptId: ATTEMPT })).status).toBe(500)
      expect(String(errorLog.mock.calls[0]?.[0])).not.toContain("db down")
    } finally {
      errorLog.mockRestore()
    }
  })

  it("may run for the whole of Jobs' 300 s", () => {
    expect(maxDuration).toBe(300)
  })
})
