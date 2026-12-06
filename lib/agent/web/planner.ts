// The planner a website owner chats with: it interviews them, proposes and revises the site plan, confirms it and
// switches the site's theme. Server only. The agent route calls it only for website projects.

import { Agent, assistant, tool, user, type Tool } from "@openai/agents"
import { and, eq } from "drizzle-orm"
import { z } from "zod"

import { db, messages, projects, type Project } from "@/db"
import { statusEvent, type StatusKey } from "@/lib/agent-protocol"
import { configureAgents, PLANNER_MODEL } from "@/lib/agent/config"
import { firstPlanGate, MAX_INTERVIEW_REPLIES, MIN_INTERVIEW_REPLIES } from "@/lib/agent/first-plan-gate"
import { declinesInterview, leakedCallNudge, streamAgentRun, toInputItems } from "@/lib/agent/planner-run"
import type { ProjectRun } from "@/lib/agent/runs"
import { canRetry, OUT_OF_TIME, outOfTime, PLANNER_HARD_STOP_MS, turnReply } from "@/lib/agent/turn-budget"
import { webPlannerInstructions, type WebPlannerState } from "@/lib/agent/web/instructions"
import { sitePageCostRows } from "@/lib/agent/web/pages-store"
import { mergeSitePlan, normalizeSitePlan, sitePlanSchema, sitePlanTitle } from "@/lib/agent/web/site-plan"
import { pageLimitMessage } from "@/lib/billing/credits"
import { DESIGN_DIRECTIONS, DIRECTION_IDS, normalizeSiteDesign } from "@/lib/generated-site/directions"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { putSiteFiles } from "@/lib/generated-site/store"
import { chatLocale, translatorFor } from "@/lib/i18n/server"
import { buildCost, PLANS } from "@/lib/plans"
import { isWebPlatform } from "@/lib/projects"
import { getSiteRunner } from "@/lib/site-sandbox/runner"
import { isSitePlan, type SitePlan } from "@/lib/site-protocol"

export type WebPlannerContext = WebPlannerState & {
  project: Project
  projectId: string
  run: ProjectRun
  /** Each planned page with its code once it's built, for the credits check. */
  pageRows: { slug: string; code: string | null }[]
  /** The plan proposed during this turn, saved with the reply. */
  proposedPlan: SitePlan | null
  confirmed: boolean
  /** Changing a built site arrives in Phase 4, so a turn never has changes. */
  changes: null
  /** Assistant replies already saved in this chat, before this turn. */
  priorAssistantReplies: number
  /** The person's latest message, used to see if they want to skip the interview. */
  latestUserMessage: string
  /** Set once propose_plan is refused this turn, so it isn't tried again until they've been asked something. */
  interviewBlocked: boolean
  /** When this turn started, so tools can stop in time. */
  turnStartedAt: number
}

/** Model-facing: the answer of a tool websites don't have yet. */
export const WEB_NOT_YET = "This isn't available for websites yet. Tell the person it arrives in a coming update."

const UPGRADE_NOTE = "The person now sees a popup about upgrading to Pro, so mention it in one short sentence and don't repeat what it says."

/** For a plan Free's page limit stops. Pro has nothing to upgrade to, so it only gets the reason. */
function pageLimitReached(ctx: WebPlannerContext) {
  if (ctx.account.plan !== "free") return pageLimitMessage(ctx.account.plan)
  ctx.run.emit({ type: "upgrade", reason: "screens" })
  return `${pageLimitMessage(ctx.account.plan)} ${UPGRADE_NOTE}`
}

/** Checks there's enough for the build, so the reply can say so. The build itself is what charges for it. */
function creditsMissing(ctx: WebPlannerContext, plan: SitePlan) {
  const cost = buildCost(plan, ctx.pageRows)
  if (cost <= ctx.account.credits) return null
  ctx.run.emit({ type: "upgrade", reason: "credits" })
  return `This costs ${cost} credits and the person has ${ctx.account.credits}. ${UPGRADE_NOTE}`
}

const proposePlan = tool<typeof sitePlanSchema, WebPlannerContext>({
  name: "propose_plan",
  description: `Show the person the site plan (or a revised plan) as a card in the chat, with a button to confirm it. Always pass the complete plan. On a project with no plan yet, don't call this until they have answered at least ${MIN_INTERVIEW_REPLIES} questions (up to ${MAX_INTERVIEW_REPLIES} if you're still unsure), or they told you to decide. Revising a plan they can already see is immediate.`,
  parameters: sitePlanSchema,
  async execute(input, runContext) {
    const ctx = runContext!.context
    if (outOfTime(ctx)) return OUT_OF_TIME
    if (ctx.status === "building") return "The site is being built right now, so the plan can't change."
    if (ctx.builtPages > 0) return "The site is already built. Changing it by chat arrives in a coming update."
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

    ctx.plan = await mergeSitePlan(ctx.projectId, { design: normalizeSiteDesign({ direction, themeId }) })
    // A plan proposed earlier this turn is saved with the reply, so its card shows the theme it now has.
    if (ctx.proposedPlan) ctx.proposedPlan = ctx.plan
    // Once the build has written the generated files, they're rewritten from the new design for the preview.
    if (ctx.plan.buildSteps?.shell) {
      const files = generatedSiteFiles(ctx.plan)
      await putSiteFiles(ctx.projectId, files)
      await getSiteRunner().sync(ctx.projectId, files)
      ctx.run.emit({ type: "site-files", put: files, removed: [] })
    }
    ctx.run.emit({ type: "site-plan", plan: ctx.plan })
    return "Done. The whole site now uses this theme."
  },
})

const requestSchema = z.object({ request: z.string().describe("What the person asked for, in a sentence") })

function notYet(name: string, description: string) {
  return tool<typeof requestSchema, WebPlannerContext>({
    name,
    description,
    parameters: requestSchema,
    async execute() {
      return WEB_NOT_YET
    },
  })
}

const updateApp = notYet("update_app", "Change the built site.")
const setupBackend = notYet("setup_backend", "Deploy the site's backend.")
const requestBackend = notYet("request_backend", "Open the Connect Backend dialog for the owner.")

/** The web planner's tools. Later phases replace the ones that answer WEB_NOT_YET. */
export function webPlannerTools(): Tool<WebPlannerContext>[] {
  return [proposePlan, confirmPlan, updateApp, setTheme, setupBackend, requestBackend]
}

let webPlannerAgent: Agent<WebPlannerContext> | null = null

function webPlannerAgentOf() {
  return (webPlannerAgent ??= new Agent<WebPlannerContext>({
    name: "AppxPrompt Web Planner",
    model: PLANNER_MODEL,
    instructions: (runContext) => webPlannerInstructions(runContext.context),
    tools: webPlannerTools(),
  }))
}

// As the mobile planner's, which Phase 7's research tools need.
const MAX_PLANNER_TURNS = 24

const TOOL_STATUS: Record<string, StatusKey> = {
  propose_plan: "draftingPlan",
  confirm_plan: "confirmingPlan",
  update_app: "workingOutChanges",
  set_theme: "changingTheme",
  setup_backend: "settingUpBackend",
  request_backend: "connectingBackend",
}

/**
 * Answers the latest message of a website's chat: interviews, proposes or revises the site plan, confirms it, or
 * switches its theme. Streams everything to `run`, saves the reply, and says whether the build should start.
 */
export async function runWebPlannerTurn(
  projectRun: ProjectRun,
  project: Project,
  assetNames: string[],
  account: WebPlannerState["account"]
): Promise<{ confirmed: boolean; plan: SitePlan | null; changes: null }> {
  if (!isWebPlatform(project.platform)) throw new Error("The web planner only plans websites.")
  const turnStartedAt = Date.now()
  configureAgents()

  // Requests a finished build took care of are left out, so the agent can't act on them again.
  const thread = await db
    .select({ role: messages.role, content: messages.content, plan: messages.sitePlan })
    .from(messages)
    .where(and(eq(messages.projectId, project.id), eq(messages.handled, false), eq(messages.archived, false)))
    .orderBy(messages.createdAt)

  const pageRows = await sitePageCostRows(project.id)
  const locale = chatLocale(project)
  const context: WebPlannerContext = {
    project,
    projectId: project.id,
    run: projectRun,
    pageRows,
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
    const first = await streamAgentRun(webPlannerAgentOf(), projectRun, context, input, "", stop.signal, opts)
    text = first.text
    stopped = first.stopped
    failedCall = first.leaked !== null && !first.toolRan

    // The model wrote a tool call out as text, so nothing happened. It gets one more go, if there's time.
    if (failedCall && !stopped && canRetry(context)) {
      const retryInput = [...input, assistant(text || "…"), user(leakedCallNudge(first.leaked))]
      const retry = await streamAgentRun(webPlannerAgentOf(), projectRun, context, retryInput, text, stop.signal, opts)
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
    { stopped, text, failedCall, confirmed: context.confirmed, changes: false, proposedPlan: Boolean(context.proposedPlan) },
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

  return { confirmed: context.confirmed, plan: context.plan, changes: null }
}
