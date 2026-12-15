# Website projects: cross-phase contract

Every phase plan for `docs/superpowers/specs/2026-12-05-web-apps-design.md` uses the names, files and types below. A plan may **add** names, but it may not rename or reshape anything listed here. If a phase finds that a contract entry can't work against the code, it says so at the top of its plan under "Contract changes", and the next phases follow the change. Every change the eight plans proposed up to 2026-12-05 is folded in below; each plan's "Contract changes" section now holds only notes about its own internals.

Phases and their plans (all in `docs/superpowers/plans/`):

| Phase | Plan file | Spec build steps |
|---|---|---|
| 1 | `2026-12-05-web-apps-phase-1-live-preview.md` | 1 (and the enum, flag and home option) |
| 2 | `2026-12-05-web-apps-phase-2-design-system.md` | 2 |
| 3 | `2026-12-05-web-apps-phase-3-planning-and-building.md` | 3, 4 |
| 4 | `2026-12-05-web-apps-phase-4-editing.md` | 5 |
| 5 | `2026-12-05-web-apps-phase-5-data-and-sign-in.md` | 6 |
| 6 | `2026-12-05-web-apps-phase-6-publishing.md` | 7 |
| 7 | `2026-12-05-web-apps-phase-7-server-functions.md` | 8 |
| 8 | `2026-12-05-web-apps-phase-8-domains-export-launch.md` | 9, 10, 11 |

## Rules for every phase

- The mobile guard snapshots in `tests/mobile-guard/` (Phase 1 Task 1, plus the characterization tests Phases 3 and 7 add) are never updated. Mobile modules are only touched at their entry-point branch. A phase that moves or extracts shared mobile code (Phase 3's planner stream loop and chat exports, Phase 7's scanner and self-test loop) first commits a characterization test in `tests/mobile-guard/` that pins today's behaviour, and it keeps passing after the move.
- Web code lives in `lib/agent/web/`, `lib/generated-site/`, `lib/site-sandbox/`, `lib/site-server/`, `lib/publish/site/`, `components/workspace/site/`, `site-template/`. Shared modules gain a web branch, not a fork.
- `MOBILE_ONLY_ROUTES` in `tests/web-projects/guard.test.ts`: Phase 1 guards every route it lists. A phase that gives one of them a web branch removes it from the list in the same task (Phase 3: `agent`, `jobs/build-step`; Phase 4: `images`; Phase 5: `backend/connect`; Phase 7: `server-key`; Phase 8: `export` in Task 6, `github` in Task 7).
- `site-template/appx/**` is preview-only: it is never published or exported. Template code that production or exports need lives under the template's `lib/` and is template-owned (`lib/security-headers.ts`, `lib/server-only-stub.ts`, `lib/appx-server/**`).
- Duplicate protection has one mechanism: a unique field named `idempotencyKey`, written through `insertOnce(...)` in the generated `server/data.ts` (Phase 5).
- Everything behind `webProjectsEnabled()` until Phase 8 turns it on.
- Every new interface string is in both message files.
- The website workspace keeps the mobile workspace's shell from Phase 3 on (spec §6): `SiteWorkspaceHeader`, three `ResizablePanel`s (chat, canvas, Preview / Code / Activity) and the Chat / Canvas / Preview bar below `lg`. A header control whose feature hasn't shipped is a "Coming soon for websites" placeholder (`workspace.site.comingSoon`); the phase that ships it passes the real control as the header's `actions` slot (`backend`: Phase 5, `publish`: Phase 6, `services`: Phase 7, `export`: Phase 8), so the layout never changes and no mobile file changes for it beyond an `export` (Phase 5's `BackendButton`).
- Each phase ends with `npx tsc --noEmit` and `npm test` passing, and with the roadmap (`docs/app-builder-roadmap.md`) updated for what it shipped.

## Known plan corrections (2026-12-06, from Phase 2's final review)

Every phase's pre-flight scan applies these before Task 1. Each overrides the plan text it names.

1. **Phase 5 Task 4 (`insertOnce` → 409):** Phase 2's `jsonError` (`lib/generated-site/generate/server.ts`) has no branch for `RecordConflictError`. Task 4 adds that mapping to the `server/http.ts` generator (`RecordConflictError` → 409 `{ code: "conflict", field }`, never the value) and adds the file to its Files list, so the "through jsonError → 409 conflict" assertion can pass.
2. **Phase 3 Task 7 (validator reuses `token-check.ts`):** `bannedLookProblems`' fixed-width pattern also matches breakpoint-prefixed widths (`md:w-[720px]`). The validator filters out hits that carry a breakpoint prefix (`sm:` … `2xl:`), so the existing `md:w-[720px]` → `[]` assertion stands; only unprefixed fixed widths fail.
3. **Phase 7 Task 4 (`BookingRequest.website` honeypot):** the field is **optional** (`website?: string`) so stored booking records still fit the type in the sample site's `sameDetails`; the server treats a missing value as empty.
4. **Phase 3 Task 9 + Phase 5 (`lib/site-hosts.json` at preview start):** the runner regenerates it with `siteHostsFile(plan.backend)` (Phase 5's signature), and Phase 5's task that changes the signature also updates the runner's call, so the preview keeps CloudHike Auth's origin in `connect-src`.
5. **Phase 4 Task 7 (ServiceList md wrapping):** assert each element's classes (e.g. the name has both `md:col-span-8` and `lg:col-span-4`) instead of two source-order regexes, which can't both pass.
6. **Phase 6 Task 6 (loopback frame-ancestor):** the text is reworded: with `publish: true`, loopback origins are never emitted (non-https app URLs are dropped). Publishing **throws** a clear error when `NEXT_PUBLIC_APP_URL` isn't https, and the test asserts that throw.

Also apply (lower priority):
- `RESERVED_TYPE_NAMES` (Phase 3) must not refuse natural business type names: `Event`, `Comment` and `Notification` are allowed. The generator avoids the clash with DOM globals by suffixing generated record types (`EventRecord`), or the deny-list keeps only names that break `lib/types.ts` in practice.
- The sample's `STAND_IN_NOTE` text is only for sample copy. Phase 3's instruction is "keep the note while any stand-in content remains; remove it once every quote, person and detail is the owner's", not "keep it on every page".
- Phase 7's booking widget shows `labels.taken` only for a slot conflict (`field: "time"`). A reused-key conflict, where the details differ, shows the generic error and starts a new key.
- This contract's Phase 5 line ("returns the caller's first record") and Phase 7 line ("key kept across retries") now read with the details check: identical repeat → original record; different details → 409; the key is renewed after "taken" or a success.

## The site template's base: `Skolaczk/next-starter`

*(Owner's decision.)* `site-template/` starts from [Skolaczk/next-starter](https://github.com/Skolaczk/next-starter) (MIT, about 1k stars), copied in at a pinned commit, with `LICENSE.md` kept as `site-template/LICENSE-next-starter.md` and the commit recorded in `site-template/README.md`. It's adapted as follows:

| From the starter | Decision | Why |
|---|---|---|
| Next.js 16, React 19, TypeScript strict `tsconfig`, `@/` alias | Keep, with the starter's versions pinned from its `package-lock.json` (Next 16.4.6, TypeScript 7) | The base the owner chose |
| Tailwind 4, shadcn/ui (`components.json`, `lib/utils.ts` `cn`), `tw-animate-css`, Lucide, Zod | Keep | Phase 2 builds the UI kit and sections on it |
| Biome (format and lint, Tailwind class sorting) | Keep. **Replaces Prettier and ESLint** in Phase 3's quality gate (`biome check --write` then `biome check`) | One fast tool, already configured |
| `@t3-oss/env-nextjs` (`env.mjs`) | Keep as the base of the generated `lib/env.ts` (Phase 2 generates it; `env.mjs` is deleted) | Typed, validated env |
| `next-themes`, `site-config.ts`, `fonts.ts`, `sitemap.ts`, `robots.ts`, metadata and Open Graph setup | Keep; Phase 2 generates their contents from the plan and direction, and deletes the starter's copies | SEO and theming |
| `cacheComponents: true` in `next.config.ts` | **Off** (Phase 2) | Agent-written pages follow the default caching model |
| `src/` folder | **Flattened to the root** (`app/`, `components/`, `lib/`), so the contract's paths and Phase 1's `isSafeSitePath` stay as written | Less churn, same structure |
| `proxy.ts` (next-intl locale routing), `app/[locale]`, `i18n/`, `messages/`, `next-intl` | Remove. Each site has one language (spec §11); the template's `proxy.ts` is Phase 1's preview gate | Locale prefixes would complicate every path |
| `next-auth`, `@auth/drizzle-adapter`, `drizzle-orm`, `drizzle-kit`, Neon, `lib/auth.ts`, `lib/schema.ts`, `drizzle/` | Remove | CloudHike owns data and sign-in (Phase 5) |
| Stripe wiring (`actions/`, `api/stripe/webhook`, `stripe-button`, `lib/stripe.ts`) | Remove. `stripe` stays in `SITE_ALLOWED_PACKAGES` for server functions (Phase 7) | Payments use the owner's own keys |
| Jest and Testing Library | Replace with **Vitest** (server-logic tests, Phase 3 gate) | Matches AppxPrompt, ESM-native, faster |
| Playwright, husky, lint-staged, commitlint, issue templates | Remove from the template | No browser in the VM; git hooks are for humans |
| `.github/workflows/lint.yml` | Never published (Phase 6 drops `.github/`). Exports (Phase 8) add their own `.github/workflows/ci.yml`, adapted to run `biome check`, `tsc --noEmit` and `vitest run` | Owners who push to GitHub get CI |

## Phase 1 produces (see its plan for details)

- `lib/projects.ts`: `MOBILE_PLATFORMS`, `MobilePlatform`, `PROJECT_PLATFORMS` (adds `"web"`), `ProjectPlatform`, `isMobilePlatform`, `isWebPlatform`, `resolveNewProjectPlatform`, `composerPlatforms`.
- `lib/web-projects/flags.ts`: `webProjectsEnabled()`. `lib/web-projects/guard.ts`: `mobileOnly(project)`. `tests/web-projects/guard.test.ts`: `MOBILE_ONLY_ROUTES`.
- Tables: `site_files`, `site_sandboxes`, `site_preview_usage`.
- `lib/generated-site/files.ts`: `SiteFile`, `TEMPLATE_OWNED`, `isSafeSitePath`, `siteFilesSignature`. `lib/generated-site/store.ts`: `listSiteFiles`, `putSiteFiles(projectId, files, tx?)`, `UnsafeSitePathError`. `lib/generated-site/sample-site.ts`: `sampleSiteFiles`, `newProjectSeed`. The sample uses Phase 2's route-group paths: root `app/layout.tsx`, home `app/(marketing)/page.tsx`, about `app/(marketing)/about/page.tsx`; the template's placeholder page is `app/(marketing)/page.tsx` (there is no `app/page.tsx`).
- `lib/site-sandbox/token.ts`: `sitePreviewSecret`, `siteInternalSecret`, `createSitePreviewToken`, `sitePreviewEnterUrl(domain, token, to = "/")` (ruling 2026-12-11: Phase 4 adds no `parent`; the inspector takes its parent origin from `lib/site-hosts.json`). `site-template/appx/preview-auth.ts` (`PREVIEW_COOKIE`, `INTERNAL_HEADER = "x-appxprompt-internal"`, `verifyPreviewToken`, `safeReturnPath`), `site-template/proxy.ts`, `site-template/appx/launcher.mjs`, `site-template/appx/launch-config.mjs`. `scripts/build-site-template.mjs`.
- The template `proxy.ts` admits a request when the `appx_preview` cookie verifies, **or** when it carries `x-appxprompt-internal` equal to a non-empty `APPX_INTERNAL_SECRET` (any path); this is how Phase 3's page checks and Phase 7's self-tests reach the site.
- `lib/site-preview-protocol.ts`: `SitePreviewStatus`, `DEVICE_WIDTHS`, `Device`, `nextPollDelay`, `isSafePreviewUrl`, `frameTokenMaxAgeMs`, `shouldSwapFrame`.
- `lib/site-sandbox/runner.ts`: `SiteRunner { open, sync, stop }`, `SITE_PREVIEW_LIMITS`, `getSiteRunner()`. `lib/site-sandbox/state.ts`: `SiteSandboxStore`, `dbSiteSandboxStore`. `lib/site-sandbox/vercel-site-runner.ts`: `createSiteRunner(deps: SiteRunnerDeps)`, `createProductionSiteRunner()`. `SiteRunnerDeps.credentials` and `.allowedHosts` keep their names: Phase 5 wires `siteRuntimeSecrets(projectId, "preview")` into `credentials` (2026-12-12) and Phase 7 extends it; Phase 7 extends `allowedHosts`.
- `lib/plans.ts`: `sitePreviewDailyMs: { project, user }`.
- `POST /api/projects/[projectId]/site-preview`.
- `components/workspace/site/site-workspace.tsx` (`SiteWorkspace`), `site-preview.tsx` (`SitePreview`), `device-toggle.tsx`; `hooks/use-site-preview.ts` (`useSitePreview`). Phase 3 rebuilds `SiteWorkspace` as the mobile shell, gives `useSitePreview` an `enabled` flag and moves its one call into `SiteWorkspace`, and makes `SitePreview({ preview, title, path })`.
- Env: `WEB_PROJECTS`, `SITE_TEMPLATE_SNAPSHOT_ID`, `SITE_PREVIEW_MAX_RUNNING`. Migrations `0021` (enum value) and `0022` (tables).

## Phase 2 produces: design system and generated architecture

- `lib/site-protocol.ts`, the web plan's types (client-safe; runtime imports only `DIRECTION_IDS`; from `lib/agent-protocol.ts` only `DataCollection`, `DataFieldType`, `PlannedServerRoute` as types):

```ts
export const PAGE_KINDS = ["marketing", "app", "admin"] as const
export const PAGE_ACCESS = ["public", "signed-in", "owner"] as const
export const SITE_LOCALES = ["en", "ar"] as const
export type PlannedPage = { id: string; name: string; path: string; purpose: string; keyElements: string[]; kind: PageKind; access: PageAccess }
export type SiteNavLink = { label: string; path: string }
export type SiteNavigation = { header: SiteNavLink[]; footer: SiteNavLink[]; signIn: boolean; headerVariant?: string; footerVariant?: string }
// Ruling 2026-12-05: the shell stays deterministic (Phase 2). headerVariant/footerVariant name a header/footer
// layout from SECTION_LIBRARY (each direction ships at least two of each); the planner picks them, chat changes
// them (Phase 4), and absent means the direction's default. Phase 2 adds the variants; Phase 3 adds the planner field.
export type SiteDesign = { direction: DirectionId; themeId: string; mode: "light" | "dark" }
export type SiteComponent = { name: string; purpose: string; code?: string; feature?: string } // feature: Phase 3; code stays unset (it lives in site_files)
export type SitePlan = {
  siteName: string; tagline: string; summary: string; targetUsers: string
  design: SiteDesign
  pages: PlannedPage[]
  navigation: SiteNavigation
  collections: DataCollection[]
  components: SiteComponent[]
  serverRoutes: SiteServerRoute[]       // Phase 7 defines the type; always [] before Phase 7
  pendingChanges?: SitePendingChanges   // Phase 4 defines the shape (placeholder until then)
  backend?: SiteBackend                 // SiteBackend = AppBackend (Phase 5): { apiPath; authUrl; authKey; services }
  buildSteps?: SiteBuildSteps           // Phase 3: { foundation: boolean; shell: boolean }
  locale: SiteLocale
}
export const ROUTE_GROUPS: Record<PageKind, "(marketing)" | "(app)" | "(admin)">
export const SITE_PAGE_PATH: RegExp     // what pageFilePath accepts, including [param] segments
export function isSitePlan(plan: unknown): plan is SitePlan
export function pageFilePath(page: Pick<PlannedPage, "path" | "kind">): string // "app/(marketing)/about/page.tsx", "app/(app)/account/bookings/page.tsx", "app/(admin)/admin/page.tsx"; "/" → "app/(marketing)/page.tsx"
```

- `lib/generated-site/directions.ts` and `palettes.ts`:

```ts
export const DIRECTION_IDS = ["editorial", "warm-organic", "refined-luxury", "bold-modern", "calm-clinical", "playful"] as const
export type DirectionId = (typeof DIRECTION_IDS)[number]
export const SITE_COLOR_TOKENS = ["background", "surface", "surface-muted", "border", "foreground", "muted-foreground", "primary", "primary-foreground", "accent", "accent-foreground", "success", "warning", "danger"] as const
export const SITE_COLOR_ALIASES // shadcn names → tokens (card, popover, secondary, muted, destructive, input, ring, …)
export type SiteTheme = { id: string; name: string; mode: "light" | "dark"; colors: Record<SiteColorToken, string> }
export type SiteFont = { family: string; nextFontName: string; weights: number[] }
export type DesignDirection = {
  id: DirectionId; name: string; description: string; suitedTo: string[]
  fonts: { display: SiteFont; text: SiteFont }
  typeScale: number; radius: string; shadow: string; motion: { fastMs: number; slowMs: number; easing: string }
  themes: SiteTheme[]                                                       // exactly 5
}
export const DESIGN_DIRECTIONS: Record<DirectionId, DesignDirection>
export const ARABIC_FONTS, DIRECTION_TYPOGRAPHY, DIRECTION_SHELL, CONTRAST_PAIRS, BANNED_PRIMARY_FONT, DEFAULT_SITE_DESIGN, DIRECTION_THEMES, THEME_PAIRS
export function contrastRatio(a: string, b: string): number
export function themeContrastProblems(theme: SiteTheme): string[]          // [] when every pair is WCAG AA
export function normalizeSiteDesign(design: unknown): SiteDesign
export function resolveSiteTheme(design: SiteDesign): { light: SiteTheme | null; dark: SiteTheme | null; defaultMode: "light" | "dark"; paired: boolean }
```

- Generators in `lib/generated-site/generate/`: `tokens.ts` (`siteGlobalsCss(design, locale)`, `siteThemeCssVariables(theme)`: `--<token>` per colour token, the exact variables Phase 4's instant themes set), `fonts.ts` (`siteFontsFor`, `siteFontsFile`), `data.ts` (`SitePlanError`, `COLLECTION_NAME`, `validSeedItems`, `siteSchemaFiles`, `siteTypesFile` with `CollectionRecords`), `backend.ts` (`siteBackendFiles`; Phase 5 makes it `siteBackendFiles(plan)` and adds `siteBackendConfig`), `server.ts` (`SiteEnvVar`, `SITE_ENV_VARS` = `[SITE_URL]`, which Phases 5 and 7 append to; `siteEnvFile(vars?)` → `lib/env.ts` on `@t3-oss/env-nextjs`, `import "server-only"`, never `skipValidation`; `SITE_HTTP_FILE` → `server/http.ts` with `FAIL_STATUS`, `FailCode`, `HttpError`, `ok`, `fail(code, message, init?)`, `jsonError(error)`, `withErrors`, `parseJson`, `fetchWithTimeout`; `SiteHosts`, `siteHostsFile()` → `lib/site-hosts.json`, which Phase 5 makes `siteHostsFile(backend?)`), `shell.ts` (`siteConfigFile`, `siteShellFiles`: the layout shell).
- `lib/generated-site/site-files.ts`: `generatedSiteFiles(plan: SitePlan): SiteFile[]` (Phase 7 adds an optional second `server?: SiteServerInput`) — deterministic files the agent may not edit, sorted by path: `app/globals.css`, `lib/fonts.ts`, `lib/site-config.ts` (`siteConfig` with name, navigation, header/footer variants, UI copy; no env import), `lib/schemas/*`, `lib/types.ts`, `lib/backend/*`, `lib/env.ts`, `server/http.ts`, `lib/site-hosts.json`, and the **layout shell**: `app/layout.tsx`, `app/(marketing|app|admin)/layout.tsx` (rendering the library's `SiteHeader`/`SiteFooter`), `app/(marketing|app|admin)/(loading|error|not-found).tsx`, `app/not-found.tsx`, `app/sitemap.ts`, `app/robots.ts`, `app/opengraph-image.tsx`, `app/icon.svg`. `GENERATED_SITE_PATHS: (path: string) => boolean` covers all of them and everything later phases generate. `GENERATED_SITE_FORMAT_IGNORES` keeps Biome off them. The shell is never model-written: Phase 3's `shell` step writes it from `generatedSiteFiles`.
- `lib/generated-site/copy.ts`: `SITE_UI_COPY: Record<SiteLocale, SiteUiCopy>`. `lib/generated-site/token-check.ts`: `literalColorProblems`, `physicalClassProblems`, `bannedLookProblems`.
- `lib/generated-site/packages.ts`: `SITE_ALLOWED_PACKAGES` (exactly the template's `dependencies`), `SITE_TEST_PACKAGES`, `isAllowedSiteImport`.
- `site-template/components/ui/*` (the kit) and `site-template/components/sections/*` (the section library, including `SiteHeader`, `SiteFooter`, four heroes, `BookingWidget` with a per-form `idempotencyKey` kept across retries, `ContactSection` with the `website` honeypot), all styled only from the tokens; listed in `lib/generated-site/sections.ts` as `UI_KIT` and `SECTION_LIBRARY` (`SiteLibraryEntry = { name, file, purpose, props, client? }`). Template-owned.
- Template: `lib/security-headers.ts` (`securityHeaders(hosts, isDev)`: CSP with `frame-ancestors` from `lib/site-hosts.json`, no `X-Frame-Options`), `lib/server-only-stub.ts`, `next.config.ts` (no `cacheComponents`, `devIndicators: false` so Next's dev indicator never shows in the preview frame, `images.remotePatterns` and headers from `lib/site-hosts.json`), `biome.json` overrides, `vitest.config.ts` (aliases `server-only` to the stub; excludes `appx/**`), `appx/vitest.kit.config.ts`. `TEMPLATE_OWNED` gains `lib/utils.ts`, `lib/security-headers.ts`, `lib/server-only-stub.ts`, `biome.json`, `components.json`, `vitest.config.ts`, `README.md`, `LICENSE-next-starter.md`, `.env.example`, `components/ui/`, `components/sections/`. Root `tsconfig.json` excludes `site-template`.
- Web backend (Phase 5 keeps it): `uploadFile(file: Blob, name?)`; `useCollection<N extends CollectionName>(name)` → `{ items, loading, error: Error | null, empty, add, update, remove }`; `localStorage` keys `site:*`.
- `lib/generated-site/sample-site.ts`: `samplePlan(siteName, options?)`, `sampleSiteFiles(siteName, options?)` (five-page clinic), `newProjectSeed` unchanged. `scripts/sample-site.mjs`.
- A rebuilt template snapshot.

## Phase 3 produces: planning and building

- `tests/mobile-guard/planner-turn.test.ts` and `project-rename.test.ts` (Task 0), committed before any shared agent code moves or the rename route gains its web branch.
- Tables: `site_pages` (`project_id`, `page_id`, `name`, `path`, `position`, `kind`, `access`, `status` (`ScreenStatus`), `stage` (`PageStage`), `fix_rounds`, `review_notes`, PK `(project_id, page_id)`); `site_builds` (`build_id` PK, `gate_rounds`, `gate_passed`, `gate_failure`, `vm_waits`, `vm_unavailable`); `messages.site_plan jsonb $type<SitePlan>` (`messages.plan` stays `AppPlan`); `site_sandboxes.build_usage_day`, `.build_usage_ms`; `projects.title_by_owner` (a website renamed by hand). Page code lives in `site_files`.
- `projects.plan` is typed `AppPlan | SitePlan` (one jsonb column; Phase 2 deferred this). `mobilePlanOf(project)` in `lib/projects.ts`: mobile code gets `AppPlan` through it or an `isMobilePlatform` check; web code narrows with `isSitePlan`.
- `lib/site-protocol.ts` additions: `PAGE_STAGES`, `SiteBuildSteps`, `ProjectPage`, `SiteChatMessage = Omit<ChatMessage, "plan"> & { plan?: SitePlan | null }`, `GateStep`, `GateFailure`, `siteComponentPath(c)` (`components/<feature ?? "shared">/<kebab>.tsx`), `siteComponentStreamId(name)` (`component:<name>`), `SiteWritingFile = { path; streamId; name; kind: "page" | "component" }`, `PAGE_PATH` (static, at most three kebab segments), `RESERVED_PAGE_SEGMENTS`. `AgentEvent` gains `site-plan`, `site-message`, `pages`, `page`, `site-writing` (`{ file: SiteWritingFile | null }`), `site-files` (`{ put: SiteFile[]; removed: string[] }`), `project-title` (`{ title }`); `code-delta.screenId` carries the page id for a page and `siteComponentStreamId(name)` for a component.
- `lib/generated-site/store.ts`: `deleteSiteFiles(projectId, paths, tx?)`. `lib/generated-site/stale.ts`: `staleSitePaths(files, plan)`.
- `lib/agent/web/pages-store.ts` (`prepareSitePages`, `listSitePages`, `setSitePage`, `failWaitingSitePages`, `toProjectPage`, `sitePageCostRows`), `build-state.ts`, `site-plan.ts` (`sitePlanSchema`, `normalizeSitePlan`, `mergeSitePlan`, `sitePlanTitle`).
- Project title from the plan (web only; mobile never renames from its plan): `propose_plan` sets `projects.title = sitePlanTitle(plan)` (trimmed, at most `MAX_PROJECT_NAME_LENGTH`) and emits `project-title`, unless `title_by_owner`. `PATCH /api/projects/[projectId]` for a website sets `title` and `title_by_owner = true` and leaves the plan.
- `lib/agent/web/instructions.ts`: `webPlannerInstructions(state: WebPlannerState)` (interview first, with mobile's rules: one numbered-choice question per reply, `MIN_INTERVIEW_REPLIES` to `MAX_INTERVIEW_REPLIES`, enforced by `firstPlanGate` in `propose_plan`), `SITE_ARCHITECTURE`, `SITE_FOUNDATION_INSTRUCTIONS`, `SITE_COMPONENT_INSTRUCTIONS`, `SITE_PAGE_INSTRUCTIONS`, `SITE_REVIEW_INSTRUCTIONS`, `SITE_FIX_INSTRUCTIONS`, and prompt builders for each (no shell instructions). `content-rules.ts`: `BANNED_PHRASES`, `BANNED_LOOKS`, `REVIEW_RUBRIC`.
- `lib/agent/planner-run.ts`: `streamAgentRun` and the helpers moved unchanged from `planner.ts`.
- `lib/agent/web/planner.ts`: `runWebPlannerTurn(...)`, same flow as `runPlannerTurn`, reply saved with `sitePlan` and emitted as `site-message`. `webPlannerTools()`: `propose_plan`, `confirm_plan`, `update_app`, `set_theme`, `setup_backend`, `request_backend`, with web schemas. `update_app` is enabled for web in Phase 4, `setup_backend` and `request_backend` in Phase 5; `register_service`, `read_service_notes`, `add_service_lesson` and the research tools join in Phase 7. The agent route branches by platform to it.
- `lib/agent/web/validate-site-file.ts`: `siteFileCheck(file, ctx): { fatal; style }`, `siteFileProblems(file: SiteFile, ctx: { plan: SitePlan; existing: SiteFile[] }): string[]`, `siteFileKind` (`"page" | "component"`), `SITE_TOOLING_PACKAGES`, `SITE_UI_KIT_FILES`.
- `SiteRunner` gains `openForBuild(input: { projectId; userId }): Promise<"running" | "starting" | "unavailable">` (build allowance; the platform ceiling answers `"starting"`), `request(projectId, path, init?): Promise<{ status; headers; body }>` (sends `x-appxprompt-internal: siteInternalSecret(projectId)` and the owner's `appx_preview` cookie; refuses any path not starting with exactly one `/`), `exec(projectId, cmd: SiteExecCommand, args, timeoutMs)`. `SITE_EXEC_COMMANDS`, `SITE_BUILD_LIMITS`, `SiteNotRunningError`. `SiteRunnerDeps.userPlan(userId)`. `lib/plans.ts` gains `siteBuildDailyMs` and `CostPlan`. Template: launcher tees to `/tmp/appx-dev.log` (`DEV_LOG_PATH`), `appx/read-files.mjs`, `next.config.ts` honours `APPX_DIST_DIR`.
- `lib/agent/web/page-check.ts`: `checkPage(projectId, path): Promise<{ ok: true } | { ok: false; problem: string }>`. `tool-output.ts`: `cleanToolOutput`. `quality-gate.ts`: `runQualityGate(projectId, opts: { build: boolean }): Promise<{ ok: true } | { ok: false; step: GateStep; output: string }>` (format saves what Biome writes), `agentWrittenPaths`, `filesInOutput`.
- `lib/agent/web/writers.ts`: `generateSiteFoundation`, `writeSiteFile(kind: "component" | "page", input)`, `fixSiteFile`, `reviewSitePage`.
- `lib/agent/web/build-step.ts`: `runSiteBuildStep(log: BuildLog, project: Project): Promise<boolean>`, called by `POST /api/jobs/build-step` for web projects; `nextSiteStep`. Step order: foundation (model) → shell (deterministic `generatedSiteFiles`, stale files deleted) → each component → each page (write, render check, design review) → quality gate → finish. Every model write (component, page, fix, review rewrite, gate fix) is framed by `site-writing` and streams `code-delta`; every save or delete is followed by `site-files`. Phase 4's change rounds keep both rules.
- Credits: `buildCostParts` counts pages for web; `chargeForBuild` accepts `SitePlan`; `pageLimitMessage`; `refundUnfinishedBuild(buildId, { all? })`.
- UI state: `lib/site-agent-state.ts` (`SiteAgentState` with `messages`, `status`, `plan`, `pages`, `title`, `files`, `writing`, …; `siteAgentReducer`), `hooks/use-site-agent.ts` (`useSiteAgent`), `lib/site-plan-view.ts` (`planCardView`), `withPreviewPath(url, path)` and `framedPreviewUrl(status, appOrigin)` in `lib/site-preview-protocol.ts`.
- The workspace shell (Task 13): `SiteWorkspace({ project, credits, messages, pages, files, readOnly })` with `workspace-layout.tsx`'s three panels and sizes and its phone switcher; `components/workspace/site/site-workspace-header.tsx` (`SITE_HEADER_ACTIONS = ["backend", "services", "export", "publish"]`, `SiteHeaderAction`, `headerActionsFor(readOnly)`, `SiteWorkspaceHeader({ name, status, credits, readOnly, actions? })`; `WorkspaceHeader` isn't reused, see Phase 3's "Contract changes"); `page-plan-card.tsx`, `site-build-progress.tsx` (`SiteBuildProgress({ pages, writing, onOpenPage, onOpenFile })`), `site-chat-panel.tsx`; the right panel's Preview (`SitePreview`), Code and Activity (`ActivityPanel`, owner only) tabs.
- Live code (Task 14): `lib/site-code-follow.ts` (`CodeFollowState`, `FOLLOW_BOTTOM_PX`, `isWriting`, `followTarget`, `selectCodeFile`, `codeViewFiles`, `activeCodePath`, `atBottom`), `components/workspace/site/site-code-view.tsx` (`SiteCodeView`), `FileTree` exported from `preview-panel.tsx`; `lib/generated-site/roles.ts` (`isSiteServerFile`, `siteFilesForRole`, which Phase 8's export uses).
- The page canvas (Task 15; moved from Phase 4): `lib/site-canvas.ts` (`CANVAS_FRAME`, `CANVAS_ZOOM`, `CanvasView`, `CanvasFrame`, `canvasFrames(plan, pages, previewUrl)`, `fitCanvasView`, `zoomCanvasAt`), `components/workspace/site/site-canvas.tsx` (`SiteCanvas`: one scaled, non-interactive frame per finished page at desktop width on the owner's one preview address, on the mobile canvas's board), `page-wireframe.tsx` (`PageWireframe` by page kind; Phase 8's cards reuse it). Viewers see wireframes only; the canvas opens no VM.
- `ProjectSummary.platform`, a "Website" / "Mobile app" label on cards, and a placeholder `components/home/site-card-frame.tsx` (Phase 8 finishes it).

## Phase 4 produces: editing

- `lib/generated-site/stamp.ts`: `stampSource(path: string, code: string): string` (adds `data-af-source="<file>:<line>:<tag>"` and `data-af-version="<sourceVersion>"`), `previewSiteFiles`, `isStamped`; used only when writing to the preview VM, never stored, exported or published. `putSiteFiles` throws `StampedSiteFileError`; `replaceSiteFile(projectId, path, previous, content, tx?)`.
- `site-template/instrumentation-client.ts` (template-owned, dev-only: dynamically imports `./appx/inspector` when `NODE_ENV === "development"`) and `site-template/appx/inspector.ts`, speaking `site-template/appx/inspector-protocol.ts` (`INSPECTOR_CHANNEL`, `WorkspaceMessage`, `InspectorMessage`, `readWorkspaceMessage`, `readInspectorMessage`, `acceptFromParent`, `acceptFromFrame`, `isParentOrigin`, `parentOriginFrom`) over origin-checked `postMessage`. `lib/site-inspector-protocol.ts` re-exports it and adds `sourceVersion`. `instrumentation-client.ts` is never published or exported.
- The parent origin (ruling 2026-12-11, replacing `sitePreviewEnterUrl(..., parent?)`, the `appx_parent` cookie and `SiteRunnerDeps.parentOrigin`): the inspector's is `parentOriginFrom(hosts)`, the generated `lib/site-hosts.json`'s `frameAncestors[0]` when `isParentOrigin` accepts it, else `null`. AppxPrompt writes that file at every VM start and it drives the CSP's `frame-ancestors`. Messages from the frame are claims: the editor opens files only through the server's ownership check.
- `lib/site-hosts.json`'s `frameAncestors` holds only the AppxPrompt origin (2026-12-11). Adding another ancestor needs a dedicated `workspaceOrigin` field, so the inspector never trusts the extra one.
- `SiteRunner` gains `format(projectId, files): Promise<SiteFile[] | null>` (Biome in the VM: the files written raw, `biome lint --write --unsafe --only=nursery/useSortedClasses` then `biome check --write`, read back through `appx/read-files.mjs` and synced again stamped; no `format.mjs`, 2026-12-12) and `remove(projectId, paths): Promise<boolean>`. The Phase 3 gate's format step uses it too.
- `lib/site-class-tokens.ts` and `lib/site-element-source.ts`: `SiteElementEdit` (with `source`), `applySiteElementEdit(code, edit)`, `applySiteElementEdits`, `inspectSiteElement`, `siteElementInCurrentCode`.
- `PUT/GET /api/projects/[projectId]/site-files`; `requireSiteOwner(projectId)` in `lib/web-projects/guard.ts`; `siteFileOwner(plan, path)` (`page` | `component` | `null`; generated shell files are `null`).
- Click-to-edit: `lib/site-edit-state.ts`, `hooks/use-site-inspector.ts`, `hooks/use-site-inline-editor.ts`, `components/workspace/site/site-element-editor.tsx`. AI images through the existing `images` route, which serves web projects.
- Instant themes: `saveSiteTheme` in `lib/generated-site/theme.ts`, saved by `PUT /api/projects/[projectId]/site-theme`; the frame gets `siteThemeCssVariables` (Phase 2).
- `SitePendingChanges` in `lib/site-protocol.ts` (`edits`, `components?`, `failed?`, `added`, `updated`, `removed`; Phase 7 adds `serverRoutes?`). `lib/agent/web/changes.ts`: `SiteChangeRequest`, `planSiteChanges(plan, files, request, maxPages)`, `applySiteChanges`, `rewriteSiteLinks`, `linksToPath`. Navigation, site-name and contact changes regenerate the generated files and cost nothing. Web `update_app` is enabled; it has no direction field. As built (2026-12-12, replacing `checked-rewrite.ts`/`checkedRewrite` and `change-steps.ts`/`nextSiteChangeStep`): a round of changes runs through Phase 3's `nextSiteStep`, which gains a `component-edit` step (`write` → `check`) before the pages and reuses the page step's `write` → `check` → `review` stages. An edited page keeps its old code in `site_pages.previous_code` (migration 0025) until the new code passes, and gets it back if it fails. The design direction and theme change only through `set_theme` (free, no rebuild).
- `SiteThemeSwitcher` sits across the top of Phase 3's `SiteCanvas`, as mobile's `ThemeSwitcher` does. (The page canvas itself is Phase 3's.)

## Phase 5 produces: data and sign-in

- `SitePlan.backend: SiteBackend`, where `SiteBackend = AppBackend` = `{ apiPath: string; authUrl: string | null; authKey: string | null; services }`.
- `unique` field support: `DataCollection` fields gain `unique?: boolean`; `lib/cloudhike/app-schema.ts` (`AppColumn.unique`, `uniqueIndexName`, `uniqueIndexSql`, `duplicateValuesSql`), additive. `lib/cloudhike/gateway.ts`: `addUniqueIndexes`, `prepareAppDatabase` → `{ skippedUnique }`, `uniqueViolation(error, table)`, `RecordConflictError { field }`. The gateway answers a unique violation with **`409 { message, code: "unique", field }`** (the field name, never the value).
- Connecting websites: `servicesNeededBy`, `servicesTheCodeNeeds`, `cloudhikeProjectName`; `lib/generated-site/refresh.ts` (`refreshGeneratedSiteFiles`, `siteBackendChanged`).
- `lib/site-backend-protocol.ts` (`SITE_BACKEND_READY`, `SITE_SYNC_MESSAGE`, `SITE_SYNC_INTERVAL_MS`). Generated `lib/backend/` (`types`, `config`, `seed`, `storage`, `local`, `cloudhike`, `provider` with `getBackend()`, `hooks` with `useCollection`, `useStoredValue`, `useAuth`, `uploadFile`, `sendEmailToMe`, `authHeaders`, `list-state`, `index`) and `components/appx/signed-in-only.tsx`. The CloudHike provider keeps `x-device-id` in `localStorage` and, on a 409 for `idempotencyKey`, returns the caller's first record (the booking retry). `lib/site-hosts.json`'s `connect` includes the `authUrl` origin.
- Generated `server/data.ts` (`siteServerFiles(plan)` in `lib/generated-site/server-files.ts`): `data.asApp()`, `data.asCaller(request)`, each with `collection<T>(name)` → `list`, `get`, `insert`, `update`, `remove`, **`insertOnce(values, key): Promise<{ record; created }>`**; `BackendNotConnected`, `SignInRequired`, `RecordInputError`, `RecordConflictError`. `SITE_ENV_VARS` gains `APPX_PROJECT_ID`, `APPX_OWNER_SECRET`, `APPX_PREVIEW_SECRET`, `APPXPROMPT_SERVER_KEY` (all optional).
- Owner admin access:
  - `siteOwnerSecret(projectId, target: "preview" | "live")`, `createSiteOwnerToken(projectId, userId, target, now?, ttl?)` in `lib/site-sandbox/token.ts`.
  - `lib/site-sandbox/secrets.ts`: `siteRuntimeSecrets(projectId, target): Promise<Record<string, string>>` = `{ APPX_OWNER_SECRET, APPXPROMPT_SERVER_KEY }`. The production `SiteRunnerDeps.credentials` is `siteRuntimeSecrets(id, "preview")`; Phase 6 uses `siteRuntimeSecrets(id, "live")` for published sites; Phase 7 extends it. *(Updated 2026-12-12, P5-R14b: the live owner secret differs from the preview's, so model code in the preview VM never holds the live one.)*
  - Generated `server/owner.ts`: `OWNER_COOKIE = "__Host-appx_owner"` (Path=/, Secure, HttpOnly, SameSite=Lax, no Domain), `verifySiteToken`, `ownerFromCookies`, `requireOwner(request): Promise<Response | null>` (route handlers; refuses cross-site unsafe methods), `isOwnerSession()` (server components). In the preview a valid `appx_preview` cookie also proves ownership, but only when `APPX_PREVIEW_SECRET` is set, so published sites never set it.
  - Generated `app/api/appx/owner/route.ts` turns a 5-minute owner link into the 12-hour cookie. Phase 2's `app/(admin)/layout.tsx` gains the `isOwnerSession()` gate. `access: "owner"` ⇔ `kind: "admin"` (`normalizePageAccess`).
  - Generated admin routes `app/api/appx/admin/[collection]/route.ts`, `…/[id]/route.ts`, and `lib/backend/admin.ts` (`useAdminCollection`).
  - `POST /api/projects/[projectId]/site-admin-link` with `{ target?: "preview" | "live" }` returns `{ url }`. Preview: `siteAdminUrl(...)` through the preview gate; live: Phase 6. `adminPathFor(plan)` in `lib/site-sandbox/admin-link.ts`.
- Workspace: `BackendButton` in the header's `backend` slot and the dialog, Open admin, `useSiteBackendSync`; `useSiteAgent` gains `backend`, `changeBackend`, `backendRequest`, `clearBackendRequest`.
- Agents: `SITE_DATA_RULES` (client-insert booking rules until Phase 7), `normalizePageAccess`, `siteDataProblems` (part of `siteFileProblems`); web `setup_backend` and `request_backend` enabled; finished builds set the backend up.
- The sign-in proxy only if Phase 1's CORS check failed.

## Phase 6 produces: publishing

- Domain mitigations: AppxPrompt cookies `__Host-`-prefixed and host-only (`lib/cookies.ts`: `secureCookies`, `hostCookieName`, `hostCookieOptions`; `lib/session.ts` migration with `SESSION_COOKIE_LEGACY_UNTIL`); `lib/same-origin.ts` `assertSameOrigin(request)`, `ORIGIN_CHECK_EXEMPT`, `originCheckApplies`, called once for every unsafe-method `/api` request by a new root `proxy.ts`.
- `lib/plans.ts`: `customDomain` and `removeBadge` (Free `false`, Pro `true`), `"remove-badge"` upgrade reason. Phase 8 consumes `customDomain`.
- `lib/publish/site/names.ts`: `siteNameFor(siteName)`, `RESERVED_SITE_NAMES`, `isValidSiteName`, `normalizeSiteName`, `siteNameProblem`.
- `site_publishes` table: `project_id PK`, `vercel_project_id`, `name` (unique), `status` (`idle | deploying | ready | failed | suspended`), `step`, `attempt_id`, `deployment_id`, `live_url`, `error`, `error_output`, `badge boolean` (the owner's preference; a publish uses `badge || !PLANS[plan].removeBadge`), `custom_domain`, `custom_domain_status` (`"pending" | "connected" | null`), `started_at`, `checked_at`, `published_at`, `suspended_at`, `suspended_by`, `suspended_reason`, timestamps (Phase 7 adds `live_deployment_id`, `env_stale`). `lib/publish/site/store.ts` is the only module touching it. `lib/site-publish-protocol.ts`: `SitePublishSummary`, `SitePublishState`, `sitePublishPollDelay`.
- `lib/publish/site/config.ts`: `sitesConfig`, `sitePublishingAvailable`, `siteProjectName`, `siteHost`. `lib/publish/site/vercel.ts`: every Vercel REST call over plain `fetch` (`createVercelSites` → `ensureProject`, `upsertEnv`, `uploadFile`, `createDeployment`, `getDeployment`, `findDeploymentByMeta`, `buildLogTail`, `listDomains`, `addDomain`, `removeDomain`, `deleteProject`; `VercelError`; `SiteEnvVar`). No `@vercel/sdk`.
- `lib/generated-site/template-files.ts`: `siteTemplateFiles(): SiteFile[]`, `siteTemplateBinaryFiles()`. `lib/publish/site/bundle.ts`: `publishFiles(plan, files, opts: { badge: boolean; template?: SiteFile[] }): SiteFile[]` (the complete deployable tree; project files win over template files), `isPublishedPath` (drops `proxy.ts`, `instrumentation-client.ts`, `appx/**`, `node_modules/`, `.next/`, `.git/`, `.github/`, `.env*`; throws on any stamp or import of a dropped module), `BADGE_PATH`, `BADGE_TEXT`.
- `lib/publish/site/env.ts`: `envRequirements(envSource)`, `SITE_ENV_SOURCES` (`APPX_PROJECT_ID`, `SITE_URL`, `NEXT_PUBLIC_APP_URL`, `APPX_OWNER_SECRET`, `APPXPROMPT_SERVER_KEY`; never `APPX_PREVIEW_SECRET`, `APPX_INTERNAL_SECRET` or `APPX_SELFCHECK`), `siteEnvVars`, `publishedSiteCredentials(projectId)` (`{}` until Phase 7), `scrubSecrets`.
- `lib/publish/site/publish.ts`: `startSitePublish(project, user): Promise<SitePublish>`, `refreshSitePublish(projectId): Promise<SitePublish | null>`, `renameSite`, `setSiteBadge`, `deleteSiteHosting`, `toSiteSummary`, `createSitePublisher(deps)`. `lib/publish/site/reconcile.ts`: `reconcileSiteDomains`.
- Env: `SITES_DOMAIN` (default `appxprompt.com`), `SITES_VERCEL_TEAM_ID`, `SITES_VERCEL_TOKEN`, `SITES_HOLDING_PROJECT`, `SITE_ADMIN_USERS`, `SESSION_COOKIE_LEGACY_UNTIL`. `scripts/setup-sites-domain.mjs`.
- Routes: `POST/GET /api/projects/[projectId]/publish/site`, `PUT …/publish/site/name`, `PUT …/publish/site/badge`, admin `POST /api/admin/sites/[projectId]/suspend` (`{ suspended, reason? }`); `site-admin-link` answers `target: "live"` with `siteLiveAdminUrl`. Deleting a web project takes its site down first.
- `hooks/use-site-publish.ts`, `components/workspace/site/site-publish-dialog.tsx`, and the Publish button in the header's `publish` slot.

## Phase 7 produces: server functions

- `tests/mobile-guard/server-routes.test.ts`, committed before the extractions. `lib/agent/code-scan.ts`; `runSelfTestRounds`; `selfTestRoute` gains `url?`, `handledCodes?`; `prepareServerRoutes`, `nextServerRoute`, `buildCostParts` accept any `{ path, kind, purpose }` route.
- `SitePlan.serverRoutes: SiteServerRoute[]`, `SiteServerRoute = Omit<PlannedServerRoute, "access" | "kind"> & { kind: "function"; access: "public" | "signed-in" | "owner"; webhook?: true }` *(updated 2026-12-15: the page access values, `signed-in`, not mobile's `signed_in`; `webhook: true` marks a public route another service calls with a signed body, the only route the server checker holds to the webhook rules)*. Web server routes are `app/api/<id>/route.ts`, POST only; ids `appx` and `appx-*` reserved. `lib/site-server/paths.ts` (`SITE_API_ROUTE_FILE`, `SITE_SERVER_HELPER_FILE`, `SITE_SYSTEM_SERVER_FILES`, `siteServerRoutePath`, `siteApiRouteUrl`, `normalizeSiteServerRoutes`), `env-names.ts` (`siteEnvNameProblem`, `SITE_SYSTEM_ENV`). `server_routes` rows reused with web paths.
- Template-owned runtime `site-template/lib/appx-server/` (`runtime.ts` `createServerKit`, `errors.ts`, `scrub.ts`, `diagnostic.ts`, `key-patterns.ts`), added to `TEMPLATE_OWNED`, shipped to production and exports like any `lib/` file. The kit maps Phase 5's data errors.
- Generators: `SiteServerInput`; `generatedSiteFiles(plan, server?)`; Phase 2's `siteEnvFile(vars, server?)` extended with the project's service credential names, `SECRET_NAMES`, `requireCredential` (Phase 2 still owns `lib/env.ts`; `SITE_ENV_VARS` gains `APPX_APP_URL`, `APPX_ALLOWED_HOSTS`, `APPX_INTERNAL_SECRET`); `siteHttpFile(plan)` (`server/http.ts`: Phase 2's helpers with their signatures, plus the kit); `server/auth.ts`; `lib/api.ts` (`callApi` with `authHeaders()` and `idempotency-key`); `generatedSiteServerFiles`.
- Rate limits: `site_rate_limits` table, `POST /api/apps/[projectId]/site-limit`. `lib/agent/web/validate-site-server.ts`, `lib/agent/web/server-builder.ts` (`SITE_SERVER_BUILDER_INSTRUCTIONS`), `lib/site-server/self-test.ts` (self-test through `SiteRunner.request`).
- `lib/site-server/credentials.ts`: `siteServerInput`, `siteServiceHosts`, `siteServiceCredentials`, `siteVmAllowedHosts`, `onSiteCredentialsChanged`. Phase 5's `siteRuntimeSecrets` (still `SiteRunnerDeps.credentials`) adds the project's connected credentials, `APPX_APP_URL` and `APPX_ALLOWED_HOSTS`; `allowedHosts` adds the services' hosts. `lib/site-server/files.ts`: `mergeSiteFiles`, `projectSiteServerFiles(projectId, plan)`, merged into the VM's files, published files and exports.
- Published sites get credentials as sensitive Vercel env vars: `publishedSiteCredentials` filled; `VercelSites` gains `listEnv`, `removeEnv`, `redeploy`; `siteDeploymentEnv`, `syncSiteEnv`, `queueSiteRedeploy`; `site_publishes.live_deployment_id`, `.env_stale`.
- `POST /api/apps/[projectId]/site-report`: scrubbed failure reports from live sites into `server_route_calls` (`source` column). `SERVER_CALL_ERROR_CODES` adds `forbidden`, `conflict`, `rate_limited`.
- Planner: web `register_service`; `webPlannerTools(integrations)` adds `read_service_notes`, `add_service_lesson` and the research tools; `SitePendingChanges.serverRoutes?`; server-route wording in `SITE_DATA_RULES`. Workspace: the Activity tab's Fix it (`onFix`; the tab is Phase 3's), the header's `services` slot and the services dialog, server-route code in the Code tab for the owner, `service-needed` as an `InspectorMessage`.

## Phase 8 produces: domains, export, launch

- Custom domains (Pro): `"custom-domain"` upgrade reason; `lib/site-domain-protocol.ts` (`DnsRecord`, `SiteDomainState`); `lib/publish/site/domains.ts` (`normalizeCustomDomain`, `companionFor`, `dnsRecordsFor`, `domainStatus`); `lib/publish/site/domain-service.ts` (`connectSiteDomain`, `checkSiteDomain`, `removeSiteDomain`, `applyPlanToSitePublish`), with the domain calls added to `vercel.ts`; `GET/PUT/DELETE /api/projects/[projectId]/publish/site/domain`; the Your domain section.
- `lib/generated-site/export.ts`: `exportedSiteFiles(plan, files)` for ZIP and GitHub, built on `publishFiles(plan, files, { badge: false })` with its own `.github/workflows/ci.yml`, with `files` filtered by Phase 3's `siteFilesForRole`; `EXPORT_EXCLUDED`, `envNamesIn`, `exportReadme`. `lib/generated-site/load-export.ts`: `loadSiteExport`. GitHub: `SITE_OAUTH_SCOPE = "repo workflow"` for website connections, `prepareSitePush`, `PushInput.kind`. `scripts/check-site-export.mjs`.
- Home page cards for web projects: `ProjectSummary.site`, `siteCardView`, `SiteCardFrame` (the published site in a non-interactive frame, otherwise Phase 3's `PageWireframe`s; never a VM).
- The header's `export` slot gets `SiteExportMenu` (Task 6).
- Home page copy and chips per platform, pricing copy, docs; `WEB_PROJECTS` on for everyone.
