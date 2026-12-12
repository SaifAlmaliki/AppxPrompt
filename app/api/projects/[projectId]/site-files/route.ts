import { eq } from "drizzle-orm"
import { NextResponse } from "next/server"
import { z } from "zod"

import { db, projects } from "@/db"
import { activeBuild } from "@/lib/agent/builds"
import { getRun } from "@/lib/agent/runs"
import { siteFileCheck, siteImageHostProblems, siteParseProblem, STAMPED_PROBLEM } from "@/lib/agent/web/validate-site-file"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { isStamped } from "@/lib/generated-site/stamp-marks"
import { listSiteFiles, readSiteFiles, replaceSiteFile } from "@/lib/generated-site/store"
import { errorResponse, type ErrorKey, type ErrorValues } from "@/lib/i18n/server"
import { publishSnapshotRunning } from "@/lib/publish/site/snapshot"
import type { SiteRejection } from "@/lib/site-edit-state"
import { isSitePlan, type SitePlan, siteFileOwner } from "@/lib/site-protocol"
import { getSiteRunner, SITE_FORMAT_LIMITS } from "@/lib/site-sandbox/runner"
import { requireSiteOwner } from "@/lib/web-projects/guard"

// Formatting runs two Biome passes in the preview's VM, which can take up to a minute. Hobby allows at most 300 seconds.
export const maxDuration = 300

type Context = { params: Promise<{ projectId: string }> }

/** A saved file goes through the VM's formatter, which reads back at most this many bytes of it. */
const MAX_FILE_BYTES = SITE_FORMAT_LIMITS.maxFileBytes

const editSchema = z.object({
  path: z.string().min(1).max(200),
  // Characters, a loose cap before the byte count below, which is the real limit.
  code: z.string().max(MAX_FILE_BYTES * 4),
  previous: z.string().max(MAX_FILE_BYTES * 4),
})

const resyncSchema = z.object({ path: z.string().min(1).max(200) })

/** The key goes along as `reason`, so the editor can say what the owner can do about a refusal. */
function error(key: ErrorKey, status: number, values?: ErrorValues) {
  return errorResponse(key, status, { reason: key }, values)
}

/**
 * An edit refused as code. The editor words it from `rejection`; the checker's own words, written for the agent, go
 * along as `problem` for it and the logs.
 */
function rejected(rejection: SiteRejection, problem: string) {
  return errorResponse("editRejected", 422, { reason: "editRejected", rejection, problem }, { problem })
}

/** A problem without the line it's on, so one the file already had still counts as had when an edit moves it. */
const withoutLine = (problem: string) => problem.replace(/^\d+: /, "")

const isBusy = async (projectId: string, status: string | undefined) =>
  status === "building" || Boolean(getRun(projectId)) || Boolean(await activeBuild(projectId))

/** The plan's page or component at `path`, which are the only files a person edits by hand. */
function editable(plan: SitePlan | null, path: string): boolean {
  return plan !== null && isSafeSitePath(path) && siteFileOwner(plan, path) !== null
}

/** An editable file of the owner's website, as stored. */
export async function GET(request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const plan = isSitePlan(owner.project.plan) ? owner.project.plan : null
  const path = new URL(request.url).searchParams.get("path") ?? ""
  if (!editable(plan, path)) return error("siteFileNotEditable", 404)
  const [file] = await readSiteFiles(owner.project.id, [path])
  if (!file) return error("siteFileNotEditable", 404)
  return NextResponse.json({ path: file.path, content: file.content }, { headers: { "cache-control": "no-store" } })
}

/**
 * Writes an editable file into the preview again as stored, for when the preview didn't get a save or still runs
 * older code. Formats nothing and changes nothing stored. Refused while the agent works, whose writes win.
 */
export async function POST(request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const { project } = owner
  const parsed = resyncSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return error("invalidRequest", 400)
  const { path } = parsed.data
  if (!editable(isSitePlan(project.plan) ? project.plan : null, path)) return error("siteFileNotEditable", 404)
  if (await isBusy(project.id, project.status)) return error("agentBusyEdit", 409)
  // The publish's check builds what the VM has.
  if (await publishSnapshotRunning(project)) return error("sitePublishRunning", 409)
  const [file] = await readSiteFiles(project.id, [path])
  if (!file) return error("siteFileNotEditable", 404)
  const synced = await getSiteRunner()
    .sync(project.id, [file])
    .catch(() => false)
  return NextResponse.json({ synced }, { headers: { "cache-control": "no-store" } })
}

/**
 * Saves a page or component the owner edited by hand, formatted by Biome in the preview's VM. `previous` is the code
 * they edited, so an edit never overwrites a newer version. `synced: false` means it's saved but the preview didn't
 * get it, which its next sync or start catches up on.
 */
export async function PUT(request: Request, context: Context) {
  try {
    return await saveFile(request, context)
  } catch (cause) {
    console.error("Saving an edited site file failed", cause)
    return error("saveEditFailed", 500)
  }
}

async function saveFile(request: Request, { params }: Context) {
  const { projectId } = await params
  const owner = await requireSiteOwner(projectId)
  if (owner instanceof Response) return owner
  const { project } = owner

  const parsed = editSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return error("invalidRequest", 400)
  const { path, code, previous } = parsed.data
  if (Buffer.byteLength(code, "utf8") > MAX_FILE_BYTES) return error("fileTooBigToSave", 400)

  const plan = isSitePlan(project.plan) ? project.plan : null
  if (!editable(plan, path)) return error("siteFileNotEditable", 422)
  if (isStamped(code)) return rejected("stamped", STAMPED_PROBLEM)
  const unparsed = siteParseProblem(code)
  if (unparsed) return rejected("parse", unparsed)

  const busy = (status: string | undefined) => isBusy(project.id, status)
  if (await busy(project.status)) return error("agentBusyEdit", 409)
  // A publish checking or uploading the site ships the files as they were when it began.
  if (await publishSnapshotRunning(project)) return error("sitePublishRunning", 409)

  // A planned file that was never written, or one that changed since the edit began, isn't worth formatting.
  const [stored] = await readSiteFiles(project.id, [path])
  if (!stored || stored.content !== previous) return error("fileChanged", 409)

  const runner = getSiteRunner()
  // Formatting leaves the VM with the edit, so a refused one puts the stored file back there.
  const restoreVm = async () => {
    const [current] = await readSiteFiles(project.id, [path]).catch(() => [])
    if (current) await runner.sync(project.id, [current]).catch(() => false)
  }

  let formatted: string
  try {
    const result = await runner.format(project.id, [{ path, content: code }])
    if (result === null) {
      // No VM, or one whose files couldn't all be written: whatever reached it goes back to what's stored.
      await restoreVm()
      return error("sitePreviewNeededToSave", 503)
    }
    formatted = result.find((file) => file.path === path)?.content ?? code
  } catch (cause) {
    await restoreVm()
    throw cause
  }

  // Only the problems the edit added count: the fatal ones, and an image the site can't show, which the agent only
  // gets asked to fix. One the file already had, or another style problem, never blocks a save.
  const ctx = { plan: plan!, existing: await listSiteFiles(project.id) }
  const refusalsOf = (content: string) => [
    ...siteFileCheck({ path, content }, ctx).fatal.map((problem) => ({ problem, rejection: (problem === STAMPED_PROBLEM ? "stamped" : "fatal") as SiteRejection })),
    ...siteImageHostProblems({ path, content }, ctx).map((problem) => ({ problem, rejection: "image" as SiteRejection })),
  ]
  const before = new Set(refusalsOf(previous).map(({ problem }) => withoutLine(problem)))
  const added = refusalsOf(formatted).find(({ problem }) => !before.has(withoutLine(problem)))
  if (added) {
    await restoreVm()
    return rejected(added.rejection, added.problem)
  }

  // A build may have started while Biome ran: its own writes and gate win, and the edit waits for it.
  const [now] = await db.select({ status: projects.status }).from(projects).where(eq(projects.id, project.id))
  if (await busy(now?.status)) {
    await restoreVm()
    return error("agentBusyEdit", 409)
  }
  // So may a publish's snapshot, and the VM it checks gets the stored file back.
  if (await publishSnapshotRunning(project)) {
    await restoreVm()
    return error("sitePublishRunning", 409)
  }
  if (!(await replaceSiteFile(project.id, path, previous, formatted))) {
    await restoreVm()
    return error("fileChanged", 409)
  }
  const saved: SiteFile = { path, content: formatted }
  const synced = await runner.sync(project.id, [saved]).catch(() => false)
  return NextResponse.json({ ok: true, code: formatted, synced })
}
