import { afterEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ rows: [] as { plan: unknown }[] }))

vi.mock("@/db", () => ({
  projects: { id: "id", plan: "plan" },
  db: { select: () => ({ from: () => ({ where: async () => mocks.rows }) }) },
}))

import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { projectSiteHosts } from "@/lib/site-sandbox/site-hosts"

import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const BACKEND = { apiPath: "/api/apps/p1", authUrl: "https://auth.cloudhike.test/api/auth", authKey: "ck_pub", services: [] }

afterEach(() => vi.unstubAllEnvs())

describe("projectSiteHosts", () => {
  it("adds CloudHike Auth's origin when the saved plan has a backend", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appx.test")
    mocks.rows = [{ plan: { ...SITE_PLAN_FIXTURE, backend: BACKEND } }]
    const hosts = await projectSiteHosts("p1")
    expect(hosts).toBe(siteHostsFile(BACKEND))
    expect(JSON.parse(hosts).connect).toEqual(["https://appx.test", "https://auth.cloudhike.test"])
  })

  it("is AppxPrompt's hosts alone without a backend, a site plan or a project", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appx.test")
    for (const rows of [[{ plan: SITE_PLAN_FIXTURE }], [{ plan: { screens: [], backend: BACKEND } }], []]) {
      mocks.rows = rows
      expect(JSON.parse(await projectSiteHosts("p1")).connect).toEqual(["https://appx.test"])
    }
  })
})
