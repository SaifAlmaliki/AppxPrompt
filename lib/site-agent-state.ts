// What a website project's workspace knows of its agent, kept from the streamed events. Client-safe.

import { activityOf, type Activity, type AgentEvent, type ChatMessage, type ProjectServerRoute } from "@/lib/agent-protocol"
import type { BackendStatus } from "@/lib/backend-protocol"
import type { SiteFile } from "@/lib/generated-site/files"
import type { ProjectStatus } from "@/lib/projects"
import type { ServiceSummary } from "@/lib/services/protocol"
import { isSitePlan, type ProjectPage, type SiteChatMessage, type SitePlan, type SiteWritingFile } from "@/lib/site-protocol"

export type SiteAgentState = {
  messages: SiteChatMessage[]
  status: ProjectStatus
  plan: SitePlan | null
  pages: ProjectPage[]
  /** The site's server functions and helpers, as a build reports them. */
  serverRoutes: ProjectServerRoute[]
  /** The services the site uses. Empty for someone the project was shared with. */
  services: ServiceSummary[]
  /** The services the agent asked for, in order, each until its dialog has opened. */
  serviceRequests: string[]
  /** The project's name, which the planner may give it. */
  title: string
  backend: BackendStatus
  /** Why the agent wants the Connect Backend dialog open, until it has opened. */
  backendRequest: string | null
  /** True while a request to the agent is open. */
  busy: boolean
  /** What the agent is doing right now. */
  activity: Activity | null
  /** The reply being written, before it's saved. */
  streamingText: string
  reasoning: string
  error: string | null
  /** Every stored file the person may see. */
  files: SiteFile[]
  /** The file a build step is writing, with its code streamed so far. */
  writing: (SiteWritingFile & { code: string }) | null
  /** The file written last, kept on screen between files: as streamed, then as stored once its save lands. */
  lastWritten: { path: string; code: string } | null
  /**
   * How many saves rewrote lib/site-hosts.json. The site's next.config.ts reads it only when next dev starts, and
   * the server stops the VM for it, so the workspace asks for a new one each time this grows.
   */
  siteHostsChanges: number
}

const SITE_HOSTS_PATH = "lib/site-hosts.json"

export type SiteAgentAction =
  | { type: "begin"; optimistic?: SiteChatMessage }
  | { type: "reconnect" }
  | { type: "event"; event: AgentEvent }
  | { type: "fail"; message: string; removeId?: string }
  | { type: "end" }
  | ({ type: "backend-changed" } & BackendChange)
  | { type: "backend-request-handled" }
  | { type: "service-changed"; slug: string; summary: ServiceSummary | null }
  | { type: "service-request-handled" }

/** What linking or disconnecting the backend changed: its status, the plan, and the generated files rewritten for it. */
export type BackendChange = { backend: BackendStatus; plan: SitePlan | null; files: SiteFile[] }

const isSiteFile = (value: unknown): value is SiteFile =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as SiteFile).path === "string" &&
  typeof (value as SiteFile).content === "string"

/**
 * What the backend route's answer to a link or a disconnect changes. A link changes neither the plan nor the files:
 * the agent sets the backend up after it, and sends those itself. A disconnect takes the backend out of the plan, as
 * the route does, and a website's answer holds the generated files it rewrote. Null for an answer that isn't a status.
 */
export function backendChangeOf(method: "POST" | "DELETE", plan: SitePlan | null, answer: unknown): BackendChange | null {
  if (typeof answer !== "object" || answer === null || typeof (answer as BackendStatus).state !== "string") return null
  const { files, ...backend } = answer as BackendStatus & { files?: unknown }
  if (method === "POST") return { backend, plan, files: [] }
  let next = plan
  if (plan) {
    const { backend: _backend, ...rest } = plan
    next = rest
  }
  return { backend, plan: next, files: Array.isArray(files) ? files.filter(isSiteFile) : [] }
}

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
      // A delivery that ended in an error may never have said the write was over.
      return { ...state, busy: false, activity: null, writing: null }
    case "event":
      return applyEvent(state, action.event)
    case "backend-changed":
      return { ...withFiles(state, action.files, []), backend: action.backend, plan: action.plan }
    case "backend-request-handled":
      return { ...state, backendRequest: null }
    // As useProjectAgent's: what the services dialog saved, or null for a service it took out of the site.
    case "service-changed": {
      const { summary, slug } = action
      if (!summary) return { ...state, services: state.services.filter((s) => s.slug !== slug) }
      return {
        ...state,
        services: state.services.some((s) => s.slug === slug)
          ? state.services.map((s) => (s.slug === slug ? summary : s))
          : [...state.services, summary],
      }
    }
    case "service-request-handled":
      return { ...state, serviceRequests: state.serviceRequests.slice(1) }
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

/** The pages with one page's code changed; the same array when no page matches. */
function withPageCode(pages: ProjectPage[], id: string, code: (current: string | null) => string): ProjectPage[] {
  if (!pages.some((p) => p.id === id)) return pages
  return pages.map((p) => (p.id === id ? { ...p, code: code(p.code) } : p))
}

/** Deltas come often, so only the file being written and its page change; the stored files stay as they are. */
function withDelta(state: SiteAgentState, streamId: string, delta: string): SiteAgentState {
  const writing = state.writing?.streamId === streamId ? state.writing : null
  const pages = withPageCode(state.pages, streamId, (code) => (code ?? "") + delta)
  if (!writing && pages === state.pages) return state
  return { ...state, pages, writing: writing ? { ...writing, code: writing.code + delta } : state.writing }
}

function withFiles(state: SiteAgentState, put: SiteFile[], removed: string[]): SiteAgentState {
  if (put.length === 0 && removed.length === 0) return state
  const hosts = put.find((file) => file.path === SITE_HOSTS_PATH)
  // A build's events replay when the workspace attaches again, and the same content changes nothing.
  const hostsChanged = hosts !== undefined && state.files.find((file) => file.path === SITE_HOSTS_PATH)?.content !== hosts.content
  const saved = new Map(put.map((file) => [file.path, file]))
  const gone = new Set(removed)
  const files = state.files.filter((file) => !gone.has(file.path)).map((file) => saved.get(file.path) ?? file)
  const kept = new Set(files.map((file) => file.path))
  for (const file of saved.values()) if (!kept.has(file.path)) files.push(file)
  const pages = state.pages.some((p) => saved.has(p.filePath) || gone.has(p.filePath))
    ? state.pages.map((p) =>
        saved.has(p.filePath) ? { ...p, code: saved.get(p.filePath)!.content } : gone.has(p.filePath) ? { ...p, code: null } : p
      )
    : state.pages
  const writing = state.writing && (saved.has(state.writing.path) || gone.has(state.writing.path)) ? null : state.writing
  return {
    ...state,
    files,
    pages,
    writing,
    lastWritten: lastWrittenAfter(state, writing !== state.writing, saved, gone),
    siteHostsChanges: hostsChanged ? state.siteHostsChanges + 1 : state.siteHostsChanges,
  }
}

/** The last written file stays on screen once it's saved, now as stored, and goes when it's removed. */
function lastWrittenAfter(
  state: SiteAgentState,
  writingEnded: boolean,
  saved: Map<string, SiteFile>,
  gone: Set<string>
): SiteAgentState["lastWritten"] {
  // A write whose save lands before its end becomes the last written file too.
  const shown = writingEnded ? state.writing : state.lastWritten
  if (!shown || gone.has(shown.path)) return null
  const stored = saved.get(shown.path)
  return stored ? { path: shown.path, code: stored.content } : state.lastWritten
}

function storedLastWritten(state: SiteAgentState): SiteAgentState["lastWritten"] {
  const path = state.writing?.path ?? state.lastWritten?.path
  const stored = path ? state.files.find((file) => file.path === path) : undefined
  return stored ? { path: stored.path, code: stored.content } : null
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
      // Whatever the status, no write is still going: a failed delivery may lose the write's end. The view stays on
      // the last file only as stored, so code that was never saved isn't left on screen.
      return { ...state, status: event.status, writing: null, lastWritten: storedLastWritten(state) }
    case "project-title":
      return { ...state, title: event.title }
    case "backend":
      return { ...state, backend: event.backend }
    case "backend-request":
      return { ...state, backendRequest: event.reason }
    case "services":
      return { ...state, services: event.services }
    case "service-request":
      return state.serviceRequests.includes(event.slug) ? state : { ...state, serviceRequests: [...state.serviceRequests, event.slug] }
    case "pages":
      return { ...state, pages: event.pages }
    case "page":
      return { ...state, pages: state.pages.map((p) => (p.id === event.page.id ? event.page : p)) }
    // As useProjectAgent's: the build's routes, then each as it changes. Their code is in the site's files.
    case "server-routes":
      return { ...state, serverRoutes: event.routes }
    case "server-route":
      return {
        ...state,
        serverRoutes: state.serverRoutes.some((r) => r.path === event.route.path)
          ? state.serverRoutes.map((r) => (r.path === event.route.path ? event.route : r))
          : [...state.serverRoutes, event.route],
      }
    case "site-writing":
      if (!event.file) {
        if (!state.writing) return state
        return { ...state, writing: null, lastWritten: { path: state.writing.path, code: state.writing.code } }
      }
      return {
        ...state,
        writing: { ...event.file, code: "" },
        lastWritten: null,
        // A page's code starts again, as a rewrite starts it over.
        pages: event.file.kind === "page" ? withPageCode(state.pages, event.file.streamId, () => "") : state.pages,
      }
    case "code-delta":
      return withDelta(state, event.screenId, event.delta)
    case "site-files":
      return withFiles(state, event.put, event.removed)
    case "done":
      return state.writing ? { ...state, writing: null } : state
    case "error":
      return { ...state, error: event.message, activity: null, streamingText: "", reasoning: "" }
    default:
      // A mobile event, one a later task handles, or one from a newer server.
      return state
  }
}
