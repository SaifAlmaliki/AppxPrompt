// The same rule as AppxPrompt's isSafeSitePath (lib/generated-site/files.ts): which paths are a project's own files.
// tests/site-sandbox/read-files.test.ts keeps the two in step.

/** The site template's files, which a project's files never replace. An entry ending in `/` covers everything under it. */
const TEMPLATE_OWNED = [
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

/** @param {string} path */
const isTemplateOwned = (path) => TEMPLATE_OWNED.some((owned) => (owned.endsWith("/") ? path.startsWith(owned) : path === owned))

/**
 * A relative POSIX path under one of the site's source folders, with a known extension, that the template doesn't own.
 * @param {unknown} path
 */
export function isSafeSitePath(path) {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_PATH_LENGTH) return false
  // Controls, backslashes, and characters that hide or reorder what a path looks like.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
  if (/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\\\u200b-\u200f\u2060\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/.test(path))
    return false
  const segments = path.split("/")
  if (segments.length < 2) return false
  if (segments.some((segment) => segment === "" || segment.startsWith(".") || segment === "node_modules")) return false
  if (!ROOTS.includes(segments[0])) return false
  if (!EXTENSIONS.some((extension) => path.endsWith(extension))) return false
  return !isTemplateOwned(path)
}
