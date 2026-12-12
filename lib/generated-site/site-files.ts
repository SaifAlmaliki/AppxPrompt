// Every file AppxPrompt generates for a website from its plan, and which paths those are.
// Agents may not edit these paths: they're rewritten from the plan.

import { normalizeSiteDesign } from "@/lib/generated-site/directions"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteBackendFiles } from "@/lib/generated-site/generate/backend"
import { siteSchemaFiles, siteTypesFile } from "@/lib/generated-site/generate/data"
import { siteFontsFile } from "@/lib/generated-site/generate/fonts"
import { SITE_HTTP_FILE, siteEnvFile, siteHostsFile } from "@/lib/generated-site/generate/server"
import { siteConfigFile, siteShellFiles } from "@/lib/generated-site/generate/shell"
import { siteGlobalsCss } from "@/lib/generated-site/generate/tokens"
import { siteOwnerFiles } from "@/lib/generated-site/owner-files"
import { siteServerFiles } from "@/lib/generated-site/server-files"
import type { SitePlan } from "@/lib/site-protocol"

const FIXED_PATHS = [
  "app/globals.css",
  "app/icon.svg",
  "app/layout.tsx",
  "app/not-found.tsx",
  "app/opengraph-image.tsx",
  "app/robots.ts",
  "app/sitemap.ts",
  "lib/env.ts",
  "lib/fonts.ts",
  "lib/site-config.ts",
  "lib/site-hosts.json",
  "lib/types.ts",
  "server/data.ts",
  "server/http.ts",
  "server/owner.ts",
] as const

const ROUTE_GROUP_FILES = ["(marketing)", "(app)", "(admin)"].flatMap((group) =>
  ["layout", "loading", "error", "not-found"].map((name) => `app/${group}/${name}.tsx`),
)

/** app/api/appx/ holds the site's own routes: the owner route and the admin's data routes. */
const UNFORMATTED_FOLDERS = ["lib/backend/", "lib/schemas/", "app/api/appx/"] as const

/** Generated as Biome formats it, in every locale, so Biome may run on it without changing it. */
const FORMATTED_FOLDERS = ["components/appx/"] as const

const GENERATED_FOLDERS = [...UNFORMATTED_FOLDERS, ...FORMATTED_FOLDERS]

const EXACT_PATHS: ReadonlySet<string> = new Set([...FIXED_PATHS, ...ROUTE_GROUP_FILES])

/** Whether a path holds generated code. */
export const GENERATED_SITE_PATHS = (path: string): boolean =>
  EXACT_PATHS.has(path) || GENERATED_FOLDERS.some((folder) => path.startsWith(folder) && path.length > folder.length)

/** Biome `includes` globs for the generated files that aren't written as Biome formats them, so it never rewrites them. */
export const GENERATED_SITE_FORMAT_IGNORES: readonly string[] = [
  ...FIXED_PATHS,
  ...ROUTE_GROUP_FILES,
  ...UNFORMATTED_FOLDERS.map((folder) => `${folder}**`),
]

function byPath(a: SiteFile, b: SiteFile): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

/** The site's generated files, sorted by path. The same plan always gives the same files. */
export function generatedSiteFiles(plan: SitePlan): SiteFile[] {
  const design = normalizeSiteDesign(plan.design)
  const locale = plan.locale === "ar" ? "ar" : "en"
  const normalized: SitePlan = { ...plan, design, locale }
  const collections = Array.isArray(plan.collections) ? plan.collections : []
  return [
    { path: "app/globals.css", content: siteGlobalsCss(design, locale) },
    { path: "lib/fonts.ts", content: siteFontsFile(design.direction, locale) },
    { path: "lib/site-config.ts", content: siteConfigFile(normalized) },
    ...siteSchemaFiles(collections),
    { path: "lib/types.ts", content: siteTypesFile(collections) },
    ...siteBackendFiles({ ...normalized, collections }),
    { path: "lib/env.ts", content: siteEnvFile() },
    { path: "server/http.ts", content: SITE_HTTP_FILE },
    ...siteServerFiles({ ...normalized, collections }),
    ...siteOwnerFiles(normalized),
    { path: "lib/site-hosts.json", content: siteHostsFile(plan.backend) },
    ...siteShellFiles(normalized),
  ].sort(byPath)
}
