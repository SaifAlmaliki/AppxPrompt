import { NextResponse } from "next/server"
import { z } from "zod"

import { activeBuild } from "@/lib/agent/builds"
import { getRun } from "@/lib/agent/runs"
import { siteFileCheck, siteParseProblem, STAMPED_PROBLEM } from "@/lib/agent/web/validate-site-file"
import { isSafeSitePath, type SiteFile } from "@/lib/generated-site/files"
import { isStamped } from "@/lib/generated-site/stamp-marks"
import { listSiteFiles, readSiteFiles, replaceSiteFile } from "@/lib/generated-site/store"
import { errorResponse, type ErrorKey, type ErrorValues } from "@/lib/i18n/server"
import { isSitePlan, type SitePlan, siteFileOwner } from "@/lib/site-protocol"
import { getSiteRunner, SITE_FORMAT_LIMITS } from "@/lib/site-sandbox/runner"
import { requireSiteOwner } from "@/lib/web-projects/guard"

type Context = { params: Promise<{ projectId: string }> }

/** A saved file goes through the VM's formatter, which reads back at most this many bytes of it. */
const MAX_FILE_BYTES = SITE_FORMAT_LIMITS.maxFileBytes

const editSchema = z.object({
  path: z.string().min(1).max(200),
  // Characters, a loose cap before the byte count below, which is the real limit.
  code: z.string().max(MAX_FILE_BYTES * 4),
  previous: z.string().max(MAX_FILE_BYTES * 4),
})

function error(key: ErrorKey, status: number, values?: ErrorValues) {
  return errorResponse(key, status, {}, values)
}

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
  if (isStamped(code)) return error("editRejected", 422, { problem: STAMPED_PROBLEM })
  const unparsed = siteParseProblem(code)
  if (unparsed) return error("editRejected", 422, { problem: unparsed })

  if (project.status === "building" || getRun(project.id) || (await activeBuild(project.id))) {
    return error("agentBusyEdit", 409)
  }

  const runner = getSiteRunner()
  // Formatting leaves the VM with the edit, so a refused one puts the stored file back there.
  const restoreVm = async () => {
    const [stored] = await readSiteFiles(project.id, [path]).catch(() => [])
    if (stored) await runner.sync(project.id, [stored]).catch(() => false)
  }

  let formatted: string
  try {
    const result = await runner.format(project.id, [{ path, content: code }])
    if (result === null) return error("sitePreviewNeededToSave", 503)
    formatted = result.find((file) => file.path === path)?.content ?? code
  } catch (cause) {
    await restoreVm()
    throw cause
  }

  // Only the fatal problems the edit added count: one the file already had, or a style problem, never blocks a save.
  const ctx = { plan: plan!, existing: await listSiteFiles(project.id) }
  const fatalOf = (content: string) => siteFileCheck({ path, content }, ctx).fatal
  const before = new Set(fatalOf(previous))
  const added = fatalOf(formatted).find((problem) => !before.has(problem))
  if (added) {
    await restoreVm()
    return error("editRejected", 422, { problem: added })
  }

  if (!(await replaceSiteFile(project.id, path, previous, formatted))) {
    await restoreVm()
    return error("fileChanged", 409)
  }
  const saved: SiteFile = { path, content: formatted }
  const synced = await runner.sync(project.id, [saved]).catch(() => false)
  return NextResponse.json({ ok: true, code: formatted, synced })
}
