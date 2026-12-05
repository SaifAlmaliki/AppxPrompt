// The five hand-made palettes of each design direction, and which light and dark ones pair up.
// Every palette passes CONTRAST_PAIRS (tests/generated-site/directions.test.ts).

import type { DirectionId, SiteTheme } from "@/lib/generated-site/directions"

const STATUS = {
  light: { success: "#2f6b3a", warning: "#875400", danger: "#b3261e" },
  dark: { success: "#7fc48d", warning: "#e6b65c", danger: "#f08a7e" },
} as const

/** Colours in order: background surface surface-muted border foreground muted-foreground primary primary-foreground accent accent-foreground. */
function theme(id: string, name: string, mode: "light" | "dark", colors: string): SiteTheme {
  const [background, surface, surfaceMuted, border, foreground, mutedForeground, primary, primaryForeground, accent, accentForeground] =
    colors.split(" ")
  return {
    id,
    name,
    mode,
    colors: {
      background,
      surface,
      "surface-muted": surfaceMuted,
      border,
      foreground,
      "muted-foreground": mutedForeground,
      primary,
      "primary-foreground": primaryForeground,
      accent,
      "accent-foreground": accentForeground,
      ...STATUS[mode],
    },
  }
}

export const DIRECTION_THEMES: Record<DirectionId, SiteTheme[]> = {
  editorial: [
    theme("newsprint", "Newsprint", "light", "#f7f5f0 #ffffff #eeebe3 #d9d4c7 #1a1a17 #5c5a52 #1a1a17 #f7f5f0 #c8401e #ffffff"),
    theme("broadsheet", "Broadsheet", "light", "#fbfaf7 #ffffff #f1efe9 #dedad0 #16181d #575a61 #8c2f1c #fbfaf7 #1f4e5f #ffffff"),
    theme("gazette", "Gazette", "light", "#f4f1ea #fbf9f4 #e9e4d8 #d6cfbf #1d1f1a #5a5c52 #2d4a3e #fbf9f4 #8f6508 #ffffff"),
    theme("night-edition", "Night edition", "dark", "#121210 #1b1b18 #24241f #34342d #efece4 #a8a597 #efece4 #121210 #e0643c #121210"),
    theme("ink", "Ink", "dark", "#0f1214 #171b1e #1f2427 #2e3539 #e8eaeb #9aa3a8 #e8826a #0f1214 #7fb8cc #0f1214"),
  ],
  "warm-organic": [
    theme("oat", "Oat", "light", "#f6f1e9 #fffaf3 #ede5d8 #ddd2c0 #2b2420 #6b5f55 #8a4b2a #fffaf3 #66754a #ffffff"),
    theme("sage", "Sage", "light", "#f2f3ec #fbfbf7 #e6e8dc #d3d6c6 #23281f #5d6455 #4a5d3a #fbfbf7 #a85f2f #ffffff"),
    theme("clay", "Clay", "light", "#f8efe8 #fffaf6 #f0e2d7 #e2cfc0 #2e211c #6e5a50 #a0462a #fffaf6 #3d6b63 #ffffff"),
    theme("hearth", "Hearth", "dark", "#1c1714 #251f1b #2e2722 #3f362f #f1e8de #b5a698 #e09a6b #1c1714 #a3b48a #1c1714"),
    theme("moss", "Moss", "dark", "#161a15 #1e231c #262c24 #353d32 #e9ece2 #a5ad9c #b9c98f #161a15 #e3a06f #161a15"),
  ],
  "refined-luxury": [
    theme("ivory", "Ivory", "light", "#f8f6f1 #fffdf9 #efebe2 #dcd5c7 #1c1a17 #5e5850 #1c1a17 #f8f6f1 #8a6d33 #ffffff"),
    theme("champagne", "Champagne", "light", "#f5efe6 #fbf8f2 #ebe3d6 #d9cdbb #221b18 #62574f #5a1f2b #fbf8f2 #8f6c35 #ffffff"),
    theme("atelier", "Atelier", "light", "#f3f2ee #fbfaf8 #e8e6df #d3d0c6 #1a1d1b #575c58 #1f3d33 #fbfaf8 #8f6b3a #ffffff"),
    theme("noir", "Noir", "dark", "#0e0d0c #171614 #201e1b #33302b #f2ede4 #a9a196 #f2ede4 #0e0d0c #d4b47a #0e0d0c"),
    theme("velvet", "Velvet", "dark", "#140f12 #1d171a #261e22 #3a2f34 #f3e9ec #b39fa6 #e36a86 #140f12 #e0bfa0 #140f12"),
  ],
  "bold-modern": [
    theme("concrete", "Concrete", "light", "#f2f2ef #ffffff #e6e6e1 #cfcfc8 #0d0d0c #56564f #0d0d0c #f2f2ef #e04a12 #0d0d0c"),
    theme("signal", "Signal", "light", "#fafaf7 #ffffff #efefea #d6d6cf #111111 #55554f #b4231a #ffffff #0b7a5c #ffffff"),
    theme("acid", "Acid", "light", "#f4f5ef #fcfdf8 #e8eade #d2d5c4 #1b1f16 #575d4d #1b1f16 #f4f5ef #497716 #ffffff"),
    theme("blackout", "Blackout", "dark", "#0b0b0b #151515 #1e1e1e #2e2e2e #f5f5f0 #a3a39b #f5f5f0 #0b0b0b #ff6a3d #0b0b0b"),
    theme("volt", "Volt", "dark", "#15181c #1d2126 #262b31 #3a4048 #eef1f4 #a2aab3 #eef1f4 #15181c #a7e140 #15181c"),
  ],
  "calm-clinical": [
    theme("linen", "Linen", "light", "#f7f8f6 #ffffff #eef1ee #d8ded9 #1b2622 #56635e #1f6f64 #ffffff #a85a33 #ffffff"),
    theme("sea-glass", "Sea glass", "light", "#f3f7f6 #fbfdfc #e5eeec #cfdcd9 #18272a #536467 #24615a #fbfdfc #9a6a2f #ffffff"),
    theme("stone", "Stone", "light", "#f6f5f3 #fdfcfb #ecebe7 #d8d6d0 #22252a #5b5e63 #3b5249 #fdfcfb #b0533c #ffffff"),
    theme("night-shift", "Night shift", "dark", "#0f1715 #16201d #1d2926 #2b3a36 #e6efec #9db0aa #7cc7b8 #0f1715 #e8a27c #0f1715"),
    theme("harbor", "Harbor", "dark", "#121618 #1a1f22 #22282b #323a3e #e7ecee #9eaab0 #8fc1b5 #121618 #d9b26f #121618"),
  ],
  playful: [
    theme("sherbet", "Sherbet", "light", "#fff8ef #ffffff #fdeedd #f1d9bf #2a1d14 #6e5646 #bb4313 #ffffff #2f855a #ffffff"),
    theme("bubblegum", "Bubblegum", "light", "#fff5f7 #ffffff #fde6ec #f3cfd9 #2b1820 #6d5560 #c2255c #ffffff #11736d #ffffff"),
    theme("lemonade", "Lemonade", "light", "#fffbea #ffffff #fdf3c8 #efe2a8 #26220f #635b3a #1e5f4a #ffffff #ae5510 #ffffff"),
    theme("disco", "Disco", "dark", "#1a1320 #231a2b #2d2236 #3d3048 #f7eefc #bfaecb #ff9f66 #1a1320 #6fd6a0 #1a1320"),
    theme("arcade", "Arcade", "dark", "#10171a #172024 #1f2a2f #2d3b42 #eef6f8 #a2b4bb #ff7aa5 #10171a #4fd1c0 #10171a"),
  ],
}

export const THEME_PAIRS: Record<DirectionId, [lightId: string, darkId: string][]> = {
  editorial: [
    ["newsprint", "night-edition"],
    ["broadsheet", "ink"],
  ],
  "warm-organic": [
    ["oat", "hearth"],
    ["sage", "moss"],
  ],
  "refined-luxury": [
    ["ivory", "noir"],
    ["champagne", "velvet"],
  ],
  "bold-modern": [
    ["concrete", "blackout"],
    ["acid", "volt"],
  ],
  "calm-clinical": [
    ["linen", "night-shift"],
    ["sea-glass", "harbor"],
  ],
  playful: [
    ["sherbet", "disco"],
    ["bubblegum", "arcade"],
  ],
}
