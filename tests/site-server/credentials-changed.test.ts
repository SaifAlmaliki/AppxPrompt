import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  platform: "web" as string | null,
  loaded: [] as string[],
  stop: vi.fn(async (_projectId: string) => {}),
  activeBuild: vi.fn(async (_projectId: string): Promise<unknown> => null),
  publishSnapshotRunning: vi.fn(async (_project: unknown) => false),
  state: null as { sandboxId: string | null; startingUntil?: Date | null; credentialsFingerprint?: string | null } | null,
  liveSiteEnvChanged: vi.fn(async (_projectId: string) => true),
  secrets: { APPX_OWNER_SECRET: "owner", OPENAI_API_KEY: "new-value" } as Record<string, string>,
  after: vi.fn((work: () => unknown) => {
    void work()
  }),
  queueSiteRedeploy: vi.fn(async (_projectId: string) => {}),
}))

vi.mock("@/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db")>()
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") return (resolve: (value: unknown) => void) => resolve(mocks.platform ? [{ platform: mocks.platform }] : [])
          return () => chain()
        },
      },
    )
  return { ...real, db: { select: () => chain() } }
})
vi.mock("next/server", async () => ({ ...(await vi.importActual<object>("next/server")), after: mocks.after }))
vi.mock("@/lib/site-sandbox/runner", () => {
  mocks.loaded.push("runner")
  return { getSiteRunner: () => ({ stop: mocks.stop }) }
})
vi.mock("@/lib/agent/builds", () => {
  mocks.loaded.push("builds")
  return { activeBuild: mocks.activeBuild }
})
vi.mock("@/lib/publish/site/snapshot", () => {
  mocks.loaded.push("snapshot")
  return { publishSnapshotRunning: mocks.publishSnapshotRunning }
})
vi.mock("@/lib/publish/site/publish", () => {
  mocks.loaded.push("publish")
  return { queueSiteRedeploy: mocks.queueSiteRedeploy, liveSiteEnvChanged: mocks.liveSiteEnvChanged }
})
vi.mock("@/lib/site-sandbox/state", () => {
  mocks.loaded.push("state")
  return { dbSiteSandboxStore: { get: async () => mocks.state } }
})
vi.mock("@/lib/site-sandbox/secrets", async (importOriginal) => {
  mocks.loaded.push("secrets")
  const real = await importOriginal<typeof import("@/lib/site-sandbox/secrets")>()
  return { ...real, siteRuntimeSecrets: async () => mocks.secrets }
})

import { afterSiteCredentialsChanged, onSiteCredentialsChanged, stopSitePreviewIfStale } from "@/lib/site-server/credentials-changed"
import { siteCredentialsFingerprint } from "@/lib/site-sandbox/secrets"

const P = "11111111-1111-4111-8111-111111111111"
const OLD = { APPX_OWNER_SECRET: "owner", OPENAI_API_KEY: "old-value" }

let errors: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  mocks.platform = "web"
  mocks.loaded.length = 0
  mocks.state = { sandboxId: "site-1", credentialsFingerprint: siteCredentialsFingerprint(OLD) }
  errors = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.clearAllMocks()
  errors.mockRestore()
})

describe("onSiteCredentialsChanged", () => {
  // First in the file, so no test before it has loaded those modules.
  it("does nothing for a mobile project, and loads no site or publish module", async () => {
    mocks.platform = "mobile"
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).not.toHaveBeenCalled()
    expect(mocks.queueSiteRedeploy).not.toHaveBeenCalled()
    expect(mocks.loaded).toEqual([])
  })

  it("stops an idle website's VM, so the next open starts with the new credentials", async () => {
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).toHaveBeenCalledWith(P)
  })

  it("redeploys the live site too, after the VM, whether or not the VM could stop", async () => {
    const order: string[] = []
    mocks.stop.mockImplementationOnce(async () => void order.push("stop"))
    mocks.queueSiteRedeploy.mockImplementationOnce(async () => void order.push("redeploy"))
    await onSiteCredentialsChanged(P)
    expect(order).toEqual(["stop", "redeploy"])
    expect(mocks.queueSiteRedeploy).toHaveBeenCalledWith(P)

    mocks.publishSnapshotRunning.mockResolvedValueOnce(true)
    await onSiteCredentialsChanged(P)
    mocks.stop.mockRejectedValueOnce(new Error("stop failed"))
    await onSiteCredentialsChanged(P)
    expect(mocks.queueSiteRedeploy).toHaveBeenCalledTimes(3)
  })

  it("never throws when the redeploy fails, and logs only the error's name", async () => {
    mocks.queueSiteRedeploy.mockRejectedValueOnce(new RangeError("sk-secret-in-a-message"))
    await expect(onSiteCredentialsChanged(P)).resolves.toBeUndefined()
    const logged = errors.mock.calls.flat().map(String).join(" ")
    expect(logged).toContain("(RangeError)")
    expect(logged).not.toContain("sk-secret-in-a-message")
  })

  it("restarts nothing and redeploys nothing when nothing changed", async () => {
    mocks.state = { sandboxId: "site-1", credentialsFingerprint: siteCredentialsFingerprint(mocks.secrets) }
    mocks.liveSiteEnvChanged.mockResolvedValueOnce(false)
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).not.toHaveBeenCalled()
    expect(mocks.liveSiteEnvChanged).toHaveBeenCalledWith(P)
    expect(mocks.queueSiteRedeploy).not.toHaveBeenCalled()
  })

  it("stops the VM and redeploys when the values changed", async () => {
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).toHaveBeenCalledWith(P)
    expect(mocks.queueSiteRedeploy).toHaveBeenCalledWith(P)
  })

  it("decides the VM and the live site apart: each changes only when what it holds would", async () => {
    // The preview's values changed, the live site's didn't (a value only the preview gets).
    mocks.liveSiteEnvChanged.mockResolvedValueOnce(false)
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).toHaveBeenCalledTimes(1)
    expect(mocks.queueSiteRedeploy).not.toHaveBeenCalled()
    // And the other way round.
    mocks.state = { sandboxId: "site-1", credentialsFingerprint: siteCredentialsFingerprint(mocks.secrets) }
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).toHaveBeenCalledTimes(1)
    expect(mocks.queueSiteRedeploy).toHaveBeenCalledTimes(1)
  })

  it("stops a VM with no fingerprint saved, and a start in flight, but has nothing to stop without a VM", async () => {
    mocks.state = { sandboxId: "site-1", credentialsFingerprint: null }
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).toHaveBeenCalledTimes(1)
    mocks.state = { sandboxId: null, startingUntil: new Date(), credentialsFingerprint: null }
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).toHaveBeenCalledTimes(2)
    mocks.state = { sandboxId: null, startingUntil: null }
    await onSiteCredentialsChanged(P)
    mocks.state = null
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).toHaveBeenCalledTimes(2)
  })

  it("leaves the VM running while a build uses it", async () => {
    mocks.activeBuild.mockResolvedValueOnce({ id: "b1" })
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).not.toHaveBeenCalled()
  })

  it("leaves the VM running while a publish checks or uploads", async () => {
    mocks.publishSnapshotRunning.mockResolvedValueOnce(true)
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).not.toHaveBeenCalled()
    expect(mocks.publishSnapshotRunning).toHaveBeenCalledWith({ id: P, platform: "web" })
  })

  it("never throws, and logs only the error's name", async () => {
    mocks.stop.mockRejectedValueOnce(new Error("sk-secret-in-a-message"))
    await expect(onSiteCredentialsChanged(P)).resolves.toBeUndefined()
    expect(errors).toHaveBeenCalledTimes(1)
    const logged = errors.mock.calls.flat().map(String).join(" ")
    expect(logged).toContain("(Error)")
    expect(logged).not.toContain("sk-secret-in-a-message")
  })
})

describe("stopSitePreviewIfStale", () => {
  it("stops the VM at the end of the build that held it, once its credentials are stale", async () => {
    mocks.activeBuild.mockResolvedValueOnce({ id: "b1" })
    await onSiteCredentialsChanged(P)
    expect(mocks.stop).not.toHaveBeenCalled()
    // The build has finished.
    await stopSitePreviewIfStale(P)
    expect(mocks.stop).toHaveBeenCalledWith(P)
  })

  it("leaves a VM started with the current credentials running", async () => {
    mocks.state = { sandboxId: "site-1", credentialsFingerprint: siteCredentialsFingerprint(mocks.secrets) }
    await stopSitePreviewIfStale(P)
    expect(mocks.stop).not.toHaveBeenCalled()
  })

  it("stops a VM with no fingerprint, started before they were saved", async () => {
    mocks.state = { sandboxId: "site-1", credentialsFingerprint: null }
    await stopSitePreviewIfStale(P)
    expect(mocks.stop).toHaveBeenCalledWith(P)
  })

  it("does nothing without a running VM, while still in use, or for a mobile project", async () => {
    mocks.state = { sandboxId: null }
    await stopSitePreviewIfStale(P)
    mocks.state = { sandboxId: "site-1", credentialsFingerprint: "stale" }
    mocks.publishSnapshotRunning.mockResolvedValueOnce(true)
    await stopSitePreviewIfStale(P)
    mocks.platform = "mobile"
    await stopSitePreviewIfStale(P)
    expect(mocks.stop).not.toHaveBeenCalled()
  })

  it("never throws, and logs only the error's name", async () => {
    mocks.stop.mockRejectedValueOnce(new TypeError("value-in-message"))
    await expect(stopSitePreviewIfStale(P)).resolves.toBeUndefined()
    const logged = errors.mock.calls.flat().map(String).join(" ")
    expect(logged).toContain("(TypeError)")
    expect(logged).not.toContain("value-in-message")
  })
})

describe("afterSiteCredentialsChanged", () => {
  it("runs the hook after the response", async () => {
    afterSiteCredentialsChanged(P)
    expect(mocks.after).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith(P))
  })

  it("never fails the request when there's nothing to run it after", () => {
    mocks.after.mockImplementationOnce(() => {
      throw new Error("outside a request")
    })
    expect(() => afterSiteCredentialsChanged(P)).not.toThrow()
  })
})
