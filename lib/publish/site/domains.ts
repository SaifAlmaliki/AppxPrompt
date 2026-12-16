// The rules for a published website's custom domain: which names may be used, the www/apex twin, and the DNS
// records the owner adds. Pure: Vercel's answers come in as arguments.

import { domainToASCII } from "node:url"

import type { DnsRecord } from "@/lib/site-domain-protocol"

type Env = Record<string, string | undefined>

/** A domain on a Vercel project, as `GET /v9/projects/{id}/domains/{domain}` and `POST /v10/projects/{id}/domains` answer it. */
export type VercelProjectDomain = {
  name: string
  apexName: string
  verified: boolean
  redirect?: string | null
  verification?: { type: string; domain: string; value: string; reason: string }[]
}

/** How a domain's DNS points, as `GET /v6/domains/{domain}/config` answers it. */
export type VercelDomainConfig = {
  misconfigured: boolean
  recommendedIPv4: { rank: number; value: string[] }[]
  recommendedCNAME: { rank: number; value: string }[]
}

/** Vercel's own addresses, which only Vercel hands out. */
const VERCEL_DOMAINS = ["vercel.app", "vercel.run", "vercel.dev"]
const FALLBACK_IPV4 = "76.76.21.21"
const FALLBACK_CNAME = "cname.vercel-dns.com"

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
/** A last label URL parsers read as part of an IPv4 address. */
const NUMERIC_TLD = /^(?:\d+|0x[0-9a-f]*)$/
/** Names that never resolve on the public internet, so no certificate can be issued for them. */
const SPECIAL_USE_TLDS = new Set(["localhost", "local", "internal", "test", "invalid", "example", "onion", "arpa", "alt"])
/**
 * Second-level labels that are a public suffix under a two-letter country code (co.uk, com.au, ...). There's no
 * public-suffix list here, so `apexOf` treats `<label>.<one of these>.<cc>` as a registrable domain.
 */
const COUNTRY_SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go", "gob", "mil", "nom", "ltd", "plc", "sch"])

/**
 * The host in `input`: trimmed and lowercased, without a scheme, path, query, fragment, port or one trailing dot.
 * Null for userinfo, an IPv6 literal or anything else with a colon left in it.
 */
function hostOf(input: string): string | null {
  const rest = input.trim().toLowerCase().replace(SCHEME, "")
  const authority = rest.split(/[/?#]/, 1)[0] ?? ""
  if (!authority || authority.includes("@") || authority.startsWith("[")) return null
  const host = authority.replace(/:\d*$/, "")
  if (host.includes(":")) return null
  return host.replace(/\.$/, "")
}

function isValidHost(host: string): boolean {
  if (!host || host.length > 253) return false
  const labels = host.split(".")
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return false
  const tld = labels[labels.length - 1]
  return !NUMERIC_TLD.test(tld) && !SPECIAL_USE_TLDS.has(tld)
}

/** `value`'s host in punycode, or null when it isn't a public domain name. */
function publicHost(value: string): string | null {
  const host = hostOf(value.trim().replace(/^\*?\./, ""))
  if (!host) return null
  const ascii = domainToASCII(host)
  return isValidHost(ascii) ? ascii : null
}

/** The registrable domain of `host`: its last two labels, or three under a country's co.uk-style suffix. */
export function apexOf(host: string): string {
  const labels = host.split(".")
  if (labels.length <= 2) return host
  const tld = labels[labels.length - 1]
  const take = tld.length === 2 && COUNTRY_SECOND_LEVEL.has(labels[labels.length - 2]) ? 3 : 2
  return labels.slice(-take).join(".")
}

const listed = (raw: string | undefined) => (raw ?? "").split(",").map((entry) => entry.trim()).filter(Boolean)

/**
 * The domains no custom domain may be or sit under: the sites domain and its apex, NEXT_PUBLIC_APP_URL's and every
 * APP_EXTRA_ORIGINS host with their apexes, every APPXPROMPT_RESERVED_DOMAINS entry, and Vercel's own. Settings
 * that aren't a public domain (unset, localhost, an IP address, malformed) add nothing.
 */
export function reservedDomainRoots(sitesDomain: string, env: Env = process.env): string[] {
  const roots = new Set(VERCEL_DOMAINS)
  const add = (value: string, withApex: boolean) => {
    const host = publicHost(value)
    if (!host) return
    roots.add(host)
    if (withApex) roots.add(apexOf(host))
  }
  add(sitesDomain, true)
  add(env.NEXT_PUBLIC_APP_URL ?? "", true)
  for (const origin of listed(env.APP_EXTRA_ORIGINS)) add(origin, true)
  for (const domain of listed(env.APPXPROMPT_RESERVED_DOMAINS)) add(domain, false)
  return [...roots]
}

/** "reserved" when `domain` is, or is under, one of `reservedDomainRoots`; otherwise null. */
export function reservedDomainProblem(domain: string, sitesDomain: string, env: Env = process.env): "reserved" | null {
  const trimmed = domain.trim().toLowerCase().replace(/\.$/, "")
  const name = domainToASCII(trimmed) || trimmed
  return reservedDomainRoots(sitesDomain, env).some((root) => name === root || name.endsWith(`.${root}`)) ? "reserved" : null
}

/**
 * The domain an owner typed, as Vercel takes it: lowercase punycode with no scheme, path, query, port or trailing
 * dot. Invalid when it isn't a public domain name of 2 or more labels; reserved per `reservedDomainProblem`.
 */
export function normalizeCustomDomain(
  input: string,
  sitesDomain: string,
  env: Env = process.env,
): { ok: true; domain: string } | { ok: false; reason: "invalid" | "reserved" } {
  const host = hostOf(input)
  const domain = host ? domainToASCII(host) : ""
  if (!isValidHost(domain)) return { ok: false, reason: "invalid" }
  if (reservedDomainProblem(domain, sitesDomain, env)) return { ok: false, reason: "reserved" }
  return { ok: true, domain }
}

/** The apex's www, or a www's apex, which redirects to the name the owner typed. Null for any other subdomain. */
export function companionFor(domain: string, apexName: string): { name: string; redirectTo: string } | null {
  if (domain === apexName) return { name: `www.${apexName}`, redirectTo: apexName }
  if (domain === `www.${apexName}`) return { name: apexName, redirectTo: domain }
  return null
}

/**
 * A saved custom domain and its companion, worked out here with `apexOf`: the domain the owner chose is the
 * primary, and its www or apex twin redirects to it. A subdomain other than www has none.
 */
export function customDomainPair(domain: string): { primary: string; companion: { name: string; redirectTo: string } | null } {
  const primary = domain.trim().toLowerCase().replace(/\.$/, "")
  return { primary, companion: companionFor(primary, apexOf(primary)) }
}

/** The custom domain and its companion's name, the ones a site holds on Vercel. */
export function customDomainNames(domain: string): string[] {
  const { primary, companion } = customDomainPair(domain)
  return companion ? [primary, companion.name] : [primary]
}

/**
 * The site's custom domains: the connected one and, while it's being replaced (D4), the pending one, neither twice.
 * Each brings its companion along wherever they're used.
 */
export function siteCustomDomains(row: CustomDomainRow): string[] {
  const domains = [row.customDomain, row.pendingDomain].flatMap((domain) => (domain ? [customDomainPair(domain).primary] : []))
  return [...new Set(domains)]
}

/** A domain on a project, and the domain it redirects to, if any. */
export type DomainEntry = { name: string; redirect: string | null }

/**
 * `domains` in the order to remove them: a domain only once nothing left in the list redirects to it, so a
 * redirect is always removed before its target. A cycle, which Vercel shouldn't allow, is broken anywhere.
 */
export function removalOrder<T extends DomainEntry>(domains: readonly T[]): T[] {
  const left = [...domains]
  const ordered: T[] = []
  const target = (entry: DomainEntry) => entry.redirect?.toLowerCase() ?? null
  while (left.length > 0) {
    const free = left.findIndex((entry) => !left.some((other) => other !== entry && target(other) === entry.name.toLowerCase()))
    ordered.push(...left.splice(free === -1 ? 0 : free, 1))
  }
  return ordered
}

/** The custom domain's pair in removal order: the companion, which redirects to the primary, first. */
export function customDomainRemovalOrder(domain: string): string[] {
  const { primary, companion } = customDomainPair(domain)
  return companion ? [companion.name, primary] : [primary]
}

type CustomDomainRow = { customDomain: string | null; pendingDomain: string | null }

/** The custom domains a suspended site parks on the holding project, each with its companion, primary first. */
export function parkedDomains(row: CustomDomainRow): string[] {
  return [...new Set(siteCustomDomains(row).flatMap(customDomainNames))]
}

/** The same, in the order they come off the holding project: each companion before its primary. */
export function unparkOrder(row: CustomDomainRow): string[] {
  return [...new Set(siteCustomDomains(row).flatMap(customDomainRemovalOrder))]
}

/** `host` as DNS providers ask for it: "@" for the apex, otherwise the part before the apex. */
export function relativeDnsName(host: string, apexName: string): string {
  if (host === apexName) return "@"
  return host.endsWith(`.${apexName}`) ? host.slice(0, -(apexName.length + 1)) : host
}

/** The lowest-ranked recommendation, which Vercel ranks 1. */
function best<T extends { rank: number }>(entries: T[]): T | undefined {
  return [...entries].sort((a, b) => a.rank - b.rank)[0]
}

/** The records `domain` still needs: its TXT verification until verified, and its pointing record while misconfigured. */
export function dnsRecordsFor(domain: VercelProjectDomain, config: VercelDomainConfig, optional: boolean): DnsRecord[] {
  const records: DnsRecord[] = []
  if (!domain.verified) {
    for (const entry of domain.verification ?? []) {
      if (entry.type !== "TXT") continue
      records.push({ type: "TXT", name: relativeDnsName(entry.domain, domain.apexName), host: entry.domain, value: entry.value, purpose: "verify", optional })
    }
  }
  if (config.misconfigured) {
    const host = domain.name
    const name = relativeDnsName(host, domain.apexName)
    if (host === domain.apexName) {
      const value = best(config.recommendedIPv4)?.value[0] || FALLBACK_IPV4
      records.push({ type: "A", name, host, value, purpose: "point", optional })
    } else {
      const value = best(config.recommendedCNAME)?.value.replace(/\.$/, "") || FALLBACK_CNAME
      records.push({ type: "CNAME", name, host, value, purpose: "point", optional })
    }
  }
  return records
}

export function domainStatus(primary: VercelProjectDomain, config: VercelDomainConfig): "pending" | "connected" {
  return primary.verified && !config.misconfigured ? "connected" : "pending"
}
