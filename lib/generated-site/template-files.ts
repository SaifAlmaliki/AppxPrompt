// The site template's own files, read from site-template/ in the repo, which a published site is built from with the
// project's files on top. Server only.

import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import type { SiteFile } from "@/lib/generated-site/files"

/** Top-level folders that are installs, builds or tooling output, never the template. `.next` covers `.next-build` and the like. */
const LEFTOVER_FOLDERS = ["node_modules", ".git", ".vercel", ".superpowers", "coverage", "test-results"]

/** Top-level files a local install, build or agent writes. */
const LEFTOVER_FILES: ReadonlySet<string> = new Set(["next-env.d.ts", "AGENTS.md", "CLAUDE.md", ".sample-files.json"])

/**
 * Whether a path in site-template/ is a local leftover rather than part of the template: installs, builds, tool
 * output, an agent's notes, and `.env*` files, which may hold real secrets.
 */
export function isTemplateLeftover(file: string): boolean {
  const segments = file.split("/")
  const [top] = segments
  const name = segments[segments.length - 1]
  if (top.startsWith(".next") || LEFTOVER_FOLDERS.includes(top)) return true
  if (segments.length === 1 && LEFTOVER_FILES.has(name)) return true
  if (segments.includes("node_modules")) return true
  return name.startsWith(".env") || name.endsWith(".tsbuildinfo")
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
