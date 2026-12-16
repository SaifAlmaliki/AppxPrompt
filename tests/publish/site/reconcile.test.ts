import { describe, expect, it, vi } from "vitest"

import type { SitesConfig } from "@/lib/publish/site/config"
import { reconcileSiteDomains, wantedSiteDomains } from "@/lib/publish/site/reconcile"
import { DomainInUseError, VercelError } from "@/lib/publish/site/vercel"

import { fakeVercel } from "./fakes"

const CONFIG: SitesConfig = { token: "t", teamId: "team", domain: "appxprompt.com", holdingProject: "prj_holding", shared: false, protectedProjects: new Set() }
const ROW = { vercelProjectId: "prj_1", name: "physio-x7k2", customDomain: null }

describe("reconcileSiteDomains", () => {
  it("adds the site's host and removes the automatic and former domains", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["site-p1.vercel.app", "physio-old.appxprompt.com"])
    expect(await reconcileSiteDomains(vercel.vercel, CONFIG, ROW, "free")).toBe("done")
    expect(vercel.calls.addDomain).toEqual([["prj_1", "physio-x7k2.appxprompt.com"]])
    expect(vercel.calls.removeDomain).toEqual([
      ["prj_1", "site-p1.vercel.app"],
      ["prj_1", "physio-old.appxprompt.com"],
    ])
    expect(vercel.domains.get("prj_1")).toEqual(["physio-x7k2.appxprompt.com"])
  })

  it("adds the new host before removing the old one", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["physio-old.appxprompt.com"])
    const order: string[] = []
    const add = vercel.vercel.addDomain
    const remove = vercel.vercel.removeDomain
    vercel.vercel.addDomain = async (id, domain) => (order.push(`add ${domain}`), add(id, domain))
    vercel.vercel.removeDomain = async (id, domain) => (order.push(`remove ${domain}`), remove(id, domain))
    await reconcileSiteDomains(vercel.vercel, CONFIG, ROW, "free")
    expect(order).toEqual(["add physio-x7k2.appxprompt.com", "remove physio-old.appxprompt.com"])
  })

  it("does nothing when the domains are already right", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["Physio-X7K2.appxprompt.com"])
    expect(await reconcileSiteDomains(vercel.vercel, CONFIG, ROW, "free")).toBe("done")
    expect(vercel.calls.addDomain).toEqual([])
    expect(vercel.calls.removeDomain).toEqual([])
  })

  it("keeps a Pro site's apex domain with its www, which redirects to it, and drops both after a downgrade", async () => {
    const pro = fakeVercel()
    pro.domains.set("prj_1", ["physio-x7k2.appxprompt.com"])
    await reconcileSiteDomains(pro.vercel, CONFIG, { ...ROW, customDomain: "physio.com" }, "pro")
    expect(pro.calls.addDomain).toEqual([
      ["prj_1", "physio.com"],
      ["prj_1", "www.physio.com", "physio.com"],
    ])
    expect(pro.domains.get("prj_1")).toEqual(["physio-x7k2.appxprompt.com", "physio.com", "www.physio.com"])
    expect(pro.redirects.get("prj_1 www.physio.com")).toBe("physio.com")
    expect(pro.redirects.has("prj_1 physio.com")).toBe(false)

    const free = fakeVercel()
    free.domains.set("prj_1", ["physio-x7k2.appxprompt.com", "physio.com", "www.physio.com"])
    await reconcileSiteDomains(free.vercel, CONFIG, { ...ROW, customDomain: "physio.com" }, "free")
    expect(free.calls.addDomain).toEqual([])
    expect(free.calls.removeDomain.map(([, domain]) => domain).sort()).toEqual(["physio.com", "www.physio.com"])
    expect(free.domains.get("prj_1")).toEqual(["physio-x7k2.appxprompt.com"])
  })

  it("keeps a www domain the owner chose, with the apex redirecting to it", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["physio-x7k2.appxprompt.com", "physio.com", "old.example.org"])
    expect(await reconcileSiteDomains(vercel.vercel, CONFIG, { ...ROW, customDomain: "WWW.Physio.com" }, "pro")).toBe("done")
    // The apex is on the project already, so only the www is added.
    expect(vercel.calls.addDomain).toEqual([["prj_1", "www.physio.com"]])
    expect(vercel.calls.removeDomain).toEqual([["prj_1", "old.example.org"]])
    expect(vercel.domains.get("prj_1")).toEqual(["physio-x7k2.appxprompt.com", "physio.com", "www.physio.com"])
  })

  it("adds the apex with its redirect when the owner chose the www", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["physio-x7k2.appxprompt.com"])
    await reconcileSiteDomains(vercel.vercel, CONFIG, { ...ROW, customDomain: "www.physio.co.uk" }, "pro")
    expect(vercel.calls.addDomain).toEqual([
      ["prj_1", "www.physio.co.uk"],
      ["prj_1", "physio.co.uk", "www.physio.co.uk"],
    ])
  })

  it("keeps a subdomain alone, with no companion", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["physio-x7k2.appxprompt.com", "www.physio.com"])
    await reconcileSiteDomains(vercel.vercel, CONFIG, { ...ROW, customDomain: "book.physio.com" }, "pro")
    expect(vercel.calls.addDomain).toEqual([["prj_1", "book.physio.com"]])
    expect(vercel.calls.removeDomain).toEqual([["prj_1", "www.physio.com"]])
    expect(vercel.domains.get("prj_1")).toEqual(["physio-x7k2.appxprompt.com", "book.physio.com"])
  })

  it("lists what a site wants: its host, then on Pro the custom domain and its companion", () => {
    const row = { ...ROW, customDomain: "physio.com" }
    expect(wantedSiteDomains(CONFIG, row, "free")).toEqual([{ name: "physio-x7k2.appxprompt.com" }])
    expect(wantedSiteDomains(CONFIG, row, "pro")).toEqual([
      { name: "physio-x7k2.appxprompt.com" },
      { name: "physio.com" },
      { name: "www.physio.com", redirectTo: "physio.com" },
    ])
    expect(wantedSiteDomains(CONFIG, { ...ROW, customDomain: "book.physio.com" }, "pro").map((d) => d.name)).toEqual(["physio-x7k2.appxprompt.com", "book.physio.com"])
  })

  it("answers in-use when another project still holds the host, removing nothing", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["physio-old.appxprompt.com"])
    vercel.failNext("addDomain", new DomainInUseError("POST", "/v10/projects/:project/domains", 409, "domain_taken"))
    expect(await reconcileSiteDomains(vercel.vercel, CONFIG, ROW, "free")).toBe("in-use")
    expect(vercel.calls.removeDomain).toEqual([])
  })

  it("still goes live at its host when another project holds its custom domain, and logs no domain", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const vercel = fakeVercel()
      vercel.domains.set("prj_1", ["physio-old.appxprompt.com"])
      const add = vercel.vercel.addDomain
      vercel.vercel.addDomain = async (id, domain, redirect) => {
        if (domain === "physio.com") throw new DomainInUseError("POST", "/v10/projects/:project/domains", 409, "domain_taken")
        return add(id, domain, redirect)
      }
      expect(await reconcileSiteDomains(vercel.vercel, CONFIG, { ...ROW, customDomain: "physio.com" }, "pro")).toBe("done")
      // Its www would redirect to a domain the project doesn't have, so it isn't tried.
      expect(vercel.domains.get("prj_1")).toEqual(["physio-x7k2.appxprompt.com"])
      expect(errorLog).toHaveBeenCalled()
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("physio.com")
    } finally {
      errorLog.mockRestore()
    }
  })

  it("throws any other error", async () => {
    const vercel = fakeVercel()
    vercel.failNext("addDomain", new VercelError("POST", "/v10/projects/prj_1/domains", 500, null, null))
    await expect(reconcileSiteDomains(vercel.vercel, CONFIG, ROW, "free")).rejects.toBeInstanceOf(VercelError)
  })
})
