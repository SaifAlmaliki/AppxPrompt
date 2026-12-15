import { readFileSync } from "node:fs"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ServiceDefinition } from "@/lib/services/protocol"
import { sitePlanFixture } from "../agent/web/fixtures"

const mocks = vi.hoisted(() => ({ env: {} as Record<string, string>, plan: null as unknown }))

const OPENAI: ServiceDefinition = {
  slug: "openai",
  name: "OpenAI",
  purpose: "Writes replies",
  docsUrl: "https://platform.openai.com/docs",
  authKind: "api_key",
  fields: [
    { name: "OPENAI_API_KEY", label: "API key", kind: "secret", help: "" },
    { name: "OPENAI_ORG", label: "Organisation", kind: "public", help: "" },
  ],
  allowedHosts: ["api.openai.com"],
  oauth: null,
  check: null,
  setupSteps: "",
  notes: "",
}

vi.mock("@/lib/services/store", () => ({
  loadProjectEnvironment: vi.fn(async () => ({ env: mocks.env, secretNames: [] })),
  listServiceDefinitions: vi.fn(async () => [OPENAI]),
  listServiceSummaries: vi.fn(async () => [{ status: "connected", allowedHosts: ["api.openai.com"] }]),
}))
vi.mock("@/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db")>()
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") return (resolve: (value: unknown) => void) => resolve(mocks.plan ? [{ plan: mocks.plan }] : [])
          return () => chain()
        },
      },
    )
  return { ...real, db: { select: () => chain() } }
})

import { siteOutputSecrets } from "@/lib/agent/web/tool-output"
import { siteCredentialsFingerprint, siteRuntimeSecrets } from "@/lib/site-sandbox/secrets"
import { siteInternalSecret, siteOwnerSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { childEnv, parseLaunchInput } from "@/site-template/appx/launch-config.mjs"
import { setup } from "./site-runner-fakes"

const P = "11111111-1111-4111-8111-111111111111"
const OPENAI_KEY = "sk-openai-" + "o".repeat(30)
const SERVER_KEY = "server-key-" + "k".repeat(30)
const HOSTS = "api.openai.com,auth.cloudhike.dev"

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.stubEnv("APP_INTEGRATIONS", "1")
  mocks.env = { APPXPROMPT_SERVER_KEY: SERVER_KEY, OPENAI_API_KEY: OPENAI_KEY, OPENAI_ORG: "org-public-value", NEXT_PUBLIC_X: "leak-value" }
  mocks.plan = { ...sitePlanFixture(), backend: { apiPath: `/api/apps/${P}`, authUrl: "https://auth.cloudhike.dev", authKey: "pk", services: [] } }
})

afterEach(() => {
  vi.unstubAllEnvs()
})

function launcherEnvKeys(secrets: Record<string, string>) {
  const input = parseLaunchInput(
    JSON.stringify({ projectId: P, previewSecret: sitePreviewSecret(P), internalSecret: siteInternalSecret(P), port: 3000, secrets }),
  )
  const draft = childEnv(input, { PATH: "/bin" }, { egressBlocked: true, envKeys: 0 })
  return new Set(Object.keys(input.secrets).filter((name) => typeof draft[name] === "string")).size
}

describe("siteRuntimeSecrets with the services' credentials", () => {
  it("adds the services' credentials, the hosts and the secret names to Phase 5's", async () => {
    const secrets = await siteRuntimeSecrets(P, "preview")
    expect(Object.keys(secrets).sort()).toEqual(
      ["APPXPROMPT_SERVER_KEY", "APPX_ALLOWED_HOSTS", "APPX_OWNER_SECRET", "APPX_SECRET_NAMES", "OPENAI_API_KEY", "OPENAI_ORG"].sort(),
    )
    expect(secrets).toMatchObject({ APPX_ALLOWED_HOSTS: HOSTS, APPX_SECRET_NAMES: "OPENAI_API_KEY", APPX_OWNER_SECRET: siteOwnerSecret(P, "preview") })
  })

  it("gives the live site its own owner secret and the same services", async () => {
    const live = await siteRuntimeSecrets(P, "live")
    expect(live.APPX_OWNER_SECRET).toBe(siteOwnerSecret(P, "live"))
    expect(live.OPENAI_API_KEY).toBe(OPENAI_KEY)
  })

  it("is Phase 5's two with the integrations off", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "")
    expect(Object.keys(await siteRuntimeSecrets(P, "preview")).sort()).toEqual(["APPXPROMPT_SERVER_KEY", "APPX_OWNER_SECRET"])
  })

  it("counts as many on the launcher as it sends", async () => {
    const secrets = await siteRuntimeSecrets(P, "preview")
    expect(launcherEnvKeys(secrets)).toBe(Object.keys(secrets).length)
  })
})

describe("siteOutputSecrets with the services' credentials", () => {
  it("hides the services' values but not the hosts or the secret names, which the owner may read", async () => {
    const hidden = await siteOutputSecrets(P)
    expect(hidden).toContain(OPENAI_KEY)
    expect(hidden).toContain(SERVER_KEY)
    expect(hidden).not.toContain(HOSTS)
    expect(hidden).not.toContain("OPENAI_API_KEY")
  })
})

describe("siteCredentialsFingerprint", () => {
  it("is the same for the same values in any order, and differs when one changes", () => {
    expect(siteCredentialsFingerprint({ A_KEY: "a", B_KEY: "b" })).toBe(siteCredentialsFingerprint({ B_KEY: "b", A_KEY: "a" }))
    expect(siteCredentialsFingerprint({ A_KEY: "a" })).not.toBe(siteCredentialsFingerprint({ A_KEY: "b" }))
    expect(siteCredentialsFingerprint({ A_KEY: "a" })).not.toBe(siteCredentialsFingerprint({ B_KEY: "a" }))
    expect(siteCredentialsFingerprint({ AB: "c" })).not.toBe(siteCredentialsFingerprint({ A: "bc" }))
  })

  it("never holds a value", () => {
    expect(siteCredentialsFingerprint({ OPENAI_API_KEY: OPENAI_KEY })).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("a VM started with them", () => {
  it("starts with a self-check count that matches, with no value outside stdin, and keeps their fingerprint", async () => {
    const credentials = await siteRuntimeSecrets(P, "preview")
    const t = setup({ credentials })
    expect(await t.runner.open({ projectId: P, userId: 7, plan: "pro" })).toEqual({ state: "starting" })
    await t.settle()
    const row = await t.state.get(P)
    expect(row?.sandboxId).toBeTruthy()
    expect(row?.credentialsFingerprint).toBe(siteCredentialsFingerprint(credentials))

    const handle = t.handles.get(row!.sandboxId!)!
    const outside = JSON.stringify([t.created, handle.writes, handle.runArgs && { ...handle.runArgs, stdin: undefined }])
    for (const [name, value] of Object.entries(credentials)) {
      if (name === "APPX_ALLOWED_HOSTS" || name === "APPX_SECRET_NAMES") continue
      expect(outside).not.toContain(value)
      expect(handle.stdin).toContain(value)
    }
  })

  it("is what the production runner wires: these credentials over stdin and the services' hosts in its policy", () => {
    const source = readFileSync("lib/site-sandbox/vercel-site-runner.ts", "utf8")
    expect(source).toContain('credentials: (id) => siteRuntimeSecrets(id, "preview")')
    expect(source).toContain("allowedHosts: siteVmAllowedHosts")
    expect(source).toContain("files: listSiteFiles")
  })
})
