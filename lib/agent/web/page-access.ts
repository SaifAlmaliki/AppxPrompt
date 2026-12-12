// A planned page's kind and access, made to agree before the plan's rules check them.

import type { PlannedPage } from "@/lib/site-protocol"

/** An owner page is an admin page, and an admin page is the owner's. Other pages are unchanged. */
export function normalizePageAccess<T extends Pick<PlannedPage, "kind" | "access">>(page: T): T {
  if (page.access === "owner" && page.kind !== "admin") return { ...page, kind: "admin" }
  if (page.kind === "admin" && page.access !== "owner") return { ...page, access: "owner" }
  return page
}

/** Whether a page path is "/admin" or under it, where a site's admin pages live. */
export const isAdminPath = (path: string) => path === "/admin" || path.startsWith("/admin/")

/**
 * Why a page that wasn't planned as an admin page can't be the owner's, before normalizePageAccess makes it one: it's
 * outside "/admin", and it's most likely a customer's own page. Null otherwise.
 */
export function ownerPageProblem(page: Pick<PlannedPage, "kind" | "access" | "path">): string | null {
  if (page.access !== "owner" || page.kind === "admin" || isAdminPath(page.path)) return null
  return `"${page.path}" is marked for the owner, and owner pages are admin pages at "/admin" or a path starting "/admin/". Move it there, or, if it's a customer's own page such as their bookings, give it access "signed-in".`
}
