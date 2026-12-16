import { describe, expect, it } from "vitest"

import { PLANS, isUpgradeReason } from "@/lib/plans"
import {
  apexOf,
  companionFor,
  customDomainRemovalOrder,
  dnsRecordsFor,
  domainStatus,
  normalizeCustomDomain,
  parkedDomains,
  relativeDnsName,
  removalOrder,
  reservedDomainProblem,
  siteCustomDomains,
  unparkOrder,
  type VercelDomainConfig,
  type VercelProjectDomain,
} from "@/lib/publish/site/domains"

describe("removal order", () => {
  const names = (entries: { name: string }[]) => entries.map((entry) => entry.name)

  it("puts each redirect before its target, along a chain, whatever case the redirect has", () => {
    expect(
      names(
        removalOrder([
          { name: "c.example.com", redirect: null },
          { name: "b.example.com", redirect: "C.example.com" },
          { name: "a.example.com", redirect: "b.example.com" },
          { name: "other.example.org", redirect: null },
        ]),
      ),
    ).toEqual(["a.example.com", "b.example.com", "c.example.com", "other.example.org"])
  })

  it("keeps everything once, even in a cycle", () => {
    const ordered = removalOrder([
      { name: "a.example.com", redirect: "b.example.com" },
      { name: "b.example.com", redirect: "a.example.com" },
    ])
    expect(names(ordered).sort()).toEqual(["a.example.com", "b.example.com"])
  })

  it("takes a pair's companion off before its primary, and parks the connected and pending pairs", () => {
    expect(customDomainRemovalOrder("physio.com")).toEqual(["www.physio.com", "physio.com"])
    expect(customDomainRemovalOrder("www.physio.com")).toEqual(["physio.com", "www.physio.com"])
    expect(customDomainRemovalOrder("book.physio.com")).toEqual(["book.physio.com"])
    const row = { customDomain: "physio.com", pendingDomain: "Book.Physio.co.uk" }
    expect(siteCustomDomains(row)).toEqual(["physio.com", "book.physio.co.uk"])
    expect(parkedDomains(row)).toEqual(["physio.com", "www.physio.com", "book.physio.co.uk"])
    expect(unparkOrder(row)).toEqual(["www.physio.com", "physio.com", "book.physio.co.uk"])
    expect(parkedDomains({ customDomain: "physio.com", pendingDomain: "www.physio.com" })).toEqual(["physio.com", "www.physio.com"])
    expect(parkedDomains({ customDomain: null, pendingDomain: null })).toEqual([])
  })
})

const unverifiedApex: VercelProjectDomain = {
  name: "example.com",
  apexName: "example.com",
  verified: false,
  verification: [{ type: "TXT", domain: "_vercel.example.com", value: "vc-domain-verify=example.com,abc", reason: "pending_domain_verification" }],
}
const verifiedApex: VercelProjectDomain = { name: "example.com", apexName: "example.com", verified: true }
const verifiedWww: VercelProjectDomain = { name: "www.example.com", apexName: "example.com", verified: true, redirect: null }
const config: VercelDomainConfig = { misconfigured: true, recommendedIPv4: [], recommendedCNAME: [] }

describe("normalizeCustomDomain", () => {
  it.each([
    ["https://WWW.Example.com/path?x=1", "www.example.com"],
    ["example.com.", "example.com"],
    [" example.com ", "example.com"],
    ["café.fr", "xn--caf-dma.fr"],
    ["example.com:8080", "example.com"],
    ["http://book.example.co.uk#top", "book.example.co.uk"],
  ])("normalizes %s", (input, domain) => expect(normalizeCustomDomain(input, "appxprompt.com", {})).toEqual({ ok: true, domain }))

  it.each([
    "localhost",
    "192.168.0.1",
    "[::1]",
    "-bad.com",
    "a".repeat(64) + ".com",
    "exa mple.com",
    "",
    "   ",
    "com",
    "https://user:pass@example.com",
    "user@example.com",
    "::1",
    "https://[2001:db8::1]/",
    "0x7f.0.0.1",
    "10.0.0.1:80",
    "shop.localhost",
    "bad-.com",
    "under_score.com",
    "*.example.com",
    "example..com",
    `${"a.".repeat(127)}com`,
  ])("refuses %j as invalid", (input) => expect(normalizeCustomDomain(input, "appxprompt.com", {})).toEqual({ ok: false, reason: "invalid" }))

  it.each(["appxprompt.com", "x.appxprompt.com", "mysite.vercel.app", "abc.vercel.run", "abc.vercel.dev", "vercel.app", "X.AppxPrompt.com."])(
    "refuses %s as reserved",
    (input) => expect(normalizeCustomDomain(input, "appxprompt.com", {})).toEqual({ ok: false, reason: "reserved" }),
  )

  it("matches the brief's two-argument call", () => {
    expect(normalizeCustomDomain("https://WWW.Example.com/path?x=1", "appxprompt.com")).toEqual({ ok: true, domain: "www.example.com" })
    expect(normalizeCustomDomain("x.appxprompt.com", "appxprompt.com")).toEqual({ ok: false, reason: "reserved" })
  })

  it("doesn't reserve a domain that only ends with the same letters", () => {
    expect(normalizeCustomDomain("myappxprompt.com", "appxprompt.com", {})).toEqual({ ok: true, domain: "myappxprompt.com" })
    expect(normalizeCustomDomain("notvercel.app", "appxprompt.com", {})).toEqual({ ok: true, domain: "notvercel.app" })
  })
})

describe("reservedDomainProblem", () => {
  const ENV = {
    NEXT_PUBLIC_APP_URL: "https://studio.appxprompt.io",
    APP_EXTRA_ORIGINS: "https://www.appxprompt-app.com, https://beta.appxprompt.co.uk",
    APPXPROMPT_RESERVED_DOMAINS: " Status.Example.org , *.cdn-appx.net,, appx.dev. ",
  }

  it.each([
    // SITES_DOMAIN and under it
    "sites.appx.net",
    "x.sites.appx.net",
    // and its apex
    "appx.net",
    "other.appx.net",
    // NEXT_PUBLIC_APP_URL's host and apex
    "studio.appxprompt.io",
    "appxprompt.io",
    "other.appxprompt.io",
    // APP_EXTRA_ORIGINS hosts and apexes
    "www.appxprompt-app.com",
    "appxprompt-app.com",
    "shop.appxprompt-app.com",
    "beta.appxprompt.co.uk",
    "appxprompt.co.uk",
    "x.appxprompt.co.uk",
    // APPXPROMPT_RESERVED_DOMAINS entries and under them
    "status.example.org",
    "a.status.example.org",
    "cdn-appx.net",
    "img.cdn-appx.net",
    "appx.dev",
    // Vercel's own
    "mysite.vercel.app",
  ])("reserves %s", (domain) => expect(reservedDomainProblem(domain, "sites.appx.net", ENV)).toBe("reserved"))

  it.each(["example.org", "www.example.org", "co.uk", "other.co.uk", "shop.example.com", "appxprompt.com"])("leaves %s open", (domain) =>
    expect(reservedDomainProblem(domain, "sites.appx.net", ENV)).toBeNull(),
  )

  it("ignores unset, local and malformed settings", () => {
    const env = { NEXT_PUBLIC_APP_URL: "http://localhost:3000", APP_EXTRA_ORIGINS: "not a url,, https://127.0.0.1", APPXPROMPT_RESERVED_DOMAINS: "  ,  " }
    expect(reservedDomainProblem("example.com", "appxprompt.com", env)).toBeNull()
    expect(reservedDomainProblem("example.com", "appxprompt.com", {})).toBeNull()
  })

  it("is what normalizeCustomDomain applies", () => {
    expect(normalizeCustomDomain("https://Shop.AppxPrompt.io/", "sites.appx.net", ENV)).toEqual({ ok: false, reason: "reserved" })
    expect(normalizeCustomDomain("shop.example.com", "sites.appx.net", ENV)).toEqual({ ok: true, domain: "shop.example.com" })
  })

  it("reads process.env when no env is given", () => {
    const before = process.env.APPXPROMPT_RESERVED_DOMAINS
    process.env.APPXPROMPT_RESERVED_DOMAINS = "held.example.com"
    try {
      expect(reservedDomainProblem("a.held.example.com", "appxprompt.com")).toBe("reserved")
      expect(normalizeCustomDomain("held.example.com", "appxprompt.com")).toEqual({ ok: false, reason: "reserved" })
    } finally {
      if (before === undefined) delete process.env.APPXPROMPT_RESERVED_DOMAINS
      else process.env.APPXPROMPT_RESERVED_DOMAINS = before
    }
  })
})

describe("apexOf", () => {
  it.each([
    ["appxprompt.com", "appxprompt.com"],
    ["www.appxprompt.com", "appxprompt.com"],
    ["a.b.appxprompt.com", "appxprompt.com"],
    ["beta.appxprompt.co.uk", "appxprompt.co.uk"],
    ["appxprompt.co.uk", "appxprompt.co.uk"],
    ["shop.example.com.au", "example.com.au"],
    ["app.example.co", "example.co"],
    ["localhost", "localhost"],
  ])("%s → %s", (host, apex) => expect(apexOf(host)).toBe(apex))
})

describe("companionFor", () => {
  it("pairs the apex and www, and nothing else", () => {
    expect(companionFor("example.com", "example.com")).toEqual({ name: "www.example.com", redirectTo: "example.com" })
    expect(companionFor("www.example.co.uk", "example.co.uk")).toEqual({ name: "example.co.uk", redirectTo: "www.example.co.uk" })
    expect(companionFor("book.example.com", "example.com")).toBeNull()
    expect(companionFor("www.book.example.com", "example.com")).toBeNull()
  })
})

describe("relativeDnsName", () => {
  it("names a record the way DNS providers ask for it", () => {
    expect(relativeDnsName("example.com", "example.com")).toBe("@")
    expect(relativeDnsName("www.example.com", "example.com")).toBe("www")
    expect(relativeDnsName("_vercel.example.com", "example.com")).toBe("_vercel")
    expect(relativeDnsName("a.book.example.co.uk", "example.co.uk")).toBe("a.book")
  })
})

describe("dnsRecordsFor", () => {
  it("asks an unverified apex for its TXT and A records", () => {
    expect(dnsRecordsFor(unverifiedApex, { misconfigured: true, recommendedIPv4: [{ rank: 1, value: ["216.198.79.1"] }], recommendedCNAME: [] }, false)).toEqual([
      { type: "TXT", name: "_vercel", host: "_vercel.example.com", value: "vc-domain-verify=example.com,abc", purpose: "verify", optional: false },
      { type: "A", name: "@", host: "example.com", value: "216.198.79.1", purpose: "point", optional: false },
    ])
  })

  it("asks a misconfigured www for its CNAME, without the trailing dot", () => {
    expect(dnsRecordsFor(verifiedWww, { misconfigured: true, recommendedIPv4: [], recommendedCNAME: [{ rank: 1, value: "d1d4.vercel-dns-017.com." }] }, true)).toEqual([
      { type: "CNAME", name: "www", host: "www.example.com", value: "d1d4.vercel-dns-017.com", purpose: "point", optional: true },
    ])
  })

  it("asks nothing of a verified, configured domain", () => {
    expect(dnsRecordsFor(verifiedWww, { misconfigured: false, recommendedIPv4: [], recommendedCNAME: [] }, true)).toEqual([])
  })

  it("takes the rank-1 recommendation", () => {
    const ranked: VercelDomainConfig = {
      misconfigured: true,
      recommendedIPv4: [{ rank: 2, value: ["1.1.1.1"] }, { rank: 1, value: ["216.198.79.1", "216.198.79.65"] }],
      recommendedCNAME: [{ rank: 2, value: "other.vercel-dns.com." }, { rank: 1, value: "best.vercel-dns.com." }],
    }
    expect(dnsRecordsFor(verifiedApex, ranked, false)).toEqual([{ type: "A", name: "@", host: "example.com", value: "216.198.79.1", purpose: "point", optional: false }])
    expect(dnsRecordsFor(verifiedWww, ranked, false)).toEqual([
      { type: "CNAME", name: "www", host: "www.example.com", value: "best.vercel-dns.com", purpose: "point", optional: false },
    ])
  })

  it("falls back to Vercel's well-known values", () => {
    expect(dnsRecordsFor(verifiedApex, config, false)).toEqual([{ type: "A", name: "@", host: "example.com", value: "76.76.21.21", purpose: "point", optional: false }])
    expect(dnsRecordsFor(verifiedWww, config, true)).toEqual([
      { type: "CNAME", name: "www", host: "www.example.com", value: "cname.vercel-dns.com", purpose: "point", optional: true },
    ])
  })

  it("skips verification entries that aren't TXT, and all of them once verified", () => {
    const mixed: VercelProjectDomain = {
      ...unverifiedApex,
      verification: [{ type: "CNAME", domain: "x.example.com", value: "y", reason: "r" }, ...(unverifiedApex.verification ?? [])],
    }
    expect(dnsRecordsFor(mixed, { ...config, misconfigured: false }, false)).toEqual([
      { type: "TXT", name: "_vercel", host: "_vercel.example.com", value: "vc-domain-verify=example.com,abc", purpose: "verify", optional: false },
    ])
    expect(dnsRecordsFor({ ...mixed, verified: true }, { ...config, misconfigured: false }, false)).toEqual([])
  })
})

describe("domainStatus", () => {
  it("is connected only when verified and configured", () => {
    expect(domainStatus(verifiedApex, { ...config, misconfigured: false })).toBe("connected")
    expect(domainStatus(unverifiedApex, { ...config, misconfigured: false })).toBe("pending")
    expect(domainStatus(verifiedApex, config)).toBe("pending")
  })
})

describe("plan flags", () => {
  it("gives custom domains and hiding the badge to Pro only", () => {
    expect(PLANS.free.customDomain || PLANS.free.removeBadge).toBe(false)
    expect(PLANS.pro.customDomain && PLANS.pro.removeBadge).toBe(true)
    expect(isUpgradeReason("custom-domain")).toBe(true)
  })
})
