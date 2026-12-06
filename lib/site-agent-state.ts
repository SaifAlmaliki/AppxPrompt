// What a website project's workspace knows of its agent, kept from the streamed events. Client-safe.

import { activityOf, type Activity, type AgentEvent, type ChatMessage } from "@/lib/agent-protocol"
import type { ProjectStatus } from "@/lib/projects"
import { isSitePlan, type ProjectPage, type SiteChatMessage, type SitePlan } from "@/lib/site-protocol"

export type SiteAgentState = {
  messages: SiteChatMessage[]
  status: ProjectStatus
  plan: SitePlan | null
  pages: ProjectPage[]
  /** The project's name, which the planner may give it. */
  title: string
  /** True while a request to the agent is open. */
  busy: boolean
  /** What the agent is doing right now. */
  activity: Activity | null
  /** The reply being written, before it's saved. */
  streamingText: string
  reasoning: string
  error: string | null
}

export type SiteAgentAction =
  | { type: "begin"; optimistic?: SiteChatMessage }
  | { type: "reconnect" }
  | { type: "event"; event: AgentEvent }
  | { type: "fail"; message: string; removeId?: string }
  | { type: "end" }

export function siteAgentReducer(state: SiteAgentState, action: SiteAgentAction): SiteAgentState {
  switch (action.type) {
    case "begin":
      return {
        ...state,
        busy: true,
        error: null,
        messages: action.optimistic ? [...state.messages, action.optimistic] : state.messages,
      }
    case "reconnect":
      // The agent replays what's in progress when we attach again.
      return { ...state, streamingText: "", reasoning: "" }
    case "fail":
      return {
        ...state,
        error: action.message,
        activity: null,
        streamingText: "",
        reasoning: "",
        messages: action.removeId ? state.messages.filter((m) => m.id !== action.removeId) : state.messages,
      }
    case "end":
      return { ...state, busy: false, activity: null }
    case "event":
      return applyEvent(state, action.event)
  }
}

/** A mobile-shaped message, with only a website's plan kept. */
function siteMessageOf(message: ChatMessage): SiteChatMessage {
  return { ...message, plan: isSitePlan(message.plan) ? message.plan : null }
}

function withMessage(state: SiteAgentState, message: SiteChatMessage): SiteAgentState {
  return {
    ...state,
    // A build's events replay from the beginning, so this message may be here already.
    messages: state.messages.some((m) => m.id === message.id) ? state.messages : [...state.messages, message],
    streamingText: "",
    reasoning: "",
  }
}

function applyEvent(state: SiteAgentState, event: AgentEvent): SiteAgentState {
  switch (event.type) {
    case "status":
      return { ...state, activity: activityOf(event) }
    case "reasoning-delta":
      return { ...state, reasoning: state.reasoning + event.delta }
    case "text-delta":
      return { ...state, streamingText: state.streamingText + event.delta }
    case "message":
      return withMessage(state, siteMessageOf(event.message))
    case "site-message":
      return withMessage(state, event.message)
    case "site-plan":
      return { ...state, plan: event.plan }
    case "project-status":
      return { ...state, status: event.status }
    case "project-title":
      return { ...state, title: event.title }
    case "pages":
      return { ...state, pages: event.pages }
    case "page":
      return { ...state, pages: state.pages.map((p) => (p.id === event.page.id ? event.page : p)) }
    case "code-delta":
      if (!state.pages.some((p) => p.id === event.screenId)) return state
      return {
        ...state,
        pages: state.pages.map((p) => (p.id === event.screenId ? { ...p, code: (p.code ?? "") + event.delta } : p)),
      }
    case "error":
      return { ...state, error: event.message, activity: null, streamingText: "", reasoning: "" }
    default:
      // A mobile event, one a later task handles, or one from a newer server.
      return state
  }
}
