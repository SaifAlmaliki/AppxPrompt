// A planned page's kind and access, made to agree before the plan's rules check them.

import type { PlannedPage } from "@/lib/site-protocol"

/** An owner page is an admin page, and an admin page is the owner's. Other pages are unchanged. */
export function normalizePageAccess<T extends Pick<PlannedPage, "kind" | "access">>(page: T): T {
  if (page.access === "owner" && page.kind !== "admin") return { ...page, kind: "admin" }
  if (page.kind === "admin" && page.access !== "owner") return { ...page, access: "owner" }
  return page
}
