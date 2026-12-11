import { MOBILE_PLATFORMS, isWebPlatform, resolveNewProjectPlatform, type ProjectPlatform } from "@/lib/projects"

/**
 * Sent on `window` to put a prompt in the home page composer. The detail is the prompt, or the prompt and the
 * type of project it's for.
 */
export const USE_PROMPT_EVENT = "appxprompt:use-prompt"

export type UsePromptDetail = string | { prompt: string; platform?: ProjectPlatform }

/** A use-prompt event's detail as the composer reads it; a website platform is kept only when websites are on. */
export function readUsePromptDetail(
  detail: unknown,
  { webEnabled = false }: { webEnabled?: boolean } = {}
): { prompt: string; platform?: ProjectPlatform } | null {
  if (typeof detail === "string") return { prompt: detail }
  if (typeof detail !== "object" || detail === null) return null
  const { prompt, platform } = detail as { prompt?: unknown; platform?: unknown }
  if (typeof prompt !== "string") return null
  const resolved = resolveNewProjectPlatform(platform, webEnabled)
  return resolved ? { prompt, platform: resolved } : { prompt }
}

/** What the composer is making. The composer and the templates section keep it in step through this event. */
export type ComposerKind = "app" | "web"
type ComposerKindSource = "composer" | "templates"

export const COMPOSER_KIND_EVENT = "appxprompt:composer-kind"

export function kindOfPlatform(platform: ProjectPlatform): ComposerKind {
  return isWebPlatform(platform) ? "web" : "app"
}

export function sendComposerKind(target: EventTarget, kind: ComposerKind, source: ComposerKindSource) {
  target.dispatchEvent(new CustomEvent(COMPOSER_KIND_EVENT, { detail: { kind, source } }))
}

/** Hears the other side's changes only, so a change is never sent back to where it came from. */
export function listenComposerKind(
  target: EventTarget,
  self: ComposerKindSource,
  onKind: (kind: ComposerKind) => void
): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail as { kind?: unknown; source?: unknown } | null
    if (typeof detail !== "object" || detail === null || detail.source === self) return
    if (detail.kind === "app" || detail.kind === "web") onKind(detail.kind)
  }
  target.addEventListener(COMPOSER_KIND_EVENT, listener)
  return () => target.removeEventListener(COMPOSER_KIND_EVENT, listener)
}

/** Sent by the composer while it's creating a project, so the templates section holds its type still. */
export const COMPOSER_BUSY_EVENT = "appxprompt:composer-busy"

export function sendComposerBusy(target: EventTarget, busy: boolean) {
  target.dispatchEvent(new CustomEvent(COMPOSER_BUSY_EVENT, { detail: { busy } }))
}

export function listenComposerBusy(target: EventTarget, onBusy: (busy: boolean) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail as { busy?: unknown } | null
    if (typeof detail === "object" && detail !== null && typeof detail.busy === "boolean") onBusy(detail.busy)
  }
  target.addEventListener(COMPOSER_BUSY_EVENT, listener)
  return () => target.removeEventListener(COMPOSER_BUSY_EVENT, listener)
}

export const TEMPLATES = [
  {
    id: "recipe-planner",
    emoji: "🥗",
  },
  {
    id: "workout-tracker",
    emoji: "🏋️",
  },
  {
    id: "budget-tracker",
    emoji: "💸",
  },
  {
    id: "salon-booking",
    emoji: "💇",
  },
  {
    id: "local-events",
    emoji: "🎟️",
  },
  {
    id: "team-tasks",
    emoji: "✅",
  },
  {
    id: "language-flashcards",
    emoji: "🗣️",
  },
  {
    id: "pet-care",
    emoji: "🐶",
  },
] as const

export const WEB_TEMPLATES = [
  { id: "physio-clinic", emoji: "🩺" },
  { id: "tech-consultancy", emoji: "🤖" },
  { id: "restaurant", emoji: "🍽️" },
  { id: "law-firm", emoji: "⚖️" },
  { id: "salon-spa", emoji: "💇" },
  { id: "fitness-studio", emoji: "🧘" },
  { id: "real-estate", emoji: "🏡" },
  { id: "photographer", emoji: "📷" },
] as const

export function templatesFor(platform: ProjectPlatform) {
  return isWebPlatform(platform) ? WEB_TEMPLATES : TEMPLATES
}

export const QUICK_PROMPTS = [
  {
    id: "habit-tracker",
    emoji: "✅",
  },
  {
    id: "food-delivery",
    emoji: "🍜",
  },
  {
    id: "fitness-coach",
    emoji: "🏋️",
  },
  {
    id: "expense-manager",
    emoji: "💸",
  },
  {
    id: "travel-planner",
    emoji: "✈️",
  },
  {
    id: "social-feed",
    emoji: "💬",
  },
] as const

/** Website ideas that aren't among the website templates, so the chips and the templates don't repeat. */
export const WEB_QUICK_PROMPTS = [
  { id: "saas-landing", emoji: "🚀" },
  { id: "tutoring-centre", emoji: "📚" },
  { id: "event-venue", emoji: "🎉" },
  { id: "cleaning-service", emoji: "🧽" },
  { id: "dental-clinic", emoji: "🦷" },
  { id: "coffee-shop", emoji: "☕" },
] as const

export function quickPromptsFor(platform: ProjectPlatform) {
  return isWebPlatform(platform) ? WEB_QUICK_PROMPTS : QUICK_PROMPTS
}

/** What the composer shows for a platform. With websites off it's exactly the mobile-only composer. */
export function composerView(webProjects: boolean, platform: ProjectPlatform) {
  const web = webProjects && isWebPlatform(platform)
  return {
    showKindSwitch: webProjects,
    showPlatformMenu: !web,
    platformOptions: MOBILE_PLATFORMS,
    copy: web
      ? ({ label: "labelWeb", placeholder: "placeholderWeb", generate: "generateWeb" } as const)
      : ({ label: "label", placeholder: "placeholder", generate: "generate" } as const),
    quickPrompts: web ? WEB_QUICK_PROMPTS : QUICK_PROMPTS,
  }
}
