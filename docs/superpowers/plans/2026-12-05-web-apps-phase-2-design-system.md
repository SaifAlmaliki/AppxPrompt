# Website projects, Phase 2: design directions, section library and the generated site architecture — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship six hand-made design directions (fonts, type scale, spacing, radius, shadow, motion, five AA palettes each), an accessible UI kit and section library in the site template, and the deterministic generated files every site gets (§13 architecture), then replace Phase 1's sample site with one generated from a direction and check it by hand in every direction at 390, 834 and 1280 px.

**Architecture:** AppxPrompt owns two kinds of site code. **Template-owned** code (`site-template/components/ui/*`, `components/sections/*`, `lib/utils.ts`, configs) lives in the snapshot and can't be stored per project. **Generated** code (`generatedSiteFiles(plan)`) is deterministic TypeScript built from a `SitePlan` by pure functions in `lib/generated-site/generate/`. It covers tokens, fonts, schemas, the backend client, env, HTTP helpers, the layout shell and the route-group boundary files. It's stored in `site_files` like page code, but agents may not edit it (`GENERATED_SITE_PATHS`). Every template component takes all copy and data through props and imports nothing project-specific, so the template type-checks and runs on its own. Root tests check sources as text (tokens, imports, headings, the library index). Render tests run in the template's own Vitest, against its own React.

**Tech Stack:** Next.js 16.4 (App Router, `next/font/google`, `next/og`, metadata files), React 19, Tailwind CSS 4, shadcn/ui (new-york, unified `radix-ui`), `tw-animate-css`, `next-themes`, `@t3-oss/env-nextjs` 0.13 + Zod 4, `react-day-picker` + `date-fns`, `lucide-react`, Biome 2, Vitest 4, `@babel/parser` and `sucrase` (root tests).

**Spec:** `docs/superpowers/specs/2026-12-05-web-apps-design.md` (§12, §13; build step 2). Contract: `docs/superpowers/plans/2026-12-05-web-apps-contract.md`. Builds on `2026-12-05-web-apps-phase-1-live-preview.md`, which is assumed to be implemented as written. That includes the template adapted from `Skolaczk/next-starter` (contract table; Phase 1 Task 5 Step 3).

## Contract changes

Folded into the contract on 2026-12-05. Specific to this plan's internals:
- Starter files that become generated are deleted from the template (Task 7): `lib/fonts.ts`, `lib/site-config.ts`, `app/sitemap.ts`, `app/robots.ts`, `env.mjs`, `public/opengraph-image.jpg` and `public/favicon/*`. The starter's `styles/globals.css` lives at `app/globals.css`. `lib/site-config.ts` doesn't import env, so client components can import it; server code reads the site URL from `lib/env.ts`.
- Root `tsconfig.json` excludes `site-template`, which is type-checked in its own folder against its own `node_modules`. Root tests that import `@/site-template/...` keep working, because `tsc` still follows imports into excluded files.
- Template modules that production or exports need (`lib/security-headers.ts`, imported by `next.config.ts`, and `lib/server-only-stub.ts`, the Vitest alias for `server-only`) live under the template's `lib/`, never under `appx/`, which is preview-only and never published or exported.

## Global Constraints

- Mobile is untouched: "A mobile project created after this ships must get the same prompts, files, preview and publishing as before, and every existing test must keep passing." `tests/mobile-guard/` snapshots are never updated.
- Read the named file in `node_modules/next/dist/docs/` before writing any Next.js file (`AGENTS.md`). In 16.4, `error.tsx` receives `{ error: unknown; retry: () => void }` (`reset` is legacy), and `middleware.ts` is `proxy.ts`.
- Fonts: "a distinctive font pairing loaded with `next/font` (display plus text face; never Inter, Roboto, Arial, Space Grotesk or system fonts as the primary face)".
- "a type scale (a fixed ratio such as 1.25), a 4 px spacing scale, radius, border, shadow and motion tokens (100–300 ms, natural easing, respects `prefers-reduced-motion`)".
- "five palettes (the five themes): 4–5 tinted neutrals plus 1–3 sharp accents, light and dark, every text/background pair at WCAG AA contrast or better".
- Banned looks: "purple-to-blue gradients on white as a default, generic SaaS blue, glassmorphism, centred-everything layouts, identical three-card rows on every page, more than three typefaces, decorative colour without meaning".
- Code-checkable rules (spec §12):
  - colours and fonts only from tokens
  - one `h1` per page and no skipped heading levels
  - `alt` on every image
  - interactive elements are real `button`/`a` elements with visible focus states and at least 44 px targets
  - no fixed widths that break at 360 px
- Logical classes only (`ms-*`, `ps-*`, `start-*`, `text-start`, `border-s`, `rounded-s`), so an Arabic site (`lang="ar" dir="rtl"`) mirrors correctly. No `letter-spacing` or uppercase transforms on Arabic text.
- Generated files are deterministic: the same plan and env give byte-identical output, and user text enters code only through `JSON.stringify` (in XML, only through an escape function).
- TypeScript `strict`, no `any` in generated or template code. Server modules `import "server-only"`; secrets only through `lib/env.ts`; client components never import `server/` or `lib/env.ts`.
- Route handlers answer errors as `{ error: { code, message } }` via `fail()`/`jsonError()`.
- Template components (`components/ui`, `components/sections`) import only each other, `@/lib/utils`, and packages in `SITE_ALLOWED_PACKAGES`. All copy comes in through props.
- `SITE_ALLOWED_PACKAGES` equals the keys of `site-template/package.json` `dependencies`, exactly.

## Review Focus

1. **The site inside AppxPrompt's preview iframe, and a published site framed by a home-page card** → it renders. The CSP's `frame-ancestors` includes AppxPrompt's origin, and no `X-Frame-Options: DENY` is sent. Test in Task 7.
2. **Site text holding quotes, backticks, `${`, `</script>`, `<`, `&` or newlines** (site name, tagline, nav labels, a collection's seed values) → every generated file still parses, and the text appears literally in output and in `app/icon.svg`. Test in Task 6.
3. **`localStorage` that throws (Safari private mode, quota exceeded) or holds corrupted JSON** → the local backend keeps working in memory and shows the seed records; nothing throws during render. Test in Task 4.
4. **An Arabic site** → `<html lang="ar" dir="rtl">`, the direction's Arabic font pair, heading and eyebrow tracking `0` with no uppercase transform, and no physical-side classes in any kit, section or generated file. Tests in Tasks 3, 6, 8 and 9.
5. **Collection and field names that aren't identifiers** (`"first name"`, `"class"`, `"__proto__"`, an apostrophe), **duplicate type names, and seed items of the wrong type** → schemas use quoted keys and still parse. Invalid seed items are dropped, and invalid or duplicate names throw `SitePlanError` naming the collection. Test in Task 4.

---

### Task 1: Website plan types

**Files:**
- Create: `lib/site-protocol.ts`
- Test: `tests/generated-site/site-protocol.test.ts`

**Interfaces:**
- Consumes: `DataCollection`, `PlannedServerRoute` (type-only) from `lib/agent-protocol.ts`; `DirectionId` (type-only) from `lib/generated-site/directions.ts` (Task 2; until then declare `DIRECTION_IDS` there first so the import resolves).
- Produces, everything in the contract's Phase 2 block, plus:
  - `SITE_LOCALES = ["en", "ar"] as const`, `type SiteLocale`
  - `type SiteNavLink = { label: string; path: string }` (`SiteNavigation.header`/`footer` are `SiteNavLink[]`)
  - `type SiteComponent = { name: string; purpose: string; code?: string }`
  - `type SiteBackend = { apiPath: string; authUrl: string | null; authKey: string | null }` (shape from the contract's Phase 5 block)
  - `type SitePendingChanges = Record<string, unknown>` (placeholder; Phase 4 replaces it)
  - `ROUTE_GROUPS: Record<PageKind, "(marketing)" | "(app)" | "(admin)">`
  - `SITE_PAGE_PATH = /^\/$|^(?:\/(?:[a-z0-9][a-z0-9-]*|\[[a-z][A-Za-z0-9]*\]))+$/`
  - `pageFilePath(page: Pick<PlannedPage, "path" | "kind">): string`, which throws `Error("Invalid page path: …")` when `path` fails `SITE_PAGE_PATH`
  - `isSitePlan(plan: unknown): plan is SitePlan`, a structural check:
    - `siteName` is a string
    - `design.direction` is one of `DIRECTION_IDS`
    - `pages`, `collections`, `components` and `serverRoutes` are arrays
    - `navigation.header` is an array
    - `locale` is in `SITE_LOCALES`

- [ ] **Step 1: Write the failing test**

```ts
expect(pageFilePath({ path: "/", kind: "marketing" })).toBe("app/(marketing)/page.tsx")
expect(pageFilePath({ path: "/about", kind: "marketing" })).toBe("app/(marketing)/about/page.tsx")
expect(pageFilePath({ path: "/account/bookings", kind: "app" })).toBe("app/(app)/account/bookings/page.tsx")
expect(pageFilePath({ path: "/admin", kind: "admin" })).toBe("app/(admin)/admin/page.tsx")
expect(pageFilePath({ path: "/bookings/[bookingId]", kind: "app" })).toBe("app/(app)/bookings/[bookingId]/page.tsx")
it.each(["", "about", "/About", "/a//b", "/../x", "/a/", "/a b", "/[x-y]", "/a\\b"])("refuses %j", (path) =>
  expect(() => pageFilePath({ path, kind: "marketing" })).toThrow())
expect(isSitePlan(SAMPLE_SITE_PLAN)).toBe(true)              // a literal SitePlan in the test file
expect(isSitePlan({ appName: "x", screens: [] })).toBe(false) // an AppPlan
expect(isSitePlan({ ...SAMPLE_SITE_PLAN, design: { ...SAMPLE_SITE_PLAN.design, direction: "neon" } })).toBe(false)
expect(isSitePlan(null)).toBe(false)
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run tests/generated-site/site-protocol.test.ts --configLoader runner` → FAIL (module missing).
- [ ] **Step 3: Implement `lib/site-protocol.ts`.** Keep runtime imports to `DIRECTION_IDS` only, so the client can import this file.
- [ ] **Step 4: Run the test** → PASS. `npx tsc --noEmit` → no errors.
- [ ] **Step 5: Commit**

```bash
git add lib/site-protocol.ts lib/generated-site/directions.ts tests/generated-site/site-protocol.test.ts
git commit -m "feat(web): website plan types and page file paths"
```

---

### Task 2: Design directions, palettes and contrast rules

> **Implemented 2026-12-05 (commits d1c871b, 90ad04f, 1b49605).** The palette values below are the starting values only. Seven dark themes (Ink, Noir, Velvet, Blackout, Volt, Disco, Arcade) were changed so light/dark pairs share their primary and accent hue family, and four surface-muted pairs were added to `CONTRAST_PAIRS`. **`lib/generated-site/palettes.ts` and `directions.ts` are the source of truth; later tasks read values from the code, never from this section.**

**Files:**
- Create: `lib/generated-site/directions.ts` (directions, fonts, rules, helpers)
- Create: `lib/generated-site/palettes.ts` (the 30 themes and their light/dark pairs)
- Test: `tests/generated-site/directions.test.ts`

**Interfaces:**
- Produces (`directions.ts`): everything in the contract's directions block. Add these:
  - `type SiteColorToken`, `type SiteFont = { family: string; nextFontName: string; weights: number[] }`. Empty `weights` means a variable font, loaded without `weight`.
  - `SITE_COLOR_ALIASES = { card: "surface", "card-foreground": "foreground", popover: "surface", "popover-foreground": "foreground", secondary: "surface-muted", "secondary-foreground": "foreground", muted: "surface-muted", destructive: "danger", input: "muted-foreground", ring: "primary" } as const satisfies Record<string, SiteColorToken>`.
  - `CONTRAST_PAIRS: readonly { text: SiteColorToken; on: SiteColorToken; min: 4.5 | 3 }[]`. Every pair is 4.5 except `accent` on `background` and `surface`, which are 3 (accent is graphics only, never body text):
    - `foreground` and `muted-foreground` on `background`, `surface` and `surface-muted`
    - `primary` on `background` and `surface`
    - `primary-foreground` on `primary`, and `accent-foreground` on `accent`
    - `accent` on `background` and `surface`
    - `success` and `warning` on `background` and `surface`
    - `danger` on `background`, `surface` and `surface-muted`
  - `contrastRatio(a, b)`: re-export of `contrastRatio` from `lib/themes.ts` (unchanged, WCAG 2 luminance).
  - `themeContrastProblems(theme)`. Returns one string per failing pair, `"<text> on <on>: <ratio to 2dp> < <min>"`, and `"<token> is not #rrggbb"` for any colour failing `HEX_COLOR`.
  - `ARABIC_FONTS: Record<DirectionId, { display: SiteFont; text: SiteFont }>`
  - `DIRECTION_TYPOGRAPHY: Record<DirectionId, { headingWeight: number; headingTracking: string; eyebrowCase: "uppercase" | "none"; eyebrowTracking: string }>`
  - `DIRECTION_SHELL: Record<DirectionId, { header: "bar" | "centered" | "split"; footer: "columns" | "minimal" }>`
  - `BANNED_PRIMARY_FONT = /^(inter|roboto|arial|helvetica|space grotesk|system-ui|-apple-system|segoe ui)\b/i`
  - `DEFAULT_SITE_DESIGN: SiteDesign = { direction: "editorial", themeId: "newsprint", mode: "light" }`
  - `normalizeSiteDesign(design: unknown): SiteDesign`. Falls back to `DEFAULT_SITE_DESIGN` for an unknown direction, and to the direction's first theme for an unknown theme. `mode` is kept when the theme has a light/dark pair and is `"light"` or `"dark"`; otherwise it's the theme's own mode.
  - `resolveSiteTheme(design: SiteDesign): { light: SiteTheme | null; dark: SiteTheme | null; defaultMode: "light" | "dark"; paired: boolean }`. A paired theme yields both, with `defaultMode = design.mode`. An unpaired one yields only its own mode.
- Produces (`palettes.ts`): `DIRECTION_THEMES: Record<DirectionId, SiteTheme[]>`, `THEME_PAIRS: Record<DirectionId, [lightId: string, darkId: string][]>`.

**Starting values.** These are the implementer's to refine within the rules; the tests enforce the rules, not these numbers.

| id | name | display / text | Arabic display / text | scale | radius | motion fast/slow, easing | header/footer |
|---|---|---|---|---|---|---|---|
| `editorial` | Editorial | Newsreader / Libre Franklin | Noto Naskh Arabic / IBM Plex Sans Arabic [400,500,600,700] | 1.333 | 0.125rem | 150/250 `cubic-bezier(0.2, 0, 0, 1)` | centered/columns |
| `warm-organic` | Warm & organic | Fraunces / Nunito Sans | El Messiri / Almarai [400,700] | 1.25 | 0.875rem | 150/250 same | bar/columns |
| `refined-luxury` | Refined luxury | Cormorant / Jost | Amiri [400,700] / Markazi Text | 1.333 | 0rem | 200/300 `cubic-bezier(0.4, 0, 0.2, 1)` | centered/minimal |
| `bold-modern` | Bold modern | Bricolage Grotesque / DM Sans | Alexandria / Readex Pro | 1.414 | 0.375rem | 120/200 `cubic-bezier(0.2, 0, 0, 1)` | bar/minimal |
| `calm-clinical` | Calm clinical | Manrope / Atkinson Hyperlegible Next | Noto Kufi Arabic / IBM Plex Sans Arabic [400,500,600,700] | 1.2 | 0.75rem | 150/250 same | bar/columns |
| `playful` | Playful | Fredoka / Figtree | Baloo Bhaijaan 2 / Tajawal [400,500,700] | 1.25 | 1.25rem | 120/220 `cubic-bezier(0.3, 1.2, 0.6, 1)` | split/columns |

Shadows are token strings built on `var(--foreground)`, so they follow the theme:

| Direction | Shadow |
|---|---|
| editorial | `none` |
| warm | `0 1px 2px color-mix(in oklab, var(--foreground) 6%, transparent), 0 8px 24px color-mix(in oklab, var(--foreground) 6%, transparent)` |
| luxury | `0 24px 48px -24px color-mix(in oklab, var(--foreground) 18%, transparent)` |
| bold | `4px 4px 0 var(--foreground)` |
| clinical | `0 1px 3px color-mix(in oklab, var(--foreground) 8%, transparent)` |
| playful | `0 6px 0 color-mix(in oklab, var(--foreground) 12%, transparent)` |

Typography values:

| Direction | Heading weight | Heading tracking | Eyebrow case | Eyebrow tracking |
|---|---|---|---|---|
| editorial | 500 | −0.01em | uppercase | 0.12em |
| warm | 600 | −0.01em | none | 0 |
| luxury | 400 | 0.01em | uppercase | 0.24em |
| bold | 800 | −0.03em | uppercase | 0.08em |
| clinical | 600 | −0.015em | none | 0 |
| playful | 600 | −0.01em | none | 0 |

`nextFontName` is the family with spaces replaced by `_` (for example, `Atkinson_Hyperlegible_Next`). Latin faces use empty `weights` (all are variable). `suitedTo`, by direction:

- Editorial: law firm, consultancy, architect, publisher, accountant
- Warm & organic: bakery, café, florist, yoga studio, farm shop
- Refined luxury: jeweller, boutique hotel, salon, interior designer, fine dining
- Bold modern: gym, agency, barber, tech startup, music venue
- Calm clinical: physiotherapy, dental clinic, therapist, pharmacy, veterinary
- Playful: kids' party venue, toy shop, ice-cream parlour, tutoring, pet groomer

Palettes are listed as `id, name, mode: background surface surface-muted border foreground muted-foreground primary primary-foreground accent accent-foreground`. All 30 were checked against `CONTRAST_PAIRS` before this plan was written, with the status colours below.

| Mode | success | warning | danger |
|---|---|---|---|
| Light | `#2f6b3a` | `#875400` | `#b3261e` |
| Dark | `#7fc48d` | `#e6b65c` | `#f08a7e` |

```text
editorial
  newsprint, Newsprint, light: #f7f5f0 #ffffff #eeebe3 #d9d4c7 #1a1a17 #5c5a52 #1a1a17 #f7f5f0 #c8401e #ffffff
  broadsheet, Broadsheet, light: #fbfaf7 #ffffff #f1efe9 #dedad0 #16181d #575a61 #8c2f1c #fbfaf7 #1f4e5f #ffffff
  gazette, Gazette, light: #f4f1ea #fbf9f4 #e9e4d8 #d6cfbf #1d1f1a #5a5c52 #2d4a3e #fbf9f4 #8f6508 #ffffff
  night-edition, Night edition, dark: #121210 #1b1b18 #24241f #34342d #efece4 #a8a597 #efece4 #121210 #e0643c #121210
  ink, Ink, dark: #0f1214 #171b1e #1f2427 #2e3539 #e8eaeb #9aa3a8 #e8b04b #0f1214 #d45d43 #0f1214
warm-organic
  oat, Oat, light: #f6f1e9 #fffaf3 #ede5d8 #ddd2c0 #2b2420 #6b5f55 #8a4b2a #fffaf3 #66754a #ffffff
  sage, Sage, light: #f2f3ec #fbfbf7 #e6e8dc #d3d6c6 #23281f #5d6455 #4a5d3a #fbfbf7 #a85f2f #ffffff
  clay, Clay, light: #f8efe8 #fffaf6 #f0e2d7 #e2cfc0 #2e211c #6e5a50 #a0462a #fffaf6 #3d6b63 #ffffff
  hearth, Hearth, dark: #1c1714 #251f1b #2e2722 #3f362f #f1e8de #b5a698 #e09a6b #1c1714 #a3b48a #1c1714
  moss, Moss, dark: #161a15 #1e231c #262c24 #353d32 #e9ece2 #a5ad9c #b9c98f #161a15 #e3a06f #161a15
refined-luxury
  ivory, Ivory, light: #f8f6f1 #fffdf9 #efebe2 #dcd5c7 #1c1a17 #5e5850 #1c1a17 #f8f6f1 #8a6d33 #ffffff
  champagne, Champagne, light: #f5efe6 #fbf8f2 #ebe3d6 #d9cdbb #221b18 #62574f #5a1f2b #fbf8f2 #8f6c35 #ffffff
  atelier, Atelier, light: #f3f2ee #fbfaf8 #e8e6df #d3d0c6 #1a1d1b #575c58 #1f3d33 #fbfaf8 #8f6b3a #ffffff
  noir, Noir, dark: #0e0d0c #171614 #201e1b #33302b #f2ede4 #a9a196 #d4b47a #0e0d0c #8fb3a4 #0e0d0c
  velvet, Velvet, dark: #140f12 #1d171a #261e22 #3a2f34 #f3e9ec #b39fa6 #e0bfa0 #140f12 #c98a9a #140f12
bold-modern
  concrete, Concrete, light: #f2f2ef #ffffff #e6e6e1 #cfcfc8 #0d0d0c #56564f #0d0d0c #f2f2ef #e04a12 #0d0d0c
  signal, Signal, light: #fafaf7 #ffffff #efefea #d6d6cf #111111 #55554f #b4231a #ffffff #0b7a5c #ffffff
  acid, Acid, light: #f4f5ef #fcfdf8 #e8eade #d2d5c4 #1b1f16 #575d4d #1b1f16 #f4f5ef #4d7c0f #ffffff
  blackout, Blackout, dark: #0b0b0b #151515 #1e1e1e #2e2e2e #f5f5f0 #a3a39b #c6f432 #0b0b0b #ff6a3d #0b0b0b
  volt, Volt, dark: #111111 #1a1a1a #232323 #333333 #f2f2ec #a6a69e #ff6a3d #111111 #c6f432 #111111
calm-clinical
  linen, Linen, light: #f7f8f6 #ffffff #eef1ee #d8ded9 #1b2622 #56635e #1f6f64 #ffffff #a85a33 #ffffff
  sea-glass, Sea glass, light: #f3f7f6 #fbfdfc #e5eeec #cfdcd9 #18272a #536467 #24615a #fbfdfc #9a6a2f #ffffff
  stone, Stone, light: #f6f5f3 #fdfcfb #ecebe7 #d8d6d0 #22252a #5b5e63 #3b5249 #fdfcfb #b0533c #ffffff
  night-shift, Night shift, dark: #0f1715 #16201d #1d2926 #2b3a36 #e6efec #9db0aa #7cc7b8 #0f1715 #e8a27c #0f1715
  harbor, Harbor, dark: #121618 #1a1f22 #22282b #323a3e #e7ecee #9eaab0 #8fc1b5 #121618 #d9b26f #121618
playful
  sherbet, Sherbet, light: #fff8ef #ffffff #fdeedd #f1d9bf #2a1d14 #6e5646 #c2410c #ffffff #2f855a #ffffff
  bubblegum, Bubblegum, light: #fff5f7 #ffffff #fde6ec #f3cfd9 #2b1820 #6d5560 #c2255c #ffffff #0f766e #ffffff
  lemonade, Lemonade, light: #fffbea #ffffff #fdf3c8 #efe2a8 #26220f #635b3a #1e5f4a #ffffff #b45309 #ffffff
  disco, Disco, dark: #1a1320 #231a2b #2d2236 #3d3048 #f7eefc #bfaecb #ffb44d #1a1320 #ff7eb6 #1a1320
  arcade, Arcade, dark: #10171a #172024 #1f2a2f #2d3b42 #eef6f8 #a2b4bb #ffd23f #10171a #ff6b6b #10171a
```

`THEME_PAIRS`, by direction:

| Direction | Light ↔ dark pairs |
|---|---|
| editorial | newsprint↔night-edition, broadsheet↔ink |
| warm-organic | oat↔hearth, sage↔moss |
| refined-luxury | ivory↔noir, champagne↔velvet |
| bold-modern | concrete↔blackout, acid↔volt |
| calm-clinical | linen↔night-shift, sea-glass↔harbor |
| playful | sherbet↔disco, bubblegum↔arcade |

- [ ] **Step 1: Write the failing test**

```ts
const fontData = JSON.parse(readFileSync("node_modules/next/dist/compiled/@next/font/dist/google/font-data.json", "utf8"))
expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1)
expect(contrastRatio("#777777", "#777777")).toBe(1)
expect(themeContrastProblems({ ...anyTheme, colors: { ...anyTheme.colors, "muted-foreground": "#bbbbbb" } })).toContainEqual(expect.stringMatching(/^muted-foreground on background: \d+\.\d\d < 4\.5$/))
expect(themeContrastProblems({ ...anyTheme, colors: { ...anyTheme.colors, primary: "red" } })).toContain("primary is not #rrggbb")
for (const direction of Object.values(DESIGN_DIRECTIONS)) {
  expect(direction.themes).toHaveLength(5)
  expect(new Set(direction.themes.map((t) => t.id)).size).toBe(5)
  expect(direction.themes.some((t) => t.mode === "light") && direction.themes.some((t) => t.mode === "dark")).toBe(true)
  for (const theme of direction.themes) {
    expect(themeContrastProblems(theme)).toEqual([])
    expect(Object.keys(theme.colors).sort()).toEqual([...SITE_COLOR_TOKENS].sort())
  }
  for (const font of [direction.fonts.display, direction.fonts.text, ARABIC_FONTS[direction.id].display, ARABIC_FONTS[direction.id].text]) {
    expect(font.family).not.toMatch(BANNED_PRIMARY_FONT)
    expect(font.nextFontName).toBe(font.family.replaceAll(" ", "_"))
    const data = fontData[font.family]
    expect(data).toBeDefined()
    if (font.weights.length === 0) expect(data.weights).toContain("variable")
    else for (const w of font.weights) expect(data.weights).toContain(String(w))
  }
  for (const font of Object.values(ARABIC_FONTS[direction.id])) expect(fontData[font.family].subsets).toContain("arabic")
  expect(direction.fonts.display.family).not.toBe(direction.fonts.text.family)
  expect(direction.motion.fastMs).toBeGreaterThanOrEqual(100); expect(direction.motion.slowMs).toBeLessThanOrEqual(300)
  expect(direction.motion.fastMs).toBeLessThan(direction.motion.slowMs)
  expect(direction.typeScale).toBeGreaterThanOrEqual(1.125); expect(direction.typeScale).toBeLessThanOrEqual(1.5)
  expect(direction.motion.easing).toMatch(/^cubic-bezier\(/)
  for (const [light, dark] of THEME_PAIRS[direction.id]) {
    expect(direction.themes.find((t) => t.id === light)!.mode).toBe("light")
    expect(direction.themes.find((t) => t.id === dark)!.mode).toBe("dark")
  }
}
expect(resolveSiteTheme({ direction: "editorial", themeId: "newsprint", mode: "dark" })).toMatchObject({ paired: true, defaultMode: "dark", light: { id: "newsprint" }, dark: { id: "night-edition" } })
expect(resolveSiteTheme({ direction: "editorial", themeId: "night-edition", mode: "dark" })).toMatchObject({ paired: true, light: { id: "newsprint" } })
expect(resolveSiteTheme({ direction: "editorial", themeId: "gazette", mode: "dark" })).toMatchObject({ paired: false, defaultMode: "light", dark: null })
expect(normalizeSiteDesign({ direction: "neon", themeId: "x", mode: "light" })).toEqual(DEFAULT_SITE_DESIGN)
expect(normalizeSiteDesign({ direction: "playful", themeId: "nope", mode: "dark" })).toEqual({ direction: "playful", themeId: "sherbet", mode: "dark" }) // sherbet is paired
expect(normalizeSiteDesign({ direction: "playful", themeId: "lemonade", mode: "dark" })).toEqual({ direction: "playful", themeId: "lemonade", mode: "light" }) // unpaired light
expect(normalizeSiteDesign({ direction: "playful", themeId: "sherbet", mode: "sepia" })).toEqual({ direction: "playful", themeId: "sherbet", mode: "light" })
expect(normalizeSiteDesign(null)).toEqual(DEFAULT_SITE_DESIGN)
```

- [ ] **Step 2: Run to verify it fails** → FAIL.
- [ ] **Step 3: Implement `palettes.ts` and `directions.ts`.** Don't edit `lib/themes.ts`; only import from it.
- [ ] **Step 4: Run the test** → PASS. `npx tsc --noEmit` → no errors.
- [ ] **Step 5: Commit**

```bash
git add lib/generated-site/directions.ts lib/generated-site/palettes.ts tests/generated-site/directions.test.ts
git commit -m "feat(web): six design directions with five WCAG AA palettes each"
```

---

### Task 3: Token stylesheet and font loader generators

**Files:**
- Create: `lib/generated-site/generate/tokens.ts`
- Create: `lib/generated-site/generate/fonts.ts`
- Test: `tests/generated-site/tokens.test.ts`, `tests/generated-site/fonts.test.ts`

**Interfaces:**
- Consumes: `DESIGN_DIRECTIONS`, `ARABIC_FONTS`, `DIRECTION_TYPOGRAPHY`, `SITE_COLOR_TOKENS`, `SITE_COLOR_ALIASES`, `resolveSiteTheme`, `normalizeSiteDesign` (Task 2).
- Produces:
  - `siteThemeCssVariables(theme: SiteTheme): Record<string, string>`: `{ "--background": "#…", … }`, one entry per `SITE_COLOR_TOKENS` entry (Phase 4's instant themes set exactly these).
  - `siteGlobalsCss(design: SiteDesign, locale: SiteLocale): string`, the whole `app/globals.css`, in this order:
    1. `@import "tailwindcss";`, `@import "tw-animate-css";`, `@custom-variant dark (&:is(.dark *));`
    2. `@theme inline`:
       - `--color-<token>: var(--<token>)` for every token, and the same for each alias pointing at its token's variable
       - `--font-display: var(--appx-font-display), <serif|sans-serif>`, `--font-sans: var(--appx-font-text), sans-serif`
       - `--radius-sm|md|lg|xl` derived from `--radius` as the starter does
       - `--shadow-card: var(--shadow-card)`
    3. `@theme`:
       - `--spacing: 0.25rem` (the 4 px scale)
       - `--text-xs` … `--text-5xl` as `ratio^n rem` for n = −2…6, rounded to 4 decimals, each with `--line-height`: 1.6 up to `lg`, 1.3 for `xl`–`2xl`, 1.1 from `3xl`
       - `--text-display: clamp(<r^4>rem, calc(<r^3>rem + 3vw), <r^7>rem)`
       - `--default-transition-duration: <fastMs>ms`, `--default-transition-timing-function: <easing>`, `--ease-standard: <easing>`
    4. `:root { …light or only theme variables…, --radius, --shadow-card, --heading-weight, --heading-tracking, --eyebrow-case, --eyebrow-tracking, --duration-slow: <slowMs>ms }`
    5. `.dark { …dark theme variables… }`. For a paired theme. For a dark-only resolution the dark variables go in `:root` and there's no `.dark` block.
    6. `@layer base` rules:
       - every element gets `border-border outline-ring/50`
       - `body`: `bg-background text-foreground font-sans antialiased`
       - `h1`–`h4`: `font-display text-balance`, with weight and tracking from the variables
       - `:focus-visible`: a 2 px `--primary` outline with a 2 px offset
    7. `@utility eyebrow` (text-sm, the eyebrow case and tracking) and `@utility container` (`mx-auto w-full max-w-6xl px-5 md:px-8`)
    8. The reduced-motion block:

```css
@media (prefers-reduced-motion: reduce) {
  *, ::before, ::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
}
```

  For `locale === "ar"`, `--heading-tracking`, `--eyebrow-tracking` are `0` and `--eyebrow-case` is `none`.
  - `siteFontsFor(direction: DirectionId, locale: SiteLocale): { display: SiteFont; text: SiteFont }` — `ARABIC_FONTS` for `ar`, else the direction's.
  - `siteFontsFile(direction: DirectionId, locale: SiteLocale): string` — `lib/fonts.ts`: one `import { A, B } from "next/font/google"`; `const display = A({ subsets: [...], variable: "--appx-font-display", display: "swap", weight?: [...] })`, same for `text` with `--appx-font-text`; `export const fonts = [display.variable, text.variable];` (the starter's export name). Subsets `["latin"]` for `en`, `["arabic", "latin"]` for `ar`. `weight` (as strings) only when `weights` is non-empty.

Read `node_modules/next/dist/docs/01-app/03-api-reference/02-components/font.md` (sections "CSS Variables" and "With Tailwind CSS") and `01-app/01-getting-started/11-css.md` before writing the generators.

- [ ] **Step 1: Write the failing tests**

```ts
const css = siteGlobalsCss({ direction: "editorial", themeId: "newsprint", mode: "light" }, "en")
for (const token of SITE_COLOR_TOKENS) { expect(css).toContain(`--color-${token}: var(--${token});`); expect(css).toContain(`--${token}: #`) }
expect(css).toContain("--color-card: var(--surface);")
expect(css).toContain("--spacing: 0.25rem;")
expect(css).toContain("--text-lg: 1.333rem;")              // 1.333^1
expect(css).toMatch(/\.dark \{[^}]*--background: #121210;/)  // paired with night-edition
expect(css).toMatch(/prefers-reduced-motion: reduce/)
expect(css).toContain("--default-transition-duration: 150ms;")
expect(css).not.toMatch(/\b(?:rgb|hsl|oklch)\(/)            // colours are only the theme's hex values
expect(siteGlobalsCss({ direction: "editorial", themeId: "gazette", mode: "light" }, "en")).not.toContain(".dark {")
const ar = siteGlobalsCss(DEFAULT_SITE_DESIGN, "ar")
expect(ar).toContain("--heading-tracking: 0;"); expect(ar).toContain("--eyebrow-case: none;")
expect(siteGlobalsCss({ direction: "neon" as never, themeId: "x", mode: "light" }, "en")).toBe(siteGlobalsCss(DEFAULT_SITE_DESIGN, "en"))
expect(siteThemeCssVariables(DESIGN_DIRECTIONS.playful.themes[0])["--primary"]).toBe("#c2410c")

// fonts.test.ts
for (const id of DIRECTION_IDS) for (const locale of SITE_LOCALES) {
  const code = siteFontsFile(id, locale)
  expect(() => parse(code, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
  expect(code.match(/from "next\/font\/google"/g)).toHaveLength(1)
  expect(code).not.toMatch(/\b(Inter|Roboto|Arial|Space_Grotesk)\b/)
  expect(code).toContain('variable: "--appx-font-display"'); expect(code).toContain('variable: "--appx-font-text"')
}
expect(siteFontsFile("editorial", "ar")).toContain('subsets: ["arabic", "latin"]')
expect(siteFontsFile("refined-luxury", "ar")).toContain('weight: ["400", "700"]')
expect(siteFontsFile("editorial", "en")).not.toContain("weight:")
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement both generators.** Theme hex values come only from `palettes.ts`.
- [ ] **Step 4: Run the tests** → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/generated-site/generate tests/generated-site/tokens.test.ts tests/generated-site/fonts.test.ts
git commit -m "feat(web): generate the token stylesheet and font loader from a direction"
```

---

### Task 4: Schemas, types and the local backend

**Files:**
- Create: `lib/generated-site/generate/data.ts`
- Create: `lib/generated-site/generate/backend.ts`
- Create: `tests/generated-site/load.ts` (test helper)
- Test: `tests/generated-site/data.test.ts`, `tests/generated-site/backend.test.ts`

**Interfaces:**
- Consumes: `DataCollection`, `DATA_FIELD_TYPES`, `COMPONENT_NAME` from `lib/agent-protocol.ts`; `SiteFile` from `lib/generated-site/files.ts`.
- Produces (`data.ts`):
  - `class SitePlanError extends Error`
  - `COLLECTION_NAME = /^[a-z][A-Za-z0-9]*$/` (`typeName` uses `COMPONENT_NAME`)
  - `validSeedItems(collection: DataCollection): DataCollection["items"]`. Keeps items with a string `id` whose every declared field is present and of its declared type. `string[]` means an array of strings. It drops everything else and never coerces.
  - `siteSchemaFiles(collections: DataCollection[]): SiteFile[]`. Writes `lib/schemas/<kebab-case name>.ts` per collection, plus `lib/schemas/index.ts` re-exporting all of them. Each schema file:

```ts
import { z } from "zod";
export const bookingSchema = z.object({ id: z.string(), createdAt: z.string().optional(), updatedAt: z.string().optional(), "first name": z.string(), … });
export const newBookingSchema = bookingSchema.omit({ id: true, createdAt: true, updatedAt: true });
export type Booking = z.infer<typeof bookingSchema>;
export type NewBooking = z.infer<typeof newBookingSchema>;
```

    Field types map as `string → z.string()`, `number → z.number()`, `boolean → z.boolean()` and `string[] → z.array(z.string())`. A `references` field is `z.string().min(1)`. Keys are always written with `JSON.stringify`.

    It throws `SitePlanError("Collection <name>: …")` in four cases: a `name` that fails `COLLECTION_NAME`, a `typeName` that fails `COMPONENT_NAME`, a duplicate `name` or `typeName`, or a field type outside `DATA_FIELD_TYPES`.
  - `siteTypesFile(collections: DataCollection[]): string`, the content of `lib/types.ts`:
    - `export type { Booking, NewBooking, … } from "@/lib/schemas";`
    - `export const COLLECTIONS = [...] as const; export type CollectionName = (typeof COLLECTIONS)[number];`
    - `export type CollectionRecords = { bookings: Booking; … }`. With no collections it's `Record<never, never>`.
- Produces (`backend.ts`):
  - `LOCAL_UPLOAD_MAX_BYTES = 1_000_000`
  - `siteBackendFiles(collections: DataCollection[]): SiteFile[]`, the files under `lib/backend/`:
    - `types.ts`: mobile's `BACKEND_TYPES_FILE` contract, except `FileStorage.upload(file: Blob, name?: string)`.
    - `seed.ts`: `validSeedItems` per collection, as `JSON.stringify(…, null, 2)`.
    - `local.ts`: `createLocalProvider(storage?: Storage | null): BackendProvider`.
    - `provider.ts`: `export const backend = createLocalProvider();`
    - `hooks.ts`: starts with `"use client";` and exports `useCollection`, `useStoredValue`, `useAuth`, `uploadFile` and `sendEmailToMe`.
    - `index.ts`

  Behaviour of `local.ts`:
  - Keys are `site:collection:<name>`, `site:value:<key>` and `site:auth:user`.
  - `storage` defaults to `globalThis.localStorage` when it can be used. Anything that throws, on read or write, falls back to an in-memory `Map` for the rest of the session.
  - Corrupted JSON counts as missing, so the collection shows its seed.
  - `peek()` returns the seed until `list()` has run, so server and client first render match.
  - A `storage` event on `window` for one of its keys reloads that collection and notifies subscribers.
  - `upload(file)` returns a `data:` URL, and throws `Error("Files over 1 MB need the CloudHike backend.")` above `LOCAL_UPLOAD_MAX_BYTES`.
  - `email.sendToMe` throws as on mobile.
  - Auth is the same stand-in accounts as mobile: passwords are ignored and never stored.

  `useCollection<N extends CollectionName>(name: N)` returns `{ items: CollectionRecords[N][]; loading: boolean; error: Error | null; empty: boolean; add; update; remove }`, where `empty` is `!loading && !error && items.length === 0`.
- Produces (`tests/generated-site/load.ts`): `loadSiteModule(files: SiteFile[], path: string, externals: Record<string, unknown>, globals?: Record<string, unknown>): Record<string, any>`. It compiles with `sucrase` (`typescript`, `imports`, `jsx` transforms), resolves relative and `@/` imports among `files` recursively, and takes packages only from `externals`. The `new Function` pattern is the one in `tests/generated-app/server-files.test.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// data.test.ts
const bookings: DataCollection = { name: "bookings", typeName: "Booking", fields: [{ name: "service", type: "string" }, { name: "first name", type: "string" }, { name: "__proto__", type: "number" }, { name: "class", type: "boolean" }, { name: "tags", type: "string[]" }, { name: "clientId", type: "string", references: "clients" }], items: [
  { id: "b1", service: "Massage", "first name": "Ana", ["__proto__"]: 1, class: true, tags: ["x"], clientId: "c1" },
  { id: "b2", service: "Massage", "first name": "Bo", ["__proto__"]: "1", class: true, tags: [], clientId: "c1" }, // wrong type → dropped
] }
expect(validSeedItems(bookings).map((i) => i.id)).toEqual(["b1"])
const files = siteSchemaFiles([bookings])
expect(files.map((f) => f.path)).toEqual(["lib/schemas/bookings.ts", "lib/schemas/index.ts"])
for (const f of files) expect(() => parse(f.content, { sourceType: "module", plugins: ["typescript"] })).not.toThrow()
const mod = loadSiteModule(files, "lib/schemas/index.ts", { zod: zodModule })
expect(mod.bookingSchema.safeParse(bookings.items[0]).success).toBe(true)
expect(mod.newBookingSchema.safeParse({ service: "x" }).success).toBe(false)
expect(mod.newBookingSchema.safeParse({ ...bookings.items[0], id: undefined }).success).toBe(true)
it.each([
  [{ ...bookings, name: "my bookings" }], [{ ...bookings, typeName: "booking" }],
  [{ ...bookings, fields: [{ name: "x", type: "date" as never }] }],
])("throws SitePlanError for %#", (c) => expect(() => siteSchemaFiles([c])).toThrow(SitePlanError))
expect(() => siteSchemaFiles([bookings, { ...bookings, name: "others" }])).toThrow(/Booking/) // duplicate typeName
expect(siteTypesFile([])).toContain("Record<never, never>")

// backend.test.ts: load lib/backend/local.ts via loadSiteModule(siteBackendFiles([bookings]), …)
it("persists across providers sharing storage", ...)          // insert in one provider, list in a fresh one → present
it("shows the seed while storage is corrupted", ...)           // storage.setItem("site:collection:bookings", "{oops") → list() = seed
it("keeps working in memory when storage throws", ...)        // getItem/setItem throw → insert then list returns it, nothing throws
it("peek returns the seed before list, even with stored data", ...)
it("reloads on a storage event for its key", ...)             // fake window EventTarget in globals; dispatch → subscriber called
it("refuses uploads over 1 MB with the friendly message", ...) // new Blob([new Uint8Array(1_000_001)])
it("returns a data URL for small uploads", ...)
it("never stores a password", ...)                             // signUp("a@b.c", "secret") → no stored value contains "secret"
expect(file("lib/backend/hooks.ts").startsWith('"use client";')).toBe(true)
expect(file("lib/backend/index.ts")).toMatch(/useCollection.*useStoredValue|useStoredValue.*useCollection/s)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement `data.ts`, `backend.ts` and `load.ts`.** Start the local provider and hooks from mobile's `BACKEND_LOCAL_FILE` and `BACKEND_HOOKS_FILE` in `lib/generated-app/project-files.ts`, but write them as new strings: don't import or edit the mobile module. `hooks.ts` imports `CollectionName`/`CollectionRecords` from `@/lib/types`. `uploadFile(file: Blob, name?: string)` calls `backend.storage.upload`.
- [ ] **Step 4: Run the tests** → PASS. `npx tsc --noEmit` → no errors.
- [ ] **Step 5: Commit**

```bash
git add lib/generated-site/generate tests/generated-site
git commit -m "feat(web): generate zod schemas, record types and the local backend for sites"
```

---

### Task 5: Environment, HTTP helpers and allowed hosts

**Files:**
- Create: `lib/generated-site/generate/server.ts`
- Test: `tests/generated-site/server-files.test.ts`

**Interfaces:**
- Produces:
  - `type SiteEnvVar = { name: string; schema: string; purpose: string }`. `schema` is Zod 4 source.
  - `SITE_ENV_VARS: readonly SiteEnvVar[]` = `[{ name: "SITE_URL", schema: 'z.url().default("http://localhost:3000")', purpose: "The site's public address, for metadata, the sitemap and robots.txt." }]`. Phases 5 and 7 append to this list, and Phase 8 builds `.env.example` from it.
  - `siteEnvFile(vars?: readonly SiteEnvVar[]): string`, the content of `lib/env.ts`:

```ts
import "server-only";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
export const env = createEnv({ server: { SITE_URL: z.url().default("http://localhost:3000") }, experimental__runtimeEnv: process.env, emptyStringAsUndefined: true });
```

    Throws on a name that fails `/^[A-Z][A-Z0-9_]*$/` or starts with `NEXT_PUBLIC_`.
  - `SITE_HTTP_FILE: string`, the content of `server/http.ts`. It starts with `import "server-only";` and exports:
    - `FAIL_STATUS = { bad_request: 400, sign_in: 401, forbidden: 403, not_found: 404, conflict: 409, rate_limited: 429, not_connected: 503, unavailable: 503 } as const` and `type FailCode`
    - `class HttpError extends Error { code: FailCode; service?: string }`
    - `ok(body: unknown, status = 200): Response`
    - `fail(code: FailCode, message: string, init?: { service?: string; headers?: HeadersInit }): Response`, which answers `{ error: { code, message, service? } }`
    - `jsonError(error: unknown): Response`:
      - an `HttpError` → `fail(...)`
      - a Zod error (`name === "ZodError"`) → 400 `bad_request` with "Please check <path>: <message>" from the first issue
      - a `SyntaxError` → 400 `bad_request` "The request wasn't valid JSON."
      - anything else → 500 `unavailable` "Something went wrong. Try again.", after `console.error(error)` on the server only
    - `withErrors(handler)`, which has mobile's `withErrors` signature and returns `jsonError(thrown)`
    - `parseJson<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>>`, which throws `HttpError("bad_request", …)` or lets the Zod error reach `jsonError`
    - `fetchWithTimeout(input: string | URL, init?: RequestInit, ms = 10_000): Promise<Response>`, which aborts after `ms` and throws `HttpError("unavailable", "The service took too long to answer.")`
  - `type SiteHosts = { images: string[]; connect: string[]; frameAncestors: string[] }`
  - `siteHostsFile(): string`, the content of `lib/site-hosts.json`:
    - `images`: the host of `IMAGEKIT_URL_ENDPOINT`, when set
    - `connect`: the origin of `NEXT_PUBLIC_APP_URL`, which is the CloudHike gateway
    - `frameAncestors`: AppxPrompt's own origin (`NEXT_PUBLIC_APP_URL`)

    Every value must be a valid `https:` origin or host; anything else is left out. The file is sorted `JSON.stringify(…, null, 2)` plus a newline.

- [ ] **Step 1: Write the failing test**

```ts
const http = loadSiteModule([{ path: "server/http.ts", content: SITE_HTTP_FILE }], "server/http.ts", { "server-only": {}, zod: zodModule })
const conflict = http.fail("conflict", "That time was just taken.")
expect(conflict.status).toBe(409); expect(await conflict.json()).toEqual({ error: { code: "conflict", message: "That time was just taken." } })
const zodError = zodModule.z.object({ email: zodModule.z.email() }).safeParse({ email: "x" }).error
expect((await http.jsonError(zodError).json()).error.code).toBe("bad_request")
const hidden = http.jsonError(new Error("db password=hunter2"))
expect(hidden.status).toBe(500); expect(await hidden.text()).not.toContain("hunter2")
expect((await http.withErrors(async () => { throw new http.HttpError("forbidden", "Owners only.") })(new Request("https://x"))).status).toBe(403)
expect((await http.withErrors(async (r: Request) => http.ok(await http.parseJson(r, zodModule.z.object({ a: zodModule.z.number() }))))(new Request("https://x", { method: "POST", body: "{bad" }))).status).toBe(400)
await expect(http.fetchWithTimeout("https://slow", {}, 20)).rejects.toMatchObject({ code: "unavailable" }) // globals.fetch never resolves until aborted
expect(siteEnvFile()).toMatch(/^import "server-only";/)
expect(siteEnvFile()).toContain("experimental__runtimeEnv: process.env")
expect(() => siteEnvFile([{ name: "NEXT_PUBLIC_KEY", schema: "z.string()", purpose: "" }])).toThrow()
vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com/"); vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/appx")
expect(JSON.parse(siteHostsFile())).toEqual({ connect: ["https://appxprompt.com"], frameAncestors: ["https://appxprompt.com"], images: ["ik.imagekit.io"] })
vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://x.com; script-src *")
expect(JSON.parse(siteHostsFile()).frameAncestors).toEqual([])
expect(siteHostsFile()).toBe(siteHostsFile())
```

- [ ] **Step 2: Run to verify it fails** → FAIL.
- [ ] **Step 3: Implement `server.ts`.** Read `node_modules/next/dist/docs/01-app/02-guides/environment-variables.md` and `01-app/01-getting-started/05-server-and-client-components.md` (the `server-only` section) first.
- [ ] **Step 4: Run the test** → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/generated-site/generate/server.ts tests/generated-site/server-files.test.ts
git commit -m "feat(web): generated env, HTTP error helpers and allowed hosts for sites"
```

---

### Task 6: The layout shell, route-group files and `generatedSiteFiles`

**Files:**
- Create: `lib/generated-site/copy.ts`
- Create: `lib/generated-site/generate/shell.ts`
- Create: `lib/generated-site/site-files.ts`
- Create: `lib/generated-site/token-check.ts` (first used here, reused by Tasks 8–12 and Phase 3's validator)
- Test: `tests/generated-site/shell.test.ts`, `tests/generated-site/site-files.test.ts`, `tests/generated-site/token-check.test.ts`

**Interfaces:**
- Consumes: everything in Tasks 1–5; `SECTION_LIBRARY` names `SiteHeader`, `SiteFooter` (files fixed in Task 9: `components/sections/site-header.tsx`, `site-footer.tsx`); kit `ThemeProvider`, `SkipLink`, `Skeleton`, `Button` (Task 8 files `components/ui/theme-provider.tsx`, `skip-link.tsx`, `skeleton.tsx`, `button.tsx`).
- Produces (`copy.ts`): `type SiteUiCopy`, `SITE_UI_COPY: Record<SiteLocale, SiteUiCopy>`. The keys are:
  - top level: `skipToContent`, `menu`, `closeMenu`, `primaryNav`, `footerNav`, `theme`, `signIn`, `loading`, `errorTitle`, `errorText`, `tryAgain`, `notFoundTitle`, `notFoundText`, `backHome`, `admin`
  - `booking`: `service`, `date`, `time`, `name`, `email`, `phone`, `notes`, `submit`, `submitting`, `success`, `error`, `taken`, `required`, `noTimes`
  - `contact`: `name`, `email`, `message`, `submit`, `submitting`, `success`, `error`

  The English and Arabic copy is written by hand, and none of it is filler.
- Produces (`shell.ts`):
  - `siteConfigFile(plan: SitePlan): string`, which generates `lib/site-config.ts`. It exports `siteConfig = { name, tagline, description: summary, locale, dir, navigation, header: { variant }, footer: { variant }, themeToggle: paired, ui: SITE_UI_COPY[locale] } as const`. It doesn't import `lib/env.ts`.
  - `siteShellFiles(plan: SitePlan): SiteFile[]` returns these files:
    - **`app/layout.tsx`**:
      - imports `./globals.css`, `fonts`, `siteConfig`, `env` and `cn`
      - `export const metadata: Metadata`:
        - `metadataBase: new URL(env.SITE_URL)`, `title: { default: name, template: "%s | " + name }`, `description`
        - `openGraph: { siteName, type: "website", locale: "en_US" | "ar_AR" }`, `twitter: { card: "summary_large_image" }`
      - renders `<html lang dir className={cn(fonts, darkClass)} data-direction>`. `suppressHydrationWarning` is on only when paired, and `darkClass` is `"dark"` only for dark-only themes.
      - inside, `<body>`, then `<SkipLink href="#main">`, then `<ThemeProvider attribute="class" defaultTheme={defaultMode} enableSystem={false} disableTransitionOnChange>`, only when paired
    - **`app/(marketing)/layout.tsx`** and **`app/(app)/layout.tsx`**: `<SiteHeader …from siteConfig… /><main id="main" tabIndex={-1}>{children}</main><SiteFooter … />`. The header's `cta` is the first header link whose path is a booking or contact page (`/book*` or `/contact*`), if there is one. `signIn` is `{ label: ui.signIn, href: "/sign-in" }` when `navigation.signIn`.
    - **`app/(admin)/layout.tsx`**: a slim bar (site name and `ui.admin`), then `<main id="main">`. Its metadata sets `robots: { index: false, follow: false }`.
    - **`app/(marketing|app|admin)/loading.tsx`**: a `Skeleton` layout with `aria-busy="true"` and an `sr-only` `ui.loading`.
    - **`app/(marketing|app|admin)/error.tsx`**: `"use client"`, `({ error, retry }: { error: unknown; retry: () => void })`. It logs with `console.error(error)` in `useEffect`, shows `ui.errorTitle` (`h1`) and `ui.errorText`, and has a `Button` labelled `ui.tryAgain` that calls `retry()`. It never renders the error message.
    - **`app/(marketing|app|admin)/not-found.tsx`** and **`app/not-found.tsx`**: an `h1` with `ui.notFoundTitle`, the text, and a link home. The root file also renders `SiteHeader` and `SiteFooter`.
    - **`app/sitemap.ts`**: `MetadataRoute.Sitemap` with one entry per page where `kind === "marketing"`, `access === "public"` and the path has no `[`. Each entry has `url: env.SITE_URL + path`. No `"use cache"`.
    - **`app/robots.ts`**: allow `/`; disallow each non-public page path, cut back to its first segment and deduplicated; `sitemap: env.SITE_URL + "/sitemap.xml"`.
    - **`app/opengraph-image.tsx`**: `ImageResponse` from `next/og` (1200×630) in the resolved default theme's hex colours, with the site name and tagline. For `ar`, it shows only a colour composition and no text, because the default OG font has no Arabic glyphs.
    - **`app/icon.svg`**: a 64×64 rounded square in `primary`, holding the first grapheme of the site name in `primary-foreground`, escaped as XML.
- Produces (`site-files.ts`):
  - `generatedSiteFiles(plan: SitePlan): SiteFile[]`. It runs `normalizeSiteDesign(plan.design)` first and returns the files sorted by path:
    - `app/globals.css`, `lib/fonts.ts` and `lib/site-config.ts`
    - the schema, types and backend files
    - `lib/env.ts`, `server/http.ts` and `lib/site-hosts.json`
    - the shell files
  - `GENERATED_SITE_PATHS: (path: string) => boolean`. It's true for:
    - every fixed path above
    - `app/(marketing|app|admin)/(layout|loading|error|not-found).tsx`
    - anything under `lib/backend/` or `lib/schemas/`
  - `GENERATED_SITE_FORMAT_IGNORES: readonly string[]` — the Biome `includes` globs for generated files (fixed paths, the twelve route-group files, `lib/backend/**`, `lib/schemas/**`).
- Produces (`token-check.ts`), each returning one string per offending match, as `"<line>: <match>"`:
  - `literalColorProblems(code: string): string[]` flags:
    - hex colours (`#rgb`, `#rrggbb`, `#rrggbbaa`)
    - `rgb(`, `rgba(`, `hsl(`, `oklch(`
    - Tailwind palette colour utilities: `(bg|text|border|ring|outline|fill|stroke|from|via|to|decoration|divide|placeholder|caret|accent|shadow)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(-\d{2,3})?\b`
    - arbitrary colour values like `-[#…]` or `-[rgb…]`
    - `font-[…]` arbitrary fonts
  - `physicalClassProblems(code: string): string[]` uses the same `PHYSICAL` regex as `tests/i18n/logical-classes.test.ts`, extended with `\b(left|right)-\d`.
  - `bannedLookProblems(code: string): string[]` flags `backdrop-blur`, `bg-clip-text`, `bg-gradient-to-`, `bg-linear-`, and any `w-[<n>px]` or `min-w-[<n>px]` with n > 360.

  The generated files that hold the theme's colours on purpose (`app/globals.css`, `app/opengraph-image.tsx`, `app/icon.svg`) are exempt from `literalColorProblems`. Everything else is subject to all three checks.

Read first: `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/layout.md`, `route-groups.md`, `loading.md`, `error.md`, `not-found.md`; `01-app/01-getting-started/14-metadata-and-og-images.md`; `03-file-conventions/01-metadata/opengraph-image.md`, `app-icons.md`, `sitemap.md`, `robots.md`; `04-functions/image-response.md`; `04-functions/generate-metadata.md`.

- [ ] **Step 1: Write the failing tests**

```ts
const plan = SITE_PLAN_FIXTURE // 5 pages incl. one app page "/account/bookings" (signed-in) and one admin "/admin" (owner), 2 collections, signIn true
const files = generatedSiteFiles(plan)
expect(generatedSiteFiles(structuredClone(plan))).toEqual(files)                          // deterministic
expect(files.map((f) => f.path)).toEqual([...files.map((f) => f.path)].sort())
for (const f of files) { expect(isSafeSitePath(f.path)).toBe(true); expect(GENERATED_SITE_PATHS(f.path)).toBe(true) }
for (const f of files.filter((f) => /\.tsx?$/.test(f.path))) expect(() => parse(f.content, { sourceType: "module", plugins: ["typescript", "jsx"] })).not.toThrow()
for (const p of ["app/(marketing)/page.tsx", "app/(marketing)/about/loading.tsx", "components/booking/form.tsx", "server/stripe.ts", "lib/utils.ts"]) expect(GENERATED_SITE_PATHS(p)).toBe(false)
for (const group of ["(marketing)", "(app)", "(admin)"]) for (const name of ["layout", "loading", "error", "not-found"]) expect(files.some((f) => f.path === `app/${group}/${name}.tsx`)).toBe(true)
const error = file(files, "app/(marketing)/error.tsx")
expect(error.startsWith('"use client";')).toBe(true); expect(error).toContain("retry()"); expect(error).not.toMatch(/error\.message|\breset\b/)
expect(file(files, "app/sitemap.ts")).not.toContain("/account"); expect(file(files, "app/robots.ts")).toContain('"/admin"')
expect(file(files, "app/layout.tsx")).toContain('lang="en"')
const ar = generatedSiteFiles({ ...plan, locale: "ar" })
expect(file(ar, "app/layout.tsx")).toMatch(/lang="ar"[^>]*dir="rtl"|dir="rtl"[^>]*lang="ar"/)
expect(file(generatedSiteFiles({ ...plan, design: { direction: "editorial", themeId: "gazette", mode: "light" } }), "app/layout.tsx")).not.toContain("ThemeProvider")
expect(file(files, "app/layout.tsx")).toContain("ThemeProvider")                       // fixture uses a paired theme
const hostile = generatedSiteFiles({ ...plan, siteName: 'Bo\'s "Café" `${x}` </script> <&>\nnew', navigation: { ...plan.navigation, header: [{ label: "A`${b}`\"", path: "/" }] } })
for (const f of hostile.filter((f) => /\.tsx?$/.test(f.path))) expect(() => parse(f.content, { sourceType: "module", plugins: ["typescript", "jsx"] })).not.toThrow()
expect(loadSiteModule(hostile, "lib/site-config.ts", {}).siteConfig.name).toBe('Bo\'s "Café" `${x}` </script> <&>\nnew')
expect(file(generatedSiteFiles({ ...plan, siteName: "<b>" }), "app/icon.svg")).toContain(">&lt;</text>")
expect(file(generatedSiteFiles({ ...plan, siteName: "&co" }), "app/icon.svg")).toContain(">&amp;</text>")
expect(Object.keys(flatten(SITE_UI_COPY.ar)).sort()).toEqual(Object.keys(flatten(SITE_UI_COPY.en)).sort())
for (const v of Object.values(flatten(SITE_UI_COPY.ar))) expect(v.trim()).not.toBe("")
for (const f of [...files, ...ar]) { expect(physicalClassProblems(f.content)).toEqual([]); if (f.path !== "app/globals.css" && f.path !== "app/opengraph-image.tsx" && f.path !== "app/icon.svg") expect(literalColorProblems(f.content)).toEqual([]) }

// token-check.test.ts
expect(literalColorProblems('<div className="bg-primary text-foreground hover:bg-surface-muted/80" />')).toEqual([])
it.each(['className="bg-blue-600"', 'className="text-white"', 'style={{ color: "#fff" }}', 'className="bg-[#123456]"', 'className="font-[Inter]"', "color: rgb(0 0 0)"])("flags %s", (c) => expect(literalColorProblems(c)).not.toEqual([]))
expect(physicalClassProblems('className="ml-2 text-left"')).toHaveLength(2); expect(physicalClassProblems('className="ms-2 text-start"')).toEqual([])
expect(bannedLookProblems('className="backdrop-blur-md"')).not.toEqual([]); expect(bannedLookProblems('className="w-[480px]"')).not.toEqual([])
expect(bannedLookProblems('className="max-w-[480px] w-full"')).toEqual([])
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement `copy.ts`, `shell.ts`, `site-files.ts` and `token-check.ts`.** All plan text goes through `JSON.stringify` into code; JSX text is `{${JSON.stringify(text)}}`.
- [ ] **Step 4: Run the tests** → PASS. `npx tsc --noEmit` → no errors.
- [ ] **Step 5: Commit**

```bash
git add lib/generated-site tests/generated-site
git commit -m "feat(web): generate the layout shell, route-group boundaries and SEO files from the plan"
```

---

### Task 7: Template adaptation: packages, security headers, Biome, Vitest, ownership

**Files:**
- Modify: `site-template/package.json`, `site-template/package-lock.json`, `site-template/components.json`, `site-template/next.config.ts`, `site-template/biome.json`, `site-template/app/globals.css`, `site-template/tsconfig.json`
- Modify: `site-template/app/(marketing)/page.tsx` (Phase 1's placeholder, already at the route-group path)
- Delete from the template: `lib/fonts.ts`, `lib/site-config.ts`, `app/sitemap.ts`, `app/robots.ts`, `env.mjs`, `public/opengraph-image.jpg`, `public/favicon/`, and any `components/theme-*.tsx` left over from the starter
- Create: `site-template/lib/security-headers.ts`, `site-template/lib/server-only-stub.ts`, `site-template/vitest.config.ts`, `site-template/appx/vitest.kit.config.ts`
- Create: `lib/generated-site/packages.ts`
- Modify: `lib/generated-site/files.ts` (`TEMPLATE_OWNED`)
- Modify: root `tsconfig.json` (`exclude` adds `"site-template"`)
- Test: `tests/generated-site/packages.test.ts`, `tests/generated-site/template.test.ts`

**Interfaces:**
- Produces (`packages.ts`):
  - `SITE_ALLOWED_PACKAGES = ["@t3-oss/env-nextjs", "class-variance-authority", "clsx", "date-fns", "lucide-react", "next", "next-themes", "radix-ui", "react", "react-day-picker", "react-dom", "server-only", "stripe", "tailwind-merge", "zod"] as const`
  - `SITE_TEST_PACKAGES = ["vitest"] as const`
  - `isAllowedSiteImport(specifier: string, opts?: { test?: boolean }): boolean`. True for an allowed package name or a subpath of one (`next/link`, `react-dom/server`, `zod/v4`), and also for test packages when `test`. False for relative and `@/` imports, which Phase 3 judges.
- Produces (`site-template/lib/security-headers.ts`, no imports; under `lib/` because `next.config.ts` imports it and `appx/` is never published or exported):
  - `type SiteHosts = { images: string[]; connect: string[]; frameAncestors: string[] }`
  - `securityHeaders(hosts: SiteHosts, isDev: boolean): { key: string; value: string }[]` returns these headers:
    - **`Content-Security-Policy`**, with these directives:
      - `default-src 'self'`
      - `script-src 'self' 'unsafe-inline'`, plus `'unsafe-eval'` in dev
      - `style-src 'self' 'unsafe-inline'`
      - `img-src 'self' data: blob:` plus `https://<image host>` for each image host
      - `font-src 'self'`
      - `connect-src 'self'` plus the connect origins, plus `ws: wss:` in dev
      - `frame-ancestors 'self'` plus `hosts.frameAncestors`
      - `base-uri 'self'`, `form-action 'self'`, `object-src 'none'`
      - `upgrade-insecure-requests`, outside dev only
    - **`X-Content-Type-Options: nosniff`**
    - **`Referrer-Policy: strict-origin-when-cross-origin`**
    - **`Permissions-Policy: camera=(), microphone=(), geolocation=()`**

    There's **no** `X-Frame-Options`, because `frame-ancestors` is the frame protection and AppxPrompt must be able to frame the site. Any host value with whitespace, `;`, `,` or a quote is dropped.
- `next.config.ts`:
  - `poweredByHeader: false`, and no `cacheComponents`
  - `devIndicators: false`, so Next's floating "N" dev-tools indicator doesn't show inside the workspace's preview frame. In the template's Next 16.4.6 the type is `devIndicators?: false | { position?: ... }` (`site-template/node_modules/next/dist/server/config-shared.d.ts`), and `devIndicators.md` says compile and runtime errors are still shown, so Phase 3's page check (which reads the error page and the dev log) is unaffected. Task 13's snapshot rebuild picks it up.
  - `images.remotePatterns` from `hosts.images` as `{ protocol: "https", hostname }`
  - `async headers()` → `[{ source: "/:path*", headers: securityHeaders(hosts, process.env.NODE_ENV === "development") }]`
  - `hosts` is read with `readFileSync(path.join(process.cwd(), "lib/site-hosts.json"))`. If the file is missing or invalid, it's `{ images: [], connect: [], frameAncestors: [] }`.
- `TEMPLATE_OWNED` additions:
  - the exact paths `lib/utils.ts`, `lib/security-headers.ts`, `lib/server-only-stub.ts`, `biome.json`, `components.json`, `vitest.config.ts`, `README.md`, `LICENSE-next-starter.md` and `.env.example`
  - the prefixes `components/ui/` and `components/sections/`

  Write them in the same form Phase 1 uses for `appx/`.
- Packages:
  - Run `npx shadcn@latest migrate radix` in `site-template/`, then remove `@radix-ui/react-slot`.
  - `npm install react-day-picker date-fns server-only` in `site-template/`.
  - The `dependencies` keys must then equal `SITE_ALLOWED_PACKAGES`. Reconcile with whatever Phase 1 actually left, and update this list and the test together.
- `components.json`: `tailwind.css` → `app/globals.css`.
- `biome.json` gains `"overrides": [{ "includes": GENERATED_SITE_FORMAT_IGNORES, "formatter": { "enabled": false }, "assist": { "enabled": false } }]`, so generated files are never reformatted inside the VM, and their stored copy stays the truth. If Biome won't accept a literal `(` in a glob, use `app/*/layout.tsx`-style globs in `GENERATED_SITE_FORMAT_IGNORES` instead.
- `vitest.config.ts` (site tests): sets `passWithNoTests: true` and `environment: "node"`. Aliases `@` to the template root and `server-only` to `lib/server-only-stub.ts` (`export {}`). Excludes `appx/**`. Phase 7's `server/**/*.test.ts` are picked up by the default include.
- `appx/vitest.kit.config.ts`: the same aliases, plus `include: ["appx/tests/**/*.test.tsx"]`. `package.json` scripts: `"test": "vitest run"`, `"test:kit": "vitest run --config appx/vitest.kit.config.ts"`.
- `app/globals.css` equals `siteGlobalsCss(DEFAULT_SITE_DESIGN, "en")`, so the kit renders correctly in the bare template. The placeholder `app/(marketing)/page.tsx` shows one line, "This page is being built.", styled only with tokens.

Read first: `node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/headers.md`, `images.md`, `cacheComponents.md`, `devIndicators.md`, and `01-app/02-guides/content-security-policy.md` (section "Without Nonces").

- [ ] **Step 1: Write the failing tests**

```ts
// packages.test.ts
const pkg = JSON.parse(readFileSync("site-template/package.json", "utf8"))
expect(Object.keys(pkg.dependencies).sort()).toEqual([...SITE_ALLOWED_PACKAGES].sort())
expect(Object.keys(pkg.devDependencies)).toEqual(expect.arrayContaining(["vitest", "@biomejs/biome", "typescript", "tailwindcss", "tw-animate-css"]))
expect(isAllowedSiteImport("next/link")).toBe(true); expect(isAllowedSiteImport("react-dom/server")).toBe(true)
expect(isAllowedSiteImport("nextjs")).toBe(false); expect(isAllowedSiteImport("axios")).toBe(false); expect(isAllowedSiteImport("vitest")).toBe(false)
expect(isAllowedSiteImport("vitest", { test: true })).toBe(true)

// template.test.ts
const headers = securityHeaders({ images: ["ik.imagekit.io"], connect: ["https://appxprompt.com"], frameAncestors: ["https://appxprompt.com"] }, false)
const csp = headers.find((h) => h.key === "Content-Security-Policy")!.value
expect(csp).toContain("frame-ancestors 'self' https://appxprompt.com"); expect(csp).toContain("img-src 'self' data: blob: https://ik.imagekit.io")
expect(csp).not.toContain("unsafe-eval"); expect(headers.some((h) => h.key.toLowerCase() === "x-frame-options")).toBe(false)
expect(securityHeaders({ images: [], connect: [], frameAncestors: [] }, true).find((h) => h.key === "Content-Security-Policy")!.value).toContain("'unsafe-eval'")
expect(securityHeaders({ images: ["x.com; script-src *"], connect: [], frameAncestors: [] }, false)[0].value).not.toContain("script-src *")
vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")                         // AppxPrompt's generator and the template agree on SiteHosts
expect(securityHeaders(JSON.parse(siteHostsFile()), false)[0].value).toContain("frame-ancestors 'self' https://appxprompt.com")
expect(JSON.parse(readFileSync("site-template/biome.json", "utf8")).overrides[0].includes).toEqual([...GENERATED_SITE_FORMAT_IGNORES])
expect(readFileSync("site-template/app/globals.css", "utf8")).toBe(siteGlobalsCss(DEFAULT_SITE_DESIGN, "en"))
for (const gone of ["site-template/lib/fonts.ts", "site-template/lib/site-config.ts", "site-template/env.mjs", "site-template/app/page.tsx", "site-template/app/sitemap.ts"]) expect(existsSync(gone)).toBe(false)
expect(readFileSync("site-template/next.config.ts", "utf8")).not.toContain("cacheComponents")
expect(readFileSync("site-template/next.config.ts", "utf8")).toMatch(/devIndicators:\s*false/)
for (const file of templateSourceFiles()) expect(readFileSync(file, "utf8")).not.toMatch(/next\/font\/google[\s\S]*\b(Inter|Roboto|Arial|Space_Grotesk)\b/) // walk site-template excluding node_modules/.next
for (const p of ["components/ui/button.tsx", "components/sections/hero-split.tsx", "lib/utils.ts", "vitest.config.ts", "lib/security-headers.ts", "lib/server-only-stub.ts"]) expect(isSafeSitePath(p)).toBe(false)
expect(existsSync("site-template/appx/security-headers.ts")).toBe(false)               // production code never lives under appx/
expect(readFileSync("site-template/next.config.ts", "utf8")).not.toMatch(/["']\.\/appx\//)
expect(isSafeSitePath("components/booking/booking-form.tsx")).toBe(true)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Make the template changes and write `packages.ts`.**
- [ ] **Step 4: Run the root tests and types** — `npx vitest run tests/generated-site --configLoader runner`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Run the template's own checks** — in `site-template/`: `npx tsc --noEmit`, `npx biome check .`, `npx vitest run` → all pass (no test files is a pass).
- [ ] **Step 6: Commit**

```bash
git add site-template lib/generated-site tsconfig.json tests/generated-site
git commit -m "feat(web): adapt the site template: packages, security headers, Biome, Vitest, ownership"
```

---

### Task 8: The UI kit

**Files:**
- Create (in `site-template/components/ui/`):
  - **shadcn:** `button.tsx`, `input.tsx`, `textarea.tsx`, `label.tsx`, `checkbox.tsx`, `badge.tsx`, `card.tsx`, `accordion.tsx`, `dialog.tsx`, `sheet.tsx`, `separator.tsx`, `skeleton.tsx` and `calendar.tsx`. Add them with `npx shadcn@latest add …`, then adapt them.
  - **Hand-built:** `field.tsx`, `native-select.tsx`, `section-heading.tsx`, `image-placeholder.tsx`, `skip-link.tsx`, `theme-provider.tsx` and `theme-toggle.tsx`.
- Create: `lib/generated-site/sections.ts` (`SiteLibraryEntry`, `UI_KIT`; `SECTION_LIBRARY` starts as `[]`)
- Create: `site-template/appx/tests/kit.test.tsx`
- Test: `tests/generated-site/ui-kit.test.ts`

**Interfaces:**
- Consumes: `literalColorProblems`, `physicalClassProblems`, `bannedLookProblems` (Task 6); `isAllowedSiteImport` (Task 7).
- Produces (`sections.ts`):
  - `type SiteLibraryEntry = { name: string; file: string; purpose: string; props: string; client?: boolean }`
  - `UI_KIT: SiteLibraryEntry[]`, with one entry per exported kit component. Each `props` is a short, hand-written summary, for example `Button` → `variant?: "default" | "outline" | "ghost" | "link" | "destructive"; size?: "default" | "lg" | "icon"; asChild?: boolean`.
- Kit rules. Each is enforced by the tests below:
  - **Colour:** only tokens or their aliases.
  - **`accent`:** never used as a hover background. shadcn's `hover:bg-accent` becomes `hover:bg-surface-muted`.
  - **Danger:** `destructive` uses `bg-danger text-background`, and `text-white` is gone.
  - **Sizes:** every `Button` size is at least 44 px: `default` `h-11 px-5`, `lg` `h-12 px-7`, `icon` `size-11`. The `sm` size is removed. Inputs, selects and textareas use `min-h-11`. A checkbox's hit area is at least 44 px through its label.
  - **Focus:** interactive elements get `focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background`.
  - **Form boundaries:** form controls use `border-input`, which is `muted-foreground`, at least 3:1.
  - **`Sheet`:** `side` is `"start" | "end"`, mirrored with `rtl:` variants.
  - **`Calendar`:** passes `dir`.
  - **Imports:** only kit files, `@/lib/utils`, and `SITE_ALLOWED_PACKAGES`.
- Hand-built components:
  - `Field({ id, label, hint?, error?, required?, children: (control: { id: string; "aria-describedby"?: string; "aria-invalid"?: true; required?: boolean }) => React.ReactNode })`. Renders `<Label htmlFor={id}>`, the hint as `id-hint`, and the error as `id-error` with `role="alert"`.
  - `NativeSelect`, a styled `<select>`.
  - `SectionHeading({ eyebrow?, title, lede?, level?: 1 | 2 | 3, align?: "start" | "center" })`
  - `ImagePlaceholder({ ratio: "16/9" | "4/3" | "1/1" | "3/4", label? })`, a token-styled `aria-hidden` block used when a section has no image.
  - `SkipLink({ href, children })`, visible on focus.
  - `ThemeProvider`, the starter's.
  - `ThemeToggle({ label })`, a `"use client"` button with `aria-pressed`.

- [ ] **Step 1: Write the failing tests**

```ts
// ui-kit.test.ts (source checks over site-template/components/ui/*.tsx)
for (const file of kitFiles) {
  const code = readFileSync(file, "utf8")
  expect(literalColorProblems(code)).toEqual([]); expect(physicalClassProblems(code)).toEqual([]); expect(bannedLookProblems(code)).toEqual([])
  expect(code).not.toMatch(/hover:bg-accent\b/)
  for (const spec of importSpecifiers(code)) expect(spec.startsWith("./") || spec === "@/lib/utils" || spec.startsWith("@/components/ui/") || isAllowedSiteImport(spec)).toBe(true)
}
expect(read("button.tsx")).not.toMatch(/\bh-(8|9|10)\b|\bsize-(8|9|10)\b|\bsm\s*:\s*["']/) // no target under 44 px, no "sm" size key
expect(read("button.tsx")).toContain("focus-visible:ring-2")
for (const entry of UI_KIT) { expect(existsSync(`site-template/${entry.file}`)).toBe(true); expect(exportedNames(`site-template/${entry.file}`)).toContain(entry.name) }
```

`importSpecifiers` and `exportedNames` are small `@babel/parser` helpers in `tests/generated-site/source.ts`.

```tsx
// site-template/appx/tests/kit.test.tsx (renderToStaticMarkup from react-dom/server; vi.mock("next/navigation"))
expect(html(<Field id="email" label="Email" hint="We reply within a day" error="Enter an email">{(c) => <Input {...c} />}</Field>))
  .toMatch(/<label[^>]*for="email"[\s\S]*aria-describedby="email-hint email-error"[\s\S]*aria-invalid="true"/)
expect(html(<SectionHeading title="Services" level={3} />)).toMatch(/^<div[^>]*><h3/)
expect(html(<Button>Book</Button>)).toMatch(/^<button[^>]*type="button"/)
expect(html(<ThemeToggle label="Dark mode" />)).toMatch(/aria-pressed=/)
```

- [ ] **Step 2: Run to verify they fail** — root tests → FAIL; `npm --prefix site-template run test:kit` → FAIL.
- [ ] **Step 3: Add and adapt the kit and write `UI_KIT`.** After `shadcn add`, revert any change the CLI made to `app/globals.css` (it's generated). Read `node_modules/next/dist/docs/01-app/01-getting-started/05-server-and-client-components.md` before marking client components.
- [ ] **Step 4: Run the tests** — root `npx vitest run tests/generated-site --configLoader runner` → PASS; in `site-template/`: `npm run test:kit`, `npx tsc --noEmit`, `npx biome check .` → PASS.
- [ ] **Step 5: Commit**

```bash
git add site-template/components/ui site-template/appx/tests lib/generated-site tests/generated-site
git commit -m "feat(web): accessible token-only UI kit for generated sites"
```

---

### Task 9: Sections, part 1: headers, footers, heroes and call-to-action bands

**Files:**
- Create in `site-template/components/sections/`:
  - `types.ts`: `NavLink = { label: string; href: string }`, `SectionImage = { src: string; alt: string; width: number; height: number }`, `HeadingLevel = 2 | 3`
  - `site-header.tsx`, `nav-links.tsx` (`"use client"`, `usePathname` → `aria-current="page"`) and `mobile-nav.tsx` (`"use client"`, built on `Sheet`)
  - `site-footer.tsx`
  - `hero-split.tsx`, `hero-editorial.tsx`, `hero-statement.tsx` and `hero-media.tsx`
  - `cta-band.tsx`
- Modify: `lib/generated-site/sections.ts` (add these entries to `SECTION_LIBRARY`)
- Create: `site-template/appx/tests/sections-shell.test.tsx`
- Test: `tests/generated-site/sections.test.ts`

**Interfaces:**
- Each section file exports `<Name>` and `export type <Name>Props = {…}`. The `SECTION_LIBRARY` entry's `props` is that type's source text with whitespace collapsed to single spaces.

  ```ts
  SiteHeaderProps = { siteName: string; links: NavLink[]; cta?: NavLink; signIn?: NavLink; variant?: "bar" | "centered" | "split"; themeToggle?: boolean; labels: { menu: string; closeMenu: string; primaryNav: string; theme: string } }
  SiteFooterProps = { siteName: string; tagline?: string; links: NavLink[]; contact?: { address?: string; phone?: string; email?: string; hours?: string[] }; variant?: "columns" | "minimal"; labels: { footerNav: string } }
  HeroSplitProps = { eyebrow?: string; title: string; lede: string; primary: NavLink; secondary?: NavLink; image?: SectionImage; imageSide?: "start" | "end" }
  HeroEditorialProps = { eyebrow?: string; title: string; lede: string; primary?: NavLink; image?: SectionImage; caption?: string }
  HeroStatementProps = { eyebrow?: string; title: string; lede?: string; primary?: NavLink; secondary?: NavLink; details?: { label: string; value: string }[] }
  HeroMediaProps = { title: string; lede: string; primary: NavLink; image?: SectionImage }
  CtaBandProps = { title: string; text?: string; primary: NavLink; secondary?: NavLink; variant?: "solid" | "split" | "quiet"; headingLevel?: HeadingLevel }
  ```

  The heroes are the only sections that render an `h1`. `HeroStatement`'s `details` are facts such as opening hours or location, never statistics. Images use `next/image` with `alt={image.alt}` and their own `width`/`height`, and fall back to `ImagePlaceholder`. Layouts are mobile-first, nothing has a fixed width over 360 px, and below `md` everything stacks. Text stays start-aligned; `HeroStatement` is the only centred hero, and only from `md` up. The header's menu button sits below `md`, uses `aria-expanded` and `aria-controls`, closes on Escape, and returns focus to the button.
- Read first: `node_modules/next/dist/docs/01-app/03-api-reference/02-components/image.md`, `link.md`, `04-functions/use-pathname.md`, and `01-app/01-getting-started/12-images.md`.

- [ ] **Step 1: Write the failing tests**

```ts
// sections.test.ts (shared by Tasks 9–11; it iterates SECTION_LIBRARY, so later tasks only add entries)
for (const entry of SECTION_LIBRARY) {
  const path = `site-template/${entry.file}`, code = readFileSync(path, "utf8")
  expect(exportedNames(path)).toEqual(expect.arrayContaining([entry.name, `${entry.name}Props`]))
  expect(entry.props).toBe(typeSourceText(path, `${entry.name}Props`))                 // no drift between index and code
  expect(literalColorProblems(code)).toEqual([]); expect(physicalClassProblems(code)).toEqual([]); expect(bannedLookProblems(code)).toEqual([])
  if (!entry.name.startsWith("Hero")) expect(code).not.toMatch(/<h1\b|level=\{?1\}?/)
  for (const el of jsxElements(path, ["img", "Image"])) expect(el.attributes).toContain("alt")
  for (const spec of importSpecifiers(code)) expect(spec.startsWith("./") || spec === "@/lib/utils" || spec.startsWith("@/components/") || isAllowedSiteImport(spec)).toBe(true)
  expect(entry.client ?? false).toBe(code.startsWith('"use client"'))
}
expect(SECTION_LIBRARY.filter((e) => e.name.startsWith("Hero"))).toHaveLength(4)
```

```tsx
// sections-shell.test.tsx (vi.mock("next/navigation", () => ({ usePathname: () => "/services" })))
for (const Hero of [HeroSplit, HeroEditorial, HeroStatement, HeroMedia]) expect(count(html(<Hero {...heroProps} />), "<h1")).toBe(1)
const header = html(<SiteHeader siteName="Physio" links={[{ label: "Home", href: "/" }, { label: "Services", href: "/services" }]} labels={labels} />)
expect(header).toMatch(/<nav[^>]*aria-label="Main navigation"/); expect(header).toMatch(/href="\/services"[^>]*aria-current="page"/)
expect(header).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls=/)
expect(html(<CtaBand title="Book" primary={link} headingLevel={3} />)).toContain("<h3"); expect(html(<CtaBand title="Book" primary={link} />)).toContain("<h2")
expect(html(<HeroSplit {...heroProps} image={{ src: "https://ik.imagekit.io/x.jpg", alt: "Treatment room", width: 1200, height: 900 }} />)).toContain('alt="Treatment room"')
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Build the sections and their `SECTION_LIBRARY` entries.** Write a `purpose` for each entry that tells an agent when to pick it, for example "Two-column opening with a photo; for service businesses with a strong image". Each direction's feel comes from the tokens alone (`font-display`, `--radius`, `shadow-card`, `eyebrow`); no section branches on the direction.
- [ ] **Step 4: Run the tests** — root and `npm run test:kit` in `site-template/` → PASS; template `tsc` and `biome check` → PASS.
- [ ] **Step 5: Commit**

```bash
git add site-template/components/sections site-template/appx/tests lib/generated-site/sections.ts tests/generated-site
git commit -m "feat(web): section library: headers, footers, heroes and call-to-action bands"
```

---

### Task 10: Sections, part 2: content sections

**Files:**
- Create in `site-template/components/sections/`: `feature-grid.tsx`, `service-list.tsx`, `testimonials.tsx`, `pricing.tsx`, `faq.tsx`, `team.tsx`, `gallery.tsx`
- Modify: `lib/generated-site/sections.ts`
- Create: `site-template/appx/tests/sections-content.test.tsx`

**Interfaces:**
- Every content section takes `id?: string` (an anchor), and `headingLevel?: HeadingLevel` with a default of 2. Its item headings sit one level below that.

  ```ts
  FeatureGridProps = { id?: string; eyebrow?: string; title: string; lede?: string; items: { title: string; text: string; icon?: LucideIcon }[]; variant?: "cards" | "list" | "numbered"; headingLevel?: HeadingLevel }
  ServiceListProps = { id?: string; eyebrow?: string; title: string; lede?: string; services: { name: string; description: string; price?: string; duration?: string; href?: string }[]; headingLevel?: HeadingLevel }
  TestimonialsProps = { id?: string; title: string; items: { quote: string; name: string; detail?: string }[]; variant?: "feature" | "grid"; headingLevel?: HeadingLevel }
  PricingProps = { id?: string; eyebrow?: string; title: string; lede?: string; tiers: { name: string; price: string; period?: string; description: string; features: string[]; cta: NavLink; highlighted?: boolean }[]; note?: string; headingLevel?: HeadingLevel }
  FaqProps = { id?: string; title: string; items: { question: string; answer: string }[]; headingLevel?: HeadingLevel }
  TeamProps = { id?: string; eyebrow?: string; title: string; lede?: string; members: { name: string; role: string; bio?: string; image?: SectionImage }[]; headingLevel?: HeadingLevel }
  GalleryProps = { id?: string; title: string; images: SectionImage[]; variant?: "grid" | "masonry"; headingLevel?: HeadingLevel }
  ```

  `LucideIcon` is the type from `lucide-react`. Icons render with `aria-hidden`. The three `FeatureGrid` variants exist so pages don't all repeat the same three-card row. Quotes in `Testimonials` render as `<figure><blockquote>…</blockquote><figcaption>…</figcaption></figure>`. `Faq` is built on the kit's `Accordion`, so its triggers are real `button`s. `Pricing` marks the highlighted tier with text (the kit's `Badge`), not with colour alone. `Gallery`'s `masonry` variant uses CSS columns, and every image keeps its own aspect ratio.

- [ ] **Step 1: Write the failing tests** (`sections.test.ts` from Task 9 covers the source rules once the entries exist)

```tsx
expect(html(<FeatureGrid title="Why us" items={items} />)).toMatch(/<h2[\s\S]*<h3/)
expect(html(<FeatureGrid title="Why us" items={items} headingLevel={3} />)).toMatch(/<h3[\s\S]*<h4/)
expect(html(<FeatureGrid title="Why us" items={items} />)).not.toContain("<h1")
expect(html(<Testimonials title="Patients" items={quotes} />)).toMatch(/<figure[\s\S]*<blockquote[\s\S]*<figcaption/)
expect(html(<Faq title="Questions" items={faqs} />)).toMatch(/<button[^>]*aria-expanded="false"/)
expect(html(<Pricing title="Prices" tiers={[{ ...tier, highlighted: true }]} />)).toMatch(/data-slot="badge"/)
expect(count(html(<Gallery title="Clinic" images={[img, img2]} />), " alt=")).toBe(2)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Build the sections and their entries.**
- [ ] **Step 4: Run the tests** — root and template (`test:kit`, `tsc`, `biome check`) → PASS.
- [ ] **Step 5: Commit**

```bash
git add site-template/components/sections site-template/appx/tests lib/generated-site/sections.ts
git commit -m "feat(web): section library: features, services, testimonials, pricing, FAQ, team, gallery"
```

---

### Task 11: Sections, part 3: booking widget and contact

**Files:**
- Create: `site-template/components/sections/booking-widget.tsx`, `contact-section.tsx` (both `"use client"`)
- Modify: `lib/generated-site/sections.ts` (`client: true` on both)
- Create: `site-template/appx/tests/sections-forms.test.tsx`

**Interfaces:**

```ts
BookingRequest = { serviceId: string; date: string /* yyyy-MM-dd */; time: string /* HH:mm */; name: string; email: string; phone?: string; notes?: string; idempotencyKey: string }
BookingWidgetProps = { title: string; services: { id: string; name: string; duration?: string; price?: string }[]; times: string[]; taken?: Record<string, string[]>; today?: string; maxDays?: number; closedWeekdays?: number[]; onSubmit: (booking: BookingRequest) => Promise<void>; labels: { service: string; date: string; time: string; name: string; email: string; phone: string; notes: string; submit: string; submitting: string; success: string; error: string; taken: string; required: string; noTimes: string }; headingLevel?: HeadingLevel }
ContactRequest = { name: string; email: string; message: string; website: string /* honeypot, must be empty */ }
ContactSectionProps = { title: string; lede?: string; details?: { address?: string; phone?: string; email?: string; hours?: string[] }; onSubmit: (message: ContactRequest) => Promise<void>; labels: { name: string; email: string; message: string; submit: string; submitting: string; success: string; error: string }; headingLevel?: HeadingLevel }
```

- **`BookingWidget`:**
  - **Days:** picked with the kit's `Calendar`, from `today` (default: the browser's date) to `today + maxDays` (default 60). `closedWeekdays` are disabled.
  - **Times:** radio-style `button`s with `aria-pressed`. A time in `taken[date]` is disabled and says `labels.taken` in its accessible name.
  - **Validation:** fields use the kit's `Field`. Missing required fields show `labels.required` before `onSubmit` is called.
  - **Idempotency:** `idempotencyKey` comes from `crypto.randomUUID()`, made once per form and kept across retries. A new key is made only after a success.
  - **Submitting:** while `onSubmit` is pending, the submit button is disabled and shows `labels.submitting`.
  - **Result:** shown in a `role="status"` region. An `onSubmit` rejection shows `labels.error` and keeps the entered data.
- **`ContactSection`:**
  - **Honeypot:** the form includes an `<input name="website">` that is `aria-hidden`, has `tabIndex={-1}` and `autoComplete="off"`, and is visually hidden.
  - **Rest:** the same submit and status behaviour as `BookingWidget`. Contact details render in an `<address>`.

The widgets only collect input. Re-checking availability on the server, uniqueness and rate limits belong to the server routes of Phases 5 and 7.

- [ ] **Step 1: Write the failing tests** (`@testing-library` isn't used. Drive the components with `react-dom/client` in a `happy-dom` environment set by a `// @vitest-environment happy-dom` comment. Add `happy-dom` to the template's `devDependencies`, which `SITE_ALLOWED_PACKAGES` doesn't cover.)

```tsx
it("disables taken times and names them", ...)              // taken {"2026-12-07": ["10:00"]} → button for 10:00 disabled, accessible name contains labels.taken
it("refuses to submit without a name and email", ...)      // onSubmit not called; labels.required shown
it("sends one idempotency key across a failed and a retried submit", ...) // first onSubmit rejects, second resolves → same key both calls
it("disables submit while sending", ...)
it("disables closed weekdays and days past maxDays", ...)
it("keeps the honeypot out of the tab order and the accessibility tree", ...) // input[name=website] has tabindex -1 and aria-hidden
it("passes the honeypot value through so the server can reject bots", ...)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Build both widgets and their entries.** Format dates with `date-fns` (`format(d, "yyyy-MM-dd")`). The `Calendar` takes `dir` from `document.documentElement.dir`.
- [ ] **Step 4: Run the tests** — root and template (`test:kit`, `tsc`, `biome check`) → PASS. Update `packages.test.ts` if it pins the template's `devDependencies`.
- [ ] **Step 5: Commit**

```bash
git add site-template lib/generated-site/sections.ts
git commit -m "feat(web): section library: booking widget and contact form"
```

---

### Task 12: Replace the sample site with one generated from a direction

**Files:**
- Modify: `lib/generated-site/sample-site.ts`
- Create: `scripts/sample-site.mjs`
- Modify: `tests/generated-site/sample-site.test.ts` (Phase 1's)

**Interfaces:**
- Consumes: `generatedSiteFiles`, `pageFilePath`, `SECTION_LIBRARY`, `SITE_UI_COPY`.
- Produces:
  - `type SampleSiteOptions = { direction?: DirectionId; themeId?: string; mode?: "light" | "dark"; locale?: SiteLocale }`
  - `samplePlan(siteName: string, options?: SampleSiteOptions): SitePlan`. A five-page physiotherapy clinic named `siteName`, on the free plan's page limit:
    - Home `/`
    - Services `/services`
    - About `/about`
    - Book `/book`, a marketing page holding a client booking form
    - Contact `/contact`

    It has collections `bookings` (`serviceId`, `date`, `time`, `name`, `email`, `phone`, `notes`, `idempotencyKey`) and `enquiries` (`name`, `email`, `message`). Header links are all five pages; footer links are Services, About and Contact; `signIn` is false.
  - `sampleSiteFiles(siteName: string, options?: SampleSiteOptions): SiteFile[]` returns `generatedSiteFiles(samplePlan(…))` plus the files below. Pages compose library sections only, with specific copy and no lorem ipsum, filler slogans, statistics or emoji.

    | Page | File | Sections |
    |---|---|---|
    | Home | `app/(marketing)/page.tsx` | `HeroSplit`, `FeatureGrid` `numbered`, `Testimonials` `feature`, `CtaBand` |
    | Services | `app/(marketing)/services/page.tsx` | `HeroStatement`, `ServiceList`, `Pricing`, `Faq` |
    | About | `app/(marketing)/about/page.tsx` | `HeroEditorial`, `Team`, `Gallery` |
    | Book | `app/(marketing)/book/page.tsx` | `HeroMedia` and `<BookingForm />` |
    | Contact | `app/(marketing)/contact/page.tsx` | `HeroStatement` and `<ContactForm />` |

    Two client components connect the widgets to the backend:
    - `components/booking/booking-form.tsx`: `useCollection("bookings")`. Taken times come from the collection, and `onSubmit` adds the record.
    - `components/contact/contact-form.tsx`: `useCollection("enquiries")`. It drops any submission with a non-empty `website`.

    Every marketing page exports `metadata` (title, description, `openGraph`). Labels come from `siteConfig.ui`, and `siteName` reaches code only through `JSON.stringify`.
  - `newProjectSeed(platform, title)`: unchanged signature; web returns `sampleSiteFiles(title)`.
  - `scripts/sample-site.mjs`. Bundles `lib/generated-site/sample-site.ts` with `esbuild` (`bundle: true`, `platform: "node"`, `format: "esm"`, `write: false`; esbuild reads the root `tsconfig.json` paths), then imports the result. Commands:
    - `node scripts/sample-site.mjs write <direction> [--theme <id>] [--mode dark] [--locale ar]` writes the files into `site-template/` and records them in `site-template/.sample-files.json`. Add `.sample-files.json` to `site-template/.gitignore`.
    - `node scripts/sample-site.mjs clean` deletes exactly the recorded files.
    - `node scripts/sample-site.mjs check` runs, for each direction and then for `editorial --locale ar`: write, `npx tsc --noEmit`, `npx biome check .`, `npx vitest run`, clean. It then runs `npx next build` once, for `calm-clinical`. It prints a pass/fail table and exits non-zero on any failure.

    Commands run in `site-template/` with `shell: true` (Windows).

Read first: `node_modules/next/dist/docs/01-app/01-getting-started/03-layouts-and-pages.md` and `14-metadata-and-og-images.md`.

- [ ] **Step 1: Write the failing tests**

```ts
for (const direction of DIRECTION_IDS) {
  const files = sampleSiteFiles("Physio Clinic", { direction })
  expect(files.every((f) => isSafeSitePath(f.path))).toBe(true)
  for (const g of generatedSiteFiles(samplePlan("Physio Clinic", { direction }))) expect(files).toContainEqual(g)
  for (const f of files.filter((f) => /\.tsx?$/.test(f.path))) expect(() => parse(f.content, { sourceType: "module", plugins: ["typescript", "jsx"] })).not.toThrow()
}
const files = sampleSiteFiles("Physio Clinic")
for (const legacy of ["app/page.tsx", "components/site-header.tsx", "components/site-footer.tsx"]) expect(files.some((f) => f.path === legacy)).toBe(false) // Phase 1's header and footer are replaced by the library's
for (const page of samplePlan("Physio Clinic").pages) {
  const code = file(files, pageFilePath(page))
  expect(code.match(/<Hero[A-Z]\w*\b/g)).toHaveLength(1)                     // exactly one h1 source per page
  expect(code).toMatch(/export const metadata/)
  expect(literalColorProblems(code)).toEqual([]); expect(physicalClassProblems(code)).toEqual([])
  expect(code).not.toMatch(/lorem|ipsum|unlock your potential|elevate your|welcome to our website/i)
}
expect(file(files, "app/(marketing)/page.tsx")).not.toContain("Physio Clinic") // the name comes from siteConfig, never hard-coded in pages
expect(sampleSiteFiles("Physio Clinic")).toEqual(sampleSiteFiles("Physio Clinic"))
expect(newProjectSeed("ios-android", "Habit Tracker")).toEqual([])
expect(newProjectSeed("web", "Physio Clinic").map((f) => f.path)).toContain("app/(marketing)/page.tsx")
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Rewrite `sample-site.ts`; write `scripts/sample-site.mjs`.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS (Task 1's mobile snapshots of Phase 1 unchanged).
- [ ] **Step 5: Run the sample check** — `node scripts/sample-site.mjs check` → every row PASS, including `next build`. Fix anything it finds in the generator or the kit, not in the written files.
- [ ] **Step 6: Commit**

```bash
git add lib/generated-site/sample-site.ts scripts/sample-site.mjs site-template/.gitignore tests/generated-site
git commit -m "feat(web): sample site generated from a design direction"
```

---

### Task 13: Rebuild the template snapshot, check every direction by hand, record it

**Files:**
- Modify: `docs/app-builder-roadmap.md` (section "Website design system (phase 2)")
- Modify: `site-template/README.md` (the design system, the kit, the section library, the generated paths, and how `scripts/sample-site.mjs` works)

- [ ] **Step 1: Rebuild the snapshot**

Run: `node scripts/build-site-template.mjs`
Expected: prints `SITE_TEMPLATE_SNAPSHOT_ID=snap_…`. Put it in `.env` (not committed). Open a new Website project's preview once: no floating Next.js "N" indicator shows in the frame (Task 7's `devIndicators: false`). Record the cold-start time next to Phase 1's. If the median is now over 20 s, report it before continuing.

- [ ] **Step 2: Check each direction by hand**

For each of the six directions:
1. Run `node scripts/sample-site.mjs write <direction>`.
2. Start the launcher as in Phase 1 Task 5 Step 5, and enter through `/appx-enter`, using a token from `createSitePreviewToken`. Do this in a throwaway `vitest` file, or with the dev server's own secret.
3. In Chrome DevTools device mode, view all five pages at **390, 834 and 1280 px**.

Also check:
- `editorial` with `--mode dark`, which is paired, so use the toggle
- `bold-modern` with `--theme signal`, which is unpaired, so no toggle
- `warm-organic --locale ar`

At each width, check:
- no horizontal scroll (also at 360 px)
- one `h1` per page, with no skipped levels in the headings outline
- every interactive element reachable by Tab, with a visible focus ring
- the mobile menu opens, traps focus, and closes on Escape, returning focus to the button
- emulating `prefers-reduced-motion: reduce` stops transitions
- the booking form books a slot, after which that time shows as taken
- in Arabic: mirrored layout, Arabic faces, and no letter-spacing on headings
- Lighthouse accessibility ≥ 95 on Home and Book at 390 px

Record a screenshot per direction at each width, and note anything that looks generic or off-direction. Fix issues in the kit, sections or generators, run `node scripts/sample-site.mjs check` again, and repeat. Finish with `node scripts/sample-site.mjs clean`.

- [ ] **Step 3: Write the roadmap section**: the six directions, their fonts and themes, the contrast rules, the kit and the section list, the generated paths and their ownership, the contract changes in this plan, the new snapshot id's start time, and the hand-check results with any follow-ups.
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS.
- [ ] **Step 5: Commit**

```bash
git add docs/app-builder-roadmap.md site-template/README.md
git commit -m "docs(web): record the website design system and the hand check of every direction"
```
