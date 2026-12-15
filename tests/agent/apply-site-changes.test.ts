import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest"

import type { SiteRunner } from "@/lib/site-sandbox/runner"
import type { SitePlan } from "@/lib/site-protocol"

const state = vi.hoisted(() => ({
  files: new Map<string, string>(),
  plan: null as unknown as SitePlan,
  /** The transaction applySiteChanges is in, or null outside it. */
  tx: null as object | null,
  outside: [] as string[],
  /** Each page row's `previous_code`, by page id. */
  previousCode: new Map<string, string>(),
}))

vi.mock("@/lib/agent/web/pages-store", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/agent/web/pages-store")>()
  return {
    ...real,
    rewritePreviousCode: async (_projectId: string, rewrite: (code: string) => string, tx?: unknown) => {
      if (!tx || tx !== state.tx) state.outside.push("rewritePreviousCode")
      const rows = [...state.previousCode].map(([pageId, previousCode]) => ({ pageId, previousCode }))
      for (const { pageId, previousCode } of real.previousCodeRewrites(rows, rewrite)) state.previousCode.set(pageId, previousCode)
    },
  }
})

vi.mock("@/db", async () => ({ ...(await vi.importActual<object>("@/db/schema")), db: {} }))
vi.mock("@/lib/site-server/routes-store", () => ({
  dropSiteServerRoutes: vi.fn(async (_projectId: string, routes: { removed: string[]; unbuilt: string[] }, tx?: unknown) => {
    if (!tx || tx !== state.tx) state.outside.push("dropSiteServerRoutes")
    for (const path of [...routes.removed, ...routes.unbuilt]) state.files.delete(path)
  }),
}))
vi.mock("@/lib/generated-site/store", async () => {
  const { isStamped } = await vi.importActual<typeof import("@/lib/generated-site/stamp-marks")>("@/lib/generated-site/stamp-marks")
  const inTx = (name: string, tx: unknown) => {
    if (!tx || tx !== state.tx) state.outside.push(name)
  }
  return {
    readSiteFiles: async (_projectId: string, paths: string[], tx?: unknown) => {
      inTx("readSiteFiles", tx)
      return paths.filter((path) => state.files.has(path)).map((path) => ({ path, content: state.files.get(path)! }))
    },
    listSiteFiles: async (_projectId: string, tx?: unknown) => {
      inTx("listSiteFiles", tx)
      return [...state.files].map(([path, content]) => ({ path, content }))
    },
    putSiteFiles: async (_projectId: string, files: { path: string; content: string }[], tx?: unknown) => {
      inTx("putSiteFiles", tx)
      for (const file of files) if (isStamped(file.content)) throw new Error(`stamped ${file.path}`)
      for (const file of files) state.files.set(file.path, file.content)
    },
    deleteSiteFiles: async (_projectId: string, paths: string[], tx?: unknown) => {
      inTx("deleteSiteFiles", tx)
      for (const path of paths) state.files.delete(path)
    },
  }
})
vi.mock("@/lib/agent/web/site-plan", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mergeSitePlan: async (_projectId: string, changes: Partial<SitePlan>, tx?: unknown) => {
    if (!tx || tx !== state.tx) state.outside.push("mergeSitePlan")
    state.plan = { ...state.plan, ...JSON.parse(JSON.stringify(changes)) }
    return state.plan
  },
}))

import { type ApplySiteChangesDeps, applySiteChanges, planSiteChanges, type SiteChangeRequest, type SiteChanges } from "@/lib/agent/web/changes"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { isStamped } from "@/lib/generated-site/stamp-marks"
import { pageFilePath, type PlannedPage } from "@/lib/site-protocol"
import { dropSiteServerRoutes } from "@/lib/site-server/routes-store"

const P = "11111111-1111-4111-8111-111111111111"

const home: PlannedPage = { id: "home", name: "Home", path: "/", purpose: "Introduce the clinic", keyElements: ["hero"], kind: "marketing", access: "public" }
const services: PlannedPage = { id: "services", name: "Services", path: "/services", purpose: "List the treatments", keyElements: ["prices"], kind: "marketing", access: "public" }
const pricing: PlannedPage = { id: "pricing", name: "Pricing", path: "/services/pricing", purpose: "Every price", keyElements: ["table"], kind: "marketing", access: "public" }
const about: PlannedPage = { id: "about", name: "About", path: "/about", purpose: "Meet the team", keyElements: ["story"], kind: "marketing", access: "public" }

const plan: SitePlan = {
  siteName: "Harbour Physio",
  tagline: "Physiotherapy in Leith",
  summary: "A physiotherapy clinic in Leith.",
  targetUsers: "Runners",
  design: { direction: "calm-clinical", themeId: "linen", mode: "light" },
  pages: [home, services, pricing, about],
  navigation: {
    header: [
      { label: "Home", path: "/" },
      { label: "Services", path: "/services" },
      { label: "About", path: "/about" },
    ],
    footer: [{ label: "Services", path: "/services" }],
    signIn: false,
  },
  contact: { phone: "0131 555 0100" },
  collections: [],
  components: [{ name: "ServiceCard", feature: "shared", purpose: "One treatment with its price" }],
  serverRoutes: [],
  buildSteps: { foundation: true, shell: true },
  locale: "en",
}

const SERVICES = "app/(marketing)/services/page.tsx"
const TREATMENTS = "app/(marketing)/treatments/page.tsx"
const ABOUT = "app/(marketing)/about/page.tsx"
const HOME = "app/(marketing)/page.tsx"
const CARD = "components/shared/service-card.tsx"
const oldServicesCode = `export default function Services() { return <><ServiceCard /><Link href="/about">About</Link></> }\n`
const aboutCode = `export default function About() { return <Link href="/services?from=about">Treatments</Link> }\n`

function pageFiles(): SiteFile[] {
  return [
    { path: HOME, content: `<Link href="/services">Treatments</Link><Link href="/services/pricing">Prices</Link>` },
    { path: SERVICES, content: oldServicesCode },
    { path: pageFilePath(pricing), content: `<Link href="/services">Back</Link>` },
    { path: ABOUT, content: aboutCode },
    { path: CARD, content: `<Link href="/services">See every treatment</Link>` },
  ]
}

function req(extra: Partial<SiteChangeRequest>): SiteChangeRequest {
  return { siteName: null, navigation: null, contact: null, addPages: [], editPages: [], removePageIds: [], addComponents: [], editComponents: [], ...extra }
}

const planned = (request: Partial<SiteChangeRequest>) => planSiteChanges(plan, pageFiles(), req(request), 5) as SiteChanges

let runner: { sync: Mock<SiteRunner["sync"]>; remove: Mock<SiteRunner["remove"]> }
const deps = (): ApplySiteChangesDeps => ({
  transaction: async <T,>(run: (tx: never) => Promise<T>) => {
    const tx = {}
    state.tx = tx
    try {
      return await run(tx as never)
    } finally {
      state.tx = null
    }
  },
  runner,
})

beforeEach(() => {
  state.files = new Map([...pageFiles(), ...generatedSiteFiles(plan)].map((file) => [file.path, file.content]))
  state.plan = structuredClone(plan)
  state.outside = []
  state.previousCode = new Map()
  vi.mocked(dropSiteServerRoutes).mockClear()
  runner = { sync: vi.fn<SiteRunner["sync"]>(async () => true), remove: vi.fn<SiteRunner["remove"]>(async () => true) }
})
afterEach(() => vi.restoreAllMocks())

describe("applySiteChanges", () => {
  it("drops the routes the plan dropped and unbuilds those whose access changed, in its transaction, and in the VM", async () => {
    const book = { id: "book", path: "app/api/book/route.ts", purpose: "Books", services: ["backend"], access: "public" as const, kind: "function" as const }
    const slots = { ...book, id: "slots", path: "app/api/slots/route.ts", purpose: "Taken times" }
    const withRoutes: SitePlan = { ...plan, serverRoutes: [book, slots] }
    state.files.set(book.path, "route").set(slots.path, "route")
    const listed = [{ id: "book", purpose: "Books", services: ["backend"], access: "owner" as const, webhook: false, request: "" }]
    const changes = planSiteChanges(withRoutes, pageFiles(), req({ serverRoutes: listed }), 5) as SiteChanges
    expect(changes.removedServerRoutes).toEqual([slots.path])
    expect(changes.unbuiltServerRoutes).toEqual([book.path])

    const saved = await applySiteChanges(P, changes, deps())
    expect(dropSiteServerRoutes).toHaveBeenCalledWith(P, { removed: [slots.path], unbuilt: [book.path] }, expect.anything())
    expect(state.files.has(book.path)).toBe(false)
    expect(state.files.has(slots.path)).toBe(false)
    expect(runner.remove).toHaveBeenCalledWith(P, expect.arrayContaining([slots.path, book.path]))
    expect(saved.removed).toEqual(expect.arrayContaining([slots.path, book.path]))
    expect(saved.plan.serverRoutes.map((route) => [route.id, route.access])).toEqual([["book", "owner"]])
    expect(state.outside).toEqual([])
  })

  it("leaves the server routes alone when the plan keeps them", async () => {
    await applySiteChanges(P, planned({ siteName: "Leith Physio" }), deps())
    expect(dropSiteServerRoutes).not.toHaveBeenCalled()
  })

  it("moves a page's file, rewrites links to it everywhere and removes the old file from the VM", async () => {
    const moved = planned({ editPages: [{ ...services, path: "/treatments", name: "Treatments", request: "" }] })
    const saved = await applySiteChanges(P, moved, deps())
    expect(state.files.get(TREATMENTS)).toBe(oldServicesCode)
    expect(state.files.has(SERVICES)).toBe(false)
    expect(state.files.get(CARD)).toContain('"/treatments"')
    expect(state.files.get(ABOUT)).toContain('"/treatments?from=about"')
    // The page nested under the old path stays where it is, and so do links to it.
    expect(state.files.get(HOME)).toBe(`<Link href="/treatments">Treatments</Link><Link href="/services/pricing">Prices</Link>`)
    expect(runner.remove).toHaveBeenCalledWith(P, [SERVICES])
    const synced = runner.sync.mock.calls[0][1].map((f: SiteFile) => f.path)
    expect(synced).toEqual(expect.arrayContaining([TREATMENTS, CARD, ABOUT, HOME, "lib/site-config.ts"]))
    expect(synced).not.toContain("app/globals.css")
    expect(runner.remove.mock.invocationCallOrder[0]).toBeLessThan(runner.sync.mock.invocationCallOrder[0])
    expect(saved.put.map((f) => f.path).sort()).toEqual([...synced].sort())
    expect(saved.removed).toEqual([SERVICES])
    expect(saved.plan.pages.find((p) => p.id === "services")!.path).toBe("/treatments")
    expect(state.files.get("lib/site-config.ts")).toBe(generatedSiteFiles(saved.plan).find((f) => f.path === "lib/site-config.ts")!.content)
    expect(state.outside).toEqual([])
  })

  it("points the code an edited page keeps to restore at the moved paths too, and leaves links to removed paths for the gate", async () => {
    state.previousCode.set("about", `<Link href="/services">Treatments</Link><Link href="/services/pricing">Prices</Link>`)
    state.previousCode.set("pricing", `<Link href="/">Home</Link>`)
    await applySiteChanges(P, planned({ editPages: [{ ...services, path: "/treatments", request: "" }] }), deps())
    expect(state.previousCode.get("about")).toBe(`<Link href="/treatments">Treatments</Link><Link href="/services/pricing">Prices</Link>`)
    expect(state.previousCode.get("pricing")).toBe(`<Link href="/">Home</Link>`)
    expect(state.outside).toEqual([])

    state.previousCode.set("home", `<Link href="/about">About</Link>`)
    await applySiteChanges(P, planned({ removePageIds: ["about"] }), deps())
    expect(state.previousCode.get("home")).toBe(`<Link href="/about">About</Link>`)
  })

  it("moves a page between route groups when only its kind changes, and leaves every link as it was", async () => {
    const before = new Map(state.files)
    const saved = await applySiteChanges(P, planned({ editPages: [{ ...about, kind: "app", request: "" }] }), deps())
    expect(state.files.get("app/(app)/about/page.tsx")).toBe(aboutCode)
    expect(state.files.has(ABOUT)).toBe(false)
    for (const path of [HOME, SERVICES, pageFilePath(pricing), CARD]) expect(state.files.get(path)).toBe(before.get(path))
    expect(saved.removed).toEqual([ABOUT])
    expect(runner.remove).toHaveBeenCalledWith(P, [ABOUT])
    expect(saved.put.map((f) => f.path)).toContain("app/(app)/about/page.tsx")
    expect(saved.put.map((f) => f.path)).not.toContain(HOME)
  })

  it("deletes a removed page's stale file at the path an unbuilt page moves to, in the store and the VM", async () => {
    state.files.delete(ABOUT)
    const unbuilt = planSiteChanges(
      plan,
      pageFiles().filter((file) => file.path !== ABOUT),
      req({ removePageIds: ["services"], editPages: [{ ...about, path: "/services", request: "" }] }),
      5,
    ) as SiteChanges
    expect(unbuilt.removedFiles).toEqual([])
    const saved = await applySiteChanges(P, unbuilt, deps())
    expect(state.files.has(SERVICES)).toBe(false)
    expect(saved.removed).toEqual(expect.arrayContaining([SERVICES]))
    expect(runner.remove.mock.calls[0][1]).toEqual(expect.arrayContaining([SERVICES]))
  })

  it("swaps two pages' paths without losing either page's code", async () => {
    const swapped = planned({
      editPages: [
        { ...services, path: "/about", request: "" },
        { ...about, path: "/services", request: "" },
      ],
    })
    await applySiteChanges(P, swapped, deps())
    expect(state.files.get(ABOUT)).toBe(oldServicesCode.replace('"/about"', '"/services"'))
    expect(state.files.get(SERVICES)).toBe(aboutCode.replace('"/services?from=about"', '"/about?from=about"'))
    expect(runner.remove).not.toHaveBeenCalled()
  })

  it("removes a page's file, and keeps an edited page's code until its rebuild", async () => {
    const changes = planned({ removePageIds: ["about"], editPages: [{ ...services, request: "Add the prices" }] })
    const saved = await applySiteChanges(P, changes, deps())
    expect(state.files.has(ABOUT)).toBe(false)
    expect(state.files.get(SERVICES)).toBe(oldServicesCode)
    expect(runner.remove).toHaveBeenCalledWith(P, [ABOUT])
    expect(saved.plan.pendingChanges!.edits.services).toContain("Add the prices")
    expect(state.plan.pendingChanges).toEqual(changes.plan.pendingChanges)
  })

  it("rewrites the generated files that differ from the plan and leaves every page file as it was", async () => {
    state.files.set("app/globals.css", "/* an older theme */")
    state.files.set("lib/fonts.ts", "// older fonts")
    const before = new Map(pageFiles().map((file) => [file.path, file.content]))
    const saved = await applySiteChanges(P, planned({ siteName: "Leith Physio" }), deps())
    const generated = generatedSiteFiles(saved.plan)
    for (const file of generated) expect(state.files.get(file.path)).toBe(file.content)
    for (const [path, content] of before) expect(state.files.get(path)).toBe(content)
    const synced = runner.sync.mock.calls[0][1].map((f: SiteFile) => f.path)
    expect(synced).toEqual(expect.arrayContaining(["app/globals.css", "lib/fonts.ts", "lib/site-config.ts"]))
    expect(synced.some((path: string) => before.has(path))).toBe(false)
    expect(runner.remove).not.toHaveBeenCalled()
  })

  it("keeps a theme switched meanwhile and the build's progress, and clears contact details taken out", async () => {
    const changes = planned({ contact: {} })
    state.plan = { ...state.plan, design: { ...plan.design, themeId: "sea-glass" } }
    const saved = await applySiteChanges(P, changes, deps())
    expect(saved.plan.design.themeId).toBe("sea-glass")
    expect(saved.plan.buildSteps).toEqual({ foundation: true, shell: true })
    expect(saved.plan.contact ?? {}).toEqual({})
  })

  it("saves even when the VM is gone, and logs no error message", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    runner.sync.mockRejectedValue(new Error("token sk_live_secret"))
    runner.remove.mockRejectedValue(new Error("token sk_live_secret"))
    const moved = planned({ editPages: [{ ...services, path: "/treatments", request: "" }] })
    const saved = await applySiteChanges(P, moved, deps())
    expect(saved.plan.pages.find((p) => p.id === "services")!.path).toBe("/treatments")
    expect(state.files.get(TREATMENTS)).toBe(oldServicesCode)
    expect(error).toHaveBeenCalled()
    expect(JSON.stringify(error.mock.calls)).not.toContain("sk_live_secret")
  })

  it("stores no stamped content", async () => {
    await applySiteChanges(P, planned({ editPages: [{ ...services, path: "/treatments", request: "" }] }), deps())
    for (const content of state.files.values()) expect(isStamped(content)).toBe(false)
  })
})
