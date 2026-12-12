// The site template's own files, read from site-template/ in the repo, which a published site is built from with the
// project's files on top. Server only.

import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import type { SiteFile } from "@/lib/generated-site/files"

// The skip list mirrors site-template/.gitignore, plus AppxPrompt's own tool folders, so a local install, build or
// test run never ships. Keep the two in step, and outputFileTracingExcludes in next.config.ts with them.

/** Top-level folders that are installs, builds or tooling output, never the template. `.next` covers `.next-build` and the like. */
const LEFTOVER_FOLDERS = [
  "node_modules",
  ".git",
  ".vercel",
  ".superpowers",
  "coverage",
  "test-results",
  "out",
  "build",
  "playwright-report",
  "blob-report",
]

/** Top-level files a local install, build or agent writes. */
const LEFTOVER_FILES: ReadonlySet<string> = new Set(["next-env.d.ts", "AGENTS.md", "CLAUDE.md", ".sample-files.json"])

/** Folders that are an editor's or the OS's, at any depth. */
const LEFTOVER_ANYWHERE: ReadonlySet<string> = new Set(["node_modules", ".idea", ".DS_Store"])

/** Files at any depth: env files (which may hold real secrets), keys, logs, build info and next-sitemap's output. */
const LEFTOVER_NAMES = [/^\.env/, /\.pem$/, /\.log(?:$|\.)/, /\.tsbuildinfo$/, /^robots\.txt$/, /^sitemap(?:-.*)?\.xml$/]

/**
 * Whether a path in site-template/ is a local leftover rather than part of the template: installs, builds, tool
 * output, an agent's notes, keys, logs and `.env*` files.
 */
export function isTemplateLeftover(file: string): boolean {
  const segments = file.split("/")
  const [top] = segments
  const name = segments[segments.length - 1]
  if (top.startsWith(".next") || top.startsWith(".pnp") || LEFTOVER_FOLDERS.includes(top)) return true
  if (top === "playwright" && segments[1] === ".cache") return true
  if (segments.length === 1 && LEFTOVER_FILES.has(name)) return true
  if (segments.some((segment) => LEFTOVER_ANYWHERE.has(segment))) return true
  return LEFTOVER_NAMES.some((pattern) => pattern.test(name))
}

type TemplateFiles = { text: SiteFile[]; binary: { path: string; data: Buffer }[] }

let cached: TemplateFiles | null = null

const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

function walk(root: string, folder: string, into: TemplateFiles): void {
  for (const entry of readdirSync(path.join(root, folder), { withFileTypes: true })) {
    const relative = folder ? `${folder}/${entry.name}` : entry.name
    if (isTemplateLeftover(relative)) continue
    if (entry.isDirectory()) walk(root, relative, into)
    else if (entry.isFile()) {
      const data = readFileSync(path.join(root, relative))
      const content = data.toString("utf8")
      if (Buffer.from(content, "utf8").equals(data)) into.text.push({ path: relative, content })
      else into.binary.push({ path: relative, data })
    }
  }
}

function templateFiles(): TemplateFiles {
  if (cached) return cached
  const files: TemplateFiles = { text: [], binary: [] }
  walk(path.join(process.cwd(), "site-template"), "", files)
  files.text.sort(byPath)
  files.binary.sort(byPath)
  cached = files
  return files
}

/** The template's text files, sorted by path. Read once per process. */
export function siteTemplateFiles(): SiteFile[] {
  return templateFiles().text
}

/** The template's other files, such as images, sorted by path. Read once per process. */
export function siteTemplateBinaryFiles(): { path: string; data: Buffer }[] {
  return templateFiles().binary
}
