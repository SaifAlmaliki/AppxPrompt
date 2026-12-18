import { NextResponse } from "next/server"
import { and, desc, eq } from "drizzle-orm"

import { db, projects, users } from "@/db"
import { serverT } from "@/lib/i18n/server"
import { HAS_PREVIEW, LAST_EDITED, SUMMARY_COLUMNS, summaryLiveUrls, toProjectSummary } from "@/lib/project-summaries"

// Making a project private has to take it off the list right away.
export const dynamic = "force-dynamic"

const MAX_LISTED = 24

/** A public name, never an email: accounts without a name shouldn't have their address shown to everyone. */
function authorName(name: string | null, fallback: string) {
  return name?.trim() && !name.includes("@") ? name.trim() : fallback
}

/** Finished apps their owners made public, for anyone to try. A build in progress waits until it's done. */
export async function GET() {
  const fallbackName = (await serverT("errors"))("anonymousCreator")
  const rows = await db
    .select({ ...SUMMARY_COLUMNS, ownerName: users.name })
    .from(projects)
    .innerJoin(users, eq(projects.userId, users.id))
    .where(and(eq(projects.isPublic, true), eq(projects.status, "ready"), HAS_PREVIEW))
    .orderBy(desc(LAST_EDITED))
    .limit(MAX_LISTED)

  const urls = await summaryLiveUrls(rows)
  return NextResponse.json(
    { projects: rows.map((row) => toProjectSummary({ ...row, liveUrl: urls.get(row.id) ?? null }, "viewer", authorName(row.ownerName, fallbackName))) },
    { headers: { "Cache-Control": "no-store" } }
  )
}
