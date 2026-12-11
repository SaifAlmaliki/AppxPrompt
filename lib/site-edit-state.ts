// What the website workspace keeps of the owner's hand edits, file by file, as they go to the server. Pure and
// client-safe. Only types come from lib/site-element-source.ts, which the editor loads on demand.

import type { SiteRect } from "@/lib/site-inspector-protocol"
import { sourceVersion } from "@/lib/site-inspector-protocol"
import type { SiteElementEdit } from "@/lib/site-element-source"

/**
 * A file with edits made by hand. The preview runs `base`, whose lines its stamps name, until a save settles; each
 * save writes every edit into `base` again. `saved` is what the server has.
 */
export type SiteEditedFile = { base: string; baseVersion: string; saved: string; edits: Record<string, SiteElementEdit> }

export function openSiteFile(code: string): SiteEditedFile {
  return { base: code, baseVersion: sourceVersion(code), saved: code, edits: {} }
}

/** Whether an element the preview drew from code at `version` can be edited: true when no file is open yet. */
export function canEditAt(file: SiteEditedFile | undefined, version: string): boolean {
  return file === undefined || version === file.baseVersion
}

/** Setting an axis clears its sides in the code, so a side still waiting to be sent would win over it there. */
const SIDES: Record<string, string[]> = { px: ["ps", "pe"], py: ["pt", "pb"] }

function mergeEdit(current: SiteElementEdit | undefined, edit: SiteElementEdit): SiteElementEdit {
  const merged: SiteElementEdit = { ...current, source: edit.source }
  if (edit.text !== undefined) merged.text = edit.text
  if (edit.src !== undefined) merged.src = edit.src
  if (edit.alt !== undefined) merged.alt = edit.alt
  if (edit.classes) {
    const classes: Record<string, string | null | undefined> = { ...current?.classes }
    for (const [group, value] of Object.entries(edit.classes)) {
      if (value !== null) for (const side of SIDES[group] ?? []) delete classes[side]
      // Set again, so it's last: the order classes were set in is the order they're written.
      delete classes[group]
      classes[group] = value
    }
    merged.classes = classes as SiteElementEdit["classes"]
  }
  if (edit.props) merged.props = { ...current?.props, ...edit.props }
  if (edit.image) merged.image = { ...current?.image, ...edit.image }
  if (edit.lists) merged.lists = mergeSiteLists(current?.lists, edit.lists)
  return merged
}

type SiteListEdits = NonNullable<SiteElementEdit["lists"]>

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

/** List edits merged by list, item and field, the later winning. Anything but objects is left out. */
export function mergeSiteLists(a: SiteListEdits | undefined, b: SiteListEdits | undefined): SiteListEdits {
  // Maps, so a key such as "__proto__" is only ever a key.
  const merged = new Map<string, Map<string, Record<string, unknown>>>()
  for (const edit of [a, b]) {
    if (!isRecord(edit)) continue
    for (const [prop, items] of Object.entries(edit)) {
      if (!isRecord(items)) continue
      const byIndex = merged.get(prop) ?? new Map<string, Record<string, unknown>>()
      merged.set(prop, byIndex)
      for (const [index, fields] of Object.entries(items)) if (isRecord(fields)) byIndex.set(index, { ...byIndex.get(index), ...fields })
    }
  }
  return Object.fromEntries([...merged].map(([prop, byIndex]) => [prop, Object.fromEntries(byIndex)])) as SiteListEdits
}

/** The file with `edit` merged into its element's: classes by group, props by name, the image by field. */
export function addSiteEdit(file: SiteEditedFile, edit: SiteElementEdit): SiteEditedFile {
  return { ...file, edits: { ...file.edits, [edit.source]: mergeEdit(file.edits[edit.source], edit) } }
}

/** The save to send next, or null when the edits written into `base` are what the server has already. */
export function nextSiteSave(
  file: SiteEditedFile,
  apply: (code: string, edits: SiteElementEdit[]) => string,
): { code: string; previous: string; sent: Record<string, SiteElementEdit> } | null {
  const code = apply(file.base, Object.values(file.edits))
  return code === file.saved ? null : { code, previous: file.saved, sent: file.edits }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
  const keysA = Object.keys(a).filter((key) => (a as Record<string, unknown>)[key] !== undefined)
  const keysB = Object.keys(b).filter((key) => (b as Record<string, unknown>)[key] !== undefined)
  return keysA.length === keysB.length && keysA.every((key) => sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}

/**
 * The file once the server stored `code` for the edits `sent`. When nothing changed since, the stored code is the
 * new base. Otherwise the base and every edit stay, and the next save writes them all into the base again.
 */
export function afterSiteSave(file: SiteEditedFile, sent: Record<string, SiteElementEdit>, code: string): SiteEditedFile {
  if (sameValue(file.edits, sent)) return openSiteFile(code)
  return { ...file, saved: code }
}

/** A rect the preview's inspector gave in the frame's CSS pixels, as drawn in the workspace at the frame's scale. */
export function scaledSiteRect(rect: SiteRect, scale: number): SiteRect {
  return { x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale }
}

/** Why a save didn't go through, which says what the owner can do about it. */
export type SiteSaveFailure = "busy" | "changed" | "rejected" | "preview" | "tooBig" | "offline" | "failed"

const FAILURE_BY_REASON: Record<string, SiteSaveFailure> = {
  agentBusyEdit: "busy",
  fileChanged: "changed",
  editRejected: "rejected",
  sitePreviewNeededToSave: "preview",
  fileTooBigToSave: "tooBig",
}

/** What a refused save means, from the site-files answer: its status (null when it never arrived) and its body. */
export function siteSaveFailure(status: number | null, body: unknown): SiteSaveFailure {
  if (status === null) return "offline"
  const reason = typeof body === "object" && body !== null ? (body as { reason?: unknown }).reason : undefined
  if (typeof reason === "string" && Object.hasOwn(FAILURE_BY_REASON, reason)) return FAILURE_BY_REASON[reason]
  return status === 503 ? "preview" : "failed"
}

/**
 * Why the server refused an edit as code, which `rejection` carries next to the checker's own words in `problem`:
 * the preview's stamps in it, code that doesn't parse, an image from a host the site can't show, or another problem
 * that would break the site.
 */
export type SiteRejection = "stamped" | "parse" | "image" | "fatal"

/** The site editor's words for a refused edit, from the site-files answer; the checker's own are for the agent. */
export function siteRejectionKey(body: unknown): "rejectedStamped" | "rejectedBroken" | "rejectedImage" | "rejected" {
  const rejection = typeof body === "object" && body !== null ? (body as { rejection?: unknown }).rejection : undefined
  if (rejection === "stamped") return "rejectedStamped"
  if (rejection === "parse") return "rejectedBroken"
  if (rejection === "image") return "rejectedImage"
  return "rejected"
}

/** A component's name as words: "HeroSplit" is "Hero split", and "FAQList" "FAQ list". */
export function componentDisplayName(name: string): string {
  const words = name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(" ")
  return words.map((word, i) => (i === 0 || /^[A-Z0-9]+$/.test(word) ? word : word.toLowerCase())).join(" ")
}
