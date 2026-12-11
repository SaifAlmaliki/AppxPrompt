// The instant theme the workspace tries on every frame of the owner's website: the Preview tab's and each of the
// canvas's. Client-safe and React-free.

import { normalizeSiteDesign, resolveSiteTheme } from "@/lib/generated-site/directions"
import { siteThemeCssVariables } from "@/lib/generated-site/generate/tokens"
import { acceptFromFrame, INSPECTOR_CHANNEL, type WorkspaceMessage } from "@/lib/site-inspector-protocol"
import type { SiteDesign } from "@/lib/site-protocol"

/** What a frame's inspector sets on the page: the theme's colours, and the mode they're for. */
export type SiteThemePreview = { variables: Record<string, string>; mode: "light" | "dark" }

/**
 * The colours `design` opens the site in, as its stylesheet names them, and that mode: the chosen theme, which for a
 * dark theme with a light pair is the dark half. Without a mode, the theme's own.
 */
export function siteThemePreview(design: Pick<SiteDesign, "direction" | "themeId"> & { mode?: SiteDesign["mode"] }): SiteThemePreview {
  const { light, dark, defaultMode } = resolveSiteTheme(normalizeSiteDesign(design))
  const theme = (defaultMode === "dark" ? (dark ?? light) : (light ?? dark))!
  return { variables: siteThemeCssVariables(theme), mode: defaultMode }
}

type MessageTarget = { postMessage(message: unknown, targetOrigin: string): void }

/** A frame of the site: the window it has now (another one after it's swapped) and the origin it was sent to. */
export type SiteThemeFrame = { window(): MessageTarget | null; origin: string }

type MessageEventLike = { origin: string; source: unknown; data: unknown }

/**
 * Every frame of the site, and the theme they show. A theme goes to each frame as it's set, and again each time a
 * frame says it's ready, since a page load starts its inspector over, until it's settled. Null puts each page's own
 * stylesheet back.
 */
export class SiteThemeFrames {
  private frames = new Set<SiteThemeFrame>()
  private theme: SiteThemePreview | null = null
  private repost = false

  /** The theme the frames show, or null for the site's own. */
  get current(): SiteThemePreview | null {
    return this.theme
  }

  /** Adds a frame, and gives back what removes it. */
  add(frame: SiteThemeFrame): () => void {
    this.frames.add(frame)
    return () => {
      this.frames.delete(frame)
    }
  }

  set(theme: SiteThemePreview | null): void {
    this.theme = theme
    this.repost = theme !== null
    for (const frame of this.frames) this.post(frame, theme)
  }

  /**
   * The theme shown is in the preview's own stylesheet now, so a page that loads from here on has it without
   * anything posted, and its own light and dark switch works again. The frames already showing it keep it.
   */
  settle(): void {
    this.repost = false
  }

  /** A window message: a frame's `ready`, only from that frame's window at its origin, gets the theme again. */
  handle(event: MessageEventLike): void {
    if (!this.theme || !this.repost) return
    for (const frame of this.frames) {
      if (acceptFromFrame(event, { origin: frame.origin, window: frame.window() })?.type === "ready") this.post(frame, this.theme)
    }
  }

  private post(frame: SiteThemeFrame, theme: SiteThemePreview | null) {
    const message: WorkspaceMessage = theme
      ? { channel: INSPECTOR_CHANNEL, type: "theme", variables: theme.variables, mode: theme.mode }
      : { channel: INSPECTOR_CHANNEL, type: "theme", variables: null, mode: null }
    frame.window()?.postMessage(message, frame.origin)
  }
}
