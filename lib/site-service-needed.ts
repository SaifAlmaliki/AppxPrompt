// When the website preview's service-needed opens a dialog. Client-safe.

/** How long the same slug's ask is ignored after its dialog opened, so a page retrying a call can't keep reopening it. */
export const SERVICE_NEEDED_REPEAT_MS = 10_000

/** The slug the site's route kit names for BackendNotConnected: the site's backend, never one of its services. */
export const BACKEND_SLUG = "backend"

export type ServiceNeededContext = {
  /** Only the owner connects services or the backend. */
  owner: boolean
  /** The project's services: a frame can name any slug, but only these open, beside the backend. */
  services: readonly { slug: string }[]
  now: number
}

/** Which dialog an ask opens: the Backend set-up dialog, the named service's, or none. */
export type ServiceNeededTarget = "backend" | "service" | null

/**
 * Decides each service-needed the preview's frame sends, as mobile's workspace does: "backend" opens the site's
 * Backend dialog, one of the project's services opens that service's, and anything else nothing. The frame runs the
 * site's own code, so its slug is only a claim, and the same slug again within the repeat window is ignored. A refused
 * ask doesn't count as one.
 */
export function serviceNeededGate(repeatMs = SERVICE_NEEDED_REPEAT_MS): (slug: string, context: ServiceNeededContext) => ServiceNeededTarget {
  const opened = new Map<string, number>()
  return (slug, { owner, services, now }) => {
    if (!owner) return null
    const target = slug === BACKEND_SLUG ? "backend" : services.some((service) => service.slug === slug) ? "service" : null
    if (target === null) return null
    const last = opened.get(slug)
    if (last !== undefined && now - last < repeatMs) return null
    opened.set(slug, now)
    return target
  }
}
