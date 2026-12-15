// What a website project's own files may be, and a fingerprint of a set of them.

import { createHash } from "node:crypto"

export type SiteFile = { path: string; content: string }

/** The site template's files, which a project's files never replace. An entry ending in `/` covers everything under it. */
export const TEMPLATE_OWNED: readonly string[] = [
  "proxy.ts",
  "next.config.ts",
  "instrumentation-client.ts",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "postcss.config.mjs",
  "next-env.d.ts",
  "appx/",
  "lib/utils.ts",
  "lib/security-headers.ts",
  "lib/server-only-stub.ts",
  "lib/appx-server/",
  "biome.json",
  "components.json",
  "vitest.config.ts",
  "README.md",
  "LICENSE-next-starter.md",
  ".env.example",
  "components/ui/",
  "components/sections/",
  "node_modules/",
  ".next/",
]

const MAX_PATH_LENGTH = 200
const EXTENSIONS = [".ts", ".tsx", ".css", ".json", ".md", ".svg", ".txt"]
const ROOTS = ["app", "components", "lib", "server", "public", "data"]

/** Whether the site template owns a path, so a project's files never hold it. */
export function isTemplateOwned(path: string): boolean {
  return TEMPLATE_OWNED.some((owned) => (owned.endsWith("/") ? path.startsWith(owned) : path === owned))
}

/** A relative POSIX path under one of the site's source folders, with a known extension, that the template doesn't own. */
export function isSafeSitePath(path: string): boolean {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_PATH_LENGTH) return false
  // Controls, backslashes, and characters that hide or reorder what a path looks like.
  if (/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\\\u200b-\u200f\u2060\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/.test(path)) return false
  const segments = path.split("/")
  if (segments.length < 2) return false
  if (segments.some((segment) => segment === "" || segment.startsWith(".") || segment === "node_modules")) return false
  if (!ROOTS.includes(segments[0])) return false
  if (!EXTENSIONS.some((extension) => path.endsWith(extension))) return false
  return !isTemplateOwned(path)
}

/** The same for the same files in any order, and different when any path or content changes. */
export function siteFilesSignature(files: SiteFile[]): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const hash = createHash("sha256")
  for (const file of sorted) hash.update(`${file.path}\0${file.content}\0`)
  return hash.digest("hex")
}
