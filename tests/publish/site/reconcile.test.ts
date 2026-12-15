import { describe, expect, it } from "vitest"

import type { SitesConfig } from "@/lib/publish/site/config"
import { reconcileSiteDomains } from "@/lib/publish/site/reconcile"
import { VercelError } from "@/lib/publish/site/vercel"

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

  it("keeps a Pro site's custom domain and drops it after a downgrade", async () => {
    const pro = fakeVercel()
    pro.domains.set("prj_1", ["physio-x7k2.appxprompt.com"])
    await reconcileSiteDomains(pro.vercel, CONFIG, { ...ROW, customDomain: "physio.com" }, "pro")
    expect(pro.calls.addDomain).toEqual([["prj_1", "physio.com"]])

    const free = fakeVercel()
    free.domains.set("prj_1", ["physio-x7k2.appxprompt.com", "physio.com"])
    await reconcileSiteDomains(free.vercel, CONFIG, { ...ROW, customDomain: "physio.com" }, "free")
    expect(free.calls.removeDomain).toEqual([["prj_1", "physio.com"]])
  })

  it("answers in-use when another project still holds the host, removing nothing", async () => {
    const vercel = fakeVercel()
    vercel.domains.set("prj_1", ["physio-old.appxprompt.com"])
    vercel.failNext("addDomain", new VercelError("POST", "/v10/projects/prj_1/domains", 409, "domain_taken", null))
    expect(await reconcileSiteDomains(vercel.vercel, CONFIG, ROW, "free")).toBe("in-use")
    expect(vercel.calls.removeDomain).toEqual([])
  })

  it("throws any other error", async () => {
    const vercel = fakeVercel()
    vercel.failNext("addDomain", new VercelError("POST", "/v10/projects/prj_1/domains", 500, null, null))
    await expect(reconcileSiteDomains(vercel.vercel, CONFIG, ROW, "free")).rejects.toBeInstanceOf(VercelError)
  })
})
