// How a website's home-page card decides what to show. Pure, so the card and the tests share it. It never asks for
// a preview: a live address is the published site, and the sketches are drawn here.

import type { ProjectSummary } from "@/lib/projects"
import { DEVICE_WIDTHS } from "@/lib/site-preview-protocol"

export { DEVICE_WIDTHS }

/** The most page sketches one card draws. */
export const SITE_CARD_PAGES = 4

export type SiteCardView =
  | { kind: "live"; url: string }
  | { kind: "wireframes"; pages: NonNullable<ProjectSummary["site"]>["pages"] }
  | { kind: "empty" }

/** A live address wins. Pages stand in until there is one. Anything else is the empty card. */
export function siteCardView(site: ProjectSummary["site"]): SiteCardView {
  if (site?.liveUrl) return { kind: "live", url: site.liveUrl }
  if (site && site.pages.length > 0) return { kind: "wireframes", pages: site.pages.slice(0, SITE_CARD_PAGES) }
  return { kind: "empty" }
}
