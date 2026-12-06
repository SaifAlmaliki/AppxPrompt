// Where a website build's quality gate and preview sandbox waits are. Server only, and the only
// module that reads or writes the `site_builds` table.

import { eq } from "drizzle-orm"

import { db, siteBuilds } from "@/db"

export type SiteBuildRow = typeof siteBuilds.$inferSelect
export type SiteBuildChanges = Partial<Omit<SiteBuildRow, "buildId">>

/** Starts the build's state. A repeated call keeps what's there. */
export async function ensureSiteBuild(buildId: string): Promise<void> {
  await db.insert(siteBuilds).values({ buildId }).onConflictDoNothing({ target: siteBuilds.buildId })
}

export async function getSiteBuild(buildId: string): Promise<SiteBuildRow | null> {
  const [row] = await db.select().from(siteBuilds).where(eq(siteBuilds.buildId, buildId)).limit(1)
  return row ?? null
}

export async function updateSiteBuild(buildId: string, changes: SiteBuildChanges): Promise<void> {
  if (Object.keys(changes).length === 0) return
  await db.update(siteBuilds).set(changes).where(eq(siteBuilds.buildId, buildId))
}
