// Which image addresses a generated site can show: the hosts in its lib/site-hosts.json `images` list, matched as the
// template's next.config.ts gives them to next/image (site-template/lib/security-headers.ts, imageRemotePatterns) and
// to its Content-Security-Policy img-src. Pure and client-safe, so the website editor checks an address as it's typed.

/** A plain host with an optional port, as the template takes one; anything else it drops. */
const IMAGE_HOST = /^([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?$/i
const UNSAFE = /[\s;,'"`]/

/** The hosts the template keeps from an `images` list. */
export function usableSiteImageHosts(hosts: readonly string[]): string[] {
  return hosts.filter((host) => typeof host === "string" && host !== "" && !UNSAFE.test(host) && IMAGE_HOST.test(host))
}

/**
 * Whether the site can show `src`: https, and a listed host's hostname and port. The patterns name no pathname or
 * query, so any path and query go. A host listed without a port takes only the default one, as img-src
 * `https://host` does, which is stricter than next/image alone.
 */
export function isAllowedSiteImage(src: string, hosts: readonly string[]): boolean {
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return false
  }
  if (url.protocol !== "https:") return false
  return usableSiteImageHosts(hosts).some((host) => {
    const [, hostname, port] = IMAGE_HOST.exec(host)!
    return url.hostname === hostname.toLowerCase() && url.port === (port ?? "")
  })
}
