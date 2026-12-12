import { readFileSync } from "node:fs"

import { describe, expect, it, vi } from "vitest"

import type { Project } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import { BuildLostError, type BuildLog } from "@/lib/agent/builds"
import type { SiteBuildRow } from "@/lib/agent/web/build-state"
import {
  createSiteBuildStep,
  MAX_VM_WAITS,
  type SiteBuildDeps,
  VM_POLL_MS,
  VM_WAIT_MS,
} from "@/lib/agent/web/build-step"
import type { SitePageRow } from "@/lib/agent/web/pages-store"
import { SITE_IMAGE_PLACEHOLDER } from "@/lib/agent/web/writers"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { staleSitePaths } from "@/lib/generated-site/stale"
import { SiteNotRunningError } from "@/lib/site-sandbox/runner"
import { pageFilePath, type SitePlan } from "@/lib/site-protocol"

import { rowsFrom, sitePlanFixture } from "./fixtures"

const HOME = "app/(marketing)/page.tsx"
const SERVICES = "app/(marketing)/services/page.tsx"
const BOOKING = "components/booking/booking-form.tsx"

const homeCode = 'export default function HomePage() {\n  return <main className="py-16">Home</main>\n}\n'
const servicesCode = "export default function ServicesPage() {\n  return <main>Treatments</main>\n}\n"

/** A two-page site whose foundation and shell are built. */
function twoPagePlan(extra: Partial<SitePlan> = {}): SitePlan {
  const plan = sitePlanFixture()
  return { ...plan, pages: plan.pages.slice(0, 2), buildSteps: { foundation: true, shell: true }, ...extra }
}

type Row = SitePageRow

function rows(plan: SitePlan, overrides: Record<string, Partial<Row>> = {}): Row[] {
  return rowsFrom(plan).map((row) => ({ ...row, ...overrides[row.pageId] }))
}

const ok = { exitCode: 0, stdout: "", stderr: "" }

function harness(start: { plan?: SitePlan; pages?: Row[]; files?: SiteFile[]; build?: Partial<SiteBuildRow> } = {}) {
  const plan = start.plan ?? twoPagePlan()
  const state = {
    plan,
    pages: (start.pages ?? rows(plan)).map((row) => ({ ...row })),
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
  let clock = 0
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
  const listFiles = () => [...state.files].map(([path, content]) => ({ path, content })).sort((a, b) => (a.path < b.path ? -1 : 1))

  const deps = {
    pages: {
      list: vi.fn(async () => state.pages.map((row) => ({ ...row }))),
      set: vi.fn(async (_projectId: string, pageId: string, changes: Partial<Row>) => applyRow(pageId, changes)),
      failWaiting: vi.fn(async () => {
        const waiting = state.pages.filter((row) => row.status === "pending" || row.status === "generating")
        return waiting.map((row) => applyRow(row.pageId, { status: "failed" }))
      }),
      save: vi.fn(async (_projectId: string, pageId: string, changes: Partial<Row>, files: { put?: SiteFile[]; remove?: string[] } = {}) => {
        putFiles(files.put ?? [])
        removeFiles(files.remove ?? [])
        return applyRow(pageId, changes)
      }),
    },
    files: {
      list: vi.fn(async () => listFiles()),
      put: vi.fn(async (_projectId: string, files: SiteFile[]) => putFiles(files)),
      remove: vi.fn(async (_projectId: string, paths: string[]) => removeFiles(paths)),
    },
    build: {
      get: vi.fn(async () => ({ ...state.build })),
      update: vi.fn(async (_buildId: string, changes: Partial<SiteBuildRow>) => void Object.assign(state.build, changes)),
    },
    mergePlan: vi.fn(async (_projectId: string, changes: Partial<SitePlan>) => (state.plan = { ...state.plan, ...changes })),
    setProjectStatus: vi.fn(async (_projectId: string, status: string) => void (state.status = status)),
    saveMessage: vi.fn(async (_projectId: string, content: string) => ({ id: "m1", role: "assistant" as const, content, plan: null })),
    runner: {
      openForBuild: vi.fn(async () => "running" as const),
      sync: vi.fn(async () => true),
      exec: vi.fn(async () => ok),
    },
    checkPage: vi.fn(async () => ({ ok: true as const })),
    runGateStep: vi.fn(async () => ({ ok: true as const })),
    writers: {
      foundation: vi.fn(async () => ({ collections: [], components: [] })),
      write: vi.fn(async (_kind: string, input: { onDelta(delta: string): void }) => {
        input.onDelta("export ")
        return { code: servicesCode, style: [] as string[] }
      }),
      fix: vi.fn(async (input: { code: string }) => `${input.code}// fixed\n`),
      review: vi.fn(async () => [] as string[]),
    },
    fillImages: vi.fn(async (_projectId: string, value: unknown) => value),
    refund: vi.fn(async () => 0),
    backend: { isLinked: vi.fn(async () => false), setUp: vi.fn() },
    sleep: vi.fn(async (ms: number) => void (clock += ms)),
    now: () => clock,
  }

  const controller = new AbortController()
  const log = {
    buildId: "b1",
    signal: controller.signal,
    emit: (event: AgentEvent) => events.push(event),
    flush: vi.fn(async () => {}),
    /** Another execution takes over: the signal aborts and every flush after it throws. */
    lose: () => {
      controller.abort(new BuildLostError())
      log.flush.mockRejectedValue(new BuildLostError())
    },
  }
  const project = () => ({ id: "p1", userId: 7, platform: "web", status: "building", chatLanguage: "en", plan: state.plan }) as unknown as Project
  const step = () => createSiteBuildStep(deps as unknown as SiteBuildDeps)(log as unknown as BuildLog, project())
  /** Runs steps until the build is finished, returning how many ran. */
  const runAll = async (max = 40) => {
    for (let n = 1; n <= max; n++) if (!(await step())) return n
    throw new Error("the build never finished")
  }
  const ofType = <T extends AgentEvent["type"]>(type: T) => events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type)
  return { state, deps, log, events, step, runAll, ofType }
}

describe("a page's check", () => {
  it("fails a page after the check fails three times, removes its file and refunds", async () => {
    const plan = twoPagePlan()
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: servicesCode },
      ],
      build: { gatePassed: true },
    })
    h.deps.checkPage.mockResolvedValue({ ok: false, problem: "The page answered with status 500 instead of 200." } as never)
    h.deps.refund.mockResolvedValue(10)

    expect(await h.step()).toBe(true)
    expect(h.state.pages[1]).toMatchObject({ status: "generating", stage: "check", fixRounds: 1 })
    expect(await h.step()).toBe(true)
    expect(h.state.pages[1]).toMatchObject({ status: "generating", stage: "check", fixRounds: 2 })
    expect(await h.step()).toBe(true)
    expect(h.state.pages[1]).toMatchObject({ status: "failed", fixRounds: 2 })
    expect(h.deps.checkPage).toHaveBeenCalledTimes(3)
    expect(h.deps.writers.fix).toHaveBeenCalledTimes(2)

    expect(h.deps.pages.save).toHaveBeenLastCalledWith("p1", "services", { status: "failed" }, { remove: [SERVICES] })
    expect(h.state.files.has(SERVICES)).toBe(false)
    expect(h.deps.runner.exec).toHaveBeenCalledWith("p1", "rm", ["-f", SERVICES], expect.any(Number))

    expect(await h.step()).toBe(false)
    expect(h.deps.refund).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    expect(h.state.status).toBe("failed")
    expect(h.deps.saveMessage).toHaveBeenCalledWith(
      "p1",
      'I built 1 of 2 pages. Treatments didn\'t come out right. I returned the 10 credits for what didn\'t finish. Say "try again" and I\'ll retry it, keeping the finished pages.',
      false,
    )
  })

  it("checks the page with its file and the files it imports", async () => {
    const plan = twoPagePlan({ components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }] })
    const withImport = `import { BookingForm } from "@/components/booking/booking-form"\n${servicesCode}`
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }),
      files: [
        { path: SERVICES, content: withImport },
        { path: BOOKING, content: "export function BookingForm() { return null }\n" },
      ],
    })
    await h.step()
    expect(h.deps.checkPage).toHaveBeenCalledWith("p1", "/services", [SERVICES, BOOKING])
    expect(h.state.pages[1]).toMatchObject({ stage: "review", fixRounds: 0 })
  })

  it("resumes a page at its saved stage when the step runs again", async () => {
    const plan = twoPagePlan()
    const start = {
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }),
      files: [{ path: SERVICES, content: servicesCode }],
    }
    const first = harness(start)
    first.deps.checkPage.mockResolvedValue({ ok: false, problem: "boom" } as never)
    await first.step()
    // The same delivery again, from the same stored state: one fix, saved with its code.
    const again = harness(start)
    again.deps.checkPage.mockResolvedValue({ ok: false, problem: "boom" } as never)
    await again.step()

    for (const h of [first, again]) {
      expect(h.deps.writers.write).not.toHaveBeenCalled()
      expect(h.deps.pages.save).toHaveBeenCalledTimes(1)
      expect(h.deps.pages.save).toHaveBeenCalledWith(
        "p1",
        "services",
        { stage: "check", fixRounds: 1 },
        { put: [{ path: SERVICES, content: `${servicesCode}// fixed\n` }] },
      )
    }
  })

  it("never spends a fix round when the VM wasn't running for the check", async () => {
    const plan = twoPagePlan()
    const h = harness({ plan, pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }), files: [{ path: SERVICES, content: servicesCode }] })
    h.deps.checkPage.mockResolvedValueOnce({ ok: false, problem: "The site's VM isn't running.", retry: true } as never)
    expect(await h.step()).toBe(true)
    expect(h.state.pages[1]).toMatchObject({ stage: "check", fixRounds: 0 })
    expect(h.state.build.vmWaits).toBe(1)
    expect(h.deps.writers.fix).not.toHaveBeenCalled()

    h.deps.runner.sync.mockRejectedValueOnce(new SiteNotRunningError())
    expect(await h.step()).toBe(true)
    expect(h.state.build.vmWaits).toBe(2)
    expect(h.state.pages[1].fixRounds).toBe(0)
  })

  it("streams a page fix and restarts the file on a rewrite", async () => {
    const plan = twoPagePlan()
    const h = harness({ plan, pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }), files: [{ path: SERVICES, content: servicesCode }] })
    h.deps.checkPage.mockResolvedValue({ ok: false, problem: "boom" } as never)
    h.deps.writers.fix.mockImplementationOnce((async (input: { onDelta(delta: string): void; onRewrite?(): void }) => {
      input.onDelta("export ")
      input.onRewrite?.()
      input.onDelta("export default")
      return "export default function ServicesPage() { return null }\n"
    }) as never)
    await h.step()

    const file = { path: SERVICES, streamId: "services", name: "Treatments", kind: "page" }
    const streamed = h.events.filter((event) => event.type === "site-writing" || event.type === "code-delta" || event.type === "site-files")
    expect(streamed).toEqual([
      { type: "site-writing", file },
      { type: "code-delta", screenId: "services", delta: "export " },
      { type: "site-writing", file },
      { type: "code-delta", screenId: "services", delta: "export default" },
      { type: "site-writing", file: null },
      { type: "site-files", put: [{ path: SERVICES, content: "export default function ServicesPage() { return null }\n" }], removed: [] },
    ])
    expect(h.events).toContainEqual({ type: "status", key: "fixingPage", values: { name: "Treatments" } })
  })
})

describe("the VM", () => {
  it("waits for a starting VM, then marks the build unavailable after five waits", async () => {
    const plan = twoPagePlan()
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: servicesCode },
      ],
    })
    h.deps.runner.openForBuild.mockResolvedValue("starting" as never)

    for (let wait = 1; wait <= MAX_VM_WAITS; wait++) {
      expect(await h.step()).toBe(true)
      expect(h.state.build.vmWaits).toBe(wait)
      expect(h.state.build.vmUnavailable).toBe(wait === MAX_VM_WAITS)
    }
    expect(h.deps.sleep).toHaveBeenCalledWith(VM_POLL_MS)
    expect(h.deps.sleep).toHaveBeenCalledTimes(MAX_VM_WAITS * (VM_WAIT_MS / VM_POLL_MS))
    expect(h.events).toContainEqual({ type: "status", key: "startingSiteForBuild" })
    expect(h.deps.checkPage).not.toHaveBeenCalled()

    expect(await h.step()).toBe(false)
    expect(h.deps.pages.failWaiting).toHaveBeenCalledWith("p1")
    expect(h.deps.files.remove).toHaveBeenCalledWith("p1", [SERVICES])
    expect(h.state.pages[1].status).toBe("failed")
    expect(h.state.status).toBe("failed")
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    expect(h.deps.saveMessage).toHaveBeenCalledWith("p1", "I couldn't start your site to check its pages today. Try again later.", false)
  })

  it("goes on with the check once a starting VM is running", async () => {
    const plan = twoPagePlan()
    const h = harness({ plan, pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }), files: [{ path: SERVICES, content: servicesCode }] })
    h.deps.runner.openForBuild.mockResolvedValueOnce("starting" as never).mockResolvedValueOnce("starting" as never)
    await h.step()
    expect(h.deps.sleep).toHaveBeenCalledTimes(2)
    expect(h.state.build.vmWaits).toBe(0)
    expect(h.state.pages[1].stage).toBe("review")
  })

  it("stops waiting at once when the VM is unavailable", async () => {
    const plan = twoPagePlan()
    const h = harness({ plan, pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } }), files: [{ path: SERVICES, content: servicesCode }] })
    h.deps.runner.openForBuild.mockResolvedValue("unavailable" as never)
    expect(await h.step()).toBe(true)
    expect(h.state.build.vmUnavailable).toBe(true)
    expect(h.deps.sleep).not.toHaveBeenCalled()
  })
})

describe("the design review", () => {
  const reviewing = () => {
    const plan = twoPagePlan()
    return harness({
      plan,
      pages: rows(plan, {
        home: { status: "done", stage: "done" },
        services: { status: "generating", stage: "review", reviewNotes: "3: bg-blue-500" },
      }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: servicesCode },
      ],
    })
  }

  it("keeps the pre-review code when the reviewed version fails its check", async () => {
    const h = reviewing()
    h.deps.writers.review.mockResolvedValue(["Use the numbered FeatureGrid variant"])
    h.deps.writers.write.mockResolvedValue({ code: "export default function Broken() {}\n", style: [] })
    h.deps.checkPage.mockResolvedValue({ ok: false, problem: "500" } as never)

    await h.step()

    expect(h.deps.writers.review).toHaveBeenCalledWith(expect.objectContaining({ code: servicesCode, styleReference: homeCode, problems: ["3: bg-blue-500"] }))
    expect(h.state.files.get(SERVICES)).toBe(servicesCode)
    expect(h.deps.runner.sync).toHaveBeenLastCalledWith("p1", [{ path: SERVICES, content: servicesCode }])
    expect(h.state.pages[1]).toMatchObject({ status: "done", stage: "done", reviewNotes: null })
    expect(h.ofType("site-files")).toEqual([{ type: "site-files", put: [{ path: SERVICES, content: servicesCode }], removed: [] }])
    expect(h.ofType("page").at(-1)?.page).toMatchObject({ id: "services", status: "done", code: servicesCode })
  })

  it("keeps the reviewed version when it renders, and saves what it fixed", async () => {
    const h = reviewing()
    h.deps.writers.review.mockResolvedValue(["Use the numbered FeatureGrid variant", "Tighten the hero copy"])
    const polished = "export default function ServicesPage() { return <main>Better</main> }\n"
    h.deps.writers.write.mockResolvedValue({ code: polished, style: [] })

    await h.step()

    expect(h.deps.writers.write.mock.calls[0][0]).toBe("page")
    expect((h.deps.writers.write.mock.calls[0][1] as unknown as { prompt: string }).prompt).toContain("- Tighten the hero copy")
    expect(h.state.files.get(SERVICES)).toBe(polished)
    expect(h.state.pages[1]).toMatchObject({ status: "done", reviewNotes: "Use the numbered FeatureGrid variant\nTighten the hero copy" })
    expect(h.events).toContainEqual({ type: "status", key: "polishingPage", values: { name: "Treatments" } })
  })

  it("finishes the page as it is when the review has nothing to fix", async () => {
    const h = reviewing()
    await h.step()
    expect(h.deps.writers.write).not.toHaveBeenCalled()
    expect(h.ofType("site-files")).toEqual([])
    expect(h.state.pages[1]).toMatchObject({ status: "done", stage: "done" })
  })
})

describe("finishing", () => {
  const allDone = (build: Partial<SiteBuildRow>) => {
    const plan = twoPagePlan()
    return harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: servicesCode },
      ],
      build,
    })
  }

  it("finishes ready when every page is done and the gate passed", async () => {
    const h = allDone({ gatePassed: true })
    expect(await h.step()).toBe(false)
    expect(h.state.status).toBe("ready")
    expect(h.deps.saveMessage).toHaveBeenCalledWith(
      "p1",
      "Harbour Physio is ready! I built all 2 pages: Home and Treatments. Open each one in the preview and try it at phone, tablet and desktop widths. Everything visitors add is saved in this browser for now. Click Connect Backend at the top when you'd like it saved for real.",
      true,
    )
    expect(h.deps.refund).not.toHaveBeenCalled()
    expect(h.events.slice(-3)).toEqual([
      { type: "status", label: null },
      { type: "project-status", status: "ready" },
      { type: "site-message", message: { id: "m1", role: "assistant", content: expect.stringContaining("is ready!"), plan: null } },
    ])
  })

  it("refunds the whole build when the gate fails on files the agent didn't write", async () => {
    const h = allDone({ gateRounds: 2, gateFailure: { step: "types", output: "lib/types.ts(3,1): error TS2322: Type 'x' is not assignable." } })
    h.deps.refund.mockResolvedValue(20)
    expect(await h.step()).toBe(false)
    expect(h.deps.refund).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledWith("b1", { all: true })
    expect(h.state.pages.map((row) => row.status)).toEqual(["done", "done"])
    expect(h.state.status).toBe("failed")
    expect(h.deps.saveMessage).toHaveBeenCalledWith(
      "p1",
      'The pages are written, but the site\'s code check still fails. I returned the 20 credits for what didn\'t finish. Say "try again" and I\'ll fix it.',
      false,
    )
  })

  it("fails the pages the gate's output names, through a component they import, and refunds only those", async () => {
    const plan = twoPagePlan({ components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }] })
    const withImport = `import { BookingForm } from "@/components/booking/booking-form"\n${servicesCode}`
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: withImport },
        { path: BOOKING, content: "export function BookingForm() {}\n" },
      ],
      build: { gateRounds: 2, gateFailure: { step: "types", output: `${BOOKING}(1,17): error TS7006` } },
    })
    expect(await h.step()).toBe(false)
    expect(h.state.pages.map((row) => [row.pageId, row.status])).toEqual([
      ["home", "done"],
      ["services", "failed"],
    ])
    expect(h.state.files.has(SERVICES)).toBe(false)
    expect(h.ofType("site-files")).toEqual([{ type: "site-files", put: [], removed: [SERVICES] }])
    expect(h.deps.runner.exec).toHaveBeenCalledWith("p1", "rm", ["-f", SERVICES], expect.any(Number))
    expect(h.deps.refund).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
    expect(h.deps.saveMessage.mock.calls[0][1]).toMatch(/^I built 1 of 2 pages\. Treatments didn't come out right\./)
  })
})

describe("credits", () => {
  it("never charges credits", () => {
    const source = readFileSync("lib/agent/web/build-step.ts", "utf8")
    expect(source).not.toMatch(/spendCredit/)
    expect(source).not.toMatch(/chargeForBuild/)
    const deps = harness().deps as unknown as Record<string, unknown>
    expect(Object.keys(deps).filter((key) => /spend|charge/i.test(key))).toEqual([])
  })
})

describe("live code", () => {
  it("streams a component's code under its stream id", async () => {
    const plan = twoPagePlan({ components: [{ name: "BookingForm", feature: "booking", purpose: "Books an appointment" }] })
    const h = harness({ plan })
    h.deps.writers.write.mockImplementationOnce((async (_kind: string, input: { onDelta(delta: string): void }) => {
      input.onDelta("export ")
      return { code: "export function BookingForm() {}\n", style: [] }
    }) as never)
    expect(await h.step()).toBe(true)

    expect(h.deps.writers.write.mock.calls[0][0]).toBe("component")
    const streamed = h.events.filter((event) => event.type !== "status")
    expect(streamed).toEqual([
      { type: "site-writing", file: { path: BOOKING, streamId: "component:BookingForm", name: "BookingForm", kind: "component" } },
      { type: "code-delta", screenId: "component:BookingForm", delta: "export " },
      { type: "site-writing", file: null },
      { type: "site-files", put: [{ path: BOOKING, content: "export function BookingForm() {}\n" }], removed: [] },
    ])
    expect(h.events[0]).toEqual({ type: "status", key: "writingSiteComponent", values: { name: "BookingForm" } })
    expect(h.deps.runner.sync).toHaveBeenCalledWith("p1", [{ path: BOOKING, content: "export function BookingForm() {}\n" }])
  })

  it("drops a component that couldn't be written, so pages draw it themselves", async () => {
    const plan = twoPagePlan({ components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }] })
    const h = harness({ plan })
    h.deps.writers.write.mockResolvedValueOnce({ failed: ["no"] } as never)
    await h.step()
    expect(h.state.plan.components).toEqual([])
    expect(h.ofType("site-plan")).toHaveLength(1)
  })

  it("emits site-files for every save and removal", async () => {
    const plan = twoPagePlan({ buildSteps: { foundation: true, shell: false } })
    const stale = { path: "app/(marketing)/old/page.tsx", content: "old" }
    const unbuilt = { path: SERVICES, content: "half a page" }
    const h = harness({ plan, pages: rows(plan, { home: { status: "done", stage: "done" } }), files: [{ path: HOME, content: homeCode }, stale, unbuilt] })

    await h.step()
    const generated = generatedSiteFiles(plan)
    expect(staleSitePaths([{ path: HOME, content: homeCode }, stale, unbuilt], plan)).toEqual([stale.path])
    expect(h.ofType("site-files")).toEqual([{ type: "site-files", put: generated, removed: [stale.path, SERVICES].sort() }])
    expect(h.deps.files.remove).toHaveBeenCalledTimes(1)
    expect(h.deps.runner.exec).toHaveBeenCalledWith("p1", "rm", ["-f", ...[stale.path, SERVICES].sort()], expect.any(Number))
    expect(h.state.plan.buildSteps).toEqual({ foundation: true, shell: true })
    expect(h.events[0]).toEqual({ type: "status", key: "writingSiteShell" })
  })

  it("writes a page, streaming it under its id, and saves the code with its stage", async () => {
    const plan = twoPagePlan()
    const h = harness({ plan, pages: rows(plan, { home: { status: "done", stage: "done" } }), files: [{ path: HOME, content: homeCode }] })
    h.deps.writers.write.mockImplementationOnce((async (_kind: string, input: { onDelta(delta: string): void; onRewrite?(): void; timeLeftMs?: () => number }) => {
      input.onDelta("export ")
      input.onRewrite?.()
      expect(input.timeLeftMs?.()).toBeGreaterThan(0)
      return { code: servicesCode, style: ["3: bg-blue-500"] }
    }) as never)
    await h.step()

    expect(h.deps.writers.write.mock.calls[0][0]).toBe("page")
    expect((h.deps.writers.write.mock.calls[0][1] as unknown as { prompt: string }).prompt).toContain(homeCode)
    expect(h.deps.pages.save).toHaveBeenCalledWith("p1", "services", { stage: "check", reviewNotes: "3: bg-blue-500" }, { put: [{ path: SERVICES, content: servicesCode }] })
    expect(h.events.filter((event) => event.type === "status").map((event) => (event as { key: string }).key)).toEqual([
      "designingPage",
      "writingPage",
      "polishingPage",
    ])
    expect(h.events).toContainEqual({ type: "status", key: "designingPage", values: { name: "Treatments", position: 2, total: 2 } })
    expect(h.ofType("site-files")).toEqual([{ type: "site-files", put: [{ path: SERVICES, content: servicesCode }], removed: [] }])
  })

  it("fails a page whose write fails, with no file to remove", async () => {
    const plan = twoPagePlan()
    const h = harness({ plan })
    h.deps.writers.write.mockResolvedValueOnce({ failed: ["fatal"] } as never)
    await h.step()
    expect(h.state.pages[0].status).toBe("failed")
    expect(h.ofType("site-files")).toEqual([])
    expect(h.deps.runner.exec).not.toHaveBeenCalled()
    expect(h.ofType("page").map((event) => event.page.status)).toEqual(["generating", "failed"])
  })
})

describe("the foundation", () => {
  it("fills the collections' images with the site placeholder and records the step", async () => {
    const plan = twoPagePlan({ buildSteps: undefined, collections: [] })
    const h = harness({ plan })
    const collections = [{ name: "services", typeName: "Service", fields: [], items: [] }]
    h.deps.writers.foundation.mockResolvedValueOnce({ collections, components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }] } as never)
    await h.step()
    expect(h.deps.fillImages).toHaveBeenCalledWith("p1", collections, expect.any(Number), { placeholder: expect.any(Function) })
    const { placeholder } = (h.deps.fillImages.mock.calls[0] as unknown[])[3] as { placeholder: (prompt: string) => string }
    expect(placeholder("a clinic")).toBe(SITE_IMAGE_PLACEHOLDER)
    expect(h.deps.mergePlan).toHaveBeenCalledWith("p1", {
      collections,
      components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }],
      buildSteps: { foundation: true, shell: false },
    })
    expect(h.ofType("site-plan")).toHaveLength(1)
    // The website's own words, not mobile's themes and sample data.
    expect(h.events[0]).toEqual({ type: "status", key: "designingSiteFoundation" })
  })
})

describe("the quality gate", () => {
  const gating = (build: Partial<SiteBuildRow> = {}) => {
    const plan = twoPagePlan()
    return harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: servicesCode },
      ],
      build,
    })
  }

  it("runs one command per delivery, then passes", async () => {
    const h = gating()
    for (const step of ["format", "lint", "types", "tests"]) {
      expect(await h.step()).toBe(true)
      expect(h.deps.runGateStep).toHaveBeenLastCalledWith("p1", step, expect.objectContaining({ build: false }))
      expect(h.state.build.gateStep).toBe(step)
    }
    expect(h.state.build.gatePassed).toBe(true)
    expect(h.deps.runGateStep).toHaveBeenCalledTimes(4)
    expect(await h.step()).toBe(false)
    expect(h.state.status).toBe("ready")
  })

  it("reports what the formatter changed", async () => {
    const h = gating()
    h.deps.runGateStep.mockImplementationOnce((async () => {
      h.state.files.set(SERVICES, "formatted")
      return { ok: true }
    }) as never)
    await h.step()
    expect(h.ofType("site-files")).toEqual([{ type: "site-files", put: [{ path: SERVICES, content: "formatted" }], removed: [] }])
  })

  it("saves a failure, fixes the files it names, and starts the gate again from format", async () => {
    const h = gating({ gateStep: "lint" })
    h.deps.runGateStep.mockResolvedValueOnce({ ok: false, step: "types", output: `${SERVICES}(2,3): error TS2322` } as never)
    await h.step()
    expect(h.deps.runGateStep).toHaveBeenCalledWith("p1", "types", expect.objectContaining({ build: false }))
    expect(h.state.build.gateFailure).toEqual({ step: "types", output: `${SERVICES}(2,3): error TS2322` })

    await h.step()
    expect(h.deps.writers.fix).toHaveBeenCalledTimes(1)
    expect(h.deps.writers.fix).toHaveBeenCalledWith(expect.objectContaining({ path: SERVICES, code: servicesCode, problem: expect.stringContaining("error TS2322") }))
    expect(h.state.files.get(SERVICES)).toBe(`${servicesCode}// fixed\n`)
    expect(h.state.build).toMatchObject({ gateRounds: 1, gateFailure: null, gateStep: null })
    expect(h.events).toContainEqual({ type: "site-writing", file: { path: SERVICES, streamId: "services", name: "Treatments", kind: "page" } })
    expect(h.ofType("site-files")).toEqual([{ type: "site-files", put: [{ path: SERVICES, content: `${servicesCode}// fixed\n` }], removed: [] }])

    await h.step()
    expect(h.deps.runGateStep).toHaveBeenLastCalledWith("p1", "format", expect.objectContaining({ build: false }))
  })

  it("finishes after the gate fix when the output names none of the agent's files", async () => {
    const h = gating({ gateFailure: { step: "tests", output: "lib/backend/seed.test.ts failed" } })
    await h.step()
    expect(h.deps.writers.fix).not.toHaveBeenCalled()
    expect(h.state.build.gateRounds).toBe(2)
    expect(await h.step()).toBe(false)
    expect(h.deps.refund).toHaveBeenCalledWith("b1", { all: true })
  })

  it("retries a gate command the VM couldn't run, counting it as a VM wait", async () => {
    const h = gating()
    h.deps.runGateStep.mockResolvedValueOnce({ ok: false, step: "format", output: "The site's VM isn't running.", retry: true } as never)
    expect(await h.step()).toBe(true)
    expect(h.state.build).toMatchObject({ vmWaits: 1, gateFailure: null, gateStep: null })
  })
})

describe("a two-page build", () => {
  it("goes from the foundation to the summary, one step per delivery", async () => {
    const plan = twoPagePlan({ buildSteps: undefined })
    const h = harness({ plan })
    h.deps.writers.write.mockImplementation((async (_kind: string, input: { path: string; onDelta(delta: string): void }) => {
      input.onDelta("export ")
      return { code: input.path === HOME ? homeCode : servicesCode, style: [] }
    }) as never)

    const steps = await h.runAll()
    // foundation, shell, 2 × (write, check, review), format, lint, types, tests, finish
    expect(steps).toBe(13)
    expect(h.state.status).toBe("ready")
    expect(h.state.pages.map((row) => [row.pageId, row.status, row.stage])).toEqual([
      ["home", "done", "done"],
      ["services", "done", "done"],
    ])
    expect(h.state.files.get(pageFilePath(plan.pages[0]))).toBe(homeCode)
    expect(h.deps.refund).not.toHaveBeenCalled()
    expect(h.ofType("site-message")).toHaveLength(1)
  })
})

describe("fix round 1", () => {
  const checking = (pages: Record<string, Partial<Row>>, build: Partial<SiteBuildRow> = {}) => {
    const plan = twoPagePlan()
    return harness({
      plan,
      pages: rows(plan, pages),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: servicesCode },
      ],
      build,
    })
  }

  it("starts counting VM waits again once a check runs", async () => {
    const h = checking({ home: { status: "generating", stage: "check" }, services: { status: "generating", stage: "check" } })
    const starting = () => {
      for (let n = 0; n < 4 * (VM_WAIT_MS / VM_POLL_MS + 1); n++) h.deps.runner.openForBuild.mockResolvedValueOnce("starting" as never)
    }
    starting()
    for (let wait = 1; wait <= 4; wait++) await h.step()
    expect(h.state.build.vmWaits).toBe(4)
    await h.step()
    expect(h.state.pages[0].stage).toBe("review")
    expect(h.state.build.vmWaits).toBe(0)
    await h.step()
    expect(h.state.pages[0].status).toBe("done")

    starting()
    for (let wait = 1; wait <= 4; wait++) await h.step()
    expect(h.state.build).toMatchObject({ vmWaits: 4, vmUnavailable: false })
  })

  it("starts counting VM waits again once a gate command runs, in the same update", async () => {
    const h = checking({ home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }, { vmWaits: 3 })
    await h.step()
    expect(h.deps.build.update).toHaveBeenCalledWith("b1", { gateStep: "format", vmWaits: 0 })
    h.state.build.vmWaits = 2
    h.deps.runGateStep.mockResolvedValueOnce({ ok: false, step: "lint", output: "x" } as never)
    await h.step()
    expect(h.deps.build.update).toHaveBeenLastCalledWith("b1", { gateFailure: { step: "lint", output: "x" }, vmWaits: 0 })
  })

  it("counts a wait, and no fix round, when a failed check leaves too little time for the fix", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const h = checking({ home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } })
      h.deps.checkPage.mockImplementationOnce((async () => {
        vi.setSystemTime(Date.now() + 250_000)
        return { ok: false, problem: "500" }
      }) as never)
      expect(await h.step()).toBe(true)
      expect(h.deps.writers.fix).not.toHaveBeenCalled()
      expect(h.state.pages[1]).toMatchObject({ stage: "check", fixRounds: 0 })
      expect(h.state.build.vmWaits).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("makes no stage-ending write once another execution has taken over", async () => {
    // Lost while the page is written: the abort reaches the writer.
    const writing = checking({ home: { status: "done", stage: "done" } })
    writing.deps.writers.write.mockImplementationOnce((async () => {
      writing.log.lose()
      throw new Error("This operation was aborted")
    }) as never)
    await expect(writing.step()).rejects.toThrow()
    expect(writing.deps.pages.save).not.toHaveBeenCalled()
    expect(writing.state.pages[1].status).toBe("generating")

    // Lost after the check: the flush before the save throws.
    const check = checking({ home: { status: "done", stage: "done" }, services: { status: "generating", stage: "check" } })
    check.deps.checkPage.mockImplementationOnce((async () => {
      check.log.lose()
      return { ok: true }
    }) as never)
    await expect(check.step()).rejects.toBeInstanceOf(BuildLostError)
    expect(check.deps.pages.set).not.toHaveBeenCalled()
    expect(check.deps.build.update).not.toHaveBeenCalled()

    // Lost during the review.
    const review = checking({ home: { status: "done", stage: "done" }, services: { status: "generating", stage: "review" } })
    review.deps.writers.review.mockImplementationOnce((async () => {
      review.log.lose()
      return []
    }) as never)
    await expect(review.step()).rejects.toBeInstanceOf(BuildLostError)
    expect(review.deps.pages.save).not.toHaveBeenCalled()

    // Lost during the gate.
    const gate = checking({ home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } })
    gate.deps.runGateStep.mockImplementationOnce((async () => {
      gate.log.lose()
      return { ok: true }
    }) as never)
    await expect(gate.step()).rejects.toBeInstanceOf(BuildLostError)
    expect(gate.deps.build.update).not.toHaveBeenCalled()

    // Lost before finish saves anything.
    const finish = checking({ home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }, { gatePassed: true })
    finish.log.lose()
    await expect(finish.step()).rejects.toBeInstanceOf(BuildLostError)
    expect(finish.deps.setProjectStatus).not.toHaveBeenCalled()
    expect(finish.deps.saveMessage).not.toHaveBeenCalled()
  })

  it("picks the same refund and summary when finish runs again after an interruption", async () => {
    const plan = twoPagePlan({ components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }] })
    const withImport = `import { BookingForm } from "@/components/booking/booking-form"\n${servicesCode}`
    const start = {
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: withImport },
        { path: BOOKING, content: "export function BookingForm() {}\n" },
      ],
      build: { gateRounds: 2, gateFailure: { step: "types" as const, output: `${SERVICES}(1,1): error TS2322` } },
    }
    const once = harness(start)
    once.deps.refund.mockResolvedValue(10)
    await once.step()

    const twice = harness(start)
    twice.deps.refund.mockResolvedValue(10)
    twice.deps.setProjectStatus.mockRejectedValueOnce(new Error("connection reset"))
    await expect(twice.step()).rejects.toThrow("connection reset")
    expect(twice.state.pages[1].status).toBe("failed")
    expect(await twice.step()).toBe(false)

    expect(twice.deps.refund).toHaveBeenCalledTimes(1)
    expect(twice.deps.refund).toHaveBeenCalledWith("b1")
    expect(twice.deps.saveMessage.mock.calls[0][1]).toBe(once.deps.saveMessage.mock.calls[0][1])
    expect(once.deps.refund).toHaveBeenCalledWith("b1")
  })

  it("finishes pages already at review when the VM becomes unavailable, unpolished, and fails the rest", async () => {
    const h = checking(
      { home: { status: "generating", stage: "review" }, services: { status: "generating", stage: "check" } },
      { vmUnavailable: true },
    )
    h.deps.writers.review.mockResolvedValue(["Tighten the hero"])
    expect(await h.step()).toBe(true)
    expect(h.deps.writers.write).not.toHaveBeenCalled()
    expect(h.state.pages[0]).toMatchObject({ status: "done", stage: "done" })
    expect(h.state.files.get(HOME)).toBe(homeCode)

    expect(await h.step()).toBe(false)
    expect(h.state.pages.map((row) => row.status)).toEqual(["done", "failed"])
    expect(h.deps.saveMessage.mock.calls[0][1]).toBe("I couldn't start your site to check its pages today. Try again later.")
  })

  it("says Writing only once code starts, so Designing shows until then", async () => {
    const h = checking({ home: { status: "done", stage: "done" } })
    await h.step()
    const shown = h.events
      .filter((event) => event.type === "status" || event.type === "site-writing" || event.type === "code-delta")
      .map((event) => (event.type === "status" ? (event as { key: string }).key : event.type))
    expect(shown).toEqual(["designingPage", "site-writing", "writingPage", "code-delta", "site-writing"])
  })

  it("asks for the design fixes after the current code, keeping placeholder images", async () => {
    const withPlaceholder = `${servicesCode}// <Image src="${SITE_IMAGE_PLACEHOLDER}" alt="" />\n`
    const plan = twoPagePlan()
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "generating", stage: "review" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: withPlaceholder },
      ],
    })
    h.deps.writers.review.mockResolvedValue(["Use the numbered FeatureGrid variant"])
    await h.step()
    const prompt = (h.deps.writers.write.mock.calls[0][1] as unknown as { prompt: string }).prompt
    expect(prompt).not.toContain("Write the complete file now.")
    const order = ["# Build this page", withPlaceholder, "- Use the numbered FeatureGrid variant", "Keep every image src exactly as it is", "Rewrite the complete file"]
    const at = order.map((part) => prompt.indexOf(part))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(prompt.trimEnd().endsWith("Reply with only the file.")).toBe(true)
  })
})

describe("the blame for a failed gate", () => {
  const unused = () => {
    const plan = twoPagePlan({ components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }] })
    return harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: servicesCode },
        { path: BOOKING, content: "export function BookingForm() {}\n" },
      ],
      build: { gateRounds: 2, gateFailure: { step: "lint", output: `${BOOKING}:1:1 lint/style/useConst` } },
    })
  }

  it("refunds the whole build when the output names only a component no page imports", async () => {
    const h = unused()
    h.deps.refund.mockResolvedValue(20)
    expect(await h.step()).toBe(false)
    expect(h.deps.refund).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledWith("b1", { all: true })
    expect(h.state.pages.map((row) => row.status)).toEqual(["done", "done"])
    expect(h.deps.saveMessage.mock.calls[0][1]).toBe(
      'The pages are written, but the site\'s code check still fails. I returned the 20 credits for what didn\'t finish. Say "try again" and I\'ll fix it.',
    )
  })

  it("saves which pages are to blame before failing any, and keeps to it when finish runs again", async () => {
    const plan = twoPagePlan({ components: [{ name: "BookingForm", feature: "booking", purpose: "Books" }] })
    const withImport = `import { BookingForm } from "@/components/booking/booking-form"\n${servicesCode}`
    const h = harness({
      plan,
      pages: rows(plan, { home: { status: "done", stage: "done" }, services: { status: "done", stage: "done" } }),
      files: [
        { path: HOME, content: homeCode },
        { path: SERVICES, content: withImport },
        { path: BOOKING, content: "export function BookingForm() {}\n" },
      ],
      build: { gateRounds: 2, gateFailure: { step: "types", output: `${BOOKING}(1,1): error TS7006` } },
    })
    h.deps.setProjectStatus.mockRejectedValueOnce(new Error("connection reset"))
    await expect(h.step()).rejects.toThrow("connection reset")
    expect(h.state.build.gateFailure).toEqual({ step: "types", output: `${BOOKING}(1,1): error TS7006`, blamedPageIds: ["services"] })
    expect(h.deps.build.update.mock.invocationCallOrder[0]).toBeLessThan(h.deps.pages.save.mock.invocationCallOrder[0])

    // The component's importer is gone now, but the saved blame still decides.
    expect(await h.step()).toBe(false)
    expect(h.deps.pages.save).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledTimes(1)
    expect(h.deps.refund).toHaveBeenCalledWith("b1")
  })

  it("keeps a whole refund when finish runs again after an interruption", async () => {
    const h = unused()
    h.deps.saveMessage.mockRejectedValueOnce(new Error("connection reset"))
    await expect(h.step()).rejects.toThrow("connection reset")
    expect(h.state.build.gateFailure?.blamedPageIds).toEqual([])
    expect(await h.step()).toBe(false)
    expect(h.deps.refund.mock.calls).toEqual([
      ["b1", { all: true }],
      ["b1", { all: true }],
    ])
  })
})
