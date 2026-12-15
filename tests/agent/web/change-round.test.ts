// A round of chat changes to a built website: only what changed is rebuilt, through the same stages as a first build,
// and the old code stays until the new code passes.

import { describe, expect, it, vi } from "vitest"

import type { Project } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import type { BuildLog } from "@/lib/agent/builds"
import type { SiteBuildRow } from "@/lib/agent/web/build-state"
import { createSiteBuildStep, nextSiteStep, type SiteBuildDeps, type SiteStep } from "@/lib/agent/web/build-step"
import { planSiteChanges } from "@/lib/agent/web/changes"
import { preparedPageRows, type SitePageRow, sitePageCosts } from "@/lib/agent/web/pages-store"
import type { SiteFile } from "@/lib/generated-site/files"
import { buildCost } from "@/lib/plans"
import { type PlannedPage, type SiteComponent, type SitePendingChanges, type SitePlan } from "@/lib/site-protocol"

import { rowsFrom, sitePlanFixture } from "./fixtures"

const HOME = "app/(marketing)/page.tsx"
const ABOUT = "app/(marketing)/about/page.tsx"
const FAQ = "app/(marketing)/faq/page.tsx"
const ADMIN = "app/(admin)/admin/page.tsx"
const SERVICES = "app/(marketing)/services/page.tsx"
const TREATMENTS = "app/(marketing)/treatments/page.tsx"
const CARD = "components/shared/card.tsx"

const homeCode = 'export default function HomePage() {\n  return <main className="py-16">Home</main>\n}\n'
const aboutOld = "export default function AboutPage() {\n  return <main>Our story, as the owner wrote it</main>\n}\n"
const aboutNew = "export default function AboutPage() {\n  return <main>Our story. Open 9 to 5.</main>\n}\n"
const faqCode = "export default function FaqPage() {\n  return <main>Questions</main>\n}\n"
const cardOld = "export function Card() {\n  return <div>card</div>\n}\n"
const cardNew = "export function Card() {\n  return <div className=\"rounded-xl\">card</div>\n}\n"
const importsCard = (name: string) => `import { Card } from "@/components/shared/card"\nexport default function ${name}() {\n  return <Card />\n}\n`

const ABOUT_REQUEST = "Add our opening hours"
const CHARGED = 15

const about: PlannedPage = { id: "about", name: "About", path: "/about", purpose: "Tell the clinic's story", keyElements: ["story"], kind: "marketing", access: "public" }
const faq: PlannedPage = { id: "faq", name: "FAQ", path: "/faq", purpose: "Answer common questions", keyElements: ["questions"], kind: "marketing", access: "public" }
const card: SiteComponent = { name: "Card", feature: "shared", purpose: "A card" }

/** Home (built), About (built, edited this round) and FAQ (new this round). */
function changePlan(pending: Partial<SitePendingChanges> = {}, extra: Partial<SitePlan> = {}): SitePlan {
  const base = sitePlanFixture()
  return {
    ...base,
    pages: [base.pages[0], about, faq],
    buildSteps: { foundation: true, shell: true },
    pendingChanges: { edits: { about: ABOUT_REQUEST }, added: ["FAQ"], updated: ["About"], removed: [], ...pending },
    ...extra,
  }
}

type Row = SitePageRow

function rows(plan: SitePlan, overrides: Record<string, Partial<Row>> = {}): Row[] {
  return rowsFrom(plan).map((row) => ({ ...row, ...overrides[row.pageId] }))
}

type PendingUpdate = (pending: SitePendingChanges | undefined) => SitePendingChanges | undefined

function harness(start: { plan: SitePlan; pages?: Row[]; files?: SiteFile[]; build?: Partial<SiteBuildRow> }) {
  const state = {
    plan: start.plan,
    pages: (start.pages ?? rows(start.plan)).map((row) => ({ ...row })),
    files: new Map((start.files ?? []).map((file) => [file.path, file.content])),
    build: {
      buildId: "b1",
      gateRounds: 0,
      gatePassed: false,
      gateStep: null,
      gateFailure: null,
      vmWaits: 0,
      vmUnavailable: false,
      ...start.build,
    } as SiteBuildRow,
    status: "building" as string,
  }
  const events: AgentEvent[] = []

  const applyRow = (pageId: string, changes: Partial<Row>) => {
    const index = state.pages.findIndex((row) => row.pageId === pageId)
    state.pages[index] = { ...state.pages[index], ...changes }
    return { ...state.pages[index] }
  }
  const putFiles = (files: SiteFile[]) => {
    for (const file of files) state.files.set(file.path, file.content)
  }
  const removeFiles = (paths: string[]) => {
    for (const path of paths) state.files.delete(path)
  }
  const setPending = (next: SitePendingChanges | null | undefined) => {
    const { pendingChanges: _pending, ...rest } = state.plan
    state.plan = next ? { ...rest, pendingChanges: next } : rest
  }
  const listFiles = () => [...state.files].map(([path, content]) => ({ path, content })).sort((a, b) => (a.path < b.path ? -1 : 1))

  const deps = {
    pages: {
      list: vi.fn(async () => state.pages.map((row) => ({ ...row }))),
      set: vi.fn(async (_projectId: string, pageId: string, changes: Partial<Row>) => applyRow(pageId, changes)),
      failWaiting: vi.fn(async () => {
        const waiting = state.pages.filter((row) => row.status === "pending" || row.status === "generating")
        return waiting.map((row) => applyRow(row.pageId, { status: "failed" }))
      }),
      save: vi.fn(
        async (_projectId: string, pageId: string, changes: Partial<Row>, files: { put?: SiteFile[]; remove?: string[]; pending?: PendingUpdate } = {}) => {
          putFiles(files.put ?? [])
          removeFiles(files.remove ?? [])
          if (files.pending) setPending(files.pending(state.plan.pendingChanges))
          return applyRow(pageId, changes)
        },
      ),
    },
    files: {
      list: vi.fn(async () => listFiles()),
      put: vi.fn(async (_projectId: string, files: SiteFile[]) => putFiles(files)),
      remove: vi.fn(async (_projectId: string, paths: string[]) => removeFiles(paths)),
    },
    saveComponent: vi.fn(async (_projectId: string, work: { put?: SiteFile[]; components?: SiteComponent[]; pending?: PendingUpdate }) => {
      putFiles(work.put ?? [])
      if (work.components) state.plan = { ...state.plan, components: work.components }
      if (work.pending) setPending(work.pending(state.plan.pendingChanges))
      return state.plan
    }),
    build: {
      get: vi.fn(async () => ({ ...state.build })),
      update: vi.fn(async (_buildId: string, changes: Partial<SiteBuildRow>) => void Object.assign(state.build, changes)),
    },
    mergePlan: vi.fn(async (_projectId: string, changes: Partial<SitePlan>) => (state.plan = { ...state.plan, ...changes })),
    setProjectStatus: vi.fn(async (_projectId: string, status: string) => void (state.status = status)),
    saveMessage: vi.fn(async (_projectId: string, content: string, _handled: boolean, pending?: SitePendingChanges | null) => {
      if (pending !== undefined) {
        setPending(pending)
        state.pages = state.pages.map((row) => ({ ...row, previousCode: null }))
      }
      return { id: "m1", role: "assistant" as const, content, plan: null }
    }),
    runner: {
      openForBuild: vi.fn(async () => "running" as const),
      sync: vi.fn(async () => true),
      exec: vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })),
    },
    checkPage: vi.fn(async () => ({ ok: true as const })),
    runGateStep: vi.fn(async () => ({ ok: true as const })),
    writers: {
      foundation: vi.fn(async () => ({ collections: [], components: [] })),
      write: vi.fn(async (_kind: string, input: { path: string; onDelta(delta: string): void }) => {
        input.onDelta("export ")
        return { code: input.path === FAQ ? faqCode : input.path === CARD ? cardNew : aboutNew, style: [] as string[] }
      }),
      fix: vi.fn(async (input: { code: string }) => `${input.code}// fixed\n`),
      review: vi.fn(async () => [] as string[]),
    },
    fillImages: vi.fn(async (_projectId: string, value: unknown) => value),
    // What the credits ledger would give back for this build: Task 10's page costs over what's stored now.
    refund: vi.fn(async (_buildId: string, opts: { all?: boolean } = {}) =>
      opts.all ? CHARGED : Math.min(CHARGED, buildCost(state.plan, sitePageCosts(state.pages, new Map(state.files)))),
    ),
    backend: { isLinked: vi.fn(async () => false), setUp: vi.fn() },
    sleep: vi.fn(async () => {}),
    now: () => 0,
  }

  const log = { buildId: "b1", signal: new AbortController().signal, emit: (event: AgentEvent) => events.push(event), flush: vi.fn(async () => {}) }
  const project = () => ({ id: "p1", userId: 7, platform: "web", status: "building", chatLanguage: "en", plan: state.plan }) as unknown as Project
  const step = () => createSiteBuildStep(deps as unknown as SiteBuildDeps)(log as unknown as BuildLog, project())
  const next = (): SiteStep => nextSiteStep({ plan: state.plan, pages: state.pages, filePaths: new Set(state.files.keys()), serverRows: [], build: state.build })
  /** Runs steps until the build is finished, returning each step it ran. */
  const runAll = async (max = 40) => {
    const steps: SiteStep[] = []
    for (let n = 1; n <= max; n++) {
      steps.push(next())
      if (!(await step())) return steps
    }
    throw new Error("the build never finished")
  }
  const ofType = <T extends AgentEvent["type"]>(type: T) => events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type)
  const promptOf = (call: number) => (deps.writers.write.mock.calls[call][1] as unknown as { prompt: string }).prompt
  return { state, deps, events, step, next, runAll, ofType, promptOf }
}

describe("an edited page", () => {
  const editing = (aboutRow: Partial<Row>, files: SiteFile[]) => {
    const plan = changePlan()
    return harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, about: { previousCode: aboutOld, ...aboutRow } }),
      files: [{ path: HOME, content: homeCode }, ...files],
    })
  }

  it("is rewritten from its current code and the request, streamed like a first build", async () => {
    const h = editing({}, [{ path: ABOUT, content: aboutOld }])
    await h.step()

    const prompt = h.promptOf(0)
    expect(prompt).toContain("# Change this page")
    expect(prompt).toContain(aboutOld)
    expect(prompt).toContain(ABOUT_REQUEST)
    // The current file is the look to keep, so no other page is given as a style reference.
    expect(prompt).not.toContain(homeCode)
    expect(h.deps.pages.save).toHaveBeenCalledWith("p1", "about", { stage: "check", reviewNotes: null }, { put: [{ path: ABOUT, content: aboutNew }] })
    expect(h.events.filter((event) => event.type === "site-writing" || event.type === "code-delta" || event.type === "site-files")).toEqual([
      { type: "site-writing", file: { path: ABOUT, streamId: "about", name: "About", kind: "page" } },
      { type: "code-delta", screenId: "about", delta: "export " },
      { type: "site-writing", file: null },
      { type: "site-files", put: [{ path: ABOUT, content: aboutNew }], removed: [] },
    ])
    expect(h.deps.runner.sync).toHaveBeenCalledWith("p1", [{ path: ABOUT, content: aboutNew }])
  })

  it("is rewritten from the code it keeps when its file is missing", async () => {
    const h = editing({ previousCode: "export default function AboutPage() { return <main>kept</main> }\n" }, [])
    await h.step()
    expect(h.promptOf(0)).toContain("<main>kept</main>")
    expect(h.promptOf(0)).toContain("# Change this page")
  })

  it("starts again from its last verified code, not an attempt a stopped build left stored", async () => {
    const attempt = "export default function AboutPage() {\n  return <main>An attempt that never passed</main>\n}\n"
    const h = editing({}, [{ path: ABOUT, content: attempt }])
    await h.step()
    expect(h.promptOf(0)).toContain(aboutOld)
    expect(h.promptOf(0)).not.toContain(attempt)
  })

  it("moves its edit out of the queue in the same save that finishes it, and keeps its old code until the gate", async () => {
    const h = editing({ status: "generating", stage: "review" }, [{ path: ABOUT, content: aboutNew }])
    await h.step()
    const [, pageId, changes, files] = h.deps.pages.save.mock.calls.at(-1)!
    expect([pageId, changes]).toEqual(["about", { status: "done", stage: "done", reviewNotes: null }])
    expect(files).toEqual({ put: [], pending: expect.any(Function) })
    expect(h.state.plan.pendingChanges?.edits).toEqual({})
    expect(h.state.plan.pendingChanges?.built).toEqual({ about: ABOUT_REQUEST })
    expect(h.state.pages[1]).toMatchObject({ status: "done", previousCode: aboutOld })
  })

  it("asks the design review's rewrite to keep the words", async () => {
    const h = editing({ status: "generating", stage: "review" }, [{ path: ABOUT, content: aboutNew }])
    h.deps.writers.review.mockResolvedValue(["Tighten the hero copy"])
    await h.step()
    expect(h.promptOf(0)).toContain("keep its words exactly as they are")
  })

  it("gets its old code back when its checks keep failing, and keeps its edit for a retry", async () => {
    const h = editing({ status: "generating", stage: "check" }, [{ path: ABOUT, content: aboutNew }])
    h.deps.checkPage.mockResolvedValue({ ok: false, problem: "500" } as never)
    for (let n = 0; n < 3; n++) await h.step()

    expect(h.deps.checkPage).toHaveBeenCalledTimes(3)
    expect(h.state.files.get(ABOUT)).toBe(aboutOld)
    expect(h.state.pages[1]).toMatchObject({ status: "done", stage: "done", previousCode: aboutOld })
    expect(h.state.plan.pendingChanges?.edits).toEqual({ about: ABOUT_REQUEST })
    expect(h.ofType("site-files").at(-1)).toEqual({ type: "site-files", put: [{ path: ABOUT, content: aboutOld }], removed: [] })
    expect(h.deps.runner.sync).toHaveBeenLastCalledWith("p1", [{ path: ABOUT, content: aboutOld }])
    expect(h.ofType("page").at(-1)?.page).toMatchObject({ id: "about", status: "done", code: aboutOld })
    expect(h.deps.runner.exec).not.toHaveBeenCalledWith("p1", "rm", expect.anything(), expect.anything())
  })

  it("gets its old code back when its write fails", async () => {
    const h = editing({}, [{ path: ABOUT, content: aboutOld }])
    h.deps.writers.write.mockResolvedValueOnce({ failed: ["fatal"] } as never)
    await h.step()
    expect(h.state.files.get(ABOUT)).toBe(aboutOld)
    expect(h.state.pages[1]).toMatchObject({ status: "done", stage: "done" })
    // The Code tab streamed the attempt, so it's told what's stored again.
    expect(h.ofType("site-files")).toEqual([{ type: "site-files", put: [{ path: ABOUT, content: aboutOld }], removed: [] }])
  })
})

describe("a new page in a round of changes", () => {
  it("is written as in a first build, with a style reference, and removed when it never passes", async () => {
    const plan = changePlan({ edits: {} })
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, about: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutOld },
      ],
    })
    await h.step()
    expect(h.promptOf(0)).toContain("# Build this page")
    expect(h.promptOf(0)).toContain(homeCode)

    h.deps.checkPage.mockResolvedValue({ ok: false, problem: "500" } as never)
    for (let n = 0; n < 3; n++) await h.step()
    expect(h.state.pages[2].status).toBe("failed")
    expect(h.state.files.has(FAQ)).toBe(false)
    expect(h.deps.runner.exec).toHaveBeenCalledWith("p1", "rm", ["-f", FAQ], expect.any(Number))
  })
})

describe("a component change", () => {
  const pages4 = (): PlannedPage[] => {
    const base = sitePlanFixture()
    return [base.pages[0], about, faq, base.pages[2]]
  }
  const componentRound = (entry = { purpose: "A card", request: "Round the corners" }) => {
    const plan = changePlan({ edits: {}, added: [], updated: ["Card"], components: { Card: entry } }, { components: [card], pages: pages4() })
    return harness({
      plan,
      pages: rows(plan, Object.fromEntries(plan.pages.map((page) => [page.id, { status: "done" as const, stage: "done" as const }]))),
      files: [
        { path: HOME, content: importsCard("HomePage") },
        { path: ABOUT, content: importsCard("AboutPage") },
        { path: FAQ, content: importsCard("FaqPage") },
        { path: ADMIN, content: importsCard("AdminPage") },
        { path: CARD, content: cardOld },
      ],
    })
  }

  it("is written from the current component and the request, before any page", async () => {
    const h = componentRound()
    expect(h.next()).toEqual({ kind: "component-edit", name: "Card", stage: "write" })
    await h.step()

    expect(h.deps.writers.write.mock.calls[0][0]).toBe("component")
    for (const must of ["# Change this component", cardOld, "Round the corners"]) expect(h.promptOf(0)).toContain(must)
    expect(h.state.files.get(CARD)).toBe(cardNew)
    expect(h.state.plan.pendingChanges?.components?.Card.rewrite).toEqual({ previousCode: cardOld, checked: [], fixRounds: 0 })
    expect(h.events.filter((event) => event.type !== "status")).toEqual([
      { type: "site-writing", file: { path: CARD, streamId: "component:Card", name: "Card", kind: "component" } },
      { type: "code-delta", screenId: "component:Card", delta: "export " },
      { type: "site-writing", file: null },
      { type: "site-files", put: [{ path: CARD, content: cardNew }], removed: [] },
      { type: "site-plan", plan: h.state.plan },
    ])
    expect(h.deps.runner.sync).toHaveBeenCalledWith("p1", [{ path: CARD, content: cardNew }])
  })

  it("checks the built pages that import it, three per step, then leaves the queue", async () => {
    const h = componentRound()
    await h.step()
    expect(h.next()).toEqual({ kind: "component-edit", name: "Card", stage: "check" })

    await h.step()
    expect(h.deps.checkPage.mock.calls.map((call) => (call as unknown[])[1])).toEqual(["/", "/about", "/faq"])
    expect(h.deps.checkPage).toHaveBeenCalledWith("p1", "/", [HOME, CARD])
    expect(h.state.plan.pendingChanges?.components?.Card.rewrite?.checked).toEqual(["home", "about", "faq"])

    await h.step()
    expect(h.deps.checkPage).toHaveBeenCalledTimes(4)
    expect((h.deps.checkPage.mock.calls[3] as unknown[])[1]).toBe("/admin")
    expect(h.state.plan.pendingChanges?.components).toEqual({})
    expect(h.state.files.get(CARD)).toBe(cardNew)
    expect(h.next()).toEqual({ kind: "gate" })
  })

  it("gets its old file back when it keeps breaking a page, and stays queued for a retry", async () => {
    const h = componentRound()
    h.deps.checkPage.mockImplementation((async (_projectId: string, path: string) =>
      path === "/about" ? { ok: false, problem: "Card is not a function" } : { ok: true }) as never)
    // write, then three checks: two fixes, then it fails.
    for (let n = 0; n < 4; n++) await h.step()

    expect(h.deps.writers.fix).toHaveBeenCalledTimes(2)
    expect(h.deps.writers.fix).toHaveBeenCalledWith(expect.objectContaining({ path: CARD, problem: expect.stringContaining("Card is not a function") }))
    expect(h.state.files.get(CARD)).toBe(cardOld)
    expect(h.ofType("site-files").at(-1)).toEqual({ type: "site-files", put: [{ path: CARD, content: cardOld }], removed: [] })
    expect(h.deps.runner.sync).toHaveBeenLastCalledWith("p1", [{ path: CARD, content: cardOld }])
    expect(h.state.plan.components).toEqual([card])
    expect(h.state.plan.pendingChanges?.components).toEqual({ Card: { purpose: "A card", request: "Round the corners", failedBuild: "b1" } })
    expect(h.state.plan.pendingChanges?.failed).toEqual(["Card"])
    expect(h.next()).toEqual({ kind: "gate" })
  })

  it("is written from the verified code a requeued change kept, which stays its old code", async () => {
    const h = componentRound({ purpose: "A card", request: "Round the corners", previousCode: cardOld } as never)
    h.state.files.set(CARD, "export function Card() { return <div>unchecked attempt</div> }\n")
    await h.step()
    expect(h.promptOf(0)).toContain(cardOld)
    expect(h.promptOf(0)).not.toContain("unchecked attempt")
    expect(h.state.plan.pendingChanges?.components?.Card).toEqual({
      purpose: "A card",
      request: "Round the corners",
      rewrite: { previousCode: cardOld, checked: [], fixRounds: 0 },
    })
  })

  it("stops rendering pages when the step's time runs short, and carries on in the next", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const h = componentRound()
      await h.step()
      h.deps.checkPage.mockImplementationOnce((async () => {
        vi.setSystemTime(Date.now() + 280_000)
        return { ok: true }
      }) as never)
      await h.step()
      expect(h.deps.checkPage).toHaveBeenCalledTimes(1)
      expect(h.state.plan.pendingChanges?.components?.Card.rewrite?.checked).toEqual(["home"])
      expect(h.state.build.vmWaits).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("says a change to a component the site doesn't have couldn't be made, not added", async () => {
    const plan = changePlan({ edits: {}, added: [], updated: ["Ghost"], components: { Ghost: { purpose: "Gone", request: "Make it blue" } } })
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, about: { status: "done", stage: "done" }, faq: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutOld },
        { path: FAQ, content: faqCode },
      ],
    })
    await h.runAll()
    const summary = h.deps.saveMessage.mock.calls[0][1]
    expect(summary).toContain("I couldn't change Ghost, so it's still as before.")
    expect(summary).not.toContain("couldn't add")
    expect(h.state.status).toBe("failed")
  })

  it("is written with its request when it's new, and leaves the queue once written", async () => {
    const priceTag = { name: "PriceTag", feature: "shared", purpose: "A price" }
    const plan = changePlan(
      { edits: {}, added: ["Price Tag"], updated: [], components: { PriceTag: { purpose: "A price", request: "Show the currency" } } },
      { components: [priceTag] },
    )
    const h = harness({ plan, pages: rows(plan, { home: { status: "done", stage: "done" }, about: { status: "done", stage: "done" } }) })
    expect(h.next()).toEqual({ kind: "component", name: "PriceTag" })
    await h.step()
    expect(h.promptOf(0)).toContain("Show the currency")
    expect(h.state.files.has("components/shared/price-tag.tsx")).toBe(true)
    expect(h.state.plan.pendingChanges?.components).toEqual({})

    const failing = harness({ plan, pages: rows(plan) })
    failing.deps.writers.write.mockResolvedValueOnce({ failed: ["no"] } as never)
    await failing.step()
    expect(failing.state.plan.components).toEqual([])
    expect(failing.state.plan.pendingChanges?.components).toEqual({})
    expect(failing.state.plan.pendingChanges?.failed).toEqual(["Price Tag"])
  })
})

describe("finishing a round of changes", () => {
  const finishing = (pending: Partial<SitePendingChanges>, overrides: Record<string, Partial<Row>>, files: SiteFile[], build: Partial<SiteBuildRow> = {}) => {
    const plan = changePlan(pending)
    return harness({ plan, pages: rows(plan, overrides), files, build })
  }

  it("clears the changes and the kept code when everything passed, and names what changed", async () => {
    const h = finishing(
      { edits: {}, built: { about: ABOUT_REQUEST, faq: "" }, updated: ["About", "Treatments"] },
      {
        home: { status: "done", stage: "done" },
        about: { status: "done", stage: "done", previousCode: aboutOld },
        faq: { status: "done", stage: "done" },
      },
      [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutNew },
        { path: FAQ, content: faqCode },
      ],
      { gatePassed: true },
    )
    expect(await h.step()).toBe(false)
    expect(h.state.status).toBe("ready")
    expect(h.deps.refund).not.toHaveBeenCalled()
    expect(h.deps.saveMessage).toHaveBeenCalledWith(
      "p1",
      "All done! I added FAQ and updated About and Treatments. Have a look in the preview, and tell me if you'd like anything else changed.",
      true,
      null,
    )
    expect(h.state.plan.pendingChanges).toBeUndefined()
    expect(h.state.pages.map((row) => row.previousCode)).toEqual([null, null, null])
  })

  it("refunds only the edit when an edited page kept its old version, and keeps only that edit", async () => {
    const h = finishing(
      { edits: { about: ABOUT_REQUEST }, built: { faq: "" } },
      {
        home: { status: "done", stage: "done" },
        about: { status: "done", stage: "done", previousCode: aboutOld },
        faq: { status: "done", stage: "done" },
      },
      [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutOld },
        { path: FAQ, content: faqCode },
      ],
      { gatePassed: true },
    )
    expect(await h.step()).toBe(false)
    expect(h.state.status).toBe("failed")
    expect(h.deps.refund).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    expect(await h.deps.refund.mock.results[0].value).toBe(5)
    expect(h.deps.saveMessage).toHaveBeenCalledWith(
      "p1",
      'I added FAQ. I couldn\'t change About, so it\'s still as before. I returned the 5 credits for what didn\'t finish. Say "try again" and I\'ll have another go.',
      false,
      { edits: { about: ABOUT_REQUEST }, components: {}, failed: [], added: [], updated: ["About"], removed: [] },
    )
    expect(h.state.plan.pendingChanges).toEqual({ edits: { about: ABOUT_REQUEST }, components: {}, failed: [], added: [], updated: ["About"], removed: [] })
  })

  it("refunds the edit and the new page that failed", async () => {
    const h = finishing(
      { edits: { about: ABOUT_REQUEST } },
      {
        home: { status: "done", stage: "done" },
        about: { status: "done", stage: "done", previousCode: aboutOld },
        faq: { status: "failed", stage: "check" },
      },
      [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutOld },
      ],
      { gatePassed: true },
    )
    await h.step()
    expect(await h.deps.refund.mock.results[0].value).toBe(15)
    expect(h.deps.saveMessage.mock.calls[0][1]).toBe(
      'I couldn\'t change About, so it\'s still as before. I couldn\'t add FAQ. I returned the 15 credits for what didn\'t finish. Say "try again" and I\'ll have another go.',
    )
    expect(h.state.plan.pendingChanges).toMatchObject({ edits: { about: ABOUT_REQUEST }, added: ["FAQ"], updated: ["About"] })
  })

  it("gives a gate-blamed edited page its old code back, removes a blamed new page, and leaves untouched pages alone", async () => {
    const output = [`${HOME}(1,1): error TS2322`, `${ABOUT}(2,3): error TS2322`, `${FAQ}(2,3): error TS2322`].join("\n")
    const h = finishing(
      { edits: {}, built: { about: ABOUT_REQUEST, faq: "" } },
      {
        home: { status: "done", stage: "done" },
        about: { status: "done", stage: "done", previousCode: aboutOld },
        faq: { status: "done", stage: "done" },
      },
      [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutNew },
        { path: FAQ, content: faqCode },
      ],
      { gateRounds: 2, gateFailure: { step: "types", output } },
    )
    expect(await h.step()).toBe(false)

    expect(h.state.build.gateFailure?.blamedPageIds).toEqual(["about", "faq"])
    expect(h.state.pages.map((row) => [row.pageId, row.status])).toEqual([
      ["home", "done"],
      ["about", "done"],
      ["faq", "failed"],
    ])
    expect(h.state.files.get(HOME)).toBe(homeCode)
    expect(h.state.files.get(ABOUT)).toBe(aboutOld)
    expect(h.state.files.has(FAQ)).toBe(false)
    expect(h.ofType("site-files")).toEqual([
      { type: "site-files", put: [{ path: ABOUT, content: aboutOld }], removed: [] },
      { type: "site-files", put: [], removed: [FAQ] },
    ])
    expect(h.deps.runner.sync).toHaveBeenCalledWith("p1", [{ path: ABOUT, content: aboutOld }])
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    expect(await h.deps.refund.mock.results[0].value).toBe(15)
    expect(h.state.plan.pendingChanges).toMatchObject({ edits: { about: ABOUT_REQUEST }, added: ["FAQ"], updated: ["About"] })
  })

  it("gives the edited pages still waiting their old code back when the VM never came up", async () => {
    const h = finishing(
      {},
      {
        home: { status: "done", stage: "done" },
        about: { status: "generating", stage: "check", previousCode: aboutOld },
        faq: { status: "pending", stage: "write" },
      },
      [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutNew },
      ],
      { vmUnavailable: true },
    )
    expect(h.next()).toEqual({ kind: "finish" })
    expect(await h.step()).toBe(false)
    expect(h.state.files.get(ABOUT)).toBe(aboutOld)
    expect(h.state.pages.map((row) => [row.pageId, row.status])).toEqual([
      ["home", "done"],
      ["about", "done"],
      ["faq", "failed"],
    ])
    expect(await h.deps.refund.mock.results[0].value).toBe(15)
    expect(h.deps.saveMessage.mock.calls[0][1]).toBe(
      "I couldn't start your site to check its pages today. I returned the 15 credits for what didn't finish. Try again later.",
    )
    expect(h.state.plan.pendingChanges).toMatchObject({ edits: { about: ABOUT_REQUEST }, added: ["FAQ"] })
  })

  it("leaves no changes behind when only the gate failed, and refunds the whole build", async () => {
    const h = finishing(
      { edits: {}, built: { about: ABOUT_REQUEST } },
      {
        home: { status: "done", stage: "done" },
        about: { status: "done", stage: "done", previousCode: aboutOld },
        faq: { status: "done", stage: "done" },
      },
      [
        { path: HOME, content: homeCode },
        { path: ABOUT, content: aboutNew },
        { path: FAQ, content: faqCode },
      ],
      { gateRounds: 2, gateFailure: { step: "tests", output: "lib/backend/seed.test.ts failed" } },
    )
    await h.step()
    expect(h.deps.refund).toHaveBeenCalledWith("b1", { all: true })
    expect(h.deps.saveMessage.mock.calls[0][3]).toBeNull()
    expect(h.deps.saveMessage.mock.calls[0][1]).toBe(
      'I added FAQ and updated About. The site\'s code check still fails, though. I returned the 15 credits for what didn\'t finish. Say "try again" and I\'ll have another go.',
    )
  })
})

describe("rename Services, edit About, add FAQ", () => {
  it("rebuilds only About and FAQ, one step per delivery, and charges 5 + 10", async () => {
    const base = sitePlanFixture()
    const before: SitePlan = { ...base, pages: [base.pages[0], base.pages[1], about], buildSteps: { foundation: true, shell: true } }
    const homeLinking = 'export default function HomePage() {\n  return <a href="/services">Treatments</a>\n}\n'
    const servicesCode = "export default function ServicesPage() {\n  return <main>Treatments</main>\n}\n"
    const stored = [
      { path: HOME, content: homeLinking },
      { path: SERVICES, content: servicesCode },
      { path: ABOUT, content: aboutOld },
    ]
    const changes = planSiteChanges(
      before,
      stored,
      {
        siteName: null,
        navigation: {
          header: [
            { label: "Home", path: "/" },
            { label: "Treatments", path: "/treatments" },
          ],
          footer: [
            { label: "Treatments", path: "/treatments" },
            { label: "FAQ", path: "/faq" },
          ],
          signIn: false,
        },
        contact: null,
        addPages: [{ ...faq, linkFrom: [] }],
        editPages: [
          { ...base.pages[1], name: "Treatments", path: "/treatments", request: "" },
          { ...about, request: ABOUT_REQUEST },
        ],
        removePageIds: [],
        addComponents: [],
        editComponents: [],
      },
      5,
    )
    if (typeof changes === "string") throw new Error(changes)
    const plan = changes.plan
    expect(plan.pendingChanges?.edits).toEqual({ about: ABOUT_REQUEST })

    // As applySiteChanges leaves the store: Services' file moved, the link to it rewritten.
    const files = [
      { path: HOME, content: homeLinking.replace('"/services"', '"/treatments"') },
      { path: TREATMENTS, content: servicesCode },
      { path: ABOUT, content: aboutOld },
    ]
    const builtRows = rowsFrom(before).map((row) => ({ ...row, status: "done" as const, stage: "done" as const }))
    const prepared = preparedPageRows("p1", builtRows, plan, new Map([["about", aboutOld]])).map((row) => ({
      ...rowsFrom(plan)[0],
      ...row,
    })) as Row[]
    expect(prepared.map((row) => [row.pageId, row.path, row.status, row.previousCode])).toEqual([
      ["home", "/", "done", null],
      ["services", "/treatments", "done", null],
      ["about", "/about", "pending", aboutOld],
      ["faq", "/faq", "pending", null],
    ])
    expect(buildCost(plan, sitePageCosts(prepared, new Map(files.map((file) => [file.path, file.content]))))).toBe(15)

    const h = harness({ plan, pages: prepared, files })
    const steps = await h.runAll()
    expect(steps).toEqual([
      { kind: "page", pageId: "about", stage: "write" },
      { kind: "page", pageId: "about", stage: "check" },
      { kind: "page", pageId: "about", stage: "review" },
      { kind: "page", pageId: "faq", stage: "write" },
      { kind: "page", pageId: "faq", stage: "check" },
      { kind: "page", pageId: "faq", stage: "review" },
      { kind: "gate" },
      { kind: "gate" },
      { kind: "gate" },
      { kind: "gate" },
      { kind: "finish" },
    ])
    expect(h.promptOf(0)).toContain("# Change this page")
    expect(h.promptOf(1)).toContain("# Build this page")
    expect(h.deps.writers.write).toHaveBeenCalledTimes(2)
    expect(h.state.files.get(TREATMENTS)).toBe(servicesCode)
    expect(h.state.files.get(HOME)).toBe(files[0].content)
    expect(h.ofType("site-files").flatMap((event) => event.put.map((file) => file.path))).toEqual([ABOUT, FAQ])
    expect(h.state.status).toBe("ready")
    expect(h.state.plan.pendingChanges).toBeUndefined()
    expect(h.deps.saveMessage.mock.calls[0][1]).toBe(
      "All done! I added FAQ and updated Treatments and About. Have a look in the preview, and tell me if you'd like anything else changed.",
    )
  })
})
