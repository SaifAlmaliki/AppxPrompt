// Which of a website's files each person may see. Pure, so the workspace and the export agree.

import type { ProjectRole } from "@/lib/project-access"

/**
 * The site's server code: every file under `app/api/`, everything under `server/`, and any route handler under `app/`
 * (`route.ts`, including `app/route.ts`). Generated plumbing is included, so a viewer's copy may not build.
 */
export function isSiteServerFile(path: string): boolean {
  return path.startsWith("app/api/") || path.startsWith("server/") || /^app\/(?:.*\/)?route\.ts$/.test(path)
}

/** What only the owner sees: the server code, and lib/env.ts, which names what the server reads from its environment. */
function isOwnerOnlyFile(path: string): boolean {
  return isSiteServerFile(path) || path === "lib/env.ts"
}

/** Owners see every file; anyone the project was shared with sees all but the server code and lib/env.ts. */
export function siteFilesForRole<T extends { path: string }>(files: T[], role: ProjectRole): T[] {
  return role === "owner" ? files : files.filter((file) => !isOwnerOnlyFile(file.path))
}
