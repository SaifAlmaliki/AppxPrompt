import { beforeEach, describe, expect, it, vi } from "vitest"

const TX = vi.hoisted(() => ({ tx: true }))

vi.mock("@/db", () => ({ db: { transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(TX)) } }))
vi.mock("@/lib/generated-site/store", () => ({ putSiteFiles: vi.fn(async () => {}), deleteSiteFiles: vi.fn(async () => {}) }))
vi.mock("@/lib/server-routes/store", () => ({
  finishServerRoute: vi.fn(async (_p: string, path: string) => ({ path, status: "done" })),
  saveServerHelper: vi.fn(async (_p: string, path: string) => ({ path, kind: "helper" })),
  listServerRoutes: vi.fn(async () => [
    { path: "app/api/book/route.ts", kind: "function" },
    { path: "app/api/old/route.ts", kind: "function" },
    { path: "server/availability.ts", kind: "helper" },
  ]),
  prepareServerRoutes: vi.fn(async () => [{ path: "app/api/book/route.ts" }]),
  unbuildServerRoutes: vi.fn(async (_tx: unknown, _p: string, paths: string[]) => paths.map((path) => ({ path, status: "failed" }))),
  removeServerRoutes: vi.fn(async () => {}),
}))

import { db } from "@/db"
import { deleteSiteFiles, putSiteFiles } from "@/lib/generated-site/store"
import { finishServerRoute, listServerRoutes, prepareServerRoutes, removeServerRoutes, saveServerHelper, unbuildServerRoutes } from "@/lib/server-routes/store"
import {
  failSiteServerFiles,
  finishSiteServerRoute,
  isAgentServerFile,
  prepareSiteServerRoutes,
  saveSiteServerHelper,
  siteServerBlame,
} from "@/lib/site-server/routes-store"

beforeEach(() => vi.clearAllMocks())

describe("the website's route saves", () => {
  it("saves a finished route's code in the site's files in the same transaction as its row", async () => {
    const selfTest = { status: "passed" as const, detail: null }
    await finishSiteServerRoute("p1", "app/api/book/route.ts", "code", selfTest)
    expect(db.transaction).toHaveBeenCalledTimes(1)
    expect(putSiteFiles).toHaveBeenCalledWith("p1", [{ path: "app/api/book/route.ts", content: "code" }], TX)
    expect(finishServerRoute).toHaveBeenCalledWith("p1", "app/api/book/route.ts", "code", selfTest, TX)
  })

  it("saves a helper in the site's files in the same transaction as its row, the row first", async () => {
    await saveSiteServerHelper("p1", "server/availability.ts", "Open times", "export const a = 1\n")
    expect(db.transaction).toHaveBeenCalledTimes(1)
    expect(saveServerHelper).toHaveBeenCalledWith("p1", "server/availability.ts", "Open times", "export const a = 1\n", TX)
    expect(putSiteFiles).toHaveBeenCalledWith("p1", [{ path: "server/availability.ts", content: "export const a = 1\n" }], TX)
    expect(vi.mocked(saveServerHelper).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(putSiteFiles).mock.invocationCallOrder[0])
  })

  it("deletes the files of routes the plan dropped, in the transaction that prepares the rows, and keeps helpers", async () => {
    const plan = { serverRoutes: [{ path: "app/api/book/route.ts", kind: "function" as const, purpose: "Books" }] }
    const prepared = await prepareSiteServerRoutes("p1", plan as never)
    expect(listServerRoutes).toHaveBeenCalledWith("p1", TX)
    expect(deleteSiteFiles).toHaveBeenCalledWith("p1", ["app/api/old/route.ts"], TX)
    expect(prepareServerRoutes).toHaveBeenCalledWith("p1", plan, TX)
    expect(prepared).toEqual({ rows: [{ path: "app/api/book/route.ts" }], removed: ["app/api/old/route.ts"] })
  })

  it("fails what the gate blamed in one transaction: routes unbuilt, helpers gone, files deleted", async () => {
    const rows = await failSiteServerFiles("p1", { routes: ["app/api/book/route.ts"], helpers: ["server/a.test.ts", "server/a.ts"] })
    expect(db.transaction).toHaveBeenCalledTimes(1)
    expect(unbuildServerRoutes).toHaveBeenCalledWith(TX, "p1", ["app/api/book/route.ts"])
    expect(removeServerRoutes).toHaveBeenCalledWith(TX, "p1", ["server/a.test.ts", "server/a.ts"])
    expect(deleteSiteFiles).toHaveBeenCalledWith("p1", ["app/api/book/route.ts", "server/a.test.ts", "server/a.ts"], TX)
    expect(rows).toEqual([{ path: "app/api/book/route.ts", status: "failed" }])
  })
})

describe("siteServerBlame", () => {
  const files = [
    { path: "app/(marketing)/page.tsx", content: "export default function Home() {}\n" },
    { path: "app/api/book/route.ts", content: 'import { openTimes } from "@/server/availability";\n' },
    { path: "app/api/quote/route.ts", content: 'import { price } from "@/server/pricing";\n' },
    { path: "app/api/chat/route.ts", content: "export const POST = 1;\n" },
    { path: "server/availability.ts", content: 'import { slots } from "./slots";\n' },
    { path: "server/slots.ts", content: "export const slots = [];\n" },
    { path: "server/slots.test.ts", content: "" },
    { path: "server/pricing.ts", content: "export const price = 1;\n" },
    { path: "server/http.ts", content: "" },
  ]

  it("fails a named route alone", () => {
    expect(siteServerBlame(["app/api/chat/route.ts", "app/(marketing)/page.tsx"], files)).toEqual({ routes: ["app/api/chat/route.ts"], helpers: [] })
  })

  it("fails a helper with its test, the helpers that import it and the routes that import any of them", () => {
    expect(siteServerBlame(["server/slots.test.ts"], files)).toEqual({
      routes: ["app/api/book/route.ts"],
      helpers: ["server/availability.ts", "server/slots.test.ts", "server/slots.ts"],
    })
  })

  it("blames nothing for pages, components or generated server files", () => {
    expect(siteServerBlame(["app/(marketing)/page.tsx", "server/http.ts"], files)).toEqual({ routes: [], helpers: [] })
    expect(isAgentServerFile("server/http.ts")).toBe(false)
    expect(isAgentServerFile("server/pricing.test.ts")).toBe(true)
    expect(isAgentServerFile("app/api/book/route.ts")).toBe(true)
    expect(isAgentServerFile("app/(marketing)/page.tsx")).toBe(false)
  })
})
