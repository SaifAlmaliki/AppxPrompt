// The files an owner downloads: the published site, plus what a Next.js project needs to install and run.
// Pure. The ZIP route passes credential names in; this module never reads the database.

import { projectSlug, type ExportedFile } from "@/lib/generated-app/export-project"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteFilesForRole } from "@/lib/generated-site/roles"
import { siteTemplateFiles } from "@/lib/generated-site/template-files"
import type { ProjectRole } from "@/lib/project-access"
import { isPublishedPath, publishFiles } from "@/lib/publish/site/bundle"
import { findKeys } from "@/lib/services/key-patterns"
import type { SitePlan } from "@/lib/site-protocol"

/** Preview-only paths, installs, and the template's own README. The export adds its own README and CI workflow. */
export function EXPORT_EXCLUDED(file: string): boolean {
  if (file === "README.md" || file === "proxy.ts" || file === "instrumentation-client.ts" || file === "next-env.d.ts") return true
  if (file.startsWith("appx/") || file.startsWith(".github/") || file.startsWith("node_modules/") || file.startsWith(".next/")) return true
  const name = file.slice(file.lastIndexOf("/") + 1)
  if (name.startsWith(".env")) return true
  return !isPublishedPath(file)
}

export const EXPORT_SCRIPTS = {
  dev: "next dev",
  build: "next build",
  start: "next start",
  lint: "biome check",
  format: "biome check --write",
  typecheck: "next typegen && tsc --noEmit",
  test: "vitest run --passWithNoTests",
}

export const EXPORT_CI_PATH = ".github/workflows/ci.yml"

/**
 * Adapted from next-starter's `.github/workflows/lint.yml` at 4950c877 (the commit in site-template/README.md):
 * same checkout, Node setup and `npm ci`, then the checks an exported site actually runs. Node 24 matches CI here.
 */
export const EXPORT_CI_WORKFLOW = `name: CI

on:
  push:
  pull_request:

jobs:
  ci:
    name: Biome, types and tests
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - name: Install dependencies
        run: npm ci
      - name: Lint
        run: npx biome check .
      - name: Generate route types
        run: npx next typegen
      - name: Type check
        run: npx tsc --noEmit
      - name: Tests
        run: npx vitest run --passWithNoTests
`

const GITIGNORE = `node_modules/
.next/
out/
next-env.d.ts
*.tsbuildinfo
.env*
!.env.example
.vercel
.DS_Store
`

/** Names the running site uses to phone home. Listed in code, never in `.env.example`. */
const PHONE_HOME = new Set(["APPX_PROJECT_ID", "APPX_OWNER_SECRET", "APPX_PREVIEW_SECRET", "APPX_INTERNAL_SECRET"])

/** Always offered to fill in, even when the scanned files don't mention them. */
const ALWAYS_ENV = ["SITE_URL", "APPXPROMPT_SERVER_KEY", "APPX_ALLOWED_HOSTS", "APPX_SECRET_NAMES"]

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/

function droppedByScan(name: string): boolean {
  return name === "NODE_ENV" || name.startsWith("APPX_") || name.startsWith("NEXT_RUNTIME")
}

function omittedFromExample(name: string): boolean {
  return name === "NODE_ENV" || name.startsWith("NEXT_RUNTIME") || PHONE_HOME.has(name)
}

/** The text of `server` and `client` object literals in lib/env.ts, so only those keys count. */
function envObjectBodies(source: string): string[] {
  const bodies: string[] = []
  for (const match of source.matchAll(/\b(?:server|client)\s*:\s*\{/g)) {
    let depth = 1
    let index = match.index + match[0].length
    const from = index
    for (; index < source.length && depth > 0; index++) {
      if (source[index] === "{") depth++
      else if (source[index] === "}") depth--
    }
    if (depth === 0) bodies.push(source.slice(from, index - 1))
  }
  return bodies
}

/** Every environment name the files read, sorted. `NODE_ENV`, `APPX_*` and `NEXT_RUNTIME*` are left out. */
export function envNamesIn(files: ExportedFile[]): string[] {
  const names = new Set<string>()
  for (const file of files) {
    for (const match of file.content.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) names.add(match[1])
    if (file.path !== "lib/env.ts") continue
    const bodies = envObjectBodies(file.content)
    const scanned = bodies.length > 0 ? bodies.join("\n") : file.content
    for (const match of scanned.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*:/gm)) names.add(match[1])
  }
  return [...names].filter((name) => !droppedByScan(name)).sort()
}

function exampleNames(files: ExportedFile[], credentialNames: readonly string[]): string[] {
  const extra = credentialNames.filter((name) => ENV_NAME.test(name))
  return [...new Set([...envNamesIn(files), ...ALWAYS_ENV, ...extra])].filter((name) => !omittedFromExample(name)).sort()
}

function envExample(names: string[]): string {
  const header = "# Copy this file to .env.local and fill in the values.\n# Never commit real values.\n"
  const lines = names.map((name) => `${name}=`)
  return `${header}\n${lines.join("\n")}${lines.length > 0 ? "\n" : ""}`
}

const FOLDERS: [string, string][] = [
  ["app/(marketing)/", "public pages, server components and metadata"],
  ["app/(app)/", "signed-in customer pages"],
  ["app/(admin)/", "owner-only pages"],
  ["app/api/", "server functions (`route.ts`)"],
  ["components/ui/", "the UI kit, owned by the template"],
  ["components/sections/", "the section library, owned by the template"],
  ["components/<feature>/", "feature components"],
  ["lib/backend/", "the data client and hooks, generated by AppxPrompt"],
  ["lib/schemas/", "zod schemas, one per collection, generated from the plan"],
  ["lib/env.ts", "the typed environment, server-only"],
  ["server/", "one module per outside service, server-only"],
]

/** The README for an exported site. `envNames` are the names in `.env.example`, with no values. */
export function exportReadme(plan: SitePlan, envNames: string[], opts: { serverIncluded: boolean }): string {
  const scripts = Object.entries(EXPORT_SCRIPTS)
    .map(([name, command]) => `| \`${name}\` | \`${command}\` |`)
    .join("\n")
  const folders = FOLDERS.map(([path, purpose]) => `- \`${path}\` — ${purpose}`).join("\n")
  const variables =
    envNames.length === 0
      ? "This site needs none."
      : envNames.map((name) => `- \`${name}\``).join("\n")
  const viewer = opts.serverIncluded
    ? ""
    : "\nServer code (`app/api/`, `server/`) is only in the owner's copy, so this copy may not build.\n"
  const tagline = plan.tagline.trim()
  return `# ${plan.siteName}
${tagline ? `\n${tagline}\n` : ""}
Built with AppxPrompt on [next-starter](https://github.com/Skolaczk/next-starter) by Skolaczk (MIT, see \`LICENSE-next-starter.md\`).

An exported site still uses AppxPrompt for its data. Server code that reads data needs \`APPXPROMPT_SERVER_KEY\`, which owners cannot see yet. Admin pages need an owner token minted by AppxPrompt.
${viewer}
## Run it

You need Node.js 22 or newer.

\`\`\`bash
npm install
cp .env.example .env.local
npm run dev
\`\`\`

Then open <http://localhost:3000>.

## Scripts

| Script | Command |
| --- | --- |
${scripts}

## What's inside

${folders}

## Environment variables

Each name is server-only unless it starts with \`NEXT_PUBLIC_\`; set the same names in your host's settings.

${variables}

## Deploy

This project runs on any Next.js host. On Vercel, import the repository and add the variables.

## Continuous integration

\`.github/workflows/ci.yml\` runs on every push and pull request, on Ubuntu with Node.js 24. It installs dependencies, then runs Biome, \`next typegen\`, TypeScript and Vitest.
`
}

function jsonFile(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function exportedPackage(slug: string, content: string): string {
  const pkg = JSON.parse(content) as { name?: string; version?: string; private?: boolean; scripts?: Record<string, string> }
  pkg.name = slug
  pkg.version = "0.1.0"
  pkg.private = true
  pkg.scripts = { ...EXPORT_SCRIPTS }
  return jsonFile(pkg)
}

function exportedLock(slug: string, content: string): string {
  const lock = JSON.parse(content) as { name?: string; packages?: Record<string, { name?: string }> }
  lock.name = slug
  const root = lock.packages?.[""]
  if (root) root.name = slug
  return jsonFile(lock)
}

/**
 * An unzipped export has no `.git`, so Biome must not depend on a VCS ignore file.
 * The rest of the template's config stays byte for byte: re-serializing it makes `biome check` fail.
 */
function exportedBiome(content: string): string {
  const config = JSON.parse(content) as { vcs?: { useIgnoreFile?: boolean } }
  if (!config.vcs?.useIgnoreFile) return content
  const pattern = /("vcs"\s*:\s*\{\s*"enabled"\s*:\s*)true(\s*,\s*"clientKind"\s*:\s*"git"\s*,\s*"useIgnoreFile"\s*:\s*)true/
  if (!pattern.test(content)) throw new Error("The site template's Biome config has no vcs block to turn off")
  const next = content.replace(pattern, "$1false$2false")
  const parsed = JSON.parse(next) as { vcs?: { enabled?: boolean; useIgnoreFile?: boolean } }
  if (parsed.vcs?.enabled !== false || parsed.vcs.useIgnoreFile !== false) {
    throw new Error("The exported Biome config still uses a git ignore file")
  }
  return next
}

/**
 * A value that is not a URL, such as the check script's `placeholder`, uses the localhost default.
 * A real URL is kept. Published sites keep the strict schema; only the download is this tolerant.
 */
const EXPORTED_SITE_URL_SCHEMA =
  'z.preprocess((value) => { try { if (typeof value !== "string") return value; new URL(value); return value; } catch { return undefined; } }, z.url().default("http://localhost:3000"))'

/** `env.NAME` reads in the project that `lib/env.ts` does not already declare. */
function undeclaredEnvReads(envSource: string, files: ExportedFile[]): string[] {
  const declared = new Set<string>()
  for (const match of envSource.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*:/gm)) declared.add(match[1])
  const extra = new Set<string>()
  for (const file of files) {
    if (file.path === "lib/env.ts") continue
    for (const match of file.content.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g)) {
      const name = match[1]
      if (!ENV_NAME.test(name) || declared.has(name) || droppedByScan(name)) continue
      declared.add(name)
      extra.add(name)
    }
  }
  return [...extra].sort()
}

/**
 * The downloaded `lib/env.ts`: an invalid `SITE_URL` falls back to localhost, and each `env.NAME` the project reads
 * is declared, so `tsc` accepts the owner's server code.
 */
function exportedEnv(content: string, files: ExportedFile[]): string {
  const siteUrl = 'SITE_URL: z.url().default("http://localhost:3000"),'
  if (!content.includes(siteUrl)) throw new Error("The exported env file has no SITE_URL schema to relax")
  let next = content.replace(siteUrl, `SITE_URL: ${EXPORTED_SITE_URL_SCHEMA},`)
  const extra = undeclaredEnvReads(next, files)
  if (extra.length === 0) return next
  const lines = extra.map((name) => `    ${name}: z.string().min(1).optional(),\n`).join("")
  const close = "  },\n  experimental__runtimeEnv:"
  if (!next.includes(close)) throw new Error("The exported env file has no server block to extend")
  next = next.replace(close, `${lines}${close}`)
  return next
}

const byPath = (a: ExportedFile, b: ExportedFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/**
 * The Next.js project for `role`. Starts from `publishFiles` (template merged, generated files rewritten from the
 * plan), drops what an export never ships, then applies the role. Filtering the input first would let the plan's
 * generated server files back in.
 * `credentialNames` are names only. Values are never written, and this function does not look them up.
 */
export function exportedSiteFiles(
  plan: SitePlan,
  files: SiteFile[],
  role: ProjectRole = "owner",
  credentialNames: readonly string[] = [],
): ExportedFile[] {
  const published = publishFiles(plan, files, { badge: false, hostsCheck: false })
  const visible = siteFilesForRole(
    published.filter((file) => !EXPORT_EXCLUDED(file.path)),
    role,
  )
  const merged = new Map(visible.map((file) => [file.path, file.content]))
  const template = siteTemplateFiles()
  const templateAt = (path: string) => {
    const found = template.find((file) => file.path === path)
    if (!found) throw new Error(`The site template has no ${path}`)
    return found.content
  }
  const slug = projectSlug(plan.siteName)
  merged.set("package.json", exportedPackage(slug, templateAt("package.json")))
  merged.set("package-lock.json", exportedLock(slug, templateAt("package-lock.json")))
  merged.set("LICENSE-next-starter.md", templateAt("LICENSE-next-starter.md"))
  const biome = template.find((file) => /^biome\.jsonc?$/.test(file.path))
  if (!biome) throw new Error("The site template has no Biome config")
  merged.set(biome.path, exportedBiome(biome.content))
  merged.set(".gitignore", GITIGNORE)

  const envFile = merged.get("lib/env.ts")
  if (envFile) {
    merged.set(
      "lib/env.ts",
      exportedEnv(
        envFile,
        [...merged].map(([path, content]) => ({ path, content })),
      ),
    )
  }

  const names = exampleNames(
    [...merged].map(([path, content]) => ({ path, content })),
    credentialNames,
  )
  merged.set(".env.example", envExample(names))
  merged.set(EXPORT_CI_PATH, EXPORT_CI_WORKFLOW)
  merged.set("README.md", exportReadme(plan, names, { serverIncluded: role === "owner" }))

  const exported = [...merged].map(([path, content]) => ({ path, content })).sort(byPath)
  for (const file of exported) {
    const keys = findKeys(file.content)
    if (keys.length > 0) throw new Error(`Can't export ${file.path}: it contains what looks like a credential.`)
  }
  return exported
}
