// The chat message that ends a website build. Server only.

import type { Locale } from "@/i18n/config"
import { listNames } from "@/lib/agent/builder"
import { isolate } from "@/lib/i18n/activity"
import { translatorFor, type Translator } from "@/lib/i18n/server"

/**
 * What a finished build says of the site's data: set up on CloudHike just now, with the unique fields whose existing
 * records repeat a value, or where it's saved.
 */
export type SiteBackendNote = "local" | "cloud" | { ok: true; skippedUnique?: string[] } | { ok: false; message: string }

function backendNote(note: SiteBackendNote | null | undefined, t: Translator<"agentMessages">, locale: Locale): string {
  if (!note) return ""
  // A website's local data is in the visitor's browser, not on a device as an app's is.
  if (note === "local") return ` ${t("siteBackendLocal")}`
  if (note === "cloud") return ` ${t("backendCloud")}`
  if (!note.ok) return ` ${t("backendFailed", { message: note.message })}`
  const skipped = note.skippedUnique ?? []
  // Field names are the plan's, in Latin letters, so in Arabic each keeps its own direction.
  const fields = listNames(locale === "ar" ? skipped.map(isolate) : skipped, locale)
  return ` ${t("backendSynced")}${skipped.length > 0 ? ` ${t("siteBackendUniqueSkipped", { fields })}` : ""}`
}

export type SiteBuildOutcome = {
  siteName: string
  /** The names of the pages that are done, in plan order. */
  done: string[]
  /** The names of the pages that aren't. */
  failed: string[]
  /** The purposes of the server functions that couldn't be built, named with the pages that failed, as on mobile. */
  failedRoutes?: string[]
  /** The quality gate still failed after its fixes. */
  gateFailed: boolean
  /** The site's VM never came up to check the pages. */
  unavailable: boolean
  /** The credits given back. */
  refunded: number
  /** Said after a site that's ready. */
  backend?: SiteBackendNote | null
}

/** What the build did, in the project's chat language. Page names are agent-authored, so in Arabic each keeps its own direction. */
export function siteBuildSummary(
  { siteName, done, failed, failedRoutes = [], gateFailed, unavailable, refunded, backend }: SiteBuildOutcome,
  locale: Locale,
): string {
  const t = translatorFor(locale, "agentMessages")
  const names = (list: string[]) => listNames(locale === "ar" ? list.map(isolate) : list, locale)
  const refundNote = refunded > 0 ? ` ${t("refund", { credits: refunded })}` : ""
  const notBuilt = [...failed, ...failedRoutes]

  if (notBuilt.length === 0 && !gateFailed && !unavailable) {
    return `${t("siteReady", { siteName, count: done.length, names: names(done) })}${backendNote(backend, t, locale)}`
  }
  if (unavailable) return t("siteBuildUnavailable", { refundNote })
  // When pages or functions failed too, naming them says more than the gate does.
  if (gateFailed && notBuilt.length === 0) return t("siteGateFailed", { refundNote })
  if (done.length === 0) return t("siteFailedNone", { refundNote })
  return t("siteFailedSome", {
    built: done.length,
    total: done.length + failed.length,
    names: names(notBuilt),
    count: notBuilt.length,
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
  /** Said after a round that's done. */
  backend?: SiteBackendNote | null
}

/** What a round of changes did, in the project's chat language, as mobile's changes summary says it. Names keep their own direction in Arabic. */
export function siteChangesSummary(
  { added, updated, removed, kept, notAdded, gateFailed, unavailable, refunded, backend }: SiteChangesOutcome,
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
    return `${t("changesSummary", { what: what ?? t("changesNone"), missed: notAddedNote ? ` ${notAddedNote}` : "" })}${backendNote(backend, t, locale)}`
  }
  const parts = [
    what,
    kept.length > 0 && t("siteChangesKept", { names: names(kept), count: kept.length }),
    notAddedNote,
    gateFailed && t("siteChangesGateFailed"),
  ].filter((part): part is string => Boolean(part))
  return t("siteChangesFailed", { parts: parts.join(" "), refundNote })
}
