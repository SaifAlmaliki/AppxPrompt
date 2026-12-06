// Which of a website's files each person may see. Pure, so the workspace and the export agree.

import type { ProjectRole } from "@/lib/project-access"

/** The site's server code: its routes under `app/api/` and everything under `server/`, generated plumbing included. */
export function isSiteServerFile(path: string): boolean {
  return path.startsWith("app/api/") || path.startsWith("server/")
}

/** Owners see every file; anyone the project was shared with sees all but the server code. */
export function siteFilesForRole<T extends { path: string }>(files: T[], role: ProjectRole): T[] {
  return role === "owner" ? files : files.filter((file) => !isSiteServerFile(file.path))
}
