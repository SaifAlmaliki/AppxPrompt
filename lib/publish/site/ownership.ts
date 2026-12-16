// AppxPrompt's own proof that a site's owner controls a custom domain, asked before any of the site's custom domains
// is added to Vercel (P8-R2). The sites team may be shared, and Vercel doesn't challenge a domain the team already
// controls, or one another former tenant's DNS still points at Vercel, so its own verification isn't enough.
// The owner adds a TXT record at `_appxprompt.<domain>` whose value is `appxprompt-verify=<siteDomainToken>`.
// Server only.

import { Resolver } from "node:dns/promises"

import { apexOf, relativeDnsName } from "@/lib/publish/site/domains"
import { siteDomainToken } from "@/lib/site-sandbox/token"
import type { DnsRecord } from "@/lib/site-domain-protocol"

export const OWNERSHIP_LABEL = "_appxprompt"
const OWNERSHIP_PREFIX = "appxprompt-verify="
const DNS_TIMEOUT_MS = 4000
const DNS_TRIES = 2
/** DNS answering that the name has no TXT record: the owner hasn't added it. Any other failure is DNS not answering. */
const NO_RECORD = new Set(["ENOTFOUND", "ENODATA"])

/** Each TXT record at `host`, as its chunks, the way `node:dns/promises` `resolveTxt` answers. */
export type ResolveTxt = (host: string) => Promise<string[][]>

/** "unknown" when DNS couldn't be asked: no new add may go ahead on it, but nothing attached is taken off either. */
export type OwnershipAnswer = "match" | "missing" | "unknown"

/** Whether `primary`'s ownership record proves it's `projectId`'s. */
export type DomainOwnershipCheck = (projectId: string, primary: string) => Promise<OwnershipAnswer>

function ownershipValue(projectId: string, primary: string): string {
  return `${OWNERSHIP_PREFIX}${siteDomainToken(projectId, primary)}`
}

/** The ownership record the owner adds for `primary`, which covers its companion too. Shown first in the records table. */
export function ownershipRecord(projectId: string, primary: string): DnsRecord {
  const host = `${OWNERSHIP_LABEL}.${primary}`
  return { type: "TXT", name: relativeDnsName(host, apexOf(primary)), host, value: ownershipValue(projectId, primary), purpose: "ownership", optional: false }
}

/**
 * Looks for `primary`'s ownership record, joining each TXT record's chunks. Never throws for DNS: a name with no TXT
 * record is "missing", any other failure "unknown". Throws when the token can't be made (no server secret).
 */
export async function checkDomainOwnership(resolveTxt: ResolveTxt, projectId: string, primary: string): Promise<OwnershipAnswer> {
  const expected = ownershipValue(projectId, primary)
  let records: string[][]
  try {
    records = await resolveTxt(`${OWNERSHIP_LABEL}.${primary}`)
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    return typeof code === "string" && NO_RECORD.has(code) ? "missing" : "unknown"
  }
  return records.some((chunks) => chunks.join("").trim() === expected) ? "match" : "missing"
}

/** `checkDomainOwnership` as reconcile and suspend ask it: one that can't be made at all is "unknown", logged by name only. */
export function createOwnershipCheck(resolveTxt: ResolveTxt): DomainOwnershipCheck {
  return async (projectId, primary) => {
    try {
      return await checkDomainOwnership(resolveTxt, projectId, primary)
    } catch (error) {
      console.error(`Checking a custom domain's ownership record for project ${projectId} failed (${error instanceof Error ? error.name : "unknown error"}).`)
      return "unknown"
    }
  }
}

/**
 * A site's ownership check bound to it, as reconcile and suspend ask it; undefined without one. Never throws: a check
 * that does is "unknown", logged by the error's name only.
 */
export function ownsDomainFor(sites: { ownership?: DomainOwnershipCheck }, projectId: string): ((primary: string) => Promise<OwnershipAnswer>) | undefined {
  const check = sites.ownership
  if (!check) return undefined
  return async (primary) => {
    try {
      return await check(projectId, primary)
    } catch (error) {
      console.error(`Checking a custom domain's ownership record for project ${projectId} failed (${error instanceof Error ? error.name : "unknown error"}).`)
      return "unknown"
    }
  }
}

/** This server's DNS, with a bound on how long one look may take. */
export const dnsResolveTxt: ResolveTxt = (host) => new Resolver({ timeout: DNS_TIMEOUT_MS, tries: DNS_TRIES }).resolveTxt(host)
