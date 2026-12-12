// Where AppxPrompt's Open admin takes a website's owner.

import type { SitePlan } from "@/lib/site-protocol"

const DEFAULT_ADMIN_PATH = "/admin"

/** The plan's admin page: "/admin" when it has one, else its first owner page without a `[param]`, else "/admin". */
export function adminPathFor(plan: Pick<SitePlan, "pages">): string {
  const pages = Array.isArray(plan.pages) ? plan.pages : []
  const owned = pages
    .filter((page) => page?.kind === "admin" && page.access === "owner" && typeof page.path === "string")
    .map((page) => page.path)
    .filter((path) => (path === DEFAULT_ADMIN_PATH || path.startsWith(`${DEFAULT_ADMIN_PATH}/`)) && !path.includes("["))
  return owned.includes(DEFAULT_ADMIN_PATH) ? DEFAULT_ADMIN_PATH : (owned[0] ?? DEFAULT_ADMIN_PATH)
}
