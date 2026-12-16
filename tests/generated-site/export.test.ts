import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"
import { z } from "zod"

import { projectSlug } from "@/lib/generated-app/export-project"
import { BADGE_TEXT } from "@/lib/generated-site/badge-marks"
import {
  EXPORT_CI_PATH,
  EXPORT_SCRIPTS,
  envNamesIn,
  exportedSiteFiles,
  exportReadme,
} from "@/lib/generated-site/export"
import { isSiteServerFile, siteFilesForRole } from "@/lib/generated-site/roles"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { isStamped } from "@/lib/generated-site/stamp-marks"
import { PublishBundleError, publishFiles } from "@/lib/publish/site/bundle"
import { findKeys, redactKeys } from "@/lib/services/key-patterns"
import type { SitePlan } from "@/lib/site-protocol"

import { EXPORT_AUTH_KEY, EXPORT_FILES, EXPORT_PLAN, KEY_FIXTURE, SERVER_LEAK, SHORT_LEAK } from "./export-fixtures"

const out = exportedSiteFiles(EXPORT_PLAN, EXPORT_FILES)
const paths = out.map((file) => file.path)
const file = (path: string) => {
  const found = out.find((item) => item.path === path)
  if (!found) throw new Error(`missing ${path}`)
  return found.content
}

const exampleLines = (content: string) => content.split("\n").filter((line) => line && !line.startsWith("#"))

describe("exportedSiteFiles", () => {
  it("is the starter project an owner needs", () => {
    for (const path of [
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "next.config.ts",
      "postcss.config.mjs",
      "components.json",
      "LICENSE-next-starter.md",
      ".env.example",
      ".gitignore",
      "README.md",
      ".github/workflows/ci.yml",
      "app/api/availability/route.ts",
      "app/(admin)/export/route.ts",
    ]) {
      expect(paths, path).toContain(path)
    }
    expect(paths.some((path) => /^biome\.jsonc?$/.test(path))).toBe(true)
    expect(paths.some((path) => path.startsWith("components/ui/"))).toBe(true)
    expect(paths.some((path) => path.startsWith("components/sections/"))).toBe(true)
    for (const generated of generatedSiteFiles(EXPORT_PLAN)) expect(paths, generated.path).toContain(generated.path)
    expect(new Set(paths).size).toBe(paths.length)
    expect(projectSlug(EXPORT_PLAN.siteName)).toBe("physio-clinic")
  })

  it("pins package.json to the template's versions", () => {
    const pkg = JSON.parse(file("package.json"))
    const template = JSON.parse(readFileSync("site-template/package.json", "utf8"))
    expect(pkg.name).toBe("physio-clinic")
    expect(pkg.version).toBe("0.1.0")
    expect(pkg.private).toBe(true)
    expect(pkg.scripts).toEqual(EXPORT_SCRIPTS)
    expect(pkg.dependencies).toEqual(template.dependencies)
    expect(pkg.devDependencies).toEqual(template.devDependencies)
    expect(pkg.dependencies.next).toMatch(/^\d+\.\d+\.\d+$/)
    expect(file("package.json").endsWith("\n")).toBe(true)
    const lock = JSON.parse(file("package-lock.json"))
    expect([lock.name, lock.packages[""].name]).toEqual(["physio-clinic", "physio-clinic"])
    expect(file("package-lock.json").endsWith("\n")).toBe(true)
  })

  it("has no internal files, stamps, preview gate or badge", () => {
    expect(
      paths.filter(
        (path) =>
          path === "proxy.ts" ||
          path === "instrumentation-client.ts" ||
          path.startsWith("appx/") ||
          path.startsWith("node_modules/") ||
          path.startsWith(".next/"),
      ),
    ).toEqual([])
    expect(paths.filter((path) => path.startsWith(".github/"))).toEqual([EXPORT_CI_PATH])
    expect(paths).toContain("lib/security-headers.ts")
    expect(paths).toContain("lib/appx-server/runtime.ts")
    for (const item of out) {
      expect(isStamped(item.content), item.path).toBe(false)
      expect(item.content, item.path).not.toContain(BADGE_TEXT.en)
      expect(item.content, item.path).not.toMatch(/from ["'](@\/|\.{1,2}\/)+appx\//)
    }
    // The stamp attribute is named in a comment, and the preview cookie and internal header are production code.
    expect(file("lib/utils.ts")).toContain("data-af-source")
    expect(file("server/owner.ts")).toContain("appx_preview")
    expect(file("lib/appx-server/runtime.ts")).toContain("x-appxprompt-internal")
  })

  it("turns Biome's git ignore off so a folder with no .git still checks", () => {
    const template = JSON.parse(readFileSync("site-template/biome.json", "utf8"))
    const exported = JSON.parse(file("biome.json"))
    expect(template.vcs.useIgnoreFile).toBe(true)
    expect(template.vcs.enabled).toBe(true)
    expect(exported.vcs.enabled).toBe(false)
    expect(exported.vcs.useIgnoreFile).toBe(false)
    expect(exported.files).toEqual(template.files)
    const templateText = readFileSync("site-template/biome.json", "utf8")
    // Only the two vcs booleans change. Re-serializing the file fails `biome check`.
    expect(file("biome.json").replaceAll("false", "true")).toBe(templateText.replaceAll("false", "true"))
  })

  it("lets only the placeholder SITE_URL fall back, and declares env names the project reads", () => {
    const env = file("lib/env.ts")
    const schema = env.match(/^\s*SITE_URL: (.+),$/m)?.[1]
    expect(schema).toBeDefined()
    const parse = new Function("z", `return ${schema}`)(z) as z.ZodType
    expect(parse.parse("placeholder")).toBe("http://localhost:3000")
    expect(parse.parse("https://example.com/path")).toBe("https://example.com/path")
    expect(parse.parse(undefined)).toBe("http://localhost:3000")
    expect(() => parse.parse("physioclinic.com")).toThrow()
    expect(env).toContain("STRIPE_SECRET_KEY: z.string().min(1).optional(),")
    expect(env.match(/STRIPE_SECRET_KEY/g)).toHaveLength(1)
    expect(env).not.toMatch(/^\s*NODE_ENV\s*:/m)
  })

  it("never contains a credential value", () => {
    for (const item of out) {
      expect(item.content, item.path).not.toContain(SHORT_LEAK)
      expect(item.content, item.path).not.toContain(SERVER_LEAK)
      expect(item.content, item.path).not.toContain(KEY_FIXTURE)
    }
    expect(file("lib/backend/config.ts")).toContain(EXPORT_AUTH_KEY)
    for (const item of out.filter((item) => !item.path.endsWith(".lock") && item.path !== "package-lock.json")) {
      expect(redactKeys(item.content).text, item.path).toBe(item.content)
    }
  })

  it("refuses a file that contains a key", () => {
    expect(findKeys(KEY_FIXTURE)).toEqual([KEY_FIXTURE])
    expect(findKeys(SHORT_LEAK)).toEqual([])
    const files = [...EXPORT_FILES, { path: "server/pay.ts", content: `export const key = "${KEY_FIXTURE}"\n` }]
    expect(() => exportedSiteFiles(EXPORT_PLAN, files)).toThrow(/server\/pay\.ts/)
  })

  it("lists env names in .env.example with no values", () => {
    const content = file(".env.example")
    expect(content).toContain(".env.local")
    expect(content).toContain("Never commit real values")
    const lines = exampleLines(content)
    expect(lines.every((line) => /^[A-Z][A-Z0-9_]*=$/.test(line))).toBe(true)
    expect(lines).toContain("STRIPE_SECRET_KEY=")
    expect(lines).toContain("SITE_URL=")
    expect(lines).toContain("APPXPROMPT_SERVER_KEY=")
    expect(lines).toContain("APPX_ALLOWED_HOSTS=")
    expect(lines).toContain("APPX_SECRET_NAMES=")
    for (const name of ["APPX_PROJECT_ID", "APPX_OWNER_SECRET", "APPX_PREVIEW_SECRET", "APPX_INTERNAL_SECRET", "NODE_ENV"]) {
      expect(lines, name).not.toContain(`${name}=`)
    }
    expect(lines.some((line) => line.startsWith("NEXT_RUNTIME"))).toBe(false)
    expect(file("lib/env.ts")).toContain("APPX_PREVIEW_SECRET")
    expect(new Set(lines).size).toBe(lines.length)
  })

  it("adds credential names and still omits the phone-home names", () => {
    const poisoned = KEY_FIXTURE
    const named = exportedSiteFiles(EXPORT_PLAN, EXPORT_FILES, "owner", [
      "RESEND_API_KEY",
      "APPX_PROJECT_ID",
      "NODE_ENV",
      "NEXT_RUNTIME_EDGE",
      `LEAKED=${poisoned}`,
    ])
    const lines = exampleLines(named.find((item) => item.path === ".env.example")!.content)
    expect(lines).toContain("RESEND_API_KEY=")
    expect(lines).not.toContain("APPX_PROJECT_ID=")
    expect(lines).not.toContain("NODE_ENV=")
    expect(lines).not.toContain("NEXT_RUNTIME_EDGE=")
    expect(lines).not.toContain("LEAKED=")
    expect(named.find((item) => item.path === ".env.example")!.content).not.toContain(poisoned)
    const fromCode = envNamesIn(out)
    expect(fromCode).toContain("STRIPE_SECRET_KEY")
    expect(fromCode).toContain("APPXPROMPT_SERVER_KEY")
    expect(fromCode.some((name) => name.startsWith("APPX_"))).toBe(false)
    expect(fromCode).not.toContain("NODE_ENV")
  })

  it("writes the gitignore the brief lists", () => {
    expect(file(".gitignore")).toBe(`node_modules/
.next/
out/
next-env.d.ts
*.tsbuildinfo
.env*
!.env.example
.vercel
.DS_Store
`)
  })

  it("README credits the starter and explains running, data and env vars", () => {
    const readme = file("README.md")
    expect(readme).toContain("# Physio Clinic")
    expect(readme).toContain(EXPORT_PLAN.tagline)
    expect(readme).toContain("https://github.com/Skolaczk/next-starter")
    expect(readme).toContain("LICENSE-next-starter.md")
    expect(readme).toContain("Node.js 22 or newer")
    expect(readme).not.toContain("20.9")
    expect(readme).toContain("npm install")
    expect(readme).toContain("cp .env.example .env.local")
    expect(readme).toContain("npm run dev")
    expect(readme).toContain("http://localhost:3000")
    expect(readme).toContain("still uses AppxPrompt for its data")
    expect(readme).toContain("APPXPROMPT_SERVER_KEY")
    expect(readme).toContain("owners cannot see yet")
    expect(readme).toContain("owner token minted by AppxPrompt")
    expect(readme).toContain("STRIPE_SECRET_KEY")
    expect(readme).toContain("server-only unless it starts with `NEXT_PUBLIC_`")
    expect(readme).toContain("set the same names in your host's settings")
    expect(readme).toContain("app/(marketing)/")
    expect(readme).toContain("app/(app)/")
    expect(readme).toContain("app/(admin)/")
    expect(readme).toContain("components/ui/")
    expect(readme).toContain("components/sections/")
    expect(readme).toContain("lib/backend/")
    expect(readme).toContain("lib/schemas/")
    expect(readme).toContain("lib/env.ts")
    expect(readme).toContain("server/")
    for (const command of Object.values(EXPORT_SCRIPTS)) expect(readme).toContain(command)
    expect(readme).toContain("any Next.js host")
    expect(readme).toContain("Vercel")
    expect(readme).not.toContain("only in the owner's copy")
    expect(exportReadme(EXPORT_PLAN, [], { serverIncluded: true })).toContain("This site needs none.")
  })

  it("CI runs biome, types and vitest on Node 24", () => {
    const ci = file(".github/workflows/ci.yml")
    expect(ci).toContain("name: CI")
    expect(ci).toContain("push:")
    expect(ci).toContain("pull_request:")
    expect(ci).toContain("ubuntu-latest")
    expect(ci).toContain("actions/checkout@v4")
    expect(ci).toContain("actions/setup-node@v4")
    expect(ci).toContain("node-version: 24")
    expect(ci).not.toContain("node-version: 22")
    expect(ci).toContain("cache: npm")
    expect(ci).toContain("npm ci")
    for (const step of ["npx biome check", "npx next typegen", "npx tsc --noEmit", "npx vitest run"]) expect(ci).toContain(step)
  })

  it("a viewer export has no server file even when the plan would generate one", () => {
    expect(generatedSiteFiles(EXPORT_PLAN).some((item) => isSiteServerFile(item.path))).toBe(true)
    expect(siteFilesForRole(EXPORT_FILES, "viewer").some((item) => isSiteServerFile(item.path))).toBe(false)
    expect(isSiteServerFile("app/(admin)/export/route.ts")).toBe(true)
    expect(isSiteServerFile("app/route.ts")).toBe(true)
    expect(isSiteServerFile("app/api/availability/helper.ts")).toBe(true)
    expect(isSiteServerFile("app/api-docs/page.tsx")).toBe(false)
    const viewer = exportedSiteFiles(EXPORT_PLAN, EXPORT_FILES, "viewer")
    const viewerPaths = viewer.map((item) => item.path)
    expect(paths).toContain("app/api/availability/helper.ts")
    expect(viewer.some((item) => isSiteServerFile(item.path))).toBe(false)
    expect(viewerPaths).not.toContain("lib/env.ts")
    expect(viewerPaths).not.toContain("app/api/availability/route.ts")
    expect(viewerPaths).not.toContain("app/api/availability/helper.ts")
    expect(viewerPaths).not.toContain("server/availability.ts")
    expect(viewerPaths).not.toContain("app/(admin)/export/route.ts")
    expect(viewerPaths).not.toContain("server/http.ts")
    expect(viewerPaths).toContain("app/(marketing)/page.tsx")
    const readme = viewer.find((item) => item.path === "README.md")!.content
    expect(readme).toContain("Server code (`app/api/`, `server/`) is only in the owner's copy, so this copy may not build.")
    expect(readme).toContain("still uses AppxPrompt for its data")
    expect(readme).toContain("Node.js 22 or newer")
  })

  it("publish still refuses a loopback host unless hostsCheck is off", () => {
    const plan: SitePlan = {
      ...EXPORT_PLAN,
      backend: { apiPath: "/api/apps/p1", authUrl: "https://localhost", authKey: null, services: [] },
    }
    expect(() => publishFiles(plan, [], { badge: false, template: [] })).toThrow(PublishBundleError)
    const hosts = publishFiles(plan, [], { badge: false, hostsCheck: false, template: [] }).find((item) => item.path === "lib/site-hosts.json")
    expect(hosts?.content).toContain("https://localhost")
  })
})
