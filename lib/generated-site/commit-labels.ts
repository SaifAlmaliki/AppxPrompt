// Names a website's files the way the person who built it would, for GitHub commit subjects.

import { componentLabel } from "@/lib/agent-protocol"

/** The URL a route file serves. Route groups are not part of that URL. */
function apiRoutePath(path: string) {
  const match = path.match(/^app\/api\/(?:(.+)\/)?route\.ts$/)
  if (!match) return null
  const segments = (match[1] ?? "").split("/").filter((segment) => segment.length > 0 && !/^\([^/]+\)$/.test(segment))
  return `/api${segments.length ? `/${segments.join("/")}` : ""}`
}

/** What a file is to the person who built the website, so a commit reads in their words. Null for the plumbing. */
export function siteFileLabel(path: string, pageNames: Record<string, string>): string | null {
  if (pageNames[path]) return `${pageNames[path]} page`
  const route = apiRoutePath(path)
  if (route) return `${route} server function`
  if (path.startsWith("server/")) return "server code"
  if (path.startsWith("components/ui/")) return "UI kit"
  if (path.startsWith("components/sections/")) return "sections"
  const feature = path.match(/^components\/[^/]+\/([^/]+)\.tsx$/)
  if (feature) return `${componentLabel(feature[1])} component`
  if (path === "app/layout.tsx" || /^app\/\((?:marketing|app|admin)\)\/layout\.tsx$/.test(path) || path === "lib/site-config.ts") return "site shell"
  if (path === "app/globals.css" || path === "lib/fonts.ts") return "theme"
  if (path.startsWith("lib/backend/")) return "backend setup"
  if (path.startsWith("lib/schemas/")) return "data schemas"
  return null
}

export function siteFirstCommitMessage(name: string, fileCount: number) {
  return `Add ${name} Next.js website\n\n${fileCount} files: the pages, components, theme, backend setup, and project configuration.\n\nPushed from AppxPrompt.`
}
