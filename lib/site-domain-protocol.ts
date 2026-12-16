// A published website's custom domain, as the API answers it and the publish panel shows it. Client-safe.

/**
 * One record the owner adds at their DNS provider. `name` is what DNS providers ask for ("@", "www", "_vercel",
 * "_appxprompt", "book"); `host` is the full name; `optional` is true for the www/apex companion's records.
 * `purpose`: "ownership" is AppxPrompt's own `_appxprompt` TXT, which stays for as long as the domain is connected;
 * "verify" is Vercel's TXT challenge; "point" is the A or CNAME.
 */
export type DnsRecord = {
  type: "A" | "CNAME" | "TXT"
  name: string
  host: string
  value: string
  purpose: "ownership" | "verify" | "point"
  optional: boolean
}

/**
 * Where a custom domain is: "verifying-ownership" until AppxPrompt finds its `_appxprompt` TXT (nothing is sent to
 * Vercel before), "pending" until Vercel verifies it, "misconfigured" while its DNS doesn't point at Vercel yet, then
 * "connected".
 */
export type CustomDomainStatus = "verifying-ownership" | "pending" | "misconfigured" | "connected"

export const CUSTOM_DOMAIN_STATUSES: readonly CustomDomainStatus[] = ["verifying-ownership", "pending", "misconfigured", "connected"]

export type SiteDomainState =
  | { state: "none" }
  | {
      state: CustomDomainStatus
      domain: string
      companion: string | null
      url: string
      records: DnsRecord[]
      checkedAt: string
      removeOnNextPublish: boolean
      /** The connected domain that keeps serving until `domain`, its replacement, is connected (D4). */
      replaces: string | null
    }
