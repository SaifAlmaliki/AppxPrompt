import { and, desc, eq } from "drizzle-orm"

import { db, messages, projectAssets, projects, type Project } from "@/db"
import type { AgentEvent, AgentRequest, AppPlan, ElementContext } from "@/lib/agent-protocol"
import { storedUserMessage } from "@/lib/agent/server-failure"
import { activeBuild, followBuild, startBuild } from "@/lib/agent/builds"
import { applyAppChanges } from "@/lib/agent/changes"
import { runPlannerTurn } from "@/lib/agent/planner"
import { emitServices } from "@/lib/agent/services-event"
import { getRun, startRun, type ProjectRun } from "@/lib/agent/runs"
import { applySiteChanges, siteChangeTitle, type SiteChanges } from "@/lib/agent/web/changes"
import { runWebPlannerTurn } from "@/lib/agent/web/planner"
import { assertCanUseAgent, chargeForBuild, PlanLimitError, planLimitResponse, refundCharge, type BuildCharge } from "@/lib/billing/credits"
import { requestLocale } from "@/i18n/request"
import { detectChatLanguage } from "@/lib/i18n/chat-language"
import { chatLocale, errorResponse, serverT, translatorFor, type ErrorKey, type ErrorValues, type Translator } from "@/lib/i18n/server"
import { isWebPlatform, MAX_PROMPT_LENGTH, mobilePlanOf } from "@/lib/projects"
import { publishSnapshotRunning } from "@/lib/publish/site/snapshot"
import { redactKeys } from "@/lib/services/key-patterns"
import { listServiceSummaries } from "@/lib/services/store"
import { getCurrentUser, type SessionUser } from "@/lib/session"
import { isSitePlan, type SitePlan } from "@/lib/site-protocol"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

// Planning takes seconds. Following a build's stream can take a few minutes, and the build runs on CloudHike Jobs.
// Hobby allows at most 300 seconds.
export const maxDuration = 300

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function error(key: ErrorKey, status: number, values?: ErrorValues) {
  return errorResponse(key, status, {}, values)
}

/** The plan a build of the project would follow: a website's site plan, or a mobile project's app plan. */
function buildPlanOf(project: Project): AppPlan | SitePlan | null {
  if (isWebPlatform(project.platform)) return isSitePlan(project.plan) ? project.plan : null
  return mobilePlanOf(project)
}

/**
 * Runs the AppxPrompt agent for a project and streams its progress as
 * newline-delimited JSON `AgentEvent`s. If the agent is already working on the
 * project, `start` attaches to that run instead of starting another.
 */
export async function POST(request: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const user = await getCurrentUser().catch(() => null)
  if (!user) return error("signInRequired", 401)
  if (!UUID_PATTERN.test(projectId)) return error("projectNotFound", 404)

  const t = await serverT("errors")
  let [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
  if (!project) return error("projectNotFound", 404)
  const web = isWebPlatform(project.platform)
  if (web && !webProjectsEnabled()) return error("webNotYet", 409)

  const body = (await request.json().catch(() => null)) as AgentRequest | null
  if (!body || !["start", "message", "confirm"].includes(body.action)) return error("invalidRequest", 400)

  const build = await activeBuild(project.id)
  if (build) {
    if (body.action !== "start") return error("agentBusy", 409)
    return streamBuild(build.id, request)
  }

  const active = getRun(project.id)
  if (active) {
    if (body.action !== "start") return error("agentBusy", 409)
    return streamRun(active, request)
  }

  // A publish checking or uploading a website ships its files and plan as they were when it began, so nothing that
  // changes them starts until then: no planner turn, change round or build.
  const publishing = () => (web ? publishSnapshotRunning(project) : Promise.resolve(false))

  if (body.action === "message") {
    const { text: content } = redactKeys(String(body.content ?? "").trim())
    if (!content) return error("writeMessageFirst", 400)
    if (content.length > MAX_PROMPT_LENGTH) return error("messageTooLong", 400, { max: MAX_PROMPT_LENGTH })
    if (await publishing()) return error("sitePublishRunning", 409)
    try {
      assertCanUseAgent(user.credits, t)
    } catch (cause) {
      if (cause instanceof PlanLimitError) return planLimitResponse(cause)
      throw cause
    }
    // Both workspaces attach the element picked in their preview, or a failed server call from Activity's Fix it,
    // checked the same way for both.
    const element = readElementContext(body.element)
    // From what the person wrote, before the element's code is added, which is Latin text of its own.
    const chatLanguage = detectChatLanguage(content, chatLocale(project))
    if (chatLanguage !== project.chatLanguage) {
      await db.update(projects).set({ chatLanguage }).where(eq(projects.id, project.id))
      project = { ...project, chatLanguage }
    }
    await db.insert(messages).values({ projectId: project.id, role: "user", content: storedUserMessage(content, element, body.failure) })
    return streamRun(startRun(project.id, (run) => respond(run, project, user, t), t("agentRunFailed")), request)
  }

  if (body.action === "confirm") {
    const plan = buildPlanOf(project)
    if (!plan || (project.status !== "planning" && project.status !== "failed")) {
      return error("noPlanWaiting", 409)
    }
    if (await publishing()) return error("sitePublishRunning", 409)
    let charge: BuildCharge
    try {
      charge = await chargeForBuild(project, plan, user.plan, t)
    } catch (cause) {
      if (cause instanceof PlanLimitError) return planLimitResponse(cause)
      throw cause
    }
    // The person's message is in the language of the interface, like the one shown while this request is sent.
    await db.insert(messages).values({ projectId: project.id, role: "user", content: translatorFor(await requestLocale(), "agentMessages")("confirm") })
    let opening: AgentEvent
    if (isSitePlan(plan)) {
      const [reply] = await db
        .insert(messages)
        .values({
          projectId: project.id,
          role: "assistant",
          content: translatorFor(chatLocale(project), "agentMessages")("onItSite", { count: plan.pages.length, name: plan.pages[0].name }),
        })
        .returning({ id: messages.id, role: messages.role, content: messages.content, plan: messages.sitePlan })
      opening = { type: "site-message", message: reply }
    } else {
      const [reply] = await db
        .insert(messages)
        .values({
          projectId: project.id,
          role: "assistant",
          content: translatorFor(chatLocale(project), "agentMessages")("onIt", { count: plan.screens.length, name: plan.screens[0].name }),
        })
        .returning({ id: messages.id, role: messages.role, content: messages.content, plan: messages.plan })
      opening = { type: "message", message: reply }
    }
    const started = await startBuild(project, plan, [opening], charge)
    return streamBuild(started.id, request)
  }

  // "start": pick up wherever the project is.
  const plan = buildPlanOf(project)
  if (project.status === "building" && plan) {
    if (await publishing()) return error("sitePublishRunning", 409)
    const started = await startBuild(project, plan)
    return streamBuild(started.id, request)
  }
  const [last] = await db
    .select({ role: messages.role })
    .from(messages)
    .where(and(eq(messages.projectId, project.id), eq(messages.archived, false)))
    .orderBy(desc(messages.createdAt))
    .limit(1)
  if (last?.role === "user") {
    if (await publishing()) return error("sitePublishRunning", 409)
    return streamRun(startRun(project.id, (run) => respond(run, project, user, t), t("agentRunFailed")), request)
  }
  return streamEvents([{ type: "done" }])
}

function readElementContext(value: unknown): ElementContext | null {
  const element = value as Partial<ElementContext> | null | undefined
  if (!element || typeof element !== "object") return null
  const { file, line, label, screen, snippet } = element
  if (typeof file !== "string" || typeof label !== "string" || typeof screen !== "string" || typeof snippet !== "string") return null
  if (!Number.isInteger(line)) return null
  return { file: file.slice(0, 200), line: line!, label: label.slice(0, 60), screen: screen.slice(0, 120), snippet }
}

/** One planner turn, then the build if the person confirmed the plan or asked to change the built app. */
async function respond(run: ProjectRun, project: Project, user: SessionUser, t: Translator<"errors">) {
  const assets = await db
    .select({ fileName: projectAssets.fileName })
    .from(projectAssets)
    .where(eq(projectAssets.projectId, project.id))
  const account = { plan: user.plan, credits: user.credits }
  if (isWebPlatform(project.platform)) {
    return respondToSite(run, project, user, t, await runWebPlannerTurn(run, project, assets.map((a) => a.fileName), account))
  }
  const turn = await runPlannerTurn(run, project, assets.map((a) => a.fileName), account)
  const { confirmed, plan } = turn
  const changes = turn.changes
  if (!changes && (!confirmed || !plan)) return

  // Paid for before anything changes, so a request that can't be paid for leaves the app as it was.
  let charge: BuildCharge
  try {
    charge = await chargeForBuild(project, changes ? changes.plan : plan!, user.plan, t)
  } catch (cause) {
    if (!(cause instanceof PlanLimitError)) throw cause
    run.emit({ type: "upgrade", reason: cause.reason })
    run.emit({ type: "error", message: cause.message })
    return
  }
  // Only a mobile app's planner returns changes.
  const changed = changes
    ? await applyAppChanges(project.id, changes).catch(async (cause) => {
        await refundCharge(project, charge)
        throw cause
      })
    : null
  if (changes && changes.removedServices.length > 0) {
    await emitServices((event) => run.emit(event), () => listServiceSummaries(project.id))
  }
  // Keeps this request's stream going through the build. `startRun` sends the final `done`.
  const build = await startBuild(project, changed ?? plan!, changed ? [{ type: "plan", plan: changed }] : [], charge)
  for await (const event of followBuild(build.id)) {
    if (event.type !== "done") run.emit(event)
  }
}

/**
 * A website's side of `respond`, as mobile's: the build of a confirmed plan, or the chat's changes. Changes that
 * need no build (`changes.free`: only the site name, navigation or contact details) are saved free.
 */
async function respondToSite(
  run: ProjectRun,
  project: Project,
  user: SessionUser,
  t: Translator<"errors">,
  { confirmed, plan, changes }: { confirmed: boolean; plan: SitePlan | null; changes: SiteChanges | null }
) {
  if (!changes && (!confirmed || !plan)) return
  // A publish may have begun its snapshot while the planner worked. Nothing is made or charged, and the chat's last
  // word says so, after the planner's own reply, so it's still there after a reload.
  if (await publishSnapshotRunning(project)) {
    const content = translatorFor(chatLocale(project), "agentMessages")("sitePublishChangesNotMade")
    const [reply] = await db
      .insert(messages)
      .values({ projectId: project.id, role: "assistant", content })
      .returning({ id: messages.id, role: messages.role, content: messages.content, plan: messages.sitePlan })
    run.emit({ type: "site-message", message: reply })
    run.emit({ type: "error", message: t("sitePublishChangesNotMade") })
    return
  }
  const before = isSitePlan(project.plan) ? project.plan : null

  if (changes?.free) {
    const saved = await applySiteChanges(project.id, changes)
    run.emit({ type: "site-plan", plan: saved.plan })
    if (saved.put.length > 0 || saved.removed.length > 0) run.emit({ type: "site-files", put: saved.put, removed: saved.removed })
    if (before) await renameSite(run, project, before, saved.plan)
    return
  }

  // Paid for before anything changes, so a request that can't be paid for leaves the site as it was.
  let charge: BuildCharge
  try {
    charge = await chargeForBuild(project, changes ? changes.plan : plan!, user.plan, t)
  } catch (cause) {
    if (!(cause instanceof PlanLimitError)) throw cause
    run.emit({ type: "upgrade", reason: cause.reason })
    run.emit({ type: "error", message: cause.message })
    return
  }
  const saved = changes
    ? await applySiteChanges(project.id, changes).catch(async (cause) => {
        await refundCharge(project, charge)
        throw cause
      })
    : null
  if (saved && before) await renameSite(run, project, before, saved.plan)
  // The build's own events, so a browser that attaches later sees the moved and rewritten files too.
  const firstEvents: AgentEvent[] = saved
    ? [
        { type: "site-plan", plan: saved.plan },
        ...(saved.put.length > 0 || saved.removed.length > 0 ? [{ type: "site-files" as const, put: saved.put, removed: saved.removed }] : []),
      ]
    : []
  // Keeps this request's stream going through the build. `startRun` sends the final `done`.
  const build = await startBuild(project, saved?.plan ?? plan!, firstEvents, charge)
  for await (const event of followBuild(build.id)) {
    if (event.type !== "done") run.emit(event)
  }
}

/**
 * Renames the project after its site once the changes rename the site, unless the owner chose the name. Best
 * effort: the changes are saved, and maybe paid for, so a failed rename must not stop their build.
 */
async function renameSite(run: ProjectRun, project: Project, before: SitePlan, after: SitePlan) {
  const title = siteChangeTitle(project, before, after)
  if (!title) return
  try {
    const [renamed] = await db
      .update(projects)
      .set({ title })
      .where(and(eq(projects.id, project.id), eq(projects.platform, "web"), eq(projects.titleByOwner, false)))
      .returning({ title: projects.title })
    if (renamed) run.emit({ type: "project-title", title: renamed.title })
  } catch (cause) {
    console.error(`Renaming the project after its site failed (${cause instanceof Error ? cause.name : "Error"}).`)
  }
}

const encoder = new TextEncoder()
const encode = (event: AgentEvent) => encoder.encode(`${JSON.stringify(event)}\n`)

const STREAM_HEADERS = {
  "Content-Type": "application/x-ndjson; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
}

/** Streams a run's events to this request. Disconnecting stops the stream, not the run. */
function streamRun(run: ProjectRun, request: Request) {
  let unsubscribe = () => {}
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        unsubscribe()
        try {
          controller.close()
        } catch {}
      }
      unsubscribe = run.subscribe((event) => {
        try {
          controller.enqueue(encode(event))
        } catch {
          return unsubscribe()
        }
        if (event.type === "done") close()
      })
      request.signal.addEventListener("abort", close)
    },
    cancel() {
      unsubscribe()
    },
  })
  return new Response(stream, { headers: STREAM_HEADERS })
}

/** Streams a build's events to this request, from the beginning. Disconnecting doesn't affect the build. */
function streamBuild(buildId: string, request: Request) {
  const events = followBuild(buildId, request.signal)
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await events.next()
        if (done) return controller.close()
        controller.enqueue(encode(value))
      } catch (error) {
        console.error("Following the build failed", error)
        controller.error(error)
      }
    },
    async cancel() {
      await events.return(undefined)
    },
  })
  return new Response(stream, { headers: STREAM_HEADERS })
}

function streamEvents(events: AgentEvent[]) {
  return new Response(events.map((e) => JSON.stringify(e)).join("\n") + "\n", { headers: STREAM_HEADERS })
}
