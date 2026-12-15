import { describe, expect, it } from "vitest"

import { MAX_GATE_FIX_ROUNDS, nextSiteStep, type SiteBuildSnapshot } from "@/lib/agent/web/build-step"
import { siteComponentPath, type GateFailure, type SiteBuildSteps, type SiteComponent, type SitePendingChanges } from "@/lib/site-protocol"

import { sitePlanFixture } from "./fixtures"

type Page = SiteBuildSnapshot["pages"][number]

const done = (pageId: string, position = 0): Page => ({ pageId, position, status: "done", stage: "done", fixRounds: 0 })
const pend = (pageId: string, stage: Page["stage"], fixRounds: number, position = 1): Page => ({
  pageId,
  position,
  status: "pending",
  stage,
  fixRounds,
})
const failed = (pageId: string, position = 0): Page => ({ pageId, position, status: "failed", stage: "check", fixRounds: 2 })
const f: GateFailure = { step: "types", output: "error TS2322" }

function snap(
  extra: {
    buildSteps?: SiteBuildSteps
    components?: SiteComponent[]
    files?: string[]
    pages?: Page[]
    build?: Partial<SiteBuildSnapshot["build"]>
  } = {},
): SiteBuildSnapshot {
  const components = extra.components ?? []
  return {
    plan: {
      ...sitePlanFixture(),
      buildSteps: "buildSteps" in extra ? extra.buildSteps : { foundation: true, shell: true },
      components,
    },
    pages: extra.pages ?? [],
    filePaths: new Set(extra.files ?? components.map(siteComponentPath)),
    serverRows: [],
    build: { gateRounds: 0, gatePassed: false, gateFailure: null, vmUnavailable: false, gateStep: null, ...extra.build },
  }
}

describe("nextSiteStep", () => {
  it("lays the foundation, then the shell", () => {
    expect(nextSiteStep(snap({ buildSteps: undefined }))).toEqual({ kind: "foundation" })
    expect(nextSiteStep(snap({ buildSteps: { foundation: true, shell: false } }))).toEqual({ kind: "shell" })
  })

  it("writes each component that has no file, before any page", () => {
    const components = [
      { name: "BookingForm", feature: "booking", purpose: "Books" },
      { name: "ContactForm", feature: "contact", purpose: "Asks" },
    ]
    expect(nextSiteStep(snap({ components, files: [], pages: [pend("home", "write", 0)] }))).toEqual({ kind: "component", name: "BookingForm" })
    expect(nextSiteStep(snap({ components, files: [siteComponentPath(components[0])] }))).toEqual({ kind: "component", name: "ContactForm" })
  })

  it("carries on with the first waiting page at its stage", () => {
    expect(nextSiteStep(snap({ pages: [done("home"), pend("services", "check", 1)] }))).toEqual({ kind: "page", pageId: "services", stage: "check" })
    expect(nextSiteStep(snap({ pages: [pend("services", "review", 0, 1), pend("home", "write", 0, 0)] }))).toEqual({
      kind: "page",
      pageId: "home",
      stage: "write",
    })
    expect(nextSiteStep(snap({ pages: [{ ...pend("home", "write", 0, 0), status: "generating" }] }))).toEqual({
      kind: "page",
      pageId: "home",
      stage: "write",
    })
  })

  it("runs the gate once a page is done, fixes what it found, and finishes after its rounds", () => {
    expect(nextSiteStep(snap({ pages: [done("home")], build: { gateFailure: null } }))).toEqual({ kind: "gate" })
    expect(nextSiteStep(snap({ pages: [done("home")], build: { gateFailure: null, gateStep: "lint" } }))).toEqual({ kind: "gate" })
    expect(nextSiteStep(snap({ pages: [done("home")], build: { gateFailure: f, gateRounds: 1 } }))).toEqual({ kind: "gate-fix" })
    expect(nextSiteStep(snap({ pages: [done("home")], build: { gateFailure: f, gateRounds: MAX_GATE_FIX_ROUNDS } }))).toEqual({ kind: "finish" })
    expect(nextSiteStep(snap({ pages: [done("home")], build: { gatePassed: true } }))).toEqual({ kind: "finish" })
  })

  it("finishes when the VM is unavailable, or no page was built", () => {
    expect(nextSiteStep(snap({ pages: [pend("home", "check", 0)], build: { vmUnavailable: true } }))).toEqual({ kind: "finish" })
    expect(nextSiteStep(snap({ pages: [done("home")], build: { vmUnavailable: true } }))).toEqual({ kind: "finish" })
  })

  it("still finishes the pages already at review when the VM is unavailable", () => {
    expect(nextSiteStep(snap({ pages: [pend("home", "check", 0, 0), pend("services", "review", 0, 1)], build: { vmUnavailable: true } }))).toEqual({
      kind: "page",
      pageId: "services",
      stage: "review",
    })
    expect(nextSiteStep(snap({ pages: [pend("home", "write", 0, 0)], build: { vmUnavailable: true } }))).toEqual({ kind: "finish" })
    expect(nextSiteStep(snap({ pages: [failed("home")] }))).toEqual({ kind: "finish" })
  })
})

describe("nextSiteStep in a round of changes", () => {
  const card = { name: "Card", feature: "shared", purpose: "A card" }
  const entry = { purpose: "A card", request: "Round the corners" }
  const changes = (extra: Partial<SitePendingChanges> = {}): SitePendingChanges => ({ edits: {}, added: [], updated: [], removed: [], ...extra })
  const withChanges = (pendingChanges: SitePendingChanges, pages: Page[], build: Partial<SiteBuildSnapshot["build"]> = {}): SiteBuildSnapshot => {
    const base = snap({ components: [card], pages, build: { buildId: "b1", ...build } })
    return { ...base, plan: { ...base.plan, pendingChanges } }
  }

  it("changes each component first, one per step, at its stage", () => {
    const rows = [done("home", 0), pend("services", "write", 0, 1)]
    expect(nextSiteStep(withChanges(changes({ components: { Card: entry }, edits: { services: "y" } }), rows))).toEqual({
      kind: "component-edit",
      name: "Card",
      stage: "write",
    })
    const written = { ...entry, rewrite: { previousCode: "old", checked: [], fixRounds: 0 } }
    expect(nextSiteStep(withChanges(changes({ components: { Card: written } }), rows))).toEqual({ kind: "component-edit", name: "Card", stage: "check" })
  })

  it("skips a component change that already failed in this build, but tries it again in the next", () => {
    const failedHere = { ...entry, failedBuild: "b1" }
    const rows = [done("home", 0), pend("services", "write", 0, 1)]
    expect(nextSiteStep(withChanges(changes({ components: { Card: failedHere } }), rows))).toEqual({ kind: "page", pageId: "services", stage: "write" })
    expect(nextSiteStep(withChanges(changes({ components: { Card: failedHere } }), rows, { buildId: "b2" }))).toEqual({
      kind: "component-edit",
      name: "Card",
      stage: "write",
    })
  })

  it("then rebuilds the edited and new pages by position, then runs the gate and finishes", () => {
    expect(nextSiteStep(withChanges(changes({ edits: { services: "y" } }), [done("home", 0), pend("services", "write", 0, 1)]))).toEqual({
      kind: "page",
      pageId: "services",
      stage: "write",
    })
    expect(nextSiteStep(withChanges(changes(), [done("home", 0), done("services", 1), pend("faq", "check", 1, 2)]))).toEqual({
      kind: "page",
      pageId: "faq",
      stage: "check",
    })
    const doneRows = [done("home", 0), done("services", 1)]
    expect(nextSiteStep(withChanges(changes(), doneRows))).toEqual({ kind: "gate" })
    expect(nextSiteStep(withChanges(changes(), doneRows, { gatePassed: true }))).toEqual({ kind: "finish" })
  })
})
