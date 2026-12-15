import { describe, expect, it } from "vitest"

import { SITE_ENV_VARS } from "@/lib/generated-site/generate/server"
import { PREVIEW_ONLY_ENV, SITE_ENV_SOURCES } from "@/lib/publish/site/env"
import { refreshTokenName } from "@/lib/services/protocol"
import {
  SITE_RESERVED_ENV_NAMES,
  SITE_RESERVED_ENV_PREFIXES,
  SITE_SYSTEM_ENV,
  siteEnvNameProblem,
  siteServiceSlugProblem,
} from "@/lib/site-server/env-names"

describe("siteEnvNameProblem", () => {
  it.each(["NEXT_PUBLIC_KEY", "VERCEL_URL", "TZ", "PATH", "APPX_X", "APPXPROMPT_SERVER_KEY", "NODE_OPTIONS", "AWS_LAMBDA_FUNCTION_NAME"])(
    "refuses %s",
    (n) => expect(siteEnvNameProblem(n)).not.toBeNull(),
  )

  it.each(["OPENAI_API_KEY", "STRIPE_SECRET_KEY", "AWS_ACCESS_KEY_ID", "GOOGLE_CALENDAR_REFRESH_TOKEN", "USER_API_KEY", "LANGFUSE_SECRET_KEY", "NEXTCLOUD_TOKEN", "PROXY_KEY"])(
    "accepts %s",
    (n) => expect(siteEnvNameProblem(n)).toBeNull(),
  )

  it("says why a public name is refused, naming only the name", () => {
    expect(siteEnvNameProblem("NEXT_PUBLIC_KEY")).toBe("NEXT_PUBLIC_KEY would be sent to every visitor's browser. Use a name without NEXT_PUBLIC_.")
  })

  it("refuses every name AppxPrompt or the preview sets", () => {
    const names = [...SITE_SYSTEM_ENV, ...Object.keys(SITE_ENV_SOURCES), ...SITE_ENV_VARS.map((v) => v.name), ...PREVIEW_ONLY_ENV]
    expect(names).toEqual(expect.arrayContaining(["APPX_SECRET_NAMES", "APPX_ALLOWED_HOSTS", "SITE_URL", "APPX_PREVIEW_SECRET", "NEXT_TELEMETRY_DISABLED"]))
    for (const name of names) expect(siteEnvNameProblem(name), name).not.toBeNull()
  })

  it("refuses the reserved names and prefixes", () => {
    for (const name of SITE_RESERVED_ENV_NAMES) expect(siteEnvNameProblem(name), name).not.toBeNull()
    for (const prefix of SITE_RESERVED_ENV_PREFIXES) expect(siteEnvNameProblem(`${prefix}KEY`), prefix).not.toBeNull()
  })

  it.each([
    "NOW_TOKEN",
    "NPM_TOKEN",
    "YARN_RC_FILENAME",
    "TURBO_TOKEN",
    "LD_PRELOAD",
    "DYLD_INSERT_LIBRARIES",
    "GIT_DIR",
    "SSL_CERT_FILE",
    "LC_ALL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "OPENAI_PROXY",
    "NO_PROXY",
    "LANG",
    "SHELL",
    "USER",
    "PWD",
    "TMPDIR",
    "HOME",
    "TEMP",
    "PORT",
    "HOSTNAME",
    "NODE_ENV",
    "CI",
  ])("refuses the runtime's %s", (n) => expect(siteEnvNameProblem(n)).not.toBeNull())

  it.each(["", "lower_case", "openai_api_key", "1ABC", "A-B", "A B", "Ä_KEY", "OPENAI_API_KEY\n"])("refuses the malformed name %j", (n) =>
    expect(siteEnvNameProblem(n)).not.toBeNull(),
  )

  it("never repeats a malformed name, which may be a pasted value", () => {
    expect(siteEnvNameProblem("sk-live-abcdef123456")).not.toContain("sk-live")
  })
})

describe("siteServiceSlugProblem", () => {
  it.each(["vercel", "next", "node", "npm", "now", "yarn", "turbo", "ld", "dyld", "git", "ssl", "lc", "appx", "appxprompt", "site", "https", "http", "no"])(
    "refuses %s",
    (slug) => expect(siteServiceSlugProblem(slug)).not.toBeNull(),
  )

  it.each(["next-auth", "vercel-blob", "appx-tools", "node-red"])("refuses %s, whose names would start with a reserved prefix", (slug) =>
    expect(siteServiceSlugProblem(slug)).not.toBeNull(),
  )

  it.each(["openai", "google-calendar", "stripe", "aws", "nextcloud", "site-search", "github", "resend"])("accepts %s", (slug) =>
    expect(siteServiceSlugProblem(slug)).toBeNull(),
  )

  it("refuses backend, the name a website's CloudHike backend goes by", () => {
    expect(siteServiceSlugProblem("backend")).toMatch(/^The slug backend is the site's own backend/)
    expect(siteServiceSlugProblem("backend-api")).toBeNull()
  })

  it("accepts a slug only when its own names pass", () => {
    for (const slug of ["openai", "google-calendar", "stripe"]) {
      expect(siteEnvNameProblem(refreshTokenName(slug))).toBeNull()
    }
  })
})
