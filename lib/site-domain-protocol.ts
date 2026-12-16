// A published website's custom domain, as the API answers it and the publish panel shows it. Client-safe.

/**
 * One record the owner adds at their DNS provider. `name` is what DNS providers ask for ("@", "www", "_vercel",
 * "book"); `host` is the full name; `optional` is true for the www/apex companion's records.
 */
export type DnsRecord = { type: "A" | "CNAME" | "TXT"; name: string; host: string; value: string; purpose: "verify" | "point"; optional: boolean }

export type SiteDomainState =
  | { state: "none" }
  | {
      state: "pending" | "connected"
      domain: string
      companion: string | null
      url: string
      records: DnsRecord[]
      checkedAt: string
      removeOnNextPublish: boolean
    }
