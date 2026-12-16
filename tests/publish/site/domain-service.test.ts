import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SitePublish } from "@/db/schema"
import {
  checkSiteDomain,
  connectSiteDomain,
  DOMAIN_CHANGES_PER_DAY,
  domainLimitWindow,
  removeSiteDomain,
  type SiteDomainDeps,
} from "@/lib/publish/site/domain-service"
import { DomainInUseError, VercelError } from "@/lib/publish/site/vercel"
import { siteDomainToken } from "@/lib/site-sandbox/token"
import type { SiteDomainState } from "@/lib/site-domain-protocol"

import { blankSitePublish, fakeVercel, memorySiteDomainStore } from "./fakes"

const A = "6f1c2a9e-1111-4222-8333-44445555aaaa"
const B = "6f1c2a9e-1111-4222-8333-44445555bbbb"
const HOST = "physio-x7k2.appxprompt.com"
const NOW = new Date("2026-12-16T10:00:00.000Z")
const KEY = "test-encryption-key"

const dnsError = (code: string) => Object.assign(new Error(`queryTxt ${code}`), { code })
const inUse = () => new DomainInUseError("POST", "/v10/projects/:project/domains", 409, "domain_taken")

function setup() {
  const vercel = fakeVercel()
  const rows = new Map<string, SitePublish>()
  const store = memorySiteDomainStore(rows)
  /** TXT records by host. A host with none answers ENOTFOUND. */
  const txt = new Map<string, string[][]>()
  const resolveTxt = vi.fn(async (host: string) => {
    const records = txt.get(host)
    if (!records) throw dnsError("ENOTFOUND")
    return records
  })
  let changes = 0
  const takeLimit = vi.fn(async () => ({ allowed: ++changes <= DOMAIN_CHANGES_PER_DAY, retryAfterSeconds: 50_400 }))
  const refreshPublish = vi.fn(async () => null)
  const deps: SiteDomainDeps = { vercel: vercel.vercel, store, sitesDomain: "appxprompt.com", resolveTxt, takeLimit, refreshPublish, now: () => NOW, env: {} }
  rows.set(A, { ...blankSitePublish(A), status: "ready", name: "physio-x7k2", liveUrl: `https://${HOST}`, vercelProjectId: "prj_1" })
  vercel.domains.set("prj_1", [HOST])
  /** The owner adds AppxPrompt's ownership record for `domain`. */
  const own = (domain: string, projectId = A) => txt.set(`_appxprompt.${domain}`, [[`appxprompt-verify=${siteDomainToken(projectId, domain)}`]])
  const domainCalls = () =>
    vercel.calls.addDomain.length +
    vercel.calls.getProjectDomain.length +
    vercel.calls.verifyProjectDomain.length +
    vercel.calls.getDomainConfig.length +
    vercel.calls.updateDomainRedirect.length +
    vercel.calls.removeDomain.length
  const row = () => rows.get(A)!
  const connect = (input: string, plan: "free" | "pro" = "pro") => connectSiteDomain(deps, { projectId: A, plan, input })
  const check = (plan: "free" | "pro" = "pro") => checkSiteDomain(deps, { projectId: A, plan })
  const remove = (plan: "free" | "pro" = "pro") => removeSiteDomain(deps, { projectId: A, plan })
  return { vercel, rows, store, txt, resolveTxt, takeLimit, refreshPublish, deps, own, domainCalls, row, connect, check, remove }
}

function stateOf(result: SiteDomainState | { error: string }) {
  if ("error" in result || result.state === "none") throw new Error(`expected a domain state, got ${JSON.stringify(result)}`)
  return result
}

let logs: ReturnType<typeof vi.spyOn>[]

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", KEY)
  logs = (["error", "warn", "log", "info"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
})

afterEach(() => {
  vi.unstubAllEnvs()
  for (const log of logs) log.mockRestore()
})

const logged = () => JSON.stringify(logs.flatMap((log) => log.mock.calls))

describe("connectSiteDomain: refusals", () => {
  it("refuses a Free owner without calling Vercel or DNS", async () => {
    const c = setup()
    expect(await c.connect("physioclinic.com", "free")).toEqual({ error: "domainLocked" })
    expect(c.vercel.vercelCalls()).toBe(0)
    expect(c.resolveTxt).not.toHaveBeenCalled()
  })

  it("refuses an invalid or reserved domain before anything else, the companion's too", async () => {
    const c = setup()
    c.rows.delete(A)
    expect(await c.connect("not a domain")).toEqual({ error: "domainInvalid" })
    expect(await c.connect("physio.appxprompt.com")).toEqual({ error: "domainReserved" })
    expect(await c.connect("site-1.vercel.app")).toEqual({ error: "domainReserved" })
    // Only the www is reserved, so it's the apex's companion that's refused.
    c.deps.env = { APPXPROMPT_RESERVED_DOMAINS: "www.clinic.org" }
    expect(await c.connect("clinic.org")).toEqual({ error: "domainReserved" })
    expect(await c.connect("www.clinic.org")).toEqual({ error: "domainReserved" })
    expect(c.vercel.vercelCalls()).toBe(0)
    expect(c.takeLimit).not.toHaveBeenCalled()
  })

  it("asks to publish first: no row, no Vercel project, or not ready and live", async () => {
    const c = setup()
    const live = c.row()
    for (const values of [{ vercelProjectId: null }, { status: "idle" as const, liveUrl: null }, { status: "failed" as const }, { liveUrl: null }]) {
      c.rows.set(A, { ...live, ...values })
      expect(await c.connect("physioclinic.com")).toEqual({ error: "domainPublishFirst" })
    }
    c.rows.delete(A)
    expect(await c.connect("physioclinic.com")).toEqual({ error: "domainPublishFirst" })
    expect(c.domainCalls()).toBe(0)
  })

  it("refuses a suspended site", async () => {
    const c = setup()
    c.rows.set(A, { ...c.row(), status: "suspended" })
    expect(await c.connect("physioclinic.com")).toEqual({ error: "domainSuspended" })
    expect(c.domainCalls()).toBe(0)
  })

  it("looks after a running publish first, and refuses while it's still running", async () => {
    const c = setup()
    c.rows.set(A, { ...c.row(), status: "deploying" })
    expect(await c.connect("physioclinic.com")).toEqual({ error: "sitePublishRunning" })
    expect(c.refreshPublish).toHaveBeenCalledWith(A)
    expect(c.domainCalls()).toBe(0)

    // The look finds it finished, so connecting goes ahead.
    c.refreshPublish.mockImplementationOnce(async () => {
      c.rows.set(A, { ...c.row(), status: "ready" })
      return null
    })
    expect(stateOf(await c.connect("physioclinic.com")).domain).toBe("physioclinic.com")
  })

  it("answers domainInUse when another AppxPrompt site has proved the domain or its twin, connected or pending", async () => {
    for (const other of [
      { customDomain: "PhysioClinic.com", customDomainStatus: "connected" },
      { customDomain: "physioclinic.com", customDomainStatus: "pending" },
      { customDomain: "www.physioclinic.com", customDomainStatus: "misconfigured" },
      { customDomain: "elsewhere.org", customDomainStatus: "connected", pendingDomain: "physioclinic.com", pendingDomainStatus: "pending" },
    ]) {
      for (const owned of [true, false]) {
        const c = setup()
        c.rows.set(B, { ...blankSitePublish(B), ...other })
        const before = { ...c.rows.get(B)! }
        if (owned) c.own("physioclinic.com")
        expect(await c.connect("physioclinic.com")).toEqual({ error: "domainInUse" })
        expect(c.row()).toMatchObject({ customDomain: null, pendingDomain: null })
        expect(c.rows.get(B)).toEqual(before)
        expect(c.domainCalls()).toBe(0)
      }
    }
  })

  it("answers domainInUse when Vercel says another project has it, and saves nothing", async () => {
    const c = setup()
    c.own("physioclinic.com")
    c.vercel.failNext("addDomain", inUse())
    expect(await c.connect("physioclinic.com")).toEqual({ error: "domainInUse" })
    expect(c.row()).toMatchObject({ customDomain: null, customDomainStatus: null, pendingDomain: null })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
  })

  it("answers domainInUse when the database's unique index refuses it", async () => {
    const c = setup()
    const update = c.store.updateDomains
    c.store.updateDomains = async () => "in-use"
    expect(await c.connect("physioclinic.com")).toEqual({ error: "domainInUse" })
    c.store.updateDomains = update
    expect(c.row().customDomain).toBeNull()
    expect(c.domainCalls()).toBe(0)
  })
})

describe("connectSiteDomain: AppxPrompt's ownership check comes first", () => {
  it("without the record, saves the domain as verifying-ownership, sends Vercel nothing, and shows only the _appxprompt TXT", async () => {
    const c = setup()
    const state = stateOf(await c.connect("PhysioClinic.com"))
    expect(state).toMatchObject({ state: "verifying-ownership", domain: "physioclinic.com", companion: "www.physioclinic.com", url: "https://physioclinic.com", replaces: null })
    expect(state.records).toEqual([
      {
        type: "TXT",
        name: "_appxprompt",
        host: "_appxprompt.physioclinic.com",
        value: `appxprompt-verify=${siteDomainToken(A, "physioclinic.com")}`,
        purpose: "ownership",
        optional: false,
      },
    ])
    expect(c.domainCalls()).toBe(0)
    expect(c.resolveTxt).toHaveBeenCalledWith("_appxprompt.physioclinic.com")
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.com", customDomainStatus: "verifying-ownership" })
  })

  it("asks for the same record every time, so the owner can add it before connecting", async () => {
    const c = setup()
    const first = stateOf(await c.connect("physioclinic.com")).records[0].value
    expect(stateOf(await c.check()).records[0].value).toBe(first)

    const early = setup()
    early.own("physioclinic.com")
    expect(stateOf(await early.connect("physioclinic.com")).state).toBe("pending")
  })

  it("treats DNS it can't ask as no record yet", async () => {
    const c = setup()
    c.resolveTxt.mockRejectedValue(dnsError("ETIMEOUT"))
    expect(stateOf(await c.connect("physioclinic.com")).state).toBe("verifying-ownership")
    expect(c.domainCalls()).toBe(0)
  })

  it("once the record matches, adds the apex and its www, and shows the TXT rows first, then the pointing ones", async () => {
    const c = setup()
    await c.connect("physioclinic.com")
    c.own("physioclinic.com")
    const state = stateOf(await c.check())
    expect(state).toMatchObject({ state: "pending", domain: "physioclinic.com", companion: "www.physioclinic.com", removeOnNextPublish: false, checkedAt: NOW.toISOString() })
    expect(state.records.map((r) => [r.type, r.name, r.purpose, r.optional])).toEqual([
      ["TXT", "_appxprompt", "ownership", false],
      ["TXT", "_vercel", "verify", false],
      ["TXT", "_vercel", "verify", true],
      ["A", "@", "point", false],
      ["CNAME", "www", "point", true],
    ])
    expect(state.records.find((r) => r.type === "A")!.value).toBe("76.76.21.21")
    expect(state.records.find((r) => r.type === "CNAME")!.value).toBe("cname.vercel-dns.com")
    expect(c.vercel.calls.addDomain).toEqual([
      ["prj_1", "physioclinic.com"],
      ["prj_1", "www.physioclinic.com", "physioclinic.com"],
    ])
    expect(c.row().customDomainStatus).toBe("pending")
  })

  it("is misconfigured once Vercel verified it but the DNS doesn't point yet, then connected", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.misconfigure("physioclinic.com")
    const misconfigured = stateOf(await c.check())
    expect(misconfigured.state).toBe("misconfigured")
    expect(misconfigured.records.filter((r) => !r.optional).map((r) => [r.type, r.name])).toEqual([
      ["TXT", "_appxprompt"],
      ["A", "@"],
    ])
    expect(c.row().customDomainStatus).toBe("misconfigured")

    const fixed = setup()
    fixed.own("physioclinic.com")
    await fixed.connect("physioclinic.com")
    fixed.vercel.verify("physioclinic.com")
    fixed.vercel.verify("www.physioclinic.com")
    const connected = stateOf(await fixed.check())
    expect(connected.state).toBe("connected")
    // Only AppxPrompt's own record is left, which stays for any later re-add.
    expect(connected.records.map((r) => r.purpose)).toEqual(["ownership"])
    expect(fixed.row().customDomainStatus).toBe("connected")
  })

  it("connecting twice, or after the companion failed once, ends with both domains and no error", async () => {
    const c = setup()
    c.own("physioclinic.com")
    const add = c.vercel.vercel.addDomain
    let failed = false
    c.vercel.vercel.addDomain = async (id, domain, redirect) => {
      if (domain === "www.physioclinic.com" && !failed) {
        failed = true
        throw new VercelError("POST", "/v10/projects/:project/domains", 500, null, null)
      }
      return add(id, domain, redirect)
    }
    await expect(c.connect("physioclinic.com")).rejects.toBeInstanceOf(VercelError)
    expect(stateOf(await c.connect("physioclinic.com")).state).toBe("pending")
    expect(stateOf(await c.connect("physioclinic.com")).state).toBe("pending")
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physioclinic.com", "www.physioclinic.com"])
    expect(c.vercel.redirects.get("prj_1 www.physioclinic.com")).toBe("physioclinic.com")
  })

  it("a connect that changes nothing isn't counted", async () => {
    const c = setup()
    await c.connect("physioclinic.com")
    await c.connect("physioclinic.com")
    expect(c.takeLimit).toHaveBeenCalledTimes(1)
  })

  it("keeps a subdomain alone, with its own ownership record", async () => {
    const c = setup()
    c.own("book.physioclinic.com")
    const state = stateOf(await c.connect("book.physioclinic.com"))
    expect(state).toMatchObject({ state: "pending", companion: null })
    expect(state.records.map((r) => [r.type, r.name])).toEqual([
      ["TXT", "_appxprompt.book"],
      ["TXT", "_vercel"],
      ["CNAME", "book"],
    ])
    expect(c.vercel.calls.addDomain).toEqual([["prj_1", "book.physioclinic.com"]])
  })
})

describe("checkSiteDomain", () => {
  it("is none without a domain, and calls nothing", async () => {
    const c = setup()
    expect(await c.check()).toEqual({ state: "none" })
    expect(c.vercel.vercelCalls()).toBe(0)
  })

  it("re-adds a domain removed in Vercel by hand only once the record matches again", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.verify("physioclinic.com")
    c.vercel.verify("www.physioclinic.com")
    expect(stateOf(await c.check()).state).toBe("connected")

    c.vercel.domains.set("prj_1", [HOST])
    c.txt.clear()
    const added = c.vercel.calls.addDomain.length
    const lost = stateOf(await c.check())
    expect(lost.state).toBe("verifying-ownership")
    expect(c.vercel.calls.addDomain).toHaveLength(added)
    expect(c.row().customDomainStatus).toBe("verifying-ownership")

    c.own("physioclinic.com")
    expect(stateOf(await c.check()).state).toBe("connected")
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physioclinic.com", "www.physioclinic.com"])
  })

  it("a DNS error other than a missing record leaves a proven domain off the project proven, adds nothing, and still blocks another site", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.verify("physioclinic.com")
    c.vercel.verify("www.physioclinic.com")
    expect(stateOf(await c.check()).state).toBe("connected")

    // ETIMEOUT is DNS not answering, not ENOTFOUND or ENODATA.
    c.vercel.domains.set("prj_1", [HOST])
    c.resolveTxt.mockImplementation(async () => {
      throw dnsError("ETIMEOUT")
    })
    const added = c.vercel.calls.addDomain.length
    const state = stateOf(await c.check())
    expect(c.vercel.calls.addDomain).toHaveLength(added)
    expect(state.state).toBe("connected")
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.com", customDomainStatus: "connected" })

    c.rows.set(B, { ...blankSitePublish(B), status: "ready", name: "other-a1b2", liveUrl: "https://other-a1b2.appxprompt.com", vercelProjectId: "prj_2" })
    c.vercel.domains.set("prj_2", ["other-a1b2.appxprompt.com"])
    expect(await connectSiteDomain(c.deps, { projectId: B, plan: "pro", input: "physioclinic.com" })).toEqual({ error: "domainInUse" })
    expect(c.rows.get(B)!.customDomain).toBeNull()
  })

  it("a missing ownership record demotes a proven domain off the project, adds nothing, and the name no longer blocks another site", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.verify("physioclinic.com")
    c.vercel.verify("www.physioclinic.com")
    expect(stateOf(await c.check()).state).toBe("connected")

    c.vercel.domains.set("prj_1", [HOST])
    c.txt.clear()
    const added = c.vercel.calls.addDomain.length
    const lost = stateOf(await c.check())
    expect(c.vercel.calls.addDomain).toHaveLength(added)
    expect(lost.state).toBe("verifying-ownership")
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.com", customDomainStatus: "verifying-ownership" })

    c.rows.set(B, { ...blankSitePublish(B), status: "ready", name: "other-a1b2", liveUrl: "https://other-a1b2.appxprompt.com", vercelProjectId: "prj_2" })
    c.vercel.domains.set("prj_2", ["other-a1b2.appxprompt.com"])
    const other = stateOf(await connectSiteDomain(c.deps, { projectId: B, plan: "pro", input: "physioclinic.com" }))
    expect(other.state).toBe("verifying-ownership")
    expect(c.rows.get(B)).toMatchObject({ customDomain: "physioclinic.com", customDomainStatus: "verifying-ownership" })
  })

  it("keeps an attached domain without asking DNS, and adds a missing companion only with the record", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.txt.clear()
    c.resolveTxt.mockClear()
    expect(stateOf(await c.check()).state).toBe("pending")
    expect(c.resolveTxt).not.toHaveBeenCalled()

    c.vercel.domains.set("prj_1", [HOST, "physioclinic.com"])
    c.vercel.redirects.clear()
    const added = c.vercel.calls.addDomain.length
    expect(stateOf(await c.check()).state).toBe("pending")
    expect(c.vercel.calls.addDomain).toHaveLength(added)
    c.own("physioclinic.com")
    await c.check()
    expect(c.vercel.calls.addDomain.slice(added)).toEqual([["prj_1", "www.physioclinic.com", "physioclinic.com"]])
  })

  it("fixes a companion's wrong redirect", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.redirects.set("prj_1 www.physioclinic.com", "elsewhere.org")
    await c.check()
    expect(c.vercel.redirects.get("prj_1 www.physioclinic.com")).toBe("physioclinic.com")
  })

  it("drops the domain when Vercel says another project took it on a re-add", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.domains.set("prj_1", [HOST])
    c.vercel.failNext("addDomain", inUse())
    expect(await c.check()).toEqual({ error: "domainInUse" })
    expect(c.row()).toMatchObject({ customDomain: null, customDomainStatus: null })
  })

  it("a downgraded site still shows its domain, removed at the next publish, and nothing is added", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.domains.set("prj_1", [HOST])
    const calls = c.domainCalls()
    const state = stateOf(await c.check("free"))
    expect(state).toMatchObject({ domain: "physioclinic.com", removeOnNextPublish: true })
    expect(c.domainCalls()).toBe(calls)
  })

  it("asks neither Vercel nor DNS for a suspended site", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.rows.set(A, { ...c.row(), status: "suspended" })
    c.resolveTxt.mockClear()
    const calls = c.domainCalls()
    expect(stateOf(await c.check()).domain).toBe("physioclinic.com")
    expect(c.domainCalls()).toBe(calls)
    expect(c.resolveTxt).not.toHaveBeenCalled()
  })
})

describe("replacing a domain (D4)", () => {
  async function connected(c: ReturnType<typeof setup>) {
    c.own("physio.com")
    await c.connect("physio.com")
    c.vercel.verify("physio.com")
    c.vercel.verify("www.physio.com")
    expect(stateOf(await c.check()).state).toBe("connected")
  }

  it("holds the new domain as pending, sending Vercel nothing until its record matches, while the old pair serves", async () => {
    const c = setup()
    await connected(c)
    const calls = c.vercel.calls.addDomain.length
    const state = stateOf(await c.connect("physioclinic.co.uk"))
    expect(state).toMatchObject({ state: "verifying-ownership", domain: "physioclinic.co.uk", replaces: "physio.com" })
    expect(state.records.map((r) => r.host)).toEqual(["_appxprompt.physioclinic.co.uk"])
    expect(c.row()).toMatchObject({ customDomain: "physio.com", customDomainStatus: "connected", pendingDomain: "physioclinic.co.uk", pendingDomainStatus: "verifying-ownership" })
    expect(c.vercel.calls.addDomain).toHaveLength(calls)
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])
  })

  it("adds the new pair beside the old one, then swaps them in one write once it's connected and removes the old pair", async () => {
    const c = setup()
    await connected(c)
    c.own("physioclinic.co.uk")
    const pending = stateOf(await c.connect("physioclinic.co.uk"))
    expect(pending).toMatchObject({ state: "pending", domain: "physioclinic.co.uk", replaces: "physio.com" })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com", "physioclinic.co.uk", "www.physioclinic.co.uk"])
    expect(c.row()).toMatchObject({ customDomain: "physio.com", pendingDomain: "physioclinic.co.uk", pendingDomainStatus: "pending" })

    c.vercel.verify("physioclinic.co.uk")
    c.vercel.verify("www.physioclinic.co.uk")
    const swapped = stateOf(await c.check())
    expect(swapped).toMatchObject({ state: "connected", domain: "physioclinic.co.uk", replaces: null })
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.co.uk", customDomainStatus: "connected", pendingDomain: null })
    // The old www redirects to the old apex, so it comes off first.
    expect(c.vercel.calls.removeDomain).toEqual([
      ["prj_1", "www.physio.com"],
      ["prj_1", "physio.com"],
    ])
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physioclinic.co.uk", "www.physioclinic.co.uk"])
  })

  it("when a replacement connects, removes a live redirect before its target even though the saved pair's assumed order is backwards", async () => {
    const c = setup()
    await connected(c)
    // Saved name is now www, but www still redirects to the apex, so companion-then-primary would delete the target first.
    c.rows.set(A, { ...c.row(), customDomain: "www.physio.com" })
    expect(c.vercel.redirects.get("prj_1 www.physio.com")).toBe("physio.com")

    c.own("physioclinic.co.uk")
    await c.connect("physioclinic.co.uk")
    c.vercel.verify("physioclinic.co.uk")
    c.vercel.verify("www.physioclinic.co.uk")
    const swapped = stateOf(await c.check())
    expect(swapped).toMatchObject({ state: "connected", domain: "physioclinic.co.uk", replaces: null })
    expect(c.vercel.calls.removeDomain).toEqual([
      ["prj_1", "www.physio.com"],
      ["prj_1", "physio.com"],
    ])
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physioclinic.co.uk", "www.physioclinic.co.uk"])
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.co.uk", customDomainStatus: "connected", pendingDomain: null })
  })

  it("a failed removal of the old pair after the swap is logged without any domain, and the swap stands", async () => {
    const c = setup()
    await connected(c)
    c.own("physioclinic.co.uk")
    await c.connect("physioclinic.co.uk")
    c.vercel.verify("physioclinic.co.uk")
    c.vercel.verify("www.physioclinic.co.uk")
    c.vercel.failNext("removeDomain", new VercelError("DELETE", "/v9/projects/:project/domains/:domain", 500, null, null))
    expect(stateOf(await c.check()).state).toBe("connected")
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.co.uk", pendingDomain: null })
    expect(logged()).not.toContain("physio")
    expect(logged()).not.toContain(siteDomainToken(A, "physioclinic.co.uk"))
  })

  it("swaps apex and www within the pair straight away, and turns the redirect round", async () => {
    const c = setup()
    await connected(c)
    const added = c.vercel.calls.addDomain.length
    const state = stateOf(await c.connect("www.physio.com"))
    expect(state).toMatchObject({ domain: "www.physio.com", companion: "physio.com", replaces: null })
    expect(c.row()).toMatchObject({ customDomain: "www.physio.com", pendingDomain: null })
    expect(c.vercel.calls.addDomain).toHaveLength(added)
    expect(c.vercel.redirects.has("prj_1 www.physio.com")).toBe(false)
    expect(c.vercel.redirects.get("prj_1 physio.com")).toBe("www.physio.com")
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])
  })

  it("replaces a domain that was never proved outright, rather than holding the new one as pending", async () => {
    const c = setup()
    await c.connect("physio.com")
    const state = stateOf(await c.connect("physioclinic.co.uk"))
    expect(state).toMatchObject({ state: "verifying-ownership", domain: "physioclinic.co.uk", replaces: null })
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.co.uk", customDomainStatus: "verifying-ownership", pendingDomain: null })
  })

  it("replacing a pending domain removes its pair and keeps the connected one", async () => {
    const c = setup()
    await connected(c)
    c.own("physioclinic.co.uk")
    await c.connect("physioclinic.co.uk")
    const state = stateOf(await c.connect("book.physio.org"))
    expect(state).toMatchObject({ domain: "book.physio.org", replaces: "physio.com" })
    expect(c.row()).toMatchObject({ customDomain: "physio.com", pendingDomain: "book.physio.org" })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])
  })

  it("connecting the connected domain again drops the pending one", async () => {
    const c = setup()
    await connected(c)
    c.own("physioclinic.co.uk")
    await c.connect("physioclinic.co.uk")
    const state = stateOf(await c.connect("physio.com"))
    expect(state).toMatchObject({ state: "connected", domain: "physio.com", replaces: null })
    expect(c.row().pendingDomain).toBeNull()
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])
  })

  it("a pending domain Vercel says is in use is dropped, and the connected one stays", async () => {
    const c = setup()
    await connected(c)
    c.own("physioclinic.co.uk")
    c.vercel.failNext("addDomain", inUse())
    expect(await c.connect("physioclinic.co.uk")).toEqual({ error: "domainInUse" })
    expect(c.row()).toMatchObject({ customDomain: "physio.com", customDomainStatus: "connected", pendingDomain: null })
  })
})

describe("unproven claims (no squatting)", () => {
  const unprovenCustom = { status: "ready" as const, customDomain: "physioclinic.com", customDomainStatus: "verifying-ownership" }
  const unprovenPending = { status: "ready" as const, customDomain: "elsewhere.org", customDomainStatus: "connected", pendingDomain: "www.physioclinic.com", pendingDomainStatus: "verifying-ownership" }

  it("don't block anyone: another site typing the domain without proving it is saved beside them", async () => {
    const c = setup()
    c.rows.set(B, { ...blankSitePublish(B), ...unprovenCustom })
    expect(await c.store.projectUsingDomain("physioclinic.com", A)).toBeNull()
    expect(stateOf(await c.connect("physioclinic.com")).state).toBe("verifying-ownership")
    expect(c.row()).toMatchObject({ customDomain: "physioclinic.com", customDomainStatus: "verifying-ownership" })
    expect(c.rows.get(B)).toMatchObject(unprovenCustom)
  })

  it("a proven owner takes the domain over, clearing the other site's claim, whose owner then sees no domain and no error", async () => {
    for (const other of [unprovenCustom, unprovenPending]) {
      const c = setup()
      c.rows.set(B, { ...blankSitePublish(B), ...other, vercelProjectId: "prj_2" })
      c.own("physioclinic.com")
      const state = stateOf(await c.connect("physioclinic.com"))
      expect(state).toMatchObject({ state: "pending", domain: "physioclinic.com" })
      expect(c.row()).toMatchObject({ customDomain: "physioclinic.com", customDomainStatus: "pending" })
      expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physioclinic.com", "www.physioclinic.com"])
      const b = c.rows.get(B)!
      if (other === unprovenCustom) {
        expect(b).toMatchObject({ customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null })
        expect(await checkSiteDomain(c.deps, { projectId: B, plan: "pro" })).toEqual({ state: "none" })
      } else {
        // Only the unproven replacement goes; B's connected domain stays.
        expect(b).toMatchObject({ customDomain: "elsewhere.org", customDomainStatus: "connected", pendingDomain: null, pendingDomainStatus: null })
      }
    }
  })

  it("an owner who proves the domain on a later check takes it over then", async () => {
    const c = setup()
    c.rows.set(B, { ...blankSitePublish(B), ...unprovenCustom })
    await c.connect("physioclinic.com")
    expect(c.rows.get(B)!.customDomain).toBe("physioclinic.com")
    c.own("physioclinic.com")
    expect(stateOf(await c.check()).state).toBe("pending")
    expect(c.row().customDomainStatus).toBe("pending")
    expect(c.rows.get(B)).toMatchObject({ customDomain: null, customDomainStatus: null })
  })

  it("a site whose claim another proved first gets domainInUse on its check, and its claim is dropped", async () => {
    const c = setup()
    await c.connect("physioclinic.com")
    c.rows.set(B, { ...blankSitePublish(B), customDomain: "physioclinic.com", customDomainStatus: "pending" })
    // Both have the record: the other site's proof came first.
    c.own("physioclinic.com")
    expect(await c.check()).toEqual({ error: "domainInUse" })
    expect(c.row()).toMatchObject({ customDomain: null, customDomainStatus: null })
    expect(c.vercel.calls.addDomain).toEqual([])
  })

  it.each([
    ["the same name", "physioclinic.com"],
    ["the pair's other name", "www.physioclinic.com"],
  ])("two proven connects of %s at once: one wins, the other gets domainInUse", async (_, other) => {
    const c = setup()
    c.rows.set(B, { ...blankSitePublish(B), status: "ready", name: "other-a1b2", liveUrl: "https://other-a1b2.appxprompt.com", vercelProjectId: "prj_2" })
    c.vercel.domains.set("prj_2", ["other-a1b2.appxprompt.com"])
    // Both owners have their record, so both claims are proven.
    const record = (projectId: string, domain: string) => [`appxprompt-verify=${siteDomainToken(projectId, domain)}`]
    for (const [projectId, domain] of [[A, "physioclinic.com"], [B, other]] as const) {
      const host = `_appxprompt.${domain}`
      c.txt.set(host, [...(c.txt.get(host) ?? []), record(projectId, domain)])
    }
    const [a, b] = await Promise.all([
      connectSiteDomain(c.deps, { projectId: A, plan: "pro", input: "physioclinic.com" }),
      connectSiteDomain(c.deps, { projectId: B, plan: "pro", input: other }),
    ])
    const results = [a, b].map((result) => ("error" in result ? result.error : result.state))
    expect(results.sort()).toEqual(["domainInUse", "pending"])
    const holders = [A, B].filter((id) => c.rows.get(id)!.customDomain !== null)
    expect(holders).toHaveLength(1)
    expect(c.rows.get(holders[0])!.customDomainStatus).toBe("pending")
  })
})

describe("removeSiteDomain", () => {
  it("removes the pair, companion first, then forgets it, on any plan", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    expect(await c.remove("free")).toEqual({ state: "none" })
    expect(c.vercel.calls.removeDomain).toEqual([
      ["prj_1", "www.physioclinic.com"],
      ["prj_1", "physioclinic.com"],
    ])
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
    expect(c.row()).toMatchObject({ customDomain: null, customDomainStatus: null, pendingDomain: null })
  })

  it("removes www before the apex when www still redirects to it after the saved domain was switched to www", async () => {
    const c = setup()
    c.own("physio.com")
    await c.connect("physio.com")
    c.vercel.verify("physio.com")
    c.vercel.verify("www.physio.com")
    expect(stateOf(await c.check()).state).toBe("connected")
    // The saved name is www, and the www ownership record is not in place, so the old redirect is still there.
    c.rows.set(A, { ...c.row(), customDomain: "www.physio.com" })
    expect(c.txt.has("_appxprompt.www.physio.com")).toBe(false)
    expect(c.vercel.redirects.get("prj_1 www.physio.com")).toBe("physio.com")

    expect(await c.remove()).toEqual({ state: "none" })
    expect(c.vercel.calls.removeDomain).toEqual([
      ["prj_1", "www.physio.com"],
      ["prj_1", "physio.com"],
    ])
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
    expect(c.row()).toMatchObject({ customDomain: null, customDomainStatus: null, pendingDomain: null, pendingDomainStatus: null })
  })

  it("while a replacement is pending, removes only that; a second remove takes the connected one off", async () => {
    const c = setup()
    c.own("physio.com")
    await c.connect("physio.com")
    c.own("physioclinic.co.uk")
    await c.connect("physioclinic.co.uk")
    const after = stateOf(await c.remove())
    expect(after).toMatchObject({ domain: "physio.com", replaces: null })
    expect(c.row()).toMatchObject({ customDomain: "physio.com", pendingDomain: null })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST, "physio.com", "www.physio.com"])
    expect(await c.remove()).toEqual({ state: "none" })
    expect(c.vercel.domains.get("prj_1")).toEqual([HOST])
  })

  it("is none without a domain, uncounted, and refuses a suspended site or a running publish", async () => {
    const c = setup()
    expect(await c.remove()).toEqual({ state: "none" })
    expect(c.takeLimit).not.toHaveBeenCalled()

    await c.connect("physioclinic.com")
    c.rows.set(A, { ...c.row(), status: "suspended" })
    expect(await c.remove()).toEqual({ error: "domainSuspended" })
    c.rows.set(A, { ...c.row(), status: "deploying" })
    expect(await c.remove()).toEqual({ error: "sitePublishRunning" })
    expect(c.refreshPublish).toHaveBeenCalledWith(A)
    expect(c.row().customDomain).toBe("physioclinic.com")
  })

  it("keeps the domain when Vercel fails, so removing can be tried again", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.failNext("removeDomain", new VercelError("DELETE", "/v9/projects/:project/domains/:domain", 500, null, null))
    await expect(c.remove()).rejects.toBeInstanceOf(VercelError)
    expect(c.row().customDomain).toBe("physioclinic.com")
    expect(await c.remove()).toEqual({ state: "none" })
  })
})

describe("the daily cap", () => {
  it("allows 10 connects or removes a day, then refuses with domainTooManyChanges", async () => {
    const c = setup()
    for (let i = 0; i < 5; i++) {
      expect("error" in (await c.connect(`site${i}.org`))).toBe(false)
      expect(await c.remove()).toEqual({ state: "none" })
    }
    expect(await c.connect("physioclinic.com")).toEqual({ error: "domainTooManyChanges", retryAfterSeconds: 50_400 })
    expect(c.row().customDomain).toBeNull()
    expect(c.takeLimit).toHaveBeenCalledWith(A)
  })

  it("counts a UTC day: the window reaches back to midnight, and the retry waits until the next", () => {
    expect(domainLimitWindow(new Date("2026-12-16T10:00:00.000Z"))).toEqual({ windowSeconds: 36_000, retryAfterSeconds: 50_400 })
    expect(domainLimitWindow(new Date("2026-12-16T10:00:00.400Z"))).toEqual({ windowSeconds: 36_001, retryAfterSeconds: 50_400 })
    expect(domainLimitWindow(new Date("2026-12-16T00:00:00.000Z"))).toEqual({ windowSeconds: 1, retryAfterSeconds: 86_400 })
    expect(domainLimitWindow(new Date("2026-12-16T23:59:59.900Z"))).toEqual({ windowSeconds: 86_400, retryAfterSeconds: 1 })
  })
})

describe("logs", () => {
  it("never carry the token, a record's value or the domain", async () => {
    const c = setup()
    c.own("physioclinic.com")
    await c.connect("physioclinic.com")
    c.vercel.domains.set("prj_1", [HOST, "physioclinic.com"])
    c.vercel.failNext("addDomain", inUse())
    await c.check()
    const text = logged()
    expect(text).not.toContain("physioclinic")
    expect(text).not.toContain(siteDomainToken(A, "physioclinic.com"))
    expect(text).not.toContain("vc-domain-verify")
  })
})
