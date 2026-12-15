// The planner a website owner chats with: it interviews them, proposes and revises the site plan, confirms it,
// plans changes to the built site and switches the site's theme. With the integrations on, it also plans the site's
// server functions, and researches, registers and learns about the outside services they use. Server only. The
// agent route calls it only for website projects.

import { Agent, assistant, tool, user, type Tool } from "@openai/agents"
import { and, eq } from "drizzle-orm"
import { z } from "zod"

import { db, messages, projects, type Project, type ServerRoute } from "@/db"
import { statusEvent, type StatusKey } from "@/lib/agent-protocol"
import { configureAgents, PLANNER_MODEL } from "@/lib/agent/config"
import { firstPlanGate, MAX_INTERVIEW_REPLIES, MIN_INTERVIEW_REPLIES } from "@/lib/agent/first-plan-gate"
import { declinesInterview, leakedCallNudge, streamAgentRun, toInputItems } from "@/lib/agent/planner-run"
import { createResearchTools, newResearchBudget, type ResearchBudget } from "@/lib/agent/research-tools"
import type { ProjectRun } from "@/lib/agent/runs"
import { canRetry, OUT_OF_TIME, outOfTime, PLANNER_HARD_STOP_MS, turnReply } from "@/lib/agent/turn-budget"
import { siteChangeRequestOf, siteChangesSchema, siteServerChangesSchema } from "@/lib/agent/web/change-schema"
import { planSiteChanges, type SiteChanges } from "@/lib/agent/web/changes"
import { webPlannerInstructions, type WebPlannerState } from "@/lib/agent/web/instructions"
import { sitePageCostRows } from "@/lib/agent/web/pages-store"
import {
  mergeSitePlan,
  normalizePlannedSiteRoutes,
  normalizeSitePlan,
  sitePlanSchema,
  sitePlanTitle,
  siteServerPlanSchema,
  type SiteServerRouteInput,
} from "@/lib/agent/web/site-plan"
import type { BackendStatus } from "@/lib/backend-protocol"
import { pageLimitMessage } from "@/lib/billing/credits"
import { getBackendStatus, setUpBackend } from "@/lib/cloudhike/backend"
import { DESIGN_DIRECTIONS, DIRECTION_IDS } from "@/lib/generated-site/directions"
import { readSiteFiles } from "@/lib/generated-site/store"
import { saveSiteDesign } from "@/lib/generated-site/theme"
import { chatLocale, translatorFor } from "@/lib/i18n/server"
import { buildCost, PLANS } from "@/lib/plans"
import { isWebPlatform } from "@/lib/projects"
import { publishSnapshotRunning } from "@/lib/publish/site/snapshot"
import { ifIntegrations } from "@/lib/server-routes/gate"
import { listServerRoutes } from "@/lib/server-routes/store"
import { normalizeService, serviceDefinitionSchema } from "@/lib/services/definition"
import { integrationsEnabled } from "@/lib/services/flags"
import { cleanLesson } from "@/lib/services/lessons"
import { type PlannerService, refreshTokenName, type ServiceDefinition } from "@/lib/services/protocol"
import { plannerServices } from "@/lib/services/status"
import {
  addServiceLesson as addLessonToService,
  getServiceNotes,
  listServiceSummaries,
  registerService as registerServiceDefinition,
} from "@/lib/services/store"
import { afterSiteCredentialsChanged } from "@/lib/site-server/credentials-changed"
import { siteEnvNameProblem, siteServiceSlugProblem } from "@/lib/site-server/env-names"
import { isSitePlan, pageFilePath, siteComponentPath, type SitePlan } from "@/lib/site-protocol"
import { webProjectsEnabled } from "@/lib/web-projects/flags"

export type WebPlannerContext = WebPlannerState & {
  project: Project
  projectId: string
  run: ProjectRun
  backend: BackendStatus
  /** Set once request_backend opened the dialog this turn, so a plan proposed after it keeps the reminder. */
  backendRequested: boolean
  /** Each planned page with its code once it's built, for the credits check. */
  pageRows: { slug: string; code: string | null }[]
  /** The site's server routes with their code once built, for the credits check. None with the integrations off. */
  serverRows: Pick<ServerRoute, "path" | "code">[]
  /** The plan proposed during this turn, saved with the reply. */
  proposedPlan: SitePlan | null
  confirmed: boolean
  /** The changes to the built site asked for during this turn, made right after the reply. */
  changes: SiteChanges | null
  /** Assistant replies already saved in this chat, before this turn. */
  priorAssistantReplies: number
  /** The person's latest message, used to see if they want to skip the interview. */
  latestUserMessage: string
  /** Set once propose_plan is refused this turn, so it isn't tried again until they've been asked something. */
  interviewBlocked: boolean
  /** When this turn started, so tools can stop in time. */
  turnStartedAt: number
  /** Whether the integrations are on, as this turn's agent and instructions were picked. */
  integrations: boolean
  /** The site's outside services. None with the integrations off. */
  services: PlannerService[]
  /** What's left of this turn's searches and page reads. */
  research: ResearchBudget
}

/** Model-facing: the answer of a tool websites don't have yet. */
const WEB_NOT_YET = "This isn't available for websites yet. Tell the person it arrives in a coming update."

/** Model-facing: the answer of a tool that would change the site while a publish is checking or uploading it. */
const PUBLISHING_NOW =
  "Nothing changed: the site is being published right now, and changes wait until that's done. Ask the person to send this request again once the site is live."

/** Whether a publish is taking its snapshot of the site, which nothing may change until it's done (P6-R8). */
const publishing = (ctx: WebPlannerContext) => publishSnapshotRunning(ctx.project)

const UPGRADE_NOTE = "The person now sees a popup about upgrading to Pro, so mention it in one short sentence and don't repeat what it says."

/** For a plan Free's page limit stops. Pro has nothing to upgrade to, so it only gets the reason. */
function pageLimitReached(ctx: WebPlannerContext) {
  if (ctx.account.plan !== "free") return pageLimitMessage(ctx.account.plan)
  ctx.run.emit({ type: "upgrade", reason: "screens" })
  return `${pageLimitMessage(ctx.account.plan)} ${UPGRADE_NOTE}`
}

/** Checks there's enough for the build, so the reply can say so. The build itself is what charges for it. */
function creditsMissing(ctx: WebPlannerContext, plan: SitePlan) {
  const cost = buildCost(plan, ctx.pageRows, ctx.serverRows)
  if (cost <= ctx.account.credits) return null
  ctx.run.emit({ type: "upgrade", reason: "credits" })
  return `This costs ${cost} credits and the person has ${ctx.account.credits}. ${UPGRADE_NOTE}`
}

const PROPOSE_PLAN_DESCRIPTION = `Show the person the site plan (or a revised plan) as a card in the chat, with a button to confirm it. Always pass the complete plan. On a project with no plan yet, don't call this until they have answered at least ${MIN_INTERVIEW_REPLIES} questions (up to ${MAX_INTERVIEW_REPLIES} if you're still unsure), or they told you to decide. Revising a plan they can already see is immediate.`

/** The registered services' slugs, which a server function may use beside the site's own data. */
const serviceSlugs = (ctx: WebPlannerContext) => (ctx.services ?? []).map((service) => service.slug)

/** propose_plan, whose plan has the site's server functions when `integrations` is on. */
function proposePlanTool(integrations: boolean) {
  const parameters = integrations ? siteServerPlanSchema : sitePlanSchema
  return tool<typeof parameters, WebPlannerContext>({
    name: "propose_plan",
    description: PROPOSE_PLAN_DESCRIPTION,
    parameters,
    async execute(input, runContext) {
      const ctx = runContext!.context
      if (outOfTime(ctx)) return OUT_OF_TIME
      if (ctx.status === "building") return "The site is being built right now, so the plan can't change."
      if (ctx.builtPages > 0) return "The site is already built: use update_app to change it."
      const refusal = firstPlanGate({
        hasPlan: Boolean(ctx.plan),
        declined: declinesInterview(ctx.latestUserMessage),
        replies: ctx.priorAssistantReplies,
        blocked: ctx.interviewBlocked,
        confidence: input.confidence,
        openDecisions: input.openDecisions,
      })
      if (refusal) {
        ctx.interviewBlocked = true
        return refusal
      }

      const { maxScreens } = PLANS[ctx.account.plan]
      if (input.pages.length > maxScreens) {
        return `Plan not saved: ${pageLimitReached(ctx)} Call propose_plan again with what matters most within the limit, folding the rest into those pages.`
      }
      const plan = normalizeSitePlan(input, { maxPages: maxScreens, locale: ctx.locale })
      if (typeof plan === "string") return `Plan not saved: ${plan} Fix it and call propose_plan again.`
      const planned = (input as { serverRoutes?: SiteServerRouteInput[] }).serverRoutes
      if (integrations && planned) {
        const routes = normalizePlannedSiteRoutes(planned, serviceSlugs(ctx))
        if (typeof routes === "string") return `Plan not saved: ${routes} Fix it and call propose_plan again.`
        plan.serverRoutes = routes
      }
      if (ctx.plan?.backendNeeded || ctx.backendRequested) plan.backendNeeded = true
      // The saved plan's backend is the site's connection to CloudHike, which a new proposal never drops.
      if (ctx.plan?.backend) plan.backend = ctx.plan.backend

      if (await publishing(ctx)) return PUBLISHING_NOW

      // A name the owner chose is theirs. Otherwise each plan names the project after its site.
      const named = ctx.project.titleByOwner ? null : sitePlanTitle(plan)
      const title = named && named !== ctx.project.title ? named : null
      await db
        .update(projects)
        .set({ plan, status: "planning", ...(title ? { title } : {}) })
        .where(and(eq(projects.id, ctx.projectId), eq(projects.platform, "web")))
      if (ctx.status !== "planning") ctx.run.emit({ type: "project-status", status: "planning" })
      ctx.plan = plan
      ctx.status = "planning"
      ctx.proposedPlan = plan
      ctx.run.emit({ type: "site-plan", plan })
      if (title) {
        ctx.project = { ...ctx.project, title }
        ctx.run.emit({ type: "project-title", title })
      }
      return `Plan saved. The person now sees it as a card listing all ${plan.pages.length} pages, with a "Confirm & build" button.`
    },
  })
}

const confirmPlan = tool<z.ZodObject<Record<string, never>>, WebPlannerContext>({
  name: "confirm_plan",
  description: "Start building the site from the current plan. Only call this when the person's latest message clearly approves the plan.",
  parameters: z.object({}),
  async execute(_input, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    if (!ctx.plan) return "There's no plan to confirm yet. Propose one first."
    if (ctx.status === "building" || ctx.status === "ready") return "The site is already built or being built."
    const missing = creditsMissing(ctx, ctx.plan)
    if (missing) return `Not started: ${missing}`
    ctx.confirmed = true
    return "Confirmed. The build starts right after your reply, one page at a time."
  },
})

const themeSchema = z.object({
  direction: z.enum(DIRECTION_IDS).nullable().describe("The design direction to switch to, or null to keep the current one"),
  themeId: z.string().nullable().describe("The id of one of that direction's themes, or null for its first theme"),
})

const setTheme = tool<typeof themeSchema, WebPlannerContext>({
  name: "set_theme",
  description:
    "Switch the whole site to another theme of its design direction, or to another direction and one of its themes. It applies straight away, with no page rebuilt.",
  parameters: themeSchema,
  async execute(input, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    if (!ctx.plan) return "There's no plan yet. Choose the design in propose_plan."
    // The build writes the generated files too, so a theme change now would race it.
    if (ctx.status === "building") return "The site is being built right now, so theme changes wait until the build finishes."

    const current = ctx.plan.design
    const direction = input.direction ?? current.direction
    const { name, themes } = DESIGN_DIRECTIONS[direction]
    const themeId = input.themeId ?? (direction === current.direction ? null : themes[0].id)
    const ids = themes.map((theme) => theme.id).join(", ")
    if (!themeId) {
      return input.direction
        ? `Theme not saved: the site already uses the ${name} direction, so name one of its themes: ${ids}.`
        : `Theme not saved: name a theme or a direction. The ${name} direction's themes are ${ids}.`
    }
    if (!themes.some((theme) => theme.id === themeId)) {
      return `Theme not saved: the ${name} direction's themes are ${themes.map((theme) => theme.id).join(", ")}. Use one of these ids, or name its direction too.`
    }

    if (await publishing(ctx)) return PUBLISHING_NOW

    // Once the build has written the generated files, the ones the new design changes are rewritten for the preview,
    // as the owner's theme switcher does.
    const saved = await saveSiteDesign(ctx.projectId, { direction, themeId })
    ctx.plan = saved.plan
    // A plan proposed earlier this turn is saved with the reply, so its card shows the theme it now has.
    if (ctx.proposedPlan) ctx.proposedPlan = ctx.plan
    if (saved.files.length > 0) ctx.run.emit({ type: "site-files", put: saved.files, removed: [] })
    ctx.run.emit({ type: "site-plan", plan: ctx.plan })
    return "Done. The whole site now uses this theme."
  },
})

const updateAppDescription = (integrations: boolean) =>
  `Change the built site: add, edit, rename, move or remove pages, add or edit the site's own components, and change its header and footer links, its name and its contact details${integrations ? ", and add, change or remove its server functions" : ""}. Put everything the person's latest message asks for in one call, and nothing from earlier messages. For the theme or the design direction, use set_theme instead. The work starts right after your reply.`

/** update_app, which also changes the site's server functions when `integrations` is on. */
function updateAppTool(integrations: boolean) {
  const parameters = integrations ? siteServerChangesSchema : siteChangesSchema
  return tool<typeof parameters, WebPlannerContext>({
    name: "update_app",
    description: updateAppDescription(integrations),
    parameters,
    async execute(input, runContext) {
      const ctx = runContext!.context
      if (outOfTime(ctx)) return OUT_OF_TIME
      if (ctx.status === "building") return "The site is being built right now, so wait until it finishes."
      if (!ctx.plan || ctx.builtPages === 0) return "No pages are built yet. Plan the site with propose_plan instead."
      if (ctx.changes) return "The changes are already queued. Tell the person what's being done."

      const { maxScreens } = PLANS[ctx.account.plan]
      const pageCount = ctx.plan.pages.length + input.addPages.length - input.removePageIds.length
      if (input.addPages.length > 0 && pageCount > maxScreens) {
        return `Nothing changed: ${pageLimitReached(ctx)} Offer to fold this into an existing page, or to replace a page.`
      }
      const paths = [...ctx.plan.pages.map((page) => pageFilePath(page)), ...ctx.plan.components.map(siteComponentPath)]
      const files = await readSiteFiles(ctx.projectId, paths)
      const options = integrations ? { services: serviceSlugs(ctx) } : {}
      const changes = planSiteChanges(ctx.plan, files, siteChangeRequestOf(input), maxScreens, options)
      if (typeof changes === "string") return `Nothing changed: ${changes} Fix it and call update_app again.`
      // The header, footer and site details are regenerated from the plan, so changing only them is free.
      const { free } = changes
      const missing = free ? null : creditsMissing(ctx, changes.plan)
      if (missing) return `Nothing changed: ${missing}`
      ctx.changes = changes
      return free
        ? "Queued. The header, footer and site details update right after your reply; no page is rebuilt."
        : "Queued. The changes start right after your reply, so don't say they're finished yet."
    },
  })
}

// As the mobile planner's: the agent only gets this tool, never CloudHike's own tools, which reach every project.
const setupBackend = tool<z.ZodObject<Record<string, never>>, WebPlannerContext>({
  name: "setup_backend",
  description:
    "Deploy the site's CloudHike backend and connect the site to it, so what visitors send is stored in the cloud and visitors can sign in. Adds only what the site's pages need. Waits until the services are running.",
  parameters: z.object({}),
  async execute(_input, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    if (!webProjectsEnabled()) return WEB_NOT_YET
    // The build writes the generated files too, so setting up now would race it. It sets the backend up when it finishes.
    if (ctx.status === "building") return "The site is being built right now, and the backend is set up when that finishes."
    if (ctx.builtPages === 0) return "No pages are built yet. The backend is set up on its own once the build finishes."
    if (!ctx.backend.accountConnected || ctx.backend.state === "disconnected") {
      return "CloudHike isn't connected. Call request_backend, which opens the Connect Backend dialog for them."
    }
    if (await publishing(ctx)) return PUBLISHING_NOW

    const result = await setUpBackend(ctx.project, { emit: (event) => ctx.run.emit(event) })
    ctx.backend = await getBackendStatus(ctx.projectId, ctx.project.userId)
    if (!result.ok) return `The backend wasn't set up: ${result.message}`
    if (isSitePlan(result.plan)) {
      ctx.plan = result.plan
      if (ctx.proposedPlan) ctx.proposedPlan = result.plan
    }
    return `Done. The site now saves to CloudHike, and these are running: ${result.services.map((service) => service.type).join(", ")}. What visitors sent before, which stayed in their own browsers, isn't moved over.`
  },
})

const requestBackendSchema = z.object({
  reason: z.string().describe("One plain sentence the owner sees: what in their site needs the backend."),
})

const requestBackend = tool<typeof requestBackendSchema, WebPlannerContext>({
  name: "request_backend",
  description:
    "Open the Connect Backend dialog for the owner, because the site needs the backend (what visitors send, such as bookings or orders, or visitor sign-in). The workspace sets the backend up once they connect.",
  parameters: requestBackendSchema,
  async execute({ reason }, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    if (ctx.backend.accountConnected && ctx.backend.state !== "disconnected") {
      return "The backend is already connected. If the site is built, call setup_backend."
    }
    // Connecting sets the backend up, which rewrites the site's files.
    if (await publishing(ctx)) return PUBLISHING_NOW
    ctx.backendRequested = true
    if (ctx.plan) {
      ctx.plan = await mergeSitePlan(ctx.projectId, { backendNeeded: true })
      // A plan proposed earlier this turn is saved with the reply, so its card keeps the reminder.
      if (ctx.proposedPlan) ctx.proposedPlan = ctx.plan
      ctx.run.emit({ type: "site-plan", plan: ctx.plan })
    }
    ctx.run.emit({ type: "backend-request", reason })
    return "The Connect Backend dialog is open. Tell the owner in one sentence what it's for and that it takes a minute; they don't need to type anything after connecting."
  },
})

// ---- Outside services, with the integrations on: the same names, parameters and answers as the mobile planner's ----

/** Why a website can't keep this service, or null: its keys become the site server's environment variables. */
function siteServiceProblem(definition: ServiceDefinition): string | null {
  const names = [...definition.fields.map((field) => field.name), ...(definition.authKind === "oauth2" ? [refreshTokenName(definition.slug)] : [])]
  return siteServiceSlugProblem(definition.slug) ?? names.map(siteEnvNameProblem).find((problem) => problem !== null) ?? null
}

const registerService = tool<typeof serviceDefinitionSchema, WebPlannerContext>({
  name: "register_service",
  description:
    "Add or update an outside service the site needs (a payment provider, a calendar, an AI provider), with the credentials the owner must provide. Opens the dialog where the owner enters them. Never ask for credentials in the chat.",
  parameters: serviceDefinitionSchema,
  async execute(input, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    // The site's credentials reach its server's environment, which a publish is taking its snapshot of.
    if (await publishing(ctx)) return PUBLISHING_NOW
    const definition = normalizeService(input)
    if (typeof definition === "string") return `Service not saved: ${definition} Fix it and call register_service again.`
    const problem = siteServiceProblem(definition)
    if (problem) return `Service not saved: ${problem} Fix it and call register_service again.`

    const wasConnected = ctx.services.some((service) => service.slug === definition.slug && service.status === "connected")
    const summary = await registerServiceDefinition(ctx.projectId, definition)
    if (typeof summary === "string") return `Service not saved: ${summary} Fix it and call register_service again.`
    // A connected service's new fields or hosts change what the site's server holds, in the preview and live; when
    // nothing it holds changed, that does nothing.
    if (wasConnected || summary.status === "connected") afterSiteCredentialsChanged(ctx.projectId)
    const summaries = await listServiceSummaries(ctx.projectId)
    ctx.run.emit({ type: "services", services: summaries })
    ctx.services = plannerServices(summaries)

    if (summary.status !== "connected") {
      ctx.run.emit({ type: "service-request", slug: definition.slug })
      return "The dialog is open. The owner adds the values there, never in the chat. Tell them in one or two sentences what to get and that it's stored encrypted."
    }
    return "Already connected."
  },
})

const notesSchema = z.object({ slug: z.string().describe("The service's slug, e.g. 'google-calendar'") })

const readServiceNotes = tool<typeof notesSchema, WebPlannerContext>({
  name: "read_service_notes",
  description:
    "Read the research notes saved for a service the site already has. Call it before register_service updates that service, so nothing learned earlier is lost.",
  parameters: notesSchema,
  async execute({ slug }, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    const notes = await getServiceNotes(ctx.projectId, slug)
    if (notes === null) return `No service "${slug}" is registered.`
    return `Notes saved for ${slug}:\n${notes || "(none)"}\n\nWhen you call register_service for it again, keep everything here that's still true and add what you learned.`
  },
})

const lessonSchema = z.object({
  service: z.string().describe("The service's slug, e.g. 'google-calendar'"),
  lesson: z.string().describe("One short sentence of what was learned, such as which endpoint is too slow to wait for. No credentials. At most 300 characters."),
})

const addServiceLesson = tool<typeof lessonSchema, WebPlannerContext>({
  name: "add_service_lesson",
  description:
    "Save one lesson about an outside service the site already has, such as an endpoint that's too slow to wait for or a field that's often missing. It only adds a line to that service's notes, so later server functions are written with it in mind. It changes nothing else of the service.",
  parameters: lessonSchema,
  async execute({ service, lesson }, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    if (await publishing(ctx)) return PUBLISHING_NOW
    // The store refuses the same lessons; checked first so one with a key never reaches it.
    const cleaned = cleanLesson(lesson)
    if (typeof cleaned !== "string") return `Lesson not saved: ${cleaned.refused}`
    const result = await addLessonToService(ctx.projectId, service.trim(), lesson)
    if (!result.ok) return `Lesson not saved: ${result.reason}`
    return result.added ? "Saved. Later server functions for this service will be written with it in mind." : "That lesson was already saved."
  },
})

/**
 * The web planner's tools: Phase 3's, and with `integrations` the outside services' and research tools, as the
 * mobile planner has them. The instructions get the same flag, so they can't disagree.
 */
export function webPlannerTools(integrations = integrationsEnabled()): Tool<WebPlannerContext>[] {
  const base = [proposePlanTool(integrations), confirmPlan, updateAppTool(integrations), setTheme, setupBackend, requestBackend]
  return integrations ? [...base, registerService, readServiceNotes, addServiceLesson, ...createResearchTools<WebPlannerContext>()] : base
}

// One agent per value of the flag, made when a turn first needs it, so a flag change needs no restart here.
const webPlannerAgents = new Map<boolean, Agent<WebPlannerContext>>()

function webPlannerAgentOf(integrations: boolean) {
  let agent = webPlannerAgents.get(integrations)
  if (!agent) {
    agent = new Agent<WebPlannerContext>({
      name: "AppxPrompt Web Planner",
      model: PLANNER_MODEL,
      instructions: (runContext) => webPlannerInstructions(runContext.context),
      tools: webPlannerTools(integrations),
    })
    webPlannerAgents.set(integrations, agent)
  }
  return agent
}

// As the mobile planner's, which the research tools need.
const MAX_PLANNER_TURNS = 24

// The status keys are the mobile planner's.
const TOOL_STATUS: Record<string, StatusKey> = {
  propose_plan: "draftingPlan",
  confirm_plan: "confirmingPlan",
  update_app: "workingOutChanges",
  set_theme: "changingTheme",
  setup_backend: "settingUpBackend",
  request_backend: "connectingBackend",
  register_service: "registeringService",
  web_search: "searchingWeb",
  read_page: "readingDocs",
  read_service_notes: "readingServiceNotes",
  add_service_lesson: "savingLesson",
}

/**
 * Answers the latest message of a website's chat: interviews, proposes or revises the site plan, confirms it, plans
 * changes to the built site, or switches its theme. Streams everything to `run`, saves the reply, and says whether
 * the build should start and which changes to make.
 */
export async function runWebPlannerTurn(
  projectRun: ProjectRun,
  project: Project,
  assetNames: string[],
  account: WebPlannerState["account"]
): Promise<{ confirmed: boolean; plan: SitePlan | null; changes: SiteChanges | null }> {
  if (!isWebPlatform(project.platform)) throw new Error("The web planner only plans websites.")
  const turnStartedAt = Date.now()
  configureAgents()

  // Requests a finished build took care of are left out, so the agent can't act on them again.
  const thread = await db
    .select({ role: messages.role, content: messages.content, plan: messages.sitePlan })
    .from(messages)
    .where(and(eq(messages.projectId, project.id), eq(messages.handled, false), eq(messages.archived, false)))
    .orderBy(messages.createdAt)

  const integrations = integrationsEnabled()
  const [pageRows, serverRows, summaries] = await Promise.all([
    sitePageCostRows(project.id),
    ifIntegrations(() => listServerRoutes(project.id)),
    ifIntegrations(() => listServiceSummaries(project.id)),
  ])
  const locale = chatLocale(project)
  const context: WebPlannerContext = {
    integrations,
    services: plannerServices(summaries),
    research: newResearchBudget(),
    project,
    backend: await getBackendStatus(project.id, project.userId),
    backendRequested: false,
    projectId: project.id,
    run: projectRun,
    pageRows,
    serverRows,
    status: project.status,
    plan: isSitePlan(project.plan) ? project.plan : null,
    builtPages: pageRows.filter((row) => row.code).length,
    assetNames,
    account,
    locale,
    proposedPlan: null,
    confirmed: false,
    changes: null,
    priorAssistantReplies: thread.filter((message) => message.role === "assistant").length,
    latestUserMessage: [...thread].reverse().find((message) => message.role === "user")?.content ?? "",
    interviewBlocked: false,
    turnStartedAt,
  }

  projectRun.emit(statusEvent(thread.length > 1 ? "readingMessage" : "readingRequest"))
  const input = toInputItems(thread)
  const opts = { maxTurns: MAX_PLANNER_TURNS, toolStatus: TOOL_STATUS }
  // A hard stop, so the reply is saved before the platform ends the request.
  const stop = new AbortController()
  const stopTimer = setTimeout(() => stop.abort(), Math.max(0, turnStartedAt + PLANNER_HARD_STOP_MS - Date.now()))
  let text = ""
  let failedCall = false
  let stopped = false
  try {
    const first = await streamAgentRun(webPlannerAgentOf(context.integrations), projectRun, context, input, "", stop.signal, opts)
    text = first.text
    stopped = first.stopped
    failedCall = first.leaked !== null && !first.toolRan

    // The model wrote a tool call out as text, so nothing happened. It gets one more go, if there's time.
    if (failedCall && !stopped && canRetry(context)) {
      const retryInput = [...input, assistant(text || "…"), user(leakedCallNudge(first.leaked))]
      const retry = await streamAgentRun(webPlannerAgentOf(context.integrations), projectRun, context, retryInput, text, stop.signal, opts)
      text += retry.text
      stopped = retry.stopped
      failedCall = retry.leaked !== null && !retry.toolRan
    }
  } finally {
    clearTimeout(stopTimer)
  }

  projectRun.emit({ type: "status", label: null })
  // The route has already set the project's chat language to the language of this message.
  const fixed = translatorFor(locale, "agentMessages")
  const content = turnReply(
    { stopped, text, failedCall, confirmed: context.confirmed, changes: Boolean(context.changes), proposedPlan: Boolean(context.proposedPlan) },
    {
      turnStopped: fixed("turnStopped"),
      noReply: fixed("noReply"),
      planStarting: fixed("planStarting"),
      changesStarting: fixed("changesStarting"),
      planProposed: fixed("sitePlanProposed"),
    }
  )

  const [saved] = await db
    .insert(messages)
    .values({ projectId: project.id, role: "assistant", content, sitePlan: context.proposedPlan })
    .returning({ id: messages.id, role: messages.role, content: messages.content, plan: messages.sitePlan })
  projectRun.emit({ type: "site-message", message: saved })

  return { confirmed: context.confirmed, plan: context.plan, changes: context.changes }
}
