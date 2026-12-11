import { describe, expect, it } from "vitest"

import { applySiteElementEdits, type SiteElementEdit } from "@/lib/site-element-source"
import {
  addSiteEdit,
  afterSiteSave,
  canEditAt,
  componentDisplayName,
  nextSiteSave,
  openSiteFile,
  scaledSiteRect,
  siteRejectionKey,
  siteSaveFailure,
} from "@/lib/site-edit-state"
import { sourceVersion } from "@/lib/site-inspector-protocol"
import ar from "@/messages/ar.json"
import en from "@/messages/en.json"

const B = `export default function Home() {
  return (
    <section className="py-8">
      <h1 className="text-4xl">Hello</h1>
    </section>
  )
}
`
const S = "app/(marketing)/page.tsx:3:section"
const S2 = "app/(marketing)/page.tsx:4:h1"
const C = B.replace('className="py-8"', 'className="py-8 px-6 text-primary"')
const C2 = C.replace(">Hello<", ">New<")

const apply = (code: string, edits: SiteElementEdit[]) => applySiteElementEdits(code, edits)

describe("site edit state", () => {
  it("saves edits made during a save on top of the stored code, then settles on what the server returns", () => {
    let f = openSiteFile(B)
    expect(canEditAt(f, sourceVersion(B))).toBe(true)
    expect(canEditAt(f, sourceVersion(C))).toBe(false)
    f = addSiteEdit(f, { source: S, classes: { px: "px-6" } })
    f = addSiteEdit(f, { source: S, classes: { "text-color": "text-primary" } })
    expect(f.edits[S].classes).toEqual({ px: "px-6", "text-color": "text-primary" })
    const save = nextSiteSave(f, apply)!
    expect(save.previous).toBe(B)
    const during = addSiteEdit(f, { source: S2, text: "New" }) // typed while saving
    const after = afterSiteSave(during, save.sent, C)
    expect(after.base).toBe(B)
    expect(after.saved).toBe(C)
    expect(Object.keys(after.edits)).toEqual([S, S2])
    expect(nextSiteSave(after, apply)!.previous).toBe(C) // the follow-up save builds on the stored code
    const settled = afterSiteSave(after, after.edits, C2)
    expect(settled).toEqual(openSiteFile(C2))
    expect(canEditAt(settled, sourceVersion(C))).toBe(false)
    expect(nextSiteSave(openSiteFile(B), apply)).toBeNull()
  })

  it("can edit anywhere before a file is open", () => {
    expect(canEditAt(undefined, "deadbeef")).toBe(true)
  })

  it("writes every edit into the base, and sends what it wrote from", () => {
    const f = addSiteEdit(addSiteEdit(openSiteFile(B), { source: S, classes: { px: "px-6" } }), { source: S2, text: "New" })
    const save = nextSiteSave(f, apply)!
    expect(save.code).toBe(apply(B, Object.values(f.edits)))
    expect(save.code).toContain(">New<")
    expect(save.sent).toBe(f.edits)
  })

  it("settles when the edits sent are the same, even as another object", () => {
    const f = addSiteEdit(openSiteFile(B), { source: S2, text: "New" })
    const sent = JSON.parse(JSON.stringify(f.edits)) as typeof f.edits
    expect(afterSiteSave(f, sent, C2)).toEqual(openSiteFile(C2))
  })

  it("merges props by name and the image by field", () => {
    const hero = "app/(marketing)/page.tsx:9:HeroSplit"
    let f = addSiteEdit(openSiteFile(B), { source: hero, props: { title: "A" }, image: { src: "https://x.test/a.jpg" } })
    f = addSiteEdit(f, { source: hero, props: { lede: "B" }, image: { alt: "A view" } })
    expect(f.edits[hero]).toEqual({ source: hero, props: { title: "A", lede: "B" }, image: { src: "https://x.test/a.jpg", alt: "A view" } })
  })

  it("merges list edits by prop, item and field", () => {
    const faq = "app/(marketing)/page.tsx:9:Faq"
    let f = addSiteEdit(openSiteFile(B), { source: faq, lists: { items: { 0: { question: "A" } } } })
    f = addSiteEdit(f, { source: faq, lists: { items: { 0: { answer: "B" }, 1: { question: "C" } } } })
    f = addSiteEdit(f, { source: faq, props: { title: "T" }, lists: { items: { 0: { question: "A2" } }, other: { 0: { name: "D" } } } })
    expect(f.edits[faq]).toEqual({ source: faq, props: { title: "T" }, lists: { items: { 0: { question: "A2", answer: "B" }, 1: { question: "C" } }, other: { 0: { name: "D" } } } })
  })

  it("drops a pending side when its axis is set, and keeps a side set after the axis", () => {
    let f = addSiteEdit(openSiteFile(B), { source: S, classes: { ps: "ps-4", pe: "pe-2", pt: "pt-2" } })
    f = addSiteEdit(f, { source: S, classes: { px: "px-6" } })
    expect(f.edits[S].classes).toEqual({ pt: "pt-2", px: "px-6" })
    f = addSiteEdit(f, { source: S, classes: { py: "py-4" } })
    expect(f.edits[S].classes).toEqual({ px: "px-6", py: "py-4" })
    f = addSiteEdit(f, { source: S, classes: { ps: "ps-8" } })
    expect(f.edits[S].classes).toEqual({ px: "px-6", py: "py-4", ps: "ps-8" })
    // Clearing an axis says nothing about its sides.
    f = addSiteEdit(f, { source: S, classes: { px: null } })
    expect(f.edits[S].classes).toEqual({ px: null, py: "py-4", ps: "ps-8" })
  })

  it("leaves the file as it was when an edit changes nothing", () => {
    const f = openSiteFile(B)
    expect(addSiteEdit(f, { source: S })).toEqual({ ...f, edits: { [S]: { source: S } } })
    expect(f.edits).toEqual({})
  })
})

describe("scaledSiteRect", () => {
  it("draws the frame's CSS pixels at the frame's scale", () => {
    expect(scaledSiteRect({ x: 100, y: 40, width: 200, height: 20 }, 0.5)).toEqual({ x: 50, y: 20, width: 100, height: 10 })
    expect(scaledSiteRect({ x: -10, y: 0, width: 0, height: 0 }, 1)).toEqual({ x: -10, y: 0, width: 0, height: 0 })
  })
})

describe("siteSaveFailure", () => {
  it("reads why a save was refused from the answer's reason", () => {
    expect(siteSaveFailure(409, { reason: "agentBusyEdit" })).toBe("busy")
    expect(siteSaveFailure(409, { reason: "fileChanged" })).toBe("changed")
    expect(siteSaveFailure(422, { reason: "editRejected" })).toBe("rejected")
    expect(siteSaveFailure(503, { reason: "sitePreviewNeededToSave" })).toBe("preview")
    expect(siteSaveFailure(400, { reason: "fileTooBigToSave" })).toBe("tooBig")
  })

  it("falls back on the status, and calls anything else a failure", () => {
    expect(siteSaveFailure(503, null)).toBe("preview")
    expect(siteSaveFailure(409, {})).toBe("failed")
    expect(siteSaveFailure(500, { reason: "saveEditFailed" })).toBe("failed")
    expect(siteSaveFailure(null, null)).toBe("offline")
  })
})

describe("siteRejectionKey", () => {
  it("words a refused edit for the owner by its rejection, never by the checker's own words", () => {
    expect(siteRejectionKey({ rejection: "stamped", problem: "It has data-af-source…" })).toBe("rejectedStamped")
    expect(siteRejectionKey({ rejection: "parse", problem: "It doesn't parse…" })).toBe("rejectedBroken")
    expect(siteRejectionKey({ rejection: "image", problem: "3: The image…" })).toBe("rejectedImage")
    expect(siteRejectionKey({ rejection: "fatal", problem: "It imports left-pad…" })).toBe("rejected")
  })

  it("falls back on the generic words for anything else", () => {
    expect(siteRejectionKey({ problem: "It doesn't parse" })).toBe("rejected")
    expect(siteRejectionKey({ rejection: "toString" })).toBe("rejected")
    expect(siteRejectionKey(null)).toBe("rejected")
  })

  it("has the words in English and Arabic, without a bare # in the Arabic", () => {
    const keys = ["rejected", "rejectedBroken", "rejectedStamped", "rejectedImage"]
    for (const messages of [en, ar]) {
      const problems = messages.workspace.site.editor.saveProblems as Record<string, string>
      for (const key of keys) expect(problems[key], key).toMatch(/\S/)
    }
    for (const key of keys) expect((ar.workspace.site.editor.saveProblems as Record<string, string>)[key]).not.toContain("#")
  })
})

describe("componentDisplayName", () => {
  it("reads a component's name as words", () => {
    expect(componentDisplayName("HeroSplit")).toBe("Hero split")
    expect(componentDisplayName("CtaBand")).toBe("Cta band")
    expect(componentDisplayName("FAQList")).toBe("FAQ list")
    expect(componentDisplayName("Faq")).toBe("Faq")
  })
})
