// A website push that GitHub will accept. Without the `workflow` scope, GitHub rejects
// `.github/workflows/ci.yml`, so that file is left out of both sides of the diff.

import type { ExportedFile } from "@/lib/generated-app/export-project"
import { EXPORT_CI_PATH } from "@/lib/generated-site/export"
import type { PushedFiles } from "@/lib/github/push"

export function prepareSitePush(
  files: ExportedFile[],
  previous: PushedFiles | null,
  scopes: string[],
): { files: ExportedFile[]; previous: PushedFiles | null; workflowSkipped: boolean } {
  if (scopes.some((scope) => scope.trim() === "workflow")) return { files, previous, workflowSkipped: false }
  const kept = previous ? { ...previous } : null
  if (kept) delete kept[EXPORT_CI_PATH]
  return { files: files.filter((file) => file.path !== EXPORT_CI_PATH), previous: kept, workflowSkipped: true }
}
