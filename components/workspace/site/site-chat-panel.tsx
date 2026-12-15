"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { AlertCircleIcon, ArrowUpIcon, EyeIcon, RotateCwIcon, SparklesIcon, SquareDashedMousePointerIcon, XIcon } from "lucide-react"

import { useActivityText } from "@/hooks/use-activity-text"
import type { useSiteAgent } from "@/hooks/use-site-agent"
import { useSiteElementLabel, useSiteSentElementLabel, type SiteInlineEditor } from "@/hooks/use-site-inline-editor"
import { findLeakedToolCall } from "@/lib/agent/leaked-tool-call"
import { isBackendConnected } from "@/lib/backend-protocol"
import { chatPieces, numberReply } from "@/lib/interview-choices"
import { MAX_PROMPT_LENGTH } from "@/lib/projects"
import { redactKeys } from "@/lib/services/key-patterns"
import type { ProjectPage, SiteChatMessage } from "@/lib/site-protocol"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { BackendCard } from "@/components/workspace/backend-card"
import { ActivityLine, AgentAvatar, MessageText, Reasoning, UserMessage } from "@/components/workspace/chat-panel"
import type { PlanCardState } from "@/components/workspace/plan-card"
import { ServiceCard } from "@/components/workspace/service-card"
import { PagePlanCard } from "@/components/workspace/site/page-plan-card"
import { SiteBuildProgress } from "@/components/workspace/site/site-build-progress"

type SiteAgent = ReturnType<typeof useSiteAgent>

// How close to the bottom (px) still counts as "following" the conversation.
const FOLLOW_THRESHOLD = 120

/** A website project's chat with its agent, laid out as an app's. */
export function SiteChatPanel({
  agent,
  editor,
  readOnly,
  onOpenPage,
  onOpenFile,
  onOpenBackend,
  onKeysRemoved,
  onOpenService,
}: {
  agent: SiteAgent
  /** Sends the composer's message, with the element picked in the preview when it's attached. */
  editor: SiteInlineEditor
  /** Someone the project was shared with, who reads the chat but can't write in it. */
  readOnly: boolean
  onOpenPage: (page: ProjectPage) => void
  onOpenFile: (path: string) => void
  onOpenBackend: () => void
  /** Keys that were taken out of a message before it was sent, as mobile's chat hands them on. */
  onKeysRemoved: (keys: string[]) => void
  onOpenService: (slug: string) => void
}) {
  const t = useTranslations("chat")
  const tSite = useTranslations("workspace.site")
  const tCommon = useTranslations("common")
  const activityText = useActivityText()
  const elementLabel = useSiteElementLabel()
  const sentElementLabel = useSiteSentElementLabel()
  const [draft, setDraft] = React.useState("")
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const inputRef = React.useRef<HTMLTextAreaElement>(null)
  const following = React.useRef(true)
  const { messages, status, busy, activity, streamingText, reasoning, error, pages, writing, send } = agent

  const latestPlanId = messages.findLast((m) => m.plan)?.id
  // A message that held the plan's card can be archived while the plan still waits for confirmation.
  const waitingPlan = (status === "planning" || status === "failed") && !latestPlanId ? agent.plan : null
  const canRetry = !readOnly && (status === "building" || messages.at(-1)?.role === "user")
  const confirmPlan = readOnly
    ? undefined
    : () => {
        following.current = true
        void send({ action: "confirm" })
      }
  const showBuild = pages.length > 0 && status === "building"
  const inputLocked = busy || status === "building"
  const attachment = !readOnly && editor.attached ? editor.selection : null
  const attachmentLabel = attachment && elementLabel(attachment.tag)
  const interviewOpen = !readOnly && !agent.plan && (status === "planning" || status === "failed")
  const latestAssistant = messages.findLast((message) => message.role === "assistant")
  const choiceReply =
    interviewOpen &&
    !!latestAssistant &&
    !latestAssistant.plan &&
    chatPieces(latestAssistant.content, true).some((piece) => piece.type === "choices")
  const picked = numberReply(draft) ?? []

  function pickChoice(n: number) {
    setDraft((current) => {
      const selected = numberReply(current)
      if (selected === null) return current
      const next = selected.includes(n) ? selected.filter((value) => value !== n) : [...selected, n].sort((a, b) => a - b)
      return next.join(", ")
    })
    inputRef.current?.focus()
  }

  // Keep the newest output in view while the agent streams, unless the person scrolled up.
  React.useEffect(() => {
    const el = scrollRef.current
    if (el && following.current) el.scrollTop = el.scrollHeight
  }, [messages, streamingText, reasoning, activity, pages, writing, error])

  function planState(message: SiteChatMessage): PlanCardState {
    if (message.id !== latestPlanId) return "superseded"
    return status === "planning" || status === "failed" ? "pending" : "confirmed"
  }

  async function handleSubmit(event?: React.FormEvent) {
    event?.preventDefault()
    const typed = draft.trim()
    if (!typed || inputLocked) return
    // A pasted key never leaves the browser in a message: the services dialog takes it instead.
    const { text: content, keys } = redactKeys(typed)
    if (keys.length > 0) onKeysRemoved(keys)
    following.current = true
    setDraft("")
    // Put the text back if the agent didn't take it.
    if (!(await editor.sendMessage(content).catch(() => false))) setDraft((d) => d || content)
  }

  return (
    <section aria-label={t("label")} className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-4">
        <span className="flex size-6 items-center justify-center rounded-lg bg-linear-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-white">
          <SparklesIcon className="size-3.5" />
        </span>
        <h2 className="text-sm font-semibold">{t("agentName")}</h2>
        <div className="ms-auto flex items-center gap-2">
          {busy && (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-violet-700">
              <span className="size-1.5 animate-pulse rounded-full bg-violet-500" />
              {t("working")}
            </span>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD
        }}
        className="relative min-h-0 flex-1 overflow-y-auto"
      >
        <ol aria-live="polite" aria-busy={busy} className="space-y-5 px-4 py-5">
          {messages.length === 0 && !busy && (
            <li className="text-center text-sm text-muted-foreground">{tSite("empty")}</li>
          )}

          {waitingPlan && (
            <li>
              <PagePlanCard plan={waitingPlan} state="pending" pages={pages} disabled={busy} onConfirm={confirmPlan} />
            </li>
          )}

          {messages.map((message) => (
            <li key={message.id} className={cn("flex flex-wrap gap-2.5", message.role === "user" && "justify-end")}>
              {message.role === "assistant" && <AgentAvatar />}
              {message.role === "user" ? (
                <UserMessage content={message.content} labelElement={sentElementLabel} />
              ) : (
                <div className="min-w-0 flex-1 space-y-3 pt-1">
                  <span className="sr-only" dir="auto">
                    {t("agentSaid")}{" "}
                  </span>
                  <MessageText
                    text={findLeakedToolCall(message.content).visible}
                    numberBullets={!message.plan}
                    picked={message.id === latestAssistant?.id ? picked : undefined}
                    onPick={choiceReply && message.id === latestAssistant?.id && !busy ? pickChoice : undefined}
                  />
                  {message.plan && (
                    <PagePlanCard
                      // The current card shows the theme the site has now, which the switcher may have changed since.
                      plan={message.id === latestPlanId && agent.plan ? { ...message.plan, design: agent.plan.design } : message.plan}
                      state={planState(message)}
                      pages={pages}
                      disabled={busy}
                      onConfirm={confirmPlan}
                    />
                  )}
                </div>
              )}
            </li>
          ))}

          {(busy || streamingText || reasoning || showBuild) && (
            <li className="flex gap-2.5">
              <AgentAvatar />
              <div className="min-w-0 flex-1 space-y-3 pt-1">
                {reasoning && <Reasoning text={reasoning} active={busy && !streamingText} />}
                {streamingText && <MessageText text={streamingText} streaming={busy} />}
                {showBuild && (
                  <SiteBuildProgress pages={pages} writing={writing} onOpenPage={onOpenPage} onOpenFile={onOpenFile} />
                )}
                {busy && (activity || !streamingText) && (
                  <ActivityLine label={activity ? activityText(activity) : t("activity")} />
                )}
              </div>
            </li>
          )}

          {!readOnly &&
            agent.services
              .filter((service) => service.status !== "connected")
              .map((service) => (
                <li key={service.slug}>
                  <ServiceCard service={service} onOpen={() => onOpenService(service.slug)} />
                </li>
              ))}

          {!readOnly && agent.plan?.backendNeeded && !isBackendConnected(agent.backend) && (
            <li>
              <BackendCard appName={agent.plan.siteName} onOpen={onOpenBackend} />
            </li>
          )}

          {error && (
            <li role="alert" className="flex items-start gap-2.5 rounded-2xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-800">
              <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
              <div className="min-w-0 flex-1 space-y-2">
                <p dir="auto">{error}</p>
                {canRetry && !busy && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void send({ action: "start" })}
                    className="h-7 rounded-full border-red-200 bg-white text-red-800 hover:bg-red-100"
                  >
                    <RotateCwIcon />
                    {t("tryAgain")}
                  </Button>
                )}
              </div>
            </li>
          )}
        </ol>
      </div>

      <div className="shrink-0">
        {readOnly ? (
          <p className="m-3 flex items-center gap-2 rounded-2xl bg-muted/60 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
            <EyeIcon className="size-3.5 shrink-0" />
            {t("readOnly")}
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="p-3 pb-1">
            <div className="rounded-3xl bg-linear-to-br from-indigo-300/70 via-white to-fuchsia-300/70 p-px shadow-[0_12px_32px_-16px_rgba(76,29,149,0.35)] transition-colors focus-within:from-indigo-400 focus-within:to-fuchsia-400">
              <div className="rounded-[calc(1.5rem-1px)] bg-white p-2">
                {attachment && (
                  <div className="mb-1 flex max-w-full items-center gap-1.5 self-start">
                    <span className="flex min-w-0 items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 py-0.5 pe-0.5 ps-2 text-xs text-violet-800">
                      <SquareDashedMousePointerIcon className="size-3.5 shrink-0" />
                      <span className="font-medium">
                        <bdi>{attachmentLabel}</bdi>
                      </span>
                      {attachment.label && (
                        <span dir="auto" className="max-w-32 truncate text-violet-700/70">
                          {attachment.label}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={t("removeElement", { element: attachmentLabel ?? "" })}
                        onClick={editor.detach}
                        className="flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-violet-500/15"
                      >
                        <XIcon className="size-3" />
                      </button>
                    </span>
                  </div>
                )}
                <label htmlFor="chat-prompt" className="sr-only">
                  {t("inputLabel")}
                </label>
                <textarea
                  ref={inputRef}
                  id="chat-prompt"
                  dir="auto"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void handleSubmit()
                    }
                  }}
                  maxLength={MAX_PROMPT_LENGTH}
                  rows={2}
                  disabled={status === "building"}
                  placeholder={
                    status === "building"
                      ? tSite("placeholder.building")
                      : choiceReply
                        ? t("placeholder.choices")
                        : agent.plan
                          ? tSite("placeholder.plan")
                          : t("placeholder.default")
                  }
                  className="field-sizing-content block max-h-40 min-h-12 w-full resize-none bg-transparent px-2 pt-1.5 text-sm leading-relaxed outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed"
                />
                <div className="flex items-center justify-end">
                  <Button
                    type="submit"
                    size="icon"
                    disabled={!draft.trim() || inputLocked}
                    aria-label={busy ? t("agentWorking") : t("send")}
                    className="rounded-full bg-linear-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-white shadow-md shadow-violet-500/30 hover:opacity-95 disabled:from-muted disabled:to-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none"
                  >
                    {busy ? <Spinner className="text-current" /> : <ArrowUpIcon />}
                  </Button>
                </div>
              </div>
            </div>
          </form>
        )}
        <p className="px-4 pt-1.5 pb-3 text-center text-xs leading-relaxed text-pretty text-muted-foreground">
          {tCommon.rich("askSupport", {
            email: (chunks) => (
              <a href="mailto:support@appxprompt.com" dir="ltr" className="font-medium text-violet-700 hover:underline">
                {chunks}
              </a>
            ),
          })}
        </p>
      </div>
    </section>
  )
}
