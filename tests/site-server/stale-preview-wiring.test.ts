import { readFileSync } from "node:fs"

import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  platform: "web",
  more: false,
  stopSitePreviewIfStale: vi.fn(async (_projectId: string) => {}),
  finishBuild: vi.fn(async () => {}),
  queueNextStep: vi.fn(async () => {}),
}))

vi.mock("@/lib/jobs", () => ({ verifyJobSignature: () => true }))
vi.mock("@/lib/web-projects/flags", () => ({ webProjectsEnabled: () => true }))
vi.mock("@/lib/site-protocol", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-protocol")>()),
  isSitePlan: () => true,
}))
vi.mock("@/lib/site-server/credentials-changed", () => ({ stopSitePreviewIfStale: mocks.stopSitePreviewIfStale }))
vi.mock("@/lib/agent/builder", () => ({ runBuildStep: vi.fn(async () => mocks.more) }))
vi.mock("@/lib/agent/web/build-step", () => ({ runSiteBuildStep: vi.fn(async () => mocks.more) }))
vi.mock("@/lib/agent/builds", () => ({
  BuildLostError: class extends Error {},
  claimBuildStep: vi.fn(async () => ({
    build: { projectId: "p1" },
    log: { flush: async () => {}, signal: new AbortController().signal },
  })),
  failBuild: vi.fn(async () => {}),
  finishBuild: mocks.finishBuild,
  queueNextStep: mocks.queueNextStep,
}))
vi.mock("@/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db")>()
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") return (resolve: (value: unknown) => void) => resolve([{ id: "p1", platform: mocks.platform, plan: {} }])
          return () => chain()
        },
      },
    )
  return { ...real, db: { select: () => chain() } }
})

import { POST } from "@/app/api/jobs/build-step/route"

const deliver = () => POST(new Request("https://appxprompt.test/api/jobs/build-step", { method: "POST", body: JSON.stringify({ buildId: "b1", step: 3 }) }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.platform = "web"
  mocks.more = false
})

describe("the end of a website's build", () => {
  it("stops a preview left running with stale credentials, after the build is finished", async () => {
    await deliver()
    expect(mocks.stopSitePreviewIfStale).toHaveBeenCalledWith("p1")
    expect(mocks.stopSitePreviewIfStale.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.finishBuild.mock.invocationCallOrder[0])
  })

  it("doesn't while the build goes on, or for a mobile app", async () => {
    mocks.more = true
    await deliver()
    mocks.more = false
    mocks.platform = "mobile"
    await deliver()
    expect(mocks.finishBuild).toHaveBeenCalledTimes(1)
    expect(mocks.stopSitePreviewIfStale).not.toHaveBeenCalled()
  })

  it("does so too when a website's build fails", () => {
    const source = readFileSync("lib/agent/builds.ts", "utf8")
    const web = source.slice(source.indexOf("if (isWebPlatform(owner?.platform))"), source.indexOf("const stuck = await db"))
    expect(web).toMatch(/await finishBuild\(buildId, log\)\s+\/\/[^\n]*\n\s+const \{ stopSitePreviewIfStale \} = await import\("@\/lib\/site-server\/credentials-changed"\)\s+await stopSitePreviewIfStale\(build\.projectId\)/)
  })
})
