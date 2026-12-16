import { createHash, createHmac } from "node:crypto"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { checkDomainOwnership, createOwnershipCheck, ownershipRecord } from "@/lib/publish/site/ownership"
import { siteDomainToken } from "@/lib/site-sandbox/token"

const P = "6f1c2a9e-1111-4222-8333-444455556666"
const KEY = "test-encryption-key"

/** The token as the ruling defines it: base64url(HMAC-SHA256(the site key, `site-domain|<project>|<domain>`)). */
function expectedToken(projectId: string, domain: string) {
  const key = createHash("sha256").update(`appxprompt-site:${KEY}`).digest()
  return createHmac("sha256", key).update(`site-domain|${projectId}|${domain}`).digest("base64url")
}

const dnsError = (code: string) => Object.assign(new Error(`queryTxt ${code}`), { code })

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", KEY)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("siteDomainToken", () => {
  it("is the same every time for a project and domain, and differs for another of either", () => {
    expect(siteDomainToken(P, "physio.com")).toBe(expectedToken(P, "physio.com"))
    expect(siteDomainToken(P, "physio.com")).toBe(siteDomainToken(P, "physio.com"))
    expect(siteDomainToken(P, "www.physio.com")).not.toBe(siteDomainToken(P, "physio.com"))
    expect(siteDomainToken("6f1c2a9e-1111-4222-8333-444455556667", "physio.com")).not.toBe(siteDomainToken(P, "physio.com"))
  })

  it("needs the server secret", () => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "")
    expect(() => siteDomainToken(P, "physio.com")).toThrow()
  })
})

describe("ownershipRecord", () => {
  it("is a TXT at _appxprompt under the domain, named as DNS providers ask for it", () => {
    expect(ownershipRecord(P, "physio.com")).toEqual({
      type: "TXT",
      name: "_appxprompt",
      host: "_appxprompt.physio.com",
      value: `appxprompt-verify=${expectedToken(P, "physio.com")}`,
      purpose: "ownership",
      optional: false,
    })
    expect(ownershipRecord(P, "www.physio.co.uk")).toMatchObject({ name: "_appxprompt.www", host: "_appxprompt.www.physio.co.uk" })
    expect(ownershipRecord(P, "book.physio.com")).toMatchObject({ name: "_appxprompt.book", host: "_appxprompt.book.physio.com" })
  })
})

describe("checkDomainOwnership", () => {
  it("matches a record whose chunks join into the value, among others, and asks only for _appxprompt.<domain>", async () => {
    const value = `appxprompt-verify=${expectedToken(P, "physio.com")}`
    const asked: string[] = []
    const resolveTxt = async (host: string) => {
      asked.push(host)
      return [["v=spf1 -all"], [value.slice(0, 20), value.slice(20)]]
    }
    expect(await checkDomainOwnership(resolveTxt, P, "physio.com")).toBe("match")
    expect(asked).toEqual(["_appxprompt.physio.com"])
  })

  it("is missing when there's no record, or only another project's or domain's", async () => {
    expect(await checkDomainOwnership(async () => [], P, "physio.com")).toBe("missing")
    const other = `appxprompt-verify=${expectedToken("6f1c2a9e-1111-4222-8333-444455556667", "physio.com")}`
    expect(await checkDomainOwnership(async () => [[other]], P, "physio.com")).toBe("missing")
    const www = `appxprompt-verify=${expectedToken(P, "www.physio.com")}`
    expect(await checkDomainOwnership(async () => [[www]], P, "physio.com")).toBe("missing")
    for (const code of ["ENOTFOUND", "ENODATA"]) {
      expect(await checkDomainOwnership(async () => Promise.reject(dnsError(code)), P, "physio.com")).toBe("missing")
    }
  })

  it("is unknown when DNS can't be asked", async () => {
    for (const code of ["ETIMEOUT", "ESERVFAIL", "ECONNREFUSED"]) {
      expect(await checkDomainOwnership(async () => Promise.reject(dnsError(code)), P, "physio.com")).toBe("unknown")
    }
    expect(await checkDomainOwnership(async () => Promise.reject(new Error("boom")), P, "physio.com")).toBe("unknown")
  })

  it("as a check for reconcile, is unknown when the token can't be made", async () => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "")
    const check = createOwnershipCheck(async () => [["anything"]])
    expect(await check(P, "physio.com")).toBe("unknown")
  })
})
