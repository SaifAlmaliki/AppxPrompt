import { describe, expect, it, vi } from "vitest"

import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import {
  envDeclarations,
  envRequirements,
  MAX_BUILD_OUTPUT,
  PREVIEW_ONLY_ENV,
  publishedSiteCredentials,
  SITE_ENV_SOURCES,
  type SiteEnvContext,
  scrubSecrets,
  siteEnvVars,
} from "@/lib/publish/site/env"
import { SERVER_KEY_NAME } from "@/lib/services/protocol"
import { childEnv } from "@/site-template/appx/launch-config.mjs"
import { SITE_PLAN } from "./fixtures"

const generatedEnv = () => generatedSiteFiles(SITE_PLAN).find((f) => f.path === "lib/env.ts")!.content

const SRC = `import { createEnv } from "@t3-oss/env-nextjs"\nimport { z } from "zod"\nexport const env = createEnv({\n  server: { APPXPROMPT_SERVER_KEY: z.string().min(1), OPTIONAL_X: z.string().optional(), WITH_DEFAULT: z.string().default("a") },\n  client: { NEXT_PUBLIC_SITE_URL: z.string().url() },\n  runtimeEnv: {},\n})\n`

const ctx: SiteEnvContext = {
  projectId: "p1",
  siteUrl: "https://physio-clinic-x7k2.appxprompt.com",
  runtimeSecrets: { APPX_OWNER_SECRET: "o".repeat(43), APPXPROMPT_SERVER_KEY: "k".repeat(43) },
  credentials: {},
  allowedHosts: [],
  secretNames: [],
}

describe("envRequirements", () => {
  it("returns the required server and client keys of the createEnv call", () => {
    expect(envRequirements(SRC)).toEqual([
      { name: "APPXPROMPT_SERVER_KEY", scope: "server" },
      { name: "NEXT_PUBLIC_SITE_URL", scope: "client" },
    ])
  })

  it("is empty without a createEnv call", () => {
    expect(envRequirements("export const x = 1")).toEqual([])
  })

  it("counts .optional( and .default( anywhere in the chain, and z.optional(", () => {
    const src = `export const env = createEnv({ server: { A: z.string().optional().describe("a"), B: z.optional(z.string()), "C": z.string().min(1), D: z.string().default("d").min(1) } })`
    expect(envRequirements(src)).toEqual([{ name: "C", scope: "server" }])
    expect(envDeclarations(src).map((d) => d.name)).toEqual(["A", "B", "C", "D"])
  })

  it("throws on a file that doesn't parse", () => {
    expect(() => envRequirements("export const env = createEnv({ server: { A: ")).toThrow()
  })
})

describe("SITE_ENV_SOURCES", () => {
  it("has a production source for every variable the generated lib/env.ts requires", () => {
    for (const { name } of envRequirements(generatedEnv())) expect(name in SITE_ENV_SOURCES).toBe(true)
  })

  it("sources every non-preview variable the generated lib/env.ts declares, optional or not", () => {
    const declared = envDeclarations(generatedEnv()).map((d) => d.name)
    expect(declared.length).toBeGreaterThan(0)
    for (const name of declared) {
      if (!PREVIEW_ONLY_ENV.includes(name)) expect(name in SITE_ENV_SOURCES, name).toBe(true)
    }
  })

  it("never sources a preview-only variable", () => {
    for (const name of ["APPX_PREVIEW_SECRET", "APPX_INTERNAL_SECRET", "APPX_SELFCHECK", ...PREVIEW_ONLY_ENV]) {
      expect(name in SITE_ENV_SOURCES, name).toBe(false)
    }
  })

  it("lists every name the preview launcher sets, besides the project id, as preview-only", () => {
    const input = { projectId: "p", previewSecret: "s", internalSecret: "i", port: 3000, secrets: {} }
    const names = Object.keys(childEnv(input, {}, { egressBlocked: true, envKeys: 0 }))
    for (const name of names) {
      if (name !== "APPX_PROJECT_ID") expect(PREVIEW_ONLY_ENV, name).toContain(name)
    }
    expect(PREVIEW_ONLY_ENV).toContain("APPX_DIST_DIR")
  })

  it("doesn't skip validation", () => {
    expect(generatedEnv()).not.toMatch(/skipValidation/)
  })

  it("has no NEXT_PUBLIC_ source: the generated site reads none", () => {
    expect(Object.keys(SITE_ENV_SOURCES).some((name) => name.startsWith("NEXT_PUBLIC_"))).toBe(false)
  })
})

describe("siteEnvVars", () => {
  it("sends the sources with values and finds nothing missing", () => {
    const { vars, missing } = siteEnvVars([{ name: SERVER_KEY_NAME, scope: "server" }], ctx)
    expect(vars).toContainEqual({ key: SERVER_KEY_NAME, value: "k".repeat(43), secret: true })
    expect(vars).toContainEqual({ key: "APPX_OWNER_SECRET", value: "o".repeat(43), secret: true })
    expect(vars).toContainEqual({ key: "APPX_PROJECT_ID", value: "p1", secret: false })
    expect(vars).toContainEqual({ key: "SITE_URL", value: ctx.siteUrl, secret: false })
    expect(vars.some((v) => v.key === "APPX_PREVIEW_SECRET")).toBe(false)
    expect(missing).toEqual([])
  })

  it("takes only the names it sources from the runtime secrets", () => {
    const { vars } = siteEnvVars([], {
      ...ctx,
      runtimeSecrets: { ...ctx.runtimeSecrets, UNKNOWN_KEY: "u".repeat(20), APPX_PREVIEW_SECRET: "p".repeat(20) },
    })
    expect(vars.map((v) => v.key).sort()).toEqual(["APPXPROMPT_SERVER_KEY", "APPX_OWNER_SECRET", "APPX_PROJECT_ID", "SITE_URL"])
  })

  it("leaves out a source with no value, and reports it when required", () => {
    const { vars, missing } = siteEnvVars([{ name: SERVER_KEY_NAME, scope: "server" }], { ...ctx, runtimeSecrets: {} })
    expect(vars.some((v) => v.key === SERVER_KEY_NAME || v.key === "APPX_OWNER_SECRET")).toBe(false)
    expect(missing).toEqual([SERVER_KEY_NAME])
  })

  it("fills a required name from the credentials, as a secret", () => {
    const required = [{ name: "STRIPE_SECRET_KEY", scope: "server" as const }]
    expect(siteEnvVars(required, ctx).missing).toEqual(["STRIPE_SECRET_KEY"])
    const withKey = siteEnvVars(required, { ...ctx, credentials: { STRIPE_SECRET_KEY: "sk_test_1234" } })
    expect(withKey.missing).toEqual([])
    expect(withKey.vars).toContainEqual({ key: "STRIPE_SECRET_KEY", value: "sk_test_1234", secret: true })
  })

  it("sends every credential, required or not", () => {
    const { vars } = siteEnvVars([], { ...ctx, credentials: { RESEND_API_KEY: "re_123456" } })
    expect(vars).toContainEqual({ key: "RESEND_API_KEY", value: "re_123456", secret: true })
  })

  it("throws on a credential that's public, not an env name, or takes a sourced or preview-only name", () => {
    for (const name of ["NEXT_PUBLIC_LEAK", "lower_case", "1ABC", "A-B", "", "APPX_OWNER_SECRET", "SITE_URL", "APPX_PREVIEW_SECRET", "PORT"]) {
      expect(() => siteEnvVars([], { ...ctx, credentials: { [name]: "x" } }), name).toThrow()
    }
  })

  it("throws on a credential the website's name rules refuse", () => {
    for (const name of ["PATH", "VERCEL_URL", "NPM_TOKEN", "HTTPS_PROXY", "APPX_SECRET_NAMES", "NODE_OPTIONS"]) {
      expect(() => siteEnvVars([], { ...ctx, credentials: { [name]: "secret-value-123" } }), name).toThrow(name)
    }
  })

  it("never puts a malformed credential name in its error, since it may be a pasted value", () => {
    expect(() => siteEnvVars([], { ...ctx, credentials: { "sk-live-abcdef123456": "x" } })).toThrow(/^(?!.*sk-live)/)
  })

  it("sends the allowed hosts and the secret names comma-joined, as plain values that scrubbing never hides", () => {
    const withServices = {
      ...ctx,
      credentials: { OPENAI_API_KEY: "sk-test-0123456789" },
      allowedHosts: ["api.openai.com", "auth.cloudhike.test"],
      secretNames: ["OPENAI_API_KEY", "STRIPE_SECRET_KEY"],
    }
    const { vars } = siteEnvVars([], withServices)
    expect(vars).toContainEqual({ key: "APPX_ALLOWED_HOSTS", value: "api.openai.com,auth.cloudhike.test", secret: false })
    expect(vars).toContainEqual({ key: "APPX_SECRET_NAMES", value: "OPENAI_API_KEY,STRIPE_SECRET_KEY", secret: false })
    // What the publisher hides: every secret it sends, and the runtime secrets and credentials.
    const hidden = [
      ...vars.flatMap((v) => (v.secret ? [v.value] : [])),
      ...Object.values(withServices.runtimeSecrets),
      ...Object.values(withServices.credentials),
    ]
    const output = "hosts api.openai.com,auth.cloudhike.test names OPENAI_API_KEY,STRIPE_SECRET_KEY key sk-test-0123456789"
    expect(scrubSecrets(output, hidden)).toBe("hosts api.openai.com,auth.cloudhike.test names OPENAI_API_KEY,STRIPE_SECRET_KEY key [hidden]")
    // None of them, none sent.
    expect(siteEnvVars([], ctx).vars.some((v) => v.key === "APPX_ALLOWED_HOSTS" || v.key === "APPX_SECRET_NAMES")).toBe(false)
  })

  it("refuses a credential named like the new system variables", () => {
    for (const name of ["APPX_ALLOWED_HOSTS", "APPX_SECRET_NAMES", "APPX_INTERNAL_SECRET"]) {
      expect(() => siteEnvVars([], { ...ctx, credentials: { [name]: "value-0123456789" } }), name).toThrow()
    }
  })

  it("reports a required client variable it has no value for", () => {
    expect(siteEnvVars([{ name: "NEXT_PUBLIC_MAPS_KEY", scope: "client" }], ctx).missing).toEqual(["NEXT_PUBLIC_MAPS_KEY"])
  })
})

describe("scrubSecrets", () => {
  it("hides secrets of 6 or more characters, longest first", () => {
    expect(scrubSecrets("key=abc123secret ok", ["abc123secret", "abc"])).toBe("key=[hidden] ok")
    expect(scrubSecrets("a=abcdef b=abcdefgh", ["abcdef", "abcdefgh"])).toBe("a=[hidden] b=[hidden]")
  })

  it("hides the URL-encoded and base64url forms too", () => {
    const secret = "s3cr+t/v@lue=="
    const text = `raw ${secret} url ${encodeURIComponent(secret)} b64 ${Buffer.from(secret).toString("base64url")}`
    const out = scrubSecrets(text, [secret])
    expect(out).toBe("raw [hidden] url [hidden] b64 [hidden]")
  })

  it("hides the base64 and hex forms too", () => {
    const secret = "sk-live-0123456789abcdef"
    const hex = Buffer.from(secret).toString("hex")
    const text = `b64 ${Buffer.from(secret).toString("base64")} hex ${hex} HEX ${hex.toUpperCase()}`
    expect(scrubSecrets(text, [secret])).toBe("b64 [hidden] hex [hidden] HEX [hidden]")
  })

  it("treats a secret as text, not a pattern", () => {
    expect(scrubSecrets("x=a.b*c+d? y=aXbbbcd", ["a.b*c+d?"])).toBe("x=[hidden] y=aXbbbcd")
  })

  it("keeps the last MAX_BUILD_OUTPUT characters", () => {
    expect(scrubSecrets("x".repeat(9000), [])).toHaveLength(MAX_BUILD_OUTPUT)
    expect(MAX_BUILD_OUTPUT).toBe(8000)
    expect(scrubSecrets(`${"y".repeat(9000)}end`, [])).toMatch(/end$/)
  })
})

describe("publishedSiteCredentials", () => {
  it("is empty with the integrations off, before loading anything", async () => {
    vi.stubEnv("APP_INTEGRATIONS", "")
    expect(await publishedSiteCredentials("p")).toEqual({})
    vi.unstubAllEnvs()
  })
})
