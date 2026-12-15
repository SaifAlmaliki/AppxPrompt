// When the website preview's service-needed opens a service's dialog. Client-safe.

/** How long the same service's ask is ignored after its dialog opened, so a page retrying a call can't keep reopening it. */
export const SERVICE_NEEDED_REPEAT_MS = 10_000

export type ServiceNeededContext = {
  /** Only the owner connects services. */
  owner: boolean
  /** The project's services: a frame can name any slug, but only these open. */
  services: readonly { slug: string }[]
  now: number
}

/**
 * Decides each service-needed the preview's frame sends: true when the owner should get that service's dialog. The
 * frame runs the site's own code, so its slug is only a claim, and the same slug again within the repeat window is
 * ignored. A refused ask doesn't count as one.
 */
export function serviceNeededGate(repeatMs = SERVICE_NEEDED_REPEAT_MS): (slug: string, context: ServiceNeededContext) => boolean {
  const opened = new Map<string, number>()
  return (slug, { owner, services, now }) => {
    if (!owner || !services.some((service) => service.slug === slug)) return false
    const last = opened.get(slug)
    if (last !== undefined && now - last < repeatMs) return false
    opened.set(slug, now)
    return true
  }
}
