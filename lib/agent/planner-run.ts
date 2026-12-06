// The streaming loop both planners run their agent through, and the thread helpers they share.

import { assistant, run, user, type Agent, type AgentInputItem, type RunStreamEvent } from "@openai/agents"

import { statusEvent, type ChatMessage, type StatusKey } from "@/lib/agent-protocol"
import { createLeakFilter, findLeakedToolCall } from "@/lib/agent/leaked-tool-call"
import { endRunAtMaxTurns } from "@/lib/agent/max-turns"
import type { ProjectRun } from "@/lib/agent/runs"
import { expandNumberReply } from "@/lib/interview-choices"

/** True when the person wants a plan now, without more questions. */
export function declinesInterview(text: string) {
  return /\b(just (build|plan|do it)|you decide|your call|skip (the )?questions|don'?t ask|do not ask|no questions|go ahead and (plan|build)|surprise me|whatever you think)\b/i.test(text)
}

/** The chat as the model reads it. `plan` is an app's or a website's: only whether a message has one matters. */
export function toInputItems(thread: (Pick<ChatMessage, "role" | "content"> & { plan?: unknown })[]): AgentInputItem[] {
  return thread.map((message, index) => {
    // A call written out as text did nothing, and seeing it would teach the model to do it again.
    if (message.role === "assistant") return assistant(findLeakedToolCall(message.content).visible || "…")
    const previous = thread.slice(0, index).findLast((item) => item.role === "assistant")
    // "1" or "1, 3" means those interview options. The chat keeps the number; the model reads the option.
    const content = previous ? expandNumberReply(message.content, previous.content, Boolean(previous.plan)) : message.content
    return user(content)
  })
}

/** Model-facing, so English: why the last reply did nothing, and what to do instead. */
export function leakedCallNudge(tool: string | null) {
  const call = tool ? `the ${tool} call` : "a tool call"
  return `Your last reply wrote ${call} out as text instead of calling the tool, so nothing happened and the person didn't see it. Call the tool now, through the tool interface, with the arguments you meant. Don't repeat what you already told them.`
}

/**
 * One run of a planner agent, streamed to the person. A tool call the model writes out as text
 * never reaches the chat: `leaked` names it, and `toolRan` says whether any real call ran.
 * `before` is what the person has already seen, so new text starts a new paragraph.
 */
export async function streamAgentRun<C extends { confirmed: boolean; changes: unknown; proposedPlan: unknown }>(
  agent: Agent<C>,
  projectRun: ProjectRun,
  context: C,
  input: AgentInputItem[],
  before: string,
  signal: AbortSignal,
  opts: { maxTurns: number; toolStatus: Record<string, StatusKey> }
): Promise<{ text: string; leaked: string | null; toolRan: boolean; stopped: boolean }> {
  let text = ""
  let responseHasText = false
  let toolRan = false
  const filter = createLeakFilter()
  const announcedTools = new Set<string>()

  const show = (shown: string) => {
    if (!shown) return
    text += shown
    projectRun.emit({ type: "text-delta", delta: shown })
  }

  // A tool that hangs can keep the stream from ending, so the hard stop also ends the wait for the next event.
  const hardStop = new Promise<"stopped">((resolve) => {
    if (signal.aborted) resolve("stopped")
    else signal.addEventListener("abort", () => resolve("stopped"), { once: true })
  })

  try {
    const result = await Promise.race([
      run(agent, input, { stream: true, context, maxTurns: opts.maxTurns, errorHandlers: endRunAtMaxTurns, signal }),
      hardStop,
    ])
    if (result === "stopped") return { text: text.trimEnd(), leaked: filter.leaked, toolRan, stopped: true }

    const events = result[Symbol.asyncIterator]()
    while (true) {
      const next = await Promise.race([events.next(), hardStop])
      if (next === "stopped") {
        events.return?.().catch(() => {})
        return { text: text.trimEnd(), leaked: filter.leaked, toolRan, stopped: true }
      }
      if (next.done) break
      handle(next.value)
    }
    await Promise.race([result.completed, hardStop])
  } catch (error) {
    if (!signal.aborted) throw error
    return { text: text.trimEnd(), leaked: filter.leaked, toolRan, stopped: true }
  }
  if (signal.aborted) return { text: text.trimEnd(), leaked: filter.leaked, toolRan, stopped: true }
  show(filter.flush())

  return { text: text.trimEnd(), leaked: filter.leaked, toolRan, stopped: false }

  function handle(event: RunStreamEvent) {
    if (event.type === "raw_model_stream_event") {
      const data = event.data
      if (data.type === "response_started") {
        responseHasText = false
        projectRun.emit(statusEvent(context.confirmed ? "startingBuild" : context.changes ? "startingChanges" : context.proposedPlan ? "summarizingPlan" : "thinking"))
      } else if (data.type === "output_text_delta") {
        // Text from separate model calls (before and after a tool call) becomes paragraphs.
        const delta = !responseHasText && (before || text) ? `\n\n${data.delta}` : data.delta
        if (!responseHasText) projectRun.emit({ type: "status", label: null })
        responseHasText = true
        show(filter.push(delta))
      } else if (data.type === "model") {
        // Raw Chat Completions chunks: reasoning and tool calls show up here first.
        const delta = (data.event as RawChunk)?.choices?.[0]?.delta
        if (typeof delta?.reasoning === "string" && delta.reasoning) {
          projectRun.emit({ type: "reasoning-delta", delta: delta.reasoning })
        }
        for (const call of delta?.tool_calls ?? []) {
          const name = call.function?.name
          if (name && opts.toolStatus[name] && !announcedTools.has(name)) {
            announcedTools.add(name)
            projectRun.emit(statusEvent(opts.toolStatus[name]))
          }
        }
      }
    } else if (event.type === "run_item_stream_event" && event.name === "tool_output") {
      toolRan = true
      announcedTools.clear()
    }
  }
}

export type RawChunk = {
  choices?: {
    delta?: {
      reasoning?: unknown
      tool_calls?: { function?: { name?: string } }[]
    }
  }[]
}
