import { readFileSync } from "node:fs"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { ServiceDefinition, ServiceSummary } from "@/lib/services/protocol"
import type { SitePlan } from "@/lib/site-protocol"
import { sitePlanFixture } from "../agent/web/fixtures"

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

import {
  credentialNamesOf,
  siteCredentialNames,
  siteServiceCredentials,
  siteServiceHosts,
  siteVmAllowedHosts,
} from "@/lib/site-server/credentials"

const P = "11111111-1111-4111-8111-111111111111"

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

const OPENAI = definition({})
const CALENDAR = definition({
  slug: "google-calendar",
  name: "Google Calendar",
  authKind: "oauth2",
  fields: [
    { name: "GOOGLE_CALENDAR_CLIENT_ID", label: "Client ID", kind: "public", help: "" },
    { name: "GOOGLE_CALENDAR_CLIENT_SECRET", label: "Client secret", kind: "secret", help: "" },
  ],
  allowedHosts: ["www.googleapis.com", "oauth2.googleapis.com"],
})
const REFUSED = definition({
  slug: "odd",
  fields: [
    { name: "NEXT_PUBLIC_ODD_KEY", label: "", kind: "secret", help: "" },
    { name: "APPX_ODD", label: "", kind: "secret", help: "" },
    { name: "_ODD_KEY", label: "", kind: "secret", help: "" },
    { name: "HTTPS_PROXY", label: "", kind: "public", help: "" },
  ],
})

function summary(status: ServiceSummary["status"], allowedHosts: string[]) {
  return { status, allowedHosts }
}

function planWithAuth(authUrl: string | null): SitePlan {
  return { ...sitePlanFixture(), backend: { apiPath: `/api/apps/${P}`, authUrl, authKey: "pk", services: [] } }
}

beforeEach(() => {
  vi.stubEnv("APP_INTEGRATIONS", "1")
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
  mocks.env = {
    APPXPROMPT_SERVER_KEY: "server-key-value",
    OPENAI_API_KEY: "sk-openai-value",
    GOOGLE_CALENDAR_CLIENT_ID: "client-id-value",
    GOOGLE_CALENDAR_CLIENT_SECRET: "client-secret-value",
    GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
    NEXT_PUBLIC_ODD_KEY: "leak-value",
    NOT_A_FIELD: "stray-value",
  }
  mocks.definitions = [OPENAI, CALENDAR, REFUSED]
  mocks.summaries = [summary("connected", ["api.openai.com"]), summary("connected", ["www.googleapis.com", "oauth2.googleapis.com"])]
  mocks.plan = planWithAuth("https://auth.cloudhike.dev")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("siteServiceHosts", () => {
  it("keeps connected services' hosts and CloudHike Auth's, lowercase, sorted and unique, never an IP or localhost", () => {
    expect(
      siteServiceHosts(
        [
          summary("connected", ["API.OpenAI.com", "10.0.0.1", "localhost", "api.openai.com", "[::1]", "dev.localhost"]),
          summary("missing", ["api.zernio.com"]),
          summary("rejected", ["api.rejected.com"]),
        ],
        planWithAuth("https://Auth.CloudHike.dev/"),
      ),
    ).toEqual(["api.openai.com", "auth.cloudhike.dev"])
  })

  it("doesn't list AppxPrompt: server/data.ts calls the gateway with a plain fetch", () => {
    expect(siteServiceHosts([], planWithAuth(null))).toEqual([])
    const data = readFileSync("lib/generated-site/server-files.ts", "utf8")
    const dataFile = data.slice(data.indexOf("function dataFile"), data.indexOf("export const SITE_DATA_FILE"))
    expect(dataFile).not.toContain("serverFetch")
    expect(dataFile).toContain("await fetch(API_URL")
  })

  it("takes the auth host from siteAuthHost, so an http one is left out", () => {
    expect(siteServiceHosts([], planWithAuth("http://auth.cloudhike.dev"))).toEqual([])
    expect(siteServiceHosts([], null)).toEqual([])
  })
})

describe("siteCredentialNames", () => {
  it("lists field names, secret unless public, and OAuth refresh tokens, leaving out refused names", async () => {
    expect(await siteCredentialNames(P)).toEqual([
      { name: "OPENAI_API_KEY", secret: true },
      { name: "GOOGLE_CALENDAR_CLIENT_ID", secret: false },
      { name: "GOOGLE_CALENDAR_CLIENT_SECRET", secret: true },
      { name: "GOOGLE_CALENDAR_REFRESH_TOKEN", secret: true },
    ])
  })

  it("lists a name once", () => {
    expect(credentialNamesOf([OPENAI, OPENAI])).toEqual([{ name: "OPENAI_API_KEY", secret: true }])
  })
})

describe("siteServiceCredentials", () => {
  it("sends the credentials it has names for, the server key, the hosts and the secret names", async () => {
    const sent = await siteServiceCredentials(P)
    expect(sent).toEqual({
      APPXPROMPT_SERVER_KEY: "server-key-value",
      OPENAI_API_KEY: "sk-openai-value",
      GOOGLE_CALENDAR_CLIENT_ID: "client-id-value",
      GOOGLE_CALENDAR_CLIENT_SECRET: "client-secret-value",
      GOOGLE_CALENDAR_REFRESH_TOKEN: "refresh-token-value",
      APPX_ALLOWED_HOSTS: "api.openai.com,auth.cloudhike.dev,oauth2.googleapis.com,www.googleapis.com",
      APPX_SECRET_NAMES: "OPENAI_API_KEY,GOOGLE_CALENDAR_CLIENT_SECRET,GOOGLE_CALENDAR_REFRESH_TOKEN",
    })
    expect(sent).not.toHaveProperty("APPX_APP_URL")
  })

  it("names every secret credential it sends in APPX_SECRET_NAMES, and no public one", async () => {
    const sent = await siteServiceCredentials(P)
    const listed = new Set(sent.APPX_SECRET_NAMES.split(","))
    for (const { name, secret } of await siteCredentialNames(P)) {
      if (!(name in sent)) continue
      expect(listed.has(name)).toBe(secret)
    }
  })

  it("lists only the secrets it sends", async () => {
    delete mocks.env.GOOGLE_CALENDAR_REFRESH_TOKEN
    const sent = await siteServiceCredentials(P)
    expect(sent.APPX_SECRET_NAMES).toBe("OPENAI_API_KEY,GOOGLE_CALENDAR_CLIENT_SECRET")
    expect(sent).not.toHaveProperty("GOOGLE_CALENDAR_REFRESH_TOKEN")
  })

  it("uses the environment the caller loaded", async () => {
    const sent = await siteServiceCredentials(P, { OPENAI_API_KEY: "other" })
    expect(sent.OPENAI_API_KEY).toBe("other")
    expect(sent).not.toHaveProperty("APPXPROMPT_SERVER_KEY")
  })

  it("sends nothing with the integrations off", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "")
    expect(await siteServiceCredentials(P)).toEqual({})
  })
})

describe("siteVmAllowedHosts", () => {
  it("adds the services' hosts to Phase 1's", async () => {
    expect((await siteVmAllowedHosts(P)).sort()).toEqual(
      ["api.openai.com", "appxprompt.com", "auth.cloudhike.dev", "fonts.googleapis.com", "fonts.gstatic.com", "oauth2.googleapis.com", "www.googleapis.com"].sort(),
    )
  })

  it("is Phase 1's alone with the integrations off", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "")
    expect((await siteVmAllowedHosts(P)).sort()).toEqual(["appxprompt.com", "fonts.googleapis.com", "fonts.gstatic.com"])
  })
})
