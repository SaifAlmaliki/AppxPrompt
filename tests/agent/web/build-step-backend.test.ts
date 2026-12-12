// A finished website build brings its CloudHike backend up to date, as a finished mobile build does: in a step of its
// own, only when nothing failed, and never failing the build when the setup does.

import { describe, expect, it, vi } from "vitest"

import type { Project } from "@/db"
import type { AgentEvent } from "@/lib/agent-protocol"
import type { BuildLog } from "@/lib/agent/builds"
import type { SiteBuildRow } from "@/lib/agent/web/build-state"
import { createSiteBuildStep, type SiteBuildDeps } from "@/lib/agent/web/build-step"
import type { SitePageRow } from "@/lib/agent/web/pages-store"
import type { SiteFile } from "@/lib/generated-site/files"
import { translatorFor } from "@/lib/i18n/server"
import type { SitePendingChanges, SitePlan } from "@/lib/site-protocol"

import { rowsFrom, sitePlanFixture } from "./fixtures"

const HOME = "app/(marketing)/page.tsx"
const SERVICES = "app/(marketing)/services/page.tsx"
const homeCode = "export default function HomePage() {\n  return <main>Home</main>\n}\n"
const servicesCode = "export default function ServicesPage() {\n  return <main>Treatments</main>\n}\n"

const en = translatorFor("en", "agentMessages")
const ar = translatorFor("ar", "agentMessages")
const BACKEND = { apiPath: "/api/apps/p1", authUrl: null, authKey: null, services: ["postgres" as const] }

type Row = SitePageRow

/** A two-page site whose pages are built and whose gate passed, so its next step is the finish. */
function harness(
  start: { plan?: Partial<SitePlan>; pages?: Record<string, Partial<Row>>; build?: Partial<SiteBuildRow>; linked?: boolean; chatLanguage?: "en" | "ar" } = {},
) {
  const base = sitePlanFixture()
  const state = {
    plan: { ...base, pages: base.pages.slice(0, 2), buildSteps: { foundation: true, shell: true }, ...start.plan } as SitePlan,
    pages: [] as Row[],
    files: new Map([
      [HOME, homeCode],
      [SERVICES, servicesCode],
    ]),
    build: { buildId: "b1", gateRounds: 0, gatePassed: true, gateStep: "tests", gateFailure: null, vmWaits: 0, vmUnavailable: false, ...start.build } as SiteBuildRow,
    status: "building" as string,
    pending: undefined as SitePendingChanges | null | undefined,
  }
  state.pages = rowsFrom(state.plan).map((row) => ({ ...row, status: "done", stage: "done", ...start.pages?.[row.pageId] }))
  const events: AgentEvent[] = []

  const deps = {
    pages: {
      list: vi.fn(async () => state.pages.map((row) => ({ ...row }))),
      set: vi.fn(),
      failWaiting: vi.fn(async () => []),
      save: vi.fn(async (_projectId: string, pageId: string, changes: Partial<Row>) => {
        const index = state.pages.findIndex((row) => row.pageId === pageId)
        state.pages[index] = { ...state.pages[index], ...changes }
        return { ...state.pages[index] }
      }),
    },
    files: {
      list: vi.fn(async () => [...state.files].map(([path, content]): SiteFile => ({ path, content }))),
      put: vi.fn(),
      remove: vi.fn(async () => {}),
    },
    saveComponent: vi.fn(),
    build: {
      get: vi.fn(async () => ({ ...state.build })),
      update: vi.fn(async (_buildId: string, changes: Partial<SiteBuildRow>) => void Object.assign(state.build, changes)),
    },
    mergePlan: vi.fn(async (_projectId: string, changes: Partial<SitePlan>) => (state.plan = { ...state.plan, ...changes })),
    setProjectStatus: vi.fn(async (_projectId: string, status: string) => void (state.status = status)),
    saveMessage: vi.fn(async (_projectId: string, content: string, _handled: boolean, pending?: SitePendingChanges | null) => {
      state.pending = pending
      return { id: "m1", role: "assistant" as const, content, plan: null }
    }),
    runner: { openForBuild: vi.fn(async () => "running" as const), sync: vi.fn(async () => true), exec: vi.fn() },
    checkPage: vi.fn(),
    runGateStep: vi.fn(),
    writers: { foundation: vi.fn(), write: vi.fn(), fix: vi.fn(), review: vi.fn() },
    fillImages: vi.fn(),
    refund: vi.fn(async () => 0),
    backend: {
      isLinked: vi.fn(async () => start.linked ?? false),
      setUp: vi.fn(async (_project: Project, opts: { emit(event: AgentEvent): void }) => {
        state.plan = { ...state.plan, backend: BACKEND }
        opts.emit({ type: "site-plan", plan: state.plan })
        return { ok: true as const, plan: state.plan, services: [] }
      }),
    },
    sleep: vi.fn(async () => {}),
    now: () => 0,
  }

  const log = { buildId: "b1", signal: new AbortController().signal, emit: (event: AgentEvent) => events.push(event), flush: vi.fn(async () => {}) }
  const project = () => ({ id: "p1", userId: 7, platform: "web", status: "building", chatLanguage: start.chatLanguage ?? "en", plan: state.plan }) as unknown as Project
  const step = () => createSiteBuildStep(deps as unknown as SiteBuildDeps)(log as unknown as BuildLog, project())
  const message = () => deps.saveMessage.mock.calls.at(-1)?.[1] as string | undefined
  return { state, deps, events, step, message }
}

const settingUp = { type: "status", key: "settingUpBackend" }

describe("a finished website build's backend", () => {
  it("sets the backend up in a step of its own after a clean website build", async () => {
    const h = harness({ linked: true })

    expect(await h.step()).toBe(true)
    expect(h.events).toContainEqual(settingUp)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.deps.setProjectStatus).not.toHaveBeenCalled()
    expect(h.deps.saveMessage).not.toHaveBeenCalled()

    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).toHaveBeenCalledTimes(1)
    expect(h.deps.backend.setUp.mock.calls[0][0]).toMatchObject({ id: "p1" })
    // What the setup emits reaches the build's log.
    expect(h.events).toContainEqual({ type: "site-plan", plan: expect.objectContaining({ backend: BACKEND }) })
    expect(h.state.status).toBe("ready")
    expect(h.message()).toBe(
      `${en("siteReady", { siteName: "Harbour Physio", count: 2, names: "Home and Treatments" })} ${en("backendSynced")}`,
    )
    expect(h.deps.saveMessage.mock.calls[0][2]).toBe(true)
    expect(h.deps.refund).not.toHaveBeenCalled()
  })

  it("keeps what's built in the plan when it notes the setup's step", async () => {
    const h = harness({ linked: true })
    expect(await h.step()).toBe(true)
    expect(h.state.plan.buildSteps).toEqual({ foundation: true, shell: true, backendBuild: "b1" })
    expect(h.events).toContainEqual({ type: "site-plan", plan: h.state.plan })
  })

  it("keeps every build step the plan already notes when it adds the setup's", async () => {
    const steps = { foundation: true, shell: true, laterStep: "kept" } as never
    const h = harness({ linked: true, plan: { buildSteps: steps } })
    expect(await h.step()).toBe(true)
    expect(h.state.plan.buildSteps).toEqual({ foundation: true, shell: true, laterStep: "kept", backendBuild: "b1" })
  })

  it("logs a setup that throws as failing at the end of its build", async () => {
    const h = harness({ linked: true })
    const errors = vi.spyOn(console, "error").mockImplementationOnce(() => {})
    h.deps.backend.setUp.mockRejectedValueOnce(new Error("connection reset"))
    await h.step()
    await h.step()
    expect(errors.mock.calls[0][0]).toBe("Setting up the backend of p1 at the end of its build failed")
  })

  it("gives each build's setup a step of its own, whatever an earlier build noted", async () => {
    const h = harness({ linked: true, plan: { buildSteps: { foundation: true, shell: true, backendBuild: "an-earlier-build" } } })
    expect(await h.step()).toBe(true)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).toHaveBeenCalledTimes(1)
  })

  it("sets the backend up again when the setup's step is retried", async () => {
    const h = harness({ linked: true, plan: { buildSteps: { foundation: true, shell: true, backendBuild: "b1" } } })
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).toHaveBeenCalledTimes(1)
    expect(h.state.status).toBe("ready")
  })

  it("says which unique checks the setup left off, as existing records repeat their values", async () => {
    const h = harness({ linked: true })
    h.deps.backend.setUp.mockResolvedValueOnce({ ok: true, plan: h.state.plan, services: [], skippedUnique: ["bookings.slot"] } as never)
    expect(await h.step()).toBe(true)
    expect(await h.step()).toBe(false)
    expect(h.message()).toBe(
      `${en("siteReady", { siteName: "Harbour Physio", count: 2, names: "Home and Treatments" })} ${en("backendSynced")} ${en("siteBackendUniqueSkipped", { fields: "bookings.slot" })}`,
    )
  })

  it("says the setup failed but still finishes ready", async () => {
    const h = harness({ linked: true })
    h.deps.backend.setUp.mockResolvedValueOnce({ ok: false, message: "CloudHike is busy." } as never)
    expect(await h.step()).toBe(true)
    expect(await h.step()).toBe(false)
    expect(h.state.status).toBe("ready")
    expect(h.message()).toContain(en("backendFailed", { message: "CloudHike is busy." }))
    expect(h.deps.refund).not.toHaveBeenCalled()
  })

  it("never fails the build when the setup throws", async () => {
    const h = harness({ linked: true })
    vi.spyOn(console, "error").mockImplementationOnce(() => {})
    h.deps.backend.setUp.mockRejectedValueOnce(new Error("connection reset"))
    expect(await h.step()).toBe(true)
    expect(await h.step()).toBe(false)
    expect(h.state.status).toBe("ready")
    expect(h.message()).toContain(en("backendFailed", { message: translatorFor("en", "errors")("backendSetupFailed") }))
  })

  it("skips the backend after a failed build", async () => {
    const h = harness({ linked: true, pages: { services: { status: "failed" } } })
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.events).not.toContainEqual(settingUp)
    expect(h.state.status).toBe("failed")
    expect(h.message()).not.toContain(en("backendLocal"))
  })

  it("skips the backend when the quality gate still fails", async () => {
    const h = harness({ linked: true, build: { gatePassed: false, gateRounds: 2, gateFailure: { step: "lint", output: "lib/x.ts: error", blamedPageIds: [] } } })
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.state.status).toBe("failed")
  })

  it("leaves a site without CloudHike on the local provider", async () => {
    const h = harness({ linked: false })
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.events).not.toContainEqual(settingUp)
    expect(h.state.status).toBe("ready")
    expect(h.message()).toBe(
      `${en("siteReady", { siteName: "Harbour Physio", count: 2, names: "Home and Treatments" })} ${en("siteBackendLocal")}`,
    )
    // A website's data is in the visitor's browser, not on a device as an app's is.
    expect(h.message()).not.toContain(en("backendLocal"))
  })

  it("says a website's local data is in the browser, in Arabic too", async () => {
    const h = harness({ linked: false, chatLanguage: "ar" })
    await h.step()
    expect(h.message()).toContain(ar("siteBackendLocal"))
    expect(h.message()).not.toContain(ar("backendLocal"))
  })

  describe("a brochure site with no collections", () => {
    const brochure = { collections: [] }
    const ready = en("siteReady", { siteName: "Harbour Physio", count: 2, names: "Home and Treatments" })

    it("gets no backend sentence without CloudHike", async () => {
      const h = harness({ linked: false, plan: brochure })
      expect(await h.step()).toBe(false)
      expect(h.message()).toBe(ready)
    })

    it("gets no backend sentence with a backend in its plan", async () => {
      const h = harness({ linked: false, plan: { ...brochure, backend: BACKEND } })
      await h.step()
      expect(h.message()).toBe(ready)
    })

    it("gets no backend sentence after its setup, whether it worked or not", async () => {
      for (const result of [{ ok: true }, { ok: false, message: "CloudHike is busy." }]) {
        const h = harness({ linked: true, plan: brochure })
        h.deps.backend.setUp.mockResolvedValueOnce(result as never)
        expect(await h.step()).toBe(true)
        expect(await h.step()).toBe(false)
        expect(h.state.status).toBe("ready")
        expect(h.message()).toBe(ready)
      }
    })

    it("gets no backend sentence after a round of changes", async () => {
      const h = harness({
        linked: true,
        plan: { ...brochure, pendingChanges: { edits: {}, built: { services: "Add prices" }, added: [], updated: ["Treatments"], removed: [] } },
      })
      await h.step()
      await h.step()
      expect(h.message()).not.toContain(en("backendSynced"))
    })
  })

  it("says the data is in CloudHike when the plan has a backend the account no longer links", async () => {
    const h = harness({ linked: false, plan: { backend: BACKEND } })
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.message()).toContain(en("backendCloud"))
  })

  it("speaks the chat's language", async () => {
    const h = harness({ linked: true, chatLanguage: "ar" })
    await h.step()
    await h.step()
    expect(h.message()).toContain(ar("backendSynced"))
  })
})

describe("a finished round of changes' backend", () => {
  const changes = (extra: Partial<SitePendingChanges> = {}): Partial<SitePlan> => ({
    pendingChanges: { edits: {}, built: { services: "Add prices" }, added: [], updated: ["Treatments"], removed: [], ...extra },
  })

  it("sets the backend up in a step of its own after a clean round", async () => {
    const h = harness({ linked: true, plan: changes() })
    expect(await h.step()).toBe(true)
    expect(h.events).toContainEqual(settingUp)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.deps.saveMessage).not.toHaveBeenCalled()

    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).toHaveBeenCalledTimes(1)
    expect(h.state.status).toBe("ready")
    expect(h.message()).toMatch(new RegExp(`${en("backendSynced").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`))
    expect(h.state.pending).toBeNull()
  })

  it("skips the backend after a round that failed", async () => {
    const h = harness({ linked: true, plan: changes({ edits: { services: "Add prices" } }) })
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.state.status).toBe("failed")
  })

  it("says nothing of the backend without CloudHike, as on mobile", async () => {
    const h = harness({ linked: false, plan: changes() })
    expect(await h.step()).toBe(false)
    expect(h.deps.backend.setUp).not.toHaveBeenCalled()
    expect(h.message()).not.toContain(en("backendLocal"))
    expect(h.state.status).toBe("ready")
  })
})
