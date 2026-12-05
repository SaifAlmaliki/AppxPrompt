// The unsent prompt, kept across the redirect to a social provider.
// Some in-app browsers (paid traffic from Facebook's app) throw SecurityError
// on the sessionStorage property itself, before getItem or setItem run.
// That throw happens in an effect and takes down the whole page.

import { PENDING_PROMPT_KEY } from "@/lib/social-auth"
import { redactKeys } from "@/lib/services/key-patterns"

export type PendingPrompt = {
  prompt: string
  platform?: string
}

function storage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

/** The draft parked before sign-in. Null when there isn't one, or storage is blocked. */
export function takePendingPrompt(): PendingPrompt | null {
  let raw: string | null
  try {
    const store = storage()
    if (!store) return null
    raw = store.getItem(PENDING_PROMPT_KEY)
    if (raw) store.removeItem(PENDING_PROMPT_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const draft = JSON.parse(raw) as { prompt?: unknown; platform?: unknown }
    if (typeof draft.prompt !== "string" || !draft.prompt) return null
    return {
      prompt: draft.prompt,
      platform: typeof draft.platform === "string" ? draft.platform : undefined,
    }
  } catch {
    return null
  }
}

/** Keep the prompt across the redirect. A blocked store drops it and sign-in still proceeds. */
export function parkPendingPrompt(prompt: string, platform: string) {
  try {
    storage()?.setItem(
      PENDING_PROMPT_KEY,
      JSON.stringify({ prompt: redactKeys(prompt).text, platform }),
    )
  } catch {
    // Nothing to do: the draft stays on the page only until this navigation leaves.
  }
}
