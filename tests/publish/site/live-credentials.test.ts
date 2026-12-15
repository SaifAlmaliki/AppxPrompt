// What a published site gets for its services: the credential values (siteCredentialNames, valued from the
// project's environment), and the hosts and secret names built from that same list.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ServiceDefinition } from "@/lib/services/protocol"
import type { SitePlan } from "@/lib/site-protocol"
import { sitePlanFixture } from "../../agent/web/fixtures"

const mocks = vi.hoisted(() => ({
  env: {} as Record<string, string>,
  definitions: [] as unknown[],
  summaries: [] as unknown[],
  plan: null as unknown,
}))

vi.mock("@/lib/services/store", () => ({
  loadProjectEnvironment: vi.fn(async () => ({ env: mocks.env, secretNames: [] })),
  listServiceDefinitions: vi.fn(async () => mocks.definitions),
  listServiceSummaries: vi.fn(async () => mocks.summaries),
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

import { publishedSiteCredentials, publishedSiteServices, SITE_ENV_SOURCES, siteEnvVars, type SiteEnvContext } from "@/lib/publish/site/env"
import { SERVER_KEY_NAME } from "@/lib/services/protocol"
import { siteCredentialNames } from "@/lib/site-server/credentials"

const P = "11111111-1111-4111-8111-111111111111"
const SENTINEL = "sk-live-SENTINEL1234567890abcd"

function definition(over: Partial<ServiceDefinition>): ServiceDefinition {
  return {
    slug: "openai",
    name: "OpenAI",
    purpose: "Writes replies",
    docsUrl: "https://platform.openai.com/docs",
    authKind: "api_key",
    fields: [{ name: "OPENAI_API_KEY", label: "API key", kind: "secret", help: "" }],
    allowedHosts: ["api.openai.com"],
    oauth: null,
    check: null,
    setupSteps: "",
    notes: "",
    ...over,
  }
}

const CALENDAR = definition({
  slug: "google-calendar",
  name: "Google Calendar",
  authKind: "oauth2",
  fields: [
    { name: "GOOGLE_CALENDAR_CLIENT_ID", label: "Client ID", kind: "public", help: "" },
    { name: "GOOGLE_CALENDAR_CLIENT_SECRET", label: "Client secret", kind: "secret", help: "" },
  ],
  allowedHosts: ["www.googleapis.com"],
})
const REFUSED = definition({ slug: "odd", fields: [{ name: "NEXT_PUBLIC_ODD_KEY", label: "", kind: "secret", help: "" }] })

const plan = (): SitePlan => ({ ...sitePlanFixture(), backend: { apiPath: `/api/apps/${P}`, authUrl: "https://auth.cloudhike.dev", authKey: "pk", services: [] } })

beforeEach(() => {
  vi.stubEnv("APP_INTEGRATIONS", "1")
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
  mocks.env = {
    [SERVER_KEY_NAME]: "server-key-value",
    OPENAI_API_KEY: SENTINEL,
    GOOGLE_CALENDAR_CLIENT_ID: "client-id-value",
    GOOGLE_CALENDAR_CLIENT_SECRET: "client-secret-value",
    GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
    NEXT_PUBLIC_ODD_KEY: "leak-value",
    NOT_A_FIELD: "stray-value",
  }
  mocks.definitions = [definition({}), CALENDAR, REFUSED]
  mocks.summaries = [
    { status: "connected", allowedHosts: ["api.openai.com"] },
    { status: "connected", allowedHosts: ["www.googleapis.com"] },
  ]
  mocks.plan = plan()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

const context = (services: Awaited<ReturnType<typeof publishedSiteServices>>): SiteEnvContext => ({
  projectId: P,
  siteUrl: "https://physio-clinic-x7k2.appxprompt.com",
  runtimeSecrets: { APPX_OWNER_SECRET: "o".repeat(43), [SERVER_KEY_NAME]: "server-key-value" },
  ...services,
})

describe("publishedSiteServices", () => {
  it("gives the credential values only, with the services' hosts and CloudHike Auth's, and the secret names", async () => {
    const services = await publishedSiteServices(P)
    expect(services).toEqual({
      credentials: {
        OPENAI_API_KEY: SENTINEL,
        GOOGLE_CALENDAR_CLIENT_ID: "client-id-value",
        GOOGLE_CALENDAR_CLIENT_SECRET: "client-secret-value",
        GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
      },
      allowedHosts: ["api.openai.com", "auth.cloudhike.dev", "www.googleapis.com"],
      secretNames: ["OPENAI_API_KEY", "GOOGLE_CALENDAR_CLIENT_SECRET", "GOOGLE_CALENDAR_REFRESH_TOKEN"],
    })
    expect(await publishedSiteCredentials(P)).toEqual(services.credentials)
  })

  it("leaves the system entries to SITE_ENV_SOURCES", async () => {
    const { credentials } = await publishedSiteServices(P)
    for (const name of [SERVER_KEY_NAME, "APPX_ALLOWED_HOSTS", "APPX_SECRET_NAMES", "APPX_APP_URL", "APPX_INTERNAL_SECRET"]) {
      expect(credentials, name).not.toHaveProperty(name)
    }
    expect(SITE_ENV_SOURCES).not.toHaveProperty("APPX_APP_URL")
    expect(SITE_ENV_SOURCES).not.toHaveProperty("APPX_INTERNAL_SECRET")
  })

  it("is empty with the integrations off", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "")
    expect(await publishedSiteServices(P)).toEqual({ credentials: {}, allowedHosts: [], secretNames: [] })
    expect(await publishedSiteCredentials(P)).toEqual({})
  })
})

describe("the variables a published site is sent", () => {
  it("names every secret credential it sends in APPX_SECRET_NAMES, and no public one", async () => {
    const { vars } = siteEnvVars([], context(await publishedSiteServices(P)))
    const listed = new Set(vars.find((v) => v.key === "APPX_SECRET_NAMES")!.value.split(","))
    const names = await siteCredentialNames(P)
    let checked = 0
    for (const { name, secret } of names) {
      const sent = vars.find((v) => v.key === name)
      if (!sent) continue
      checked++
      expect(listed.has(name), name).toBe(secret)
    }
    expect(checked).toBe(4)
    // Every name listed is one it sent.
    for (const name of listed) expect(vars.some((v) => v.key === name), name).toBe(true)
  })

  it("sends every credential as a secret, and the hosts and names as plain values", async () => {
    const services = await publishedSiteServices(P)
    const { vars } = siteEnvVars([], context(services))
    for (const name of Object.keys(services.credentials)) expect(vars.find((v) => v.key === name)?.secret, name).toBe(true)
    expect(vars).toContainEqual({ key: "APPX_ALLOWED_HOSTS", value: "api.openai.com,auth.cloudhike.dev,www.googleapis.com", secret: false })
    expect(vars.find((v) => v.key === "APPX_SECRET_NAMES")?.secret).toBe(false)
    expect(vars.some((v) => v.key === "NEXT_PUBLIC_ODD_KEY" || v.key === "NOT_A_FIELD")).toBe(false)
  })

  it("keeps the auth host for signed-in routes with no service connected", async () => {
    mocks.definitions = []
    mocks.summaries = []
    const services = await publishedSiteServices(P)
    expect(services).toEqual({ credentials: {}, allowedHosts: ["auth.cloudhike.dev"], secretNames: [] })
    const { vars } = siteEnvVars([], context(services))
    expect(vars).toContainEqual({ key: "APPX_ALLOWED_HOSTS", value: "auth.cloudhike.dev", secret: false })
    expect(vars.some((v) => v.key === "APPX_SECRET_NAMES")).toBe(false)
  })
})
