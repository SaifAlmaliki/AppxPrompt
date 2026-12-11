// A website project's own files. Server only, and the only module that reads or writes the
// `site_files` table.

import { and, asc, eq, inArray, sql } from "drizzle-orm"

import { db, siteFiles } from "@/db"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { isStamped } from "@/lib/generated-site/stamp-marks"

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export class UnsafeSitePathError extends Error {
  constructor(readonly path: string) {
    super(`A website can't have a file at ${JSON.stringify(path)}.`)
    this.name = "UnsafeSitePathError"
  }
}

/** The preview VM's stamps reached a stored file: only the VM's copy may have them. */
export class StampedSiteFileError extends Error {
  constructor(readonly path: string) {
    super(`${JSON.stringify(path)} has the preview's source stamps in it, which a stored file never has.`)
    this.name = "StampedSiteFileError"
  }
}

export async function listSiteFiles(projectId: string, tx?: Transaction): Promise<SiteFile[]> {
  return (tx ?? db)
    .select({ path: siteFiles.path, content: siteFiles.content })
    .from(siteFiles)
    .where(eq(siteFiles.projectId, projectId))
    .orderBy(asc(siteFiles.path))
}

/** The stored files among `paths`. A path with no file is left out. */
export async function readSiteFiles(projectId: string, paths: string[], tx?: Transaction): Promise<SiteFile[]> {
  if (paths.length === 0) return []
  return (tx ?? db)
    .select({ path: siteFiles.path, content: siteFiles.content })
    .from(siteFiles)
    .where(and(eq(siteFiles.projectId, projectId), inArray(siteFiles.path, paths)))
    .orderBy(asc(siteFiles.path))
}

/** Removes each file. A path with no file is ignored. */
export async function deleteSiteFiles(projectId: string, paths: string[], tx?: Transaction): Promise<void> {
  if (paths.length === 0) return
  await (tx ?? db).delete(siteFiles).where(and(eq(siteFiles.projectId, projectId), inArray(siteFiles.path, [...new Set(paths)])))
}

/**
 * Replaces one file's content, but only while it's still `previous`, so a save never overwrites a newer version.
 * False when the file isn't stored or changed. Refuses an unsafe path and stamped content like `putSiteFiles`.
 */
export async function replaceSiteFile(projectId: string, path: string, previous: string, content: string, tx?: Transaction): Promise<boolean> {
  if (!isSafeSitePath(path)) throw new UnsafeSitePathError(path)
  if (isStamped(content)) throw new StampedSiteFileError(path)
  const replaced = await (tx ?? db)
    .update(siteFiles)
    .set({ content, updatedAt: new Date() })
    .where(and(eq(siteFiles.projectId, projectId), eq(siteFiles.path, path), eq(siteFiles.content, previous)))
    .returning({ path: siteFiles.path })
  return replaced.length > 0
}

/** Adds or replaces each file. Every file is checked first, so an unsafe path or stamped content means nothing is written. */
export async function putSiteFiles(projectId: string, files: SiteFile[], tx?: Transaction): Promise<void> {
  for (const file of files) {
    if (!isSafeSitePath(file.path)) throw new UnsafeSitePathError(file.path)
    if (isStamped(file.content)) throw new StampedSiteFileError(file.path)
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
