// What the project lists on the home page read. Server only.

import { sql } from "drizzle-orm"

import { projects } from "@/db"
import { liveUrls } from "@/lib/publish/site/store"
import { isWebPlatform, type ProjectPlatform, type ProjectStatus, type ProjectSummary } from "@/lib/projects"
import { PAGE_KINDS, type PageKind } from "@/lib/site-protocol"

// These name their columns outright, because Drizzle drops the table from column
// references when a query has one table, which would break the correlated subqueries.
export const HAS_PREVIEW = sql`exists (select 1 from screens s where s.project_id = projects.id and s.code is not null)`

/** Editing a screen only touches the screen, so this looks at those too. */
export const LAST_EDITED = sql`greatest(projects.updated_at, (select max(s.updated_at) from screens s where s.project_id = projects.id))`

/** Reads single values out of the plan, which also holds all of the app's data and shared components. */
export const SUMMARY_COLUMNS = {
  id: projects.id,
  title: projects.title,
  appName: sql<string | null>`projects.plan->>'appName'`,
  tagline: sql<string | null>`projects.plan->>'tagline'`,
  accentColor: sql<string | null>`projects.plan->'design'->>'primaryColor'`,
  status: projects.status,
  platform: projects.platform,
  isPublic: projects.isPublic,
  hasPreview: sql<boolean>`${HAS_PREVIEW}`,
  updatedAt: sql<Date>`${LAST_EDITED}`.mapWith(projects.updatedAt),
  // Web rows only. The first four plan pages, as name and kind; a mobile project and a plan with no page list get null.
  sitePages: sql<{ name: string; kind: string }[] | null>`case
    when projects.platform = 'web' and jsonb_typeof(projects.plan->'pages') = 'array' then (
      select coalesce(jsonb_agg(jsonb_build_object('name', item->>'name', 'kind', item->>'kind') order by n), '[]'::jsonb)
      from (
        select item, n
        from jsonb_array_elements(projects.plan->'pages') with ordinality as page(item, n)
        where n <= 4
      ) first_pages
    )
    when projects.platform = 'web' then '[]'::jsonb
    else null
  end`,
}

type SummaryRow = {
  id: string
  title: string
  appName: string | null
  tagline: string | null
  accentColor: string | null
  status: ProjectStatus
  platform: ProjectPlatform
  isPublic: boolean
  hasPreview: boolean
  updatedAt: Date
  /** The website's address, when the list has looked it up. A taken-down site passes null. */
  liveUrl?: string | null
  /** The first plan pages, from `sitePages`. Absent until that column is selected. */
  sitePages?: unknown
}

function isPageKind(value: unknown): value is PageKind {
  return typeof value === "string" && (PAGE_KINDS as readonly string[]).includes(value)
}

/** The first four plan pages that name a kind the card can draw. */
function sitePagesFrom(value: unknown): { name: string; kind: PageKind }[] {
  const parsed = typeof value === "string" ? jsonArray(value) : value
  if (!Array.isArray(parsed)) return []
  const pages: { name: string; kind: PageKind }[] = []
  for (const item of parsed.slice(0, 4)) {
    if (!item || typeof item !== "object") continue
    const record = item as { name?: unknown; kind?: unknown }
    if (typeof record.name !== "string" || !isPageKind(record.kind)) continue
    pages.push({ name: record.name, kind: record.kind })
  }
  return pages
}

function jsonArray(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

export function toProjectSummary(row: SummaryRow, role: ProjectSummary["role"], owner: string | null): ProjectSummary {
  const summary: ProjectSummary = {
    id: row.id,
    name: row.appName || row.title,
    description: row.tagline ?? "",
    status: row.status,
    platform: row.platform,
    isPublic: row.isPublic,
    hasPreview: row.hasPreview,
    updatedAt: row.updatedAt.toISOString(),
    accentColor: row.accentColor,
    role,
    owner,
  }
  if (isWebPlatform(row.platform)) summary.site = { liveUrl: row.liveUrl || null, pages: sitePagesFrom(row.sitePages) }
  return summary
}

/** Live addresses for the website rows. A suspended site is omitted, so its card shows sketches. */
export async function summaryLiveUrls(rows: { id: string; platform: ProjectPlatform }[]): Promise<Map<string, string>> {
  return liveUrls(rows.filter((row) => isWebPlatform(row.platform)).map((row) => row.id))
}
