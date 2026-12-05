// A website project's own files. Server only, and the only module that reads or writes the
// `site_files` table.

import { asc, eq, sql } from "drizzle-orm"

import { db, siteFiles } from "@/db"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export class UnsafeSitePathError extends Error {
  constructor(readonly path: string) {
    super(`A website can't have a file at ${JSON.stringify(path)}.`)
    this.name = "UnsafeSitePathError"
  }
}

export async function listSiteFiles(projectId: string): Promise<SiteFile[]> {
  return db
    .select({ path: siteFiles.path, content: siteFiles.content })
    .from(siteFiles)
    .where(eq(siteFiles.projectId, projectId))
    .orderBy(asc(siteFiles.path))
}

/** Adds or replaces each file. Every path is checked first, so an unsafe one means nothing is written. */
export async function putSiteFiles(projectId: string, files: SiteFile[], tx?: Transaction): Promise<void> {
  for (const file of files) {
    if (!isSafeSitePath(file.path)) throw new UnsafeSitePathError(file.path)
  }
  if (files.length === 0) return
  // A path given twice keeps its last content, since one upsert can't change a row twice.
  const byPath = new Map(files.map((file) => [file.path, file.content]))
  await (tx ?? db)
    .insert(siteFiles)
    .values([...byPath].map(([path, content]) => ({ projectId, path, content })))
    .onConflictDoUpdate({
      target: [siteFiles.projectId, siteFiles.path],
      set: { content: sql`excluded.content`, updatedAt: new Date() },
    })
}
