// What a website plan's card shows, worked out from the plan. Client-safe.

import { DESIGN_DIRECTIONS, normalizeSiteDesign, resolveSiteTheme } from "@/lib/generated-site/directions"
import { siteFontsFor } from "@/lib/generated-site/generate/fonts"
import type { PageAccess, PageKind, SitePlan } from "@/lib/site-protocol"

export type PlanCardView = {
  directionName: string
  fonts: { display: string; text: string }
  /** The active theme's background, surface, foreground, primary and accent, as hex. */
  swatches: string[]
  pages: { id: string; name: string; path: string; purpose: string; access: PageAccess; kind: PageKind }[]
  header: { label: string; path: string }[]
  footer: { label: string; path: string }[]
  signIn: boolean
}

export function planCardView(plan: SitePlan): PlanCardView {
  const design = normalizeSiteDesign(plan.design)
  const fonts = siteFontsFor(design.direction, plan.locale)
  const theme = resolveSiteTheme(design)
  const active = (theme.defaultMode === "dark" ? theme.dark : theme.light) ?? theme.light ?? theme.dark
  const colors = active?.colors
  return {
    directionName: DESIGN_DIRECTIONS[design.direction].name,
    fonts: { display: fonts.display.family, text: fonts.text.family },
    swatches: colors ? [colors.background, colors.surface, colors.foreground, colors.primary, colors.accent] : [],
    pages: plan.pages.map(({ id, name, path, purpose, access, kind }) => ({ id, name, path, purpose, access, kind })),
    header: plan.navigation.header.map(({ label, path }) => ({ label, path })),
    footer: (plan.navigation.footer ?? []).map(({ label, path }) => ({ label, path })),
    signIn: plan.navigation.signIn === true,
  }
}
