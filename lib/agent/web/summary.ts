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
