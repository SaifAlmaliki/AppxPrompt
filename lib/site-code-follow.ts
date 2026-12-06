// Which file a website's Code tab shows while a build writes them, and when it keeps up with the code. Pure.

import type { SiteFile } from "@/lib/generated-site/files"
import type { SiteAgentState } from "@/lib/site-agent-state"

export type CodeFollowState = Pick<SiteAgentState, "status" | "writing">

/** How close to the end still counts as being at the bottom. */
export const FOLLOW_BOTTOM_PX = 48

function writingPath(state: CodeFollowState): string | null {
  return state.status === "building" ? (state.writing?.path ?? null) : null
}

/** Whether this file is being written right now. */
export function isWriting(path: string, state: CodeFollowState): boolean {
  return writingPath(state) === path
}

/** The person's pick wins; else the file being written while building; else nothing. */
export function followTarget(state: CodeFollowState, manualSelection: string | null): string | null {
  return manualSelection ?? writingPath(state)
}

/** Picking the file being written returns null, so the view follows the build again. */
export function selectCodeFile(path: string, state: CodeFollowState): string | null {
  return isWriting(path, state) ? null : path
}

/**
 * The stored files, with the file being written shown as streamed so far (added if it's new). The view passes the
 * last written file when nothing is being written, so its streamed code stays until its save lands.
 */
export function codeViewFiles(files: SiteFile[], writing: { path: string; code: string } | null): { path: string; code: string }[] {
  const shown = files.map((file) => ({ path: file.path, code: writing?.path === file.path ? writing.code : file.content }))
  if (writing && !files.some((file) => file.path === writing.path)) shown.push({ path: writing.path, code: writing.code })
  return shown
}

/**
 * The file to show: the person's pick, else the file being written, else the last written file, each only while
 * it's among the files; else the first. So between files the view stays on the one just written.
 */
export function activeCodePath(
  files: { path: string }[],
  state: CodeFollowState,
  manualSelection: string | null,
  lastWritten: { path: string } | null = null
): string | null {
  const candidates = [manualSelection, writingPath(state), lastWritten?.path ?? null]
  return candidates.find((path) => path !== null && files.some((file) => file.path === path)) ?? files[0]?.path ?? null
}

/** Whether the content is scrolled to (or within a few pixels of) its end. */
export function atBottom(metrics: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= FOLLOW_BOTTOM_PX
}
