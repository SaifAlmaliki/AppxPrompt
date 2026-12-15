import { readFileSync } from "node:fs"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { siteRuntimeSecrets } from "@/lib/site-sandbox/secrets"
import { siteInternalSecret, siteOwnerSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { childEnv, parseLaunchInput } from "@/site-template/appx/launch-config.mjs"

const store = vi.hoisted(() => ({
  loadProjectEnvironment: vi.fn(async (_projectId: string) => ({
    env: { APPXPROMPT_SERVER_KEY: "sk", OPENAI_API_KEY: "x" } as Record<string, string>,
    secretNames: ["APPXPROMPT_SERVER_KEY", "OPENAI_API_KEY"],
  })),
}))

vi.mock("@/lib/services/store", () => store)

const A = "11111111-1111-4111-8111-111111111111"

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
})

afterEach(() => {
  vi.unstubAllEnvs()
  store.loadProjectEnvironment.mockClear()
})

/** What launcher.mjs counts as the self-check's envKeys: the secrets that reached next dev's env. */
function launcherEnvKeys(secrets: Record<string, string>) {
  const input = parseLaunchInput(
    JSON.stringify({ projectId: A, previewSecret: sitePreviewSecret(A), internalSecret: siteInternalSecret(A), port: 3000, secrets }),
  )
  const draft = childEnv(input, { PATH: "/bin" }, { egressBlocked: true, envKeys: 0 })
  return new Set(Object.keys(input.secrets).filter((name) => typeof draft[name] === "string")).size
}

describe("siteRuntimeSecrets", () => {
  it("gives the VM its owner secret and the server key", async () => {
    expect(await siteRuntimeSecrets(A, "preview")).toEqual({ APPX_OWNER_SECRET: siteOwnerSecret(A, "preview"), APPXPROMPT_SERVER_KEY: "sk" })
    expect(store.loadProjectEnvironment).toHaveBeenCalledWith(A)
  })

  it("leaves the services' secrets out with the integrations off", async () => {
    expect(Object.keys(await siteRuntimeSecrets(A, "preview"))).not.toContain("OPENAI_API_KEY")
  })

  it("gives each target its own owner secret", async () => {
    expect((await siteRuntimeSecrets(A, "live")).APPX_OWNER_SECRET).toBe(siteOwnerSecret(A, "live"))
    expect((await siteRuntimeSecrets(A, "preview")).APPX_OWNER_SECRET).not.toBe(siteOwnerSecret(A, "live"))
  })

  it("leaves the server key out when the project has none", async () => {
    store.loadProjectEnvironment.mockResolvedValueOnce({ env: {}, secretNames: [] })
    expect(await siteRuntimeSecrets(A, "preview")).toEqual({ APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") })
    store.loadProjectEnvironment.mockResolvedValueOnce({ env: { APPXPROMPT_SERVER_KEY: "" }, secretNames: [] })
    expect(await siteRuntimeSecrets(A, "preview")).toEqual({ APPX_OWNER_SECRET: siteOwnerSecret(A, "preview") })
  })

  it("passes on a failed load rather than starting a VM without the key", async () => {
    store.loadProjectEnvironment.mockRejectedValueOnce(new Error("db down"))
    await expect(siteRuntimeSecrets(A, "preview")).rejects.toThrow("db down")
  })
})

describe("the runner's self-check with these secrets", () => {
  it("counts 2 with the server key and 1 without it, as the runner expects", async () => {
    const both = await siteRuntimeSecrets(A, "preview")
    expect(Object.keys(both)).toHaveLength(2)
    expect(launcherEnvKeys(both)).toBe(2)
    store.loadProjectEnvironment.mockResolvedValueOnce({ env: {}, secretNames: [] })
    const ownerOnly = await siteRuntimeSecrets(A, "preview")
    expect(Object.keys(ownerOnly)).toHaveLength(1)
    expect(launcherEnvKeys(ownerOnly)).toBe(1)
  })

  it("is what the production runner sends, with the preview's owner secret", () => {
    const source = readFileSync("lib/site-sandbox/vercel-site-runner.ts", "utf8")
    expect(source).toContain('credentials: (id) => siteRuntimeSecrets(id, "preview")')
    expect(source).not.toMatch(/siteRuntimeSecrets\([^)]*"live"/)
  })
})
