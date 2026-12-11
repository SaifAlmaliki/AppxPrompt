// The chat message that ends a website build. Server only.

import type { Locale } from "@/i18n/config"
import { listNames } from "@/lib/agent/builder"
import { isolate } from "@/lib/i18n/activity"
import { translatorFor } from "@/lib/i18n/server"

export type SiteBuildOutcome = {
  siteName: string
  /** The names of the pages that are done, in plan order. */
  done: string[]
  /** The names of the pages that aren't. */
  failed: string[]
  /** The quality gate still failed after its fixes. */
  gateFailed: boolean
  /** The site's VM never came up to check the pages. */
  unavailable: boolean
  /** The credits given back. */
  refunded: number
}

/** What the build did, in the project's chat language. Page names are agent-authored, so in Arabic each keeps its own direction. */
export function siteBuildSummary({ siteName, done, failed, gateFailed, unavailable, refunded }: SiteBuildOutcome, locale: Locale): string {
  const t = translatorFor(locale, "agentMessages")
  const names = (list: string[]) => listNames(locale === "ar" ? list.map(isolate) : list, locale)
  const refundNote = refunded > 0 ? ` ${t("refund", { credits: refunded })}` : ""

  if (failed.length === 0 && !gateFailed && !unavailable) {
    return t("siteReady", { siteName, count: done.length, names: names(done) })
  }
  if (unavailable) return t("siteBuildUnavailable", { refundNote })
  // When pages failed too, naming them says more than the gate does.
  if (gateFailed && failed.length === 0) return t("siteGateFailed", { refundNote })
  if (done.length === 0) return t("siteFailedNone", { refundNote })
  return t("siteFailedSome", {
    built: done.length,
    total: done.length + failed.length,
    names: names(failed),
    count: failed.length,
    refundNote,
  })
}

export type SiteChangesOutcome = {
  /** The names of the pages and components this round added, changed and removed, that did. */
  added: string[]
  updated: string[]
  removed: string[]
  /** Pages and components whose change failed, so they keep their old version. */
  kept: string[]
  /** New pages and components that couldn't be built. */
  notAdded: string[]
  /** The quality gate still failed after its fixes. */
  gateFailed: boolean
  /** The site's VM never came up to check the pages. */
  unavailable: boolean
  /** The credits given back. */
  refunded: number
}

/** What a round of changes did, in the project's chat language, as mobile's changes summary says it. Names keep their own direction in Arabic. */
export function siteChangesSummary(
  { added, updated, removed, kept, notAdded, gateFailed, unavailable, refunded }: SiteChangesOutcome,
  locale: Locale,
): string {
  const t = translatorFor(locale, "agentMessages")
  const names = (list: string[]) => listNames(locale === "ar" ? list.map(isolate) : list, locale)
  const refundNote = refunded > 0 ? ` ${t("refund", { credits: refunded })}` : ""
  if (unavailable) return t("siteBuildUnavailable", { refundNote })

  const done = [
    added.length > 0 && t("changesAdded", { names: names(added) }),
    updated.length > 0 && t("changesUpdated", { names: names(updated) }),
    removed.length > 0 && t("changesRemoved", { names: names(removed) }),
  ].filter((part): part is string => Boolean(part))
  const what = done.length > 0 ? t("changesDone", { parts: listNames(done, locale) }) : null
  const notAddedNote = notAdded.length > 0 ? t("siteChangesNotAdded", { names: names(notAdded) }) : null

  if (kept.length === 0 && !gateFailed) {
    return t("changesSummary", { what: what ?? t("changesNone"), missed: notAddedNote ? ` ${notAddedNote}` : "" })
  }
  const parts = [
    what,
    kept.length > 0 && t("siteChangesKept", { names: names(kept), count: kept.length }),
    notAddedNote,
    gateFailed && t("siteChangesGateFailed"),
  ].filter((part): part is string => Boolean(part))
  return t("siteChangesFailed", { parts: parts.join(" "), refundNote })
}
