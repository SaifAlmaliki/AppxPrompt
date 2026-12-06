"use client"

import * as React from "react"
import { formatDistanceStrict, type Locale } from "date-fns"

const subscribe = () => () => {}
const isClient = () => true

/** How long before `now` the timestamp was, using only that clock. */
export function relativeDistance(iso: string, now: number, locale?: Locale) {
  return formatDistanceStrict(new Date(iso), new Date(now), { addSuffix: true, locale })
}

/**
 * Relative time for a timestamp. It is null on the server and during hydration, so the
 * rendered words do not depend on which clock produced them.
 */
export function useRelativeDistance(iso: string, locale?: Locale): string | null {
  const client = React.useSyncExternalStore(subscribe, isClient, () => false)
  if (!client) return null
  return relativeDistance(iso, Date.now(), locale)
}
