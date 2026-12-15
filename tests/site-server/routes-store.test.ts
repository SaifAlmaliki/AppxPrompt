import { beforeEach, describe, expect, it, vi } from "vitest"

const TX = vi.hoisted(() => ({ tx: true }))
const stored = vi.hoisted(() => ({ plan: null as unknown, files: new Map<string, string>() }))

vi.mock("@/db", async () => ({
  ...(await vi.importActual<object>("@/db/schema")),
  db: {
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(TX)),
    select: () => ({ from: () => ({ where: async () => [{ plan: stored.plan }] }) }),
  },
}))
vi.mock("@/lib/generated-site/store", () => ({
  putSiteFiles: vi.fn(async () => {}),
  deleteSiteFiles: vi.fn(async () => {}),
  readSiteFiles: vi.fn(async (_p: string, paths: string[]) => paths.filter((path) => stored.files.has(path)).map((path) => ({ path, content: stored.files.get(path)! }))),
}))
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
  requeueServerRoutes: vi.fn(async () => {}),
}))
vi.mock("@/lib/agent/web/pages-store", () => ({ updateSitePendingChanges: vi.fn(async () => ({})) }))

import { db } from "@/db"
import { updateSitePendingChanges } from "@/lib/agent/web/pages-store"
import { deleteSiteFiles, putSiteFiles } from "@/lib/generated-site/store"
import {
  finishServerRoute,
  listServerRoutes,
  prepareServerRoutes,
  removeServerRoutes,
  requeueServerRoutes,
  saveServerHelper,
  unbuildServerRoutes,
} from "@/lib/server-routes/store"
import {
  dropSiteServerRoutes,
  failSiteServerFiles,
  finishSiteServerRoute,
  isAgentServerFile,
  prepareSiteServerRoutes,
  restoreStoppedSiteServerRoutes,
  saveSiteServerHelper,
  siteChangeServerBlame,
  siteServerBlame,
} from "@/lib/site-server/routes-store"

import { sitePlanFixture } from "../agent/web/fixtures"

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

  it("puts back the code a round's blamed route and helper had, with the round's change, in the same transaction", async () => {
    const pending = vi.fn()
    const files = [
      { path: "app/api/book/route.ts", content: "old route" },
      { path: "server/availability.ts", content: "old helper" },
    ]
    const rows = await failSiteServerFiles("p1", { routes: [], helpers: [] }, { files, pending })
    expect(db.transaction).toHaveBeenCalledTimes(1)
    expect(putSiteFiles).toHaveBeenCalledWith("p1", files, TX)
    expect(finishServerRoute).toHaveBeenCalledWith("p1", "app/api/book/route.ts", "old route", null, TX)
    expect(saveServerHelper).toHaveBeenCalledWith("p1", "server/availability.ts", "", "old helper", TX)
    expect(updateSitePendingChanges).toHaveBeenCalledWith("p1", pending, TX)
    // The pending update runs last, after finishServerRoute took the route's change out of the queue.
    expect(vi.mocked(finishServerRoute).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(updateSitePendingChanges).mock.invocationCallOrder[0])
    expect(rows).toEqual([{ path: "app/api/book/route.ts", status: "done" }])
  })

  it("notes a round's save in the transaction of the save, after the route's change left the queue", async () => {
    const pending = vi.fn()
    await finishSiteServerRoute("p1", "app/api/book/route.ts", "code", null, pending)
    expect(updateSitePendingChanges).toHaveBeenCalledWith("p1", pending, TX)
    expect(vi.mocked(finishServerRoute).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(updateSitePendingChanges).mock.invocationCallOrder[0])
    await saveSiteServerHelper("p1", "server/availability.ts", "Open times", "code", pending)
    expect(updateSitePendingChanges).toHaveBeenCalledTimes(2)
    expect(db.transaction).toHaveBeenCalledTimes(2)
  })

  it("sets a built route with a queued change waiting again, keeping its code", async () => {
    const plan = {
      serverRoutes: [{ path: "app/api/book/route.ts", kind: "function" as const, purpose: "Books" }],
      pendingChanges: { edits: {}, serverRoutes: { "app/api/book/route.ts": "re-check the slot", "app/api/gone/route.ts": "" }, added: [], updated: [], removed: [] },
    }
    await prepareSiteServerRoutes("p1", plan as never)
    expect(requeueServerRoutes).toHaveBeenCalledWith(TX, "p1", ["app/api/book/route.ts"])
    expect(listServerRoutes).toHaveBeenCalledTimes(2)
  })

  describe("a round of changes that stops", () => {
    const BOOK = "app/api/book/route.ts"
    const NEW = "app/api/quote/route.ts"
    const row = (path: string, extra: object) => ({ path, kind: "function", purpose: path, status: "generating", code: null, selfTest: null, selfTestDetail: null, ...extra })

    beforeEach(() => {
      stored.plan = {
        ...sitePlanFixture(),
        pendingChanges: { edits: {}, serverRoutes: { [BOOK]: "re-check the slot", [NEW]: "" }, added: [], updated: [], removed: [] },
      }
      stored.files = new Map([[BOOK, "old route, as formatted"]])
    })

    it("restores an edited route still waiting: done again, with its old code, self-test and queued change", async () => {
      vi.mocked(listServerRoutes).mockResolvedValueOnce([
        row(BOOK, { code: "old route", selfTest: "passed", selfTestDetail: null }),
        // A brand-new route waiting has no code to go back to, so it's left to fail.
        row(NEW, { status: "pending" }),
        row("app/api/other/route.ts", { status: "done", code: "x" }),
      ] as never)

      const restored = await restoreStoppedSiteServerRoutes("p1")

      expect(finishServerRoute).toHaveBeenCalledTimes(1)
      expect(finishServerRoute).toHaveBeenCalledWith("p1", BOOK, "old route, as formatted", { status: "passed", detail: null }, TX)
      expect(putSiteFiles).toHaveBeenCalledWith("p1", [{ path: BOOK, content: "old route, as formatted" }], TX)
      expect(restored.files).toEqual([{ path: BOOK, content: "old route, as formatted" }])
      expect(restored.rows).toEqual([{ path: BOOK, status: "done" }])
      // finishServerRoute took its change out of the queue; the round's update puts it back.
      const update = vi.mocked(updateSitePendingChanges).mock.calls[0][1]
      expect(update({ edits: {}, serverRoutes: { [NEW]: "" }, added: [], updated: [], removed: [] })?.serverRoutes).toEqual({ [NEW]: "", [BOOK]: "re-check the slot" })
    })

    it("restores nothing when no edited route is waiting", async () => {
      vi.mocked(listServerRoutes).mockResolvedValueOnce([row(NEW, { status: "pending" })] as never)
      expect(await restoreStoppedSiteServerRoutes("p1")).toEqual({ rows: [], files: [] })
      expect(db.transaction).not.toHaveBeenCalled()
      expect(finishServerRoute).not.toHaveBeenCalled()
    })
  })

  it("drops the routes a change removed and unbuilds those whose access changed, with their files, in the given transaction", async () => {
    await dropSiteServerRoutes("p1", { removed: ["app/api/old/route.ts"], unbuilt: ["app/api/book/route.ts"] }, TX as never)
    expect(db.transaction).not.toHaveBeenCalled()
    expect(removeServerRoutes).toHaveBeenCalledWith(TX, "p1", ["app/api/old/route.ts"])
    expect(unbuildServerRoutes).toHaveBeenCalledWith(TX, "p1", ["app/api/book/route.ts"])
    expect(deleteSiteFiles).toHaveBeenCalledWith("p1", ["app/api/old/route.ts", "app/api/book/route.ts"], TX)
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

  it("in a round of changes, blames only what the round saved", () => {
    // The round changed availability.ts and book's route; quote's route and pricing.ts passed before it.
    const touched = new Set(["server/availability.ts", "app/api/book/route.ts"])
    expect(siteChangeServerBlame(["app/api/quote/route.ts"], files, touched)).toEqual({ routes: [], helpers: [] })
    // slots.ts and its test are older than the round, so nothing the round saved made that test fail.
    expect(siteChangeServerBlame(["server/slots.test.ts"], files, touched)).toEqual({ routes: [], helpers: [] })
    expect(siteChangeServerBlame(["app/api/book/route.ts"], files, touched)).toEqual({ routes: ["app/api/book/route.ts"], helpers: [] })
    // The round's helper, with the round's route that imports it.
    expect(siteChangeServerBlame(["server/availability.ts"], files, touched)).toEqual({ routes: ["app/api/book/route.ts"], helpers: ["server/availability.ts"] })
  })

  it("blames the round's helper an untouched file imports, and the round's routes importing it", () => {
    const touched = new Set(["server/pricing.ts", "server/pricing.test.ts"])
    const withTest = [...files, { path: "server/pricing.test.ts", content: "" }]
    // quote's route didn't change, but pricing.ts did under it.
    expect(siteChangeServerBlame(["app/api/quote/route.ts"], withTest, touched)).toEqual({ routes: [], helpers: ["server/pricing.test.ts", "server/pricing.ts"] })
    // A test the round wrote that fails by itself blames only the test.
    expect(siteChangeServerBlame(["server/slots.test.ts"], files, new Set(["server/slots.test.ts"]))).toEqual({ routes: [], helpers: ["server/slots.test.ts"] })
  })

  it("blames nothing for pages, components or generated server files", () => {
    expect(siteServerBlame(["app/(marketing)/page.tsx", "server/http.ts"], files)).toEqual({ routes: [], helpers: [] })
    expect(isAgentServerFile("server/http.ts")).toBe(false)
    expect(isAgentServerFile("server/pricing.test.ts")).toBe(true)
    expect(isAgentServerFile("app/api/book/route.ts")).toBe(true)
    expect(isAgentServerFile("app/(marketing)/page.tsx")).toBe(false)
  })
})
