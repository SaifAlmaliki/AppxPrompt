// Owner edits wait while a publish takes its snapshot (P6-R8): from the check until the upload is made, a publish
// builds and ships the stored files, so a file or plan written then could ship unchecked, or half a change could.
// Server only.

import { isWebPlatform } from "@/lib/projects"

/**
 * Whether the website's publish is checking or uploading its files now, after resolving a publish that died (so a dead
 * one never blocks an edit). Always false for a mobile project, which it never looks up, and for a site never published.
 */
export async function publishSnapshotRunning(project: { id: string; platform: unknown }): Promise<boolean> {
  if (!isWebPlatform(project.platform)) return false
  // Loaded here, so the routes that call this don't load the publisher until a website edit does.
  const { refreshSitePublish } = await import("@/lib/publish/site/publish")
  const row = await refreshSitePublish(project.id)
  return row?.status === "deploying" && (row.step === "checking" || row.step === "uploading")
}
