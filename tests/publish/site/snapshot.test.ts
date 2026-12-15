import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ refresh: vi.fn() }))

vi.mock("@/lib/publish/site/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/publish/site/publish")>()),
  refreshSitePublish: mocks.refresh,
}))

import { publishSnapshotRunning } from "@/lib/publish/site/snapshot"

const SITE = { id: "11111111-1111-4111-8111-111111111111", platform: "web" }

// The publisher is heavy to load: loaded once here, not inside the first test's time limit.
beforeAll(async () => {
  await import("@/lib/publish/site/publish")
}, 60_000)

beforeEach(() => {
  mocks.refresh.mockReset()
  mocks.refresh.mockResolvedValue(null)
})

describe("publishSnapshotRunning", () => {
  it.each([
    ["checking", null],
    ["uploading", null],
    ["uploading", "upload:0:0@1"],
    ["checking", "open:0:0~1"],
  ])("is true while a publish is %s (%s), after resolving a dead one", async (step, gateStep) => {
    mocks.refresh.mockResolvedValue({ status: "deploying", step, gateStep })
    expect(await publishSnapshotRunning(SITE)).toBe(true)
    expect(mocks.refresh).toHaveBeenCalledWith(SITE.id)
  })

  it.each([
    ["a publish that's building on Vercel", { status: "deploying", step: "building" }],
    ["a redeploy with new credentials, which ships the live files", { status: "deploying", step: "uploading", gateStep: "redeploy:0:0@1" }],
    ["a publish that's going live", { status: "deploying", step: "going-live" }],
    ["a live site", { status: "ready", step: null }],
    ["a failed publish", { status: "failed", step: null }],
    ["a suspended site", { status: "suspended", step: null }],
  ])("is false for %s", async (_label, row) => {
    mocks.refresh.mockResolvedValue(row)
    expect(await publishSnapshotRunning(SITE)).toBe(false)
  })

  it("is false when the site was never published", async () => {
    expect(await publishSnapshotRunning(SITE)).toBe(false)
  })

  it("is false once refresh finds the publish died", async () => {
    mocks.refresh.mockResolvedValue({ status: "failed", step: null })
    expect(await publishSnapshotRunning(SITE)).toBe(false)
  })

  it("never looks for a mobile project", async () => {
    expect(await publishSnapshotRunning({ id: SITE.id, platform: "ios-android" })).toBe(false)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })
})
