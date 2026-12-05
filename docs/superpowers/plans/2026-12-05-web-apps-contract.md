# Website projects: cross-phase contract

Every phase plan for `docs/superpowers/specs/2026-12-05-web-apps-design.md` uses the names, files and types below. A plan may **add** names, but it may not rename or reshape anything listed here. If a phase finds that a contract entry can't work against the code, it says so at the top of its plan under "Contract changes", and the next phases follow the change.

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

- The mobile guard snapshots in `tests/mobile-guard/` (Phase 1, Task 1) are never updated. Mobile modules are only touched at their entry-point branch.
- Web code lives in `lib/agent/web/`, `lib/generated-site/`, `lib/site-sandbox/`, `lib/publish/site/`, `components/workspace/site/`, `site-template/`. Shared modules gain a web branch, not a fork.
- Everything behind `webProjectsEnabled()` until Phase 8 turns it on.
- Every new interface string is in both message files.
- Each phase ends with `npx tsc --noEmit` and `npm test` passing, and with the roadmap (`docs/app-builder-roadmap.md`) updated for what it shipped.

## The site template's base: `Skolaczk/next-starter`

*(Owner's decision.)* `site-template/` starts from [Skolaczk/next-starter](https://github.com/Skolaczk/next-starter) (MIT, about 1k stars), copied in at a pinned commit, with `LICENSE.md` kept as `site-template/LICENSE-next-starter.md` and the commit recorded in `site-template/README.md`. It's adapted as follows:

| From the starter | Decision | Why |
|---|---|---|
| Next.js 16, React 19, TypeScript strict `tsconfig`, `@/` alias | Keep, with the starter's versions pinned from its `package-lock.json` (Next 16.4.6, TypeScript 7) | The base the owner chose |
| Tailwind 4, shadcn/ui (`components.json`, `lib/utils.ts` `cn`), `tw-animate-css`, Lucide, Zod | Keep | Phase 2 builds the UI kit and sections on it |
| Biome (format and lint, Tailwind class sorting) | Keep. **Replaces Prettier and ESLint** in Phase 3's quality gate (`biome check --write` then `biome check`) | One fast tool, already configured |
| `@t3-oss/env-nextjs` (`env.mjs`) | Keep as the base of the generated `lib/env.ts` | Typed, validated env |
| `next-themes`, `site-config.ts`, `fonts.ts`, `sitemap.ts`, `robots.ts`, metadata and Open Graph setup | Keep; Phase 2 generates their contents from the plan and direction | SEO and theming |
| `src/` folder | **Flattened to the root** (`app/`, `components/`, `lib/`), so the contract's paths and Phase 1's `isSafeSitePath` stay as written | Less churn, same structure |
| `proxy.ts` (next-intl locale routing), `app/[locale]`, `i18n/`, `messages/`, `next-intl` | Remove. Each site has one language (spec §11); the template's `proxy.ts` is Phase 1's preview gate | Locale prefixes would complicate every path |
| `next-auth`, `@auth/drizzle-adapter`, `drizzle-orm`, `drizzle-kit`, Neon, `lib/auth.ts`, `lib/schema.ts`, `drizzle/` | Remove | CloudHike owns data and sign-in (Phase 5) |
| Stripe wiring (`actions/`, `api/stripe/webhook`, `stripe-button`, `lib/stripe.ts`) | Remove. `stripe` stays in `SITE_ALLOWED_PACKAGES` for server functions (Phase 7) | Payments use the owner's own keys |
| Jest and Testing Library | Replace with **Vitest** (server-logic tests, Phase 3 gate) | Matches AppxPrompt, ESM-native, faster |
| Playwright, husky, lint-staged, commitlint, issue templates | Remove from the template | No browser in the VM; git hooks are for humans |
| `.github/workflows/lint.yml` | Keep **only in exports** (Phase 8), adapted to run `biome check`, `tsc --noEmit` and `vitest run` | Owners who push to GitHub get CI |

## Phase 1 produces (see its plan for details)

- `lib/projects.ts`: `MOBILE_PLATFORMS`, `MobilePlatform`, `PROJECT_PLATFORMS` (adds `"web"`), `ProjectPlatform`, `isMobilePlatform`, `isWebPlatform`, `resolveNewProjectPlatform`, `composerPlatforms`.
- `lib/web-projects/flags.ts`: `webProjectsEnabled()`. `lib/web-projects/guard.ts`: `mobileOnly(project)`.
- Tables: `site_files`, `site_sandboxes`, `site_preview_usage`.
- `lib/generated-site/files.ts`: `SiteFile`, `TEMPLATE_OWNED`, `isSafeSitePath`, `siteFilesSignature`. `lib/generated-site/store.ts`: `listSiteFiles`, `putSiteFiles(projectId, files, tx?)`, `UnsafeSitePathError`. `lib/generated-site/sample-site.ts`: `sampleSiteFiles`, `newProjectSeed`.
- `lib/site-sandbox/token.ts`: `sitePreviewSecret`, `siteInternalSecret`, `createSitePreviewToken`, `sitePreviewEnterUrl`. `site-template/appx/preview-auth.ts`, `site-template/proxy.ts`, `site-template/appx/launcher.mjs`, `site-template/appx/launch-config.mjs`. `scripts/build-site-template.mjs`.
- `lib/site-preview-protocol.ts`: `SitePreviewStatus`, `DEVICE_WIDTHS`, `Device`, `nextPollDelay`, `isSafePreviewUrl`, `frameTokenMaxAgeMs`, `shouldSwapFrame`.
- `lib/site-sandbox/runner.ts`: `SiteRunner { open, sync, stop }`, `SITE_PREVIEW_LIMITS`, `getSiteRunner()`. `lib/site-sandbox/state.ts`: `SiteSandboxStore`, `dbSiteSandboxStore`. `lib/site-sandbox/vercel-site-runner.ts`: `createSiteRunner(deps: SiteRunnerDeps)`, `createProductionSiteRunner()`. `SiteRunnerDeps.credentials` and `.allowedHosts` are the hooks Phases 5 and 7 fill.
- `lib/plans.ts`: `sitePreviewDailyMs: { project, user }`.
- `POST /api/projects/[projectId]/site-preview`.
- `components/workspace/site/site-workspace.tsx` (`SiteWorkspace`), `site-preview.tsx` (`SitePreview`), `device-toggle.tsx`; `hooks/use-site-preview.ts` (`useSitePreview`).

## Phase 2 produces: design system and generated architecture

- `lib/site-protocol.ts`, the web plan's types (no imports from `lib/agent-protocol.ts` except `DataCollection`, `DataFieldType`, `PlannedServerRoute`, `AppComponent` if they fit unchanged):

```ts
export const PAGE_KINDS = ["marketing", "app", "admin"] as const
export const PAGE_ACCESS = ["public", "signed-in", "owner"] as const
export type PlannedPage = { id: string; name: string; path: string; purpose: string; keyElements: string[]; kind: PageKind; access: PageAccess }
export type SiteNavigation = { header: { label: string; path: string }[]; footer: { label: string; path: string }[]; signIn: boolean }
export type SiteDesign = { direction: DirectionId; themeId: string; mode: "light" | "dark" }
export type SitePlan = {
  siteName: string; tagline: string; summary: string; targetUsers: string
  design: SiteDesign
  pages: PlannedPage[]
  navigation: SiteNavigation
  collections: DataCollection[]
  components: SiteComponent[]           // { name, purpose, code? } stored like AppComponent
  serverRoutes: PlannedServerRoute[]    // Phase 7 gives web meaning: app/api/**/route.ts
  pendingChanges?: SitePendingChanges   // Phase 4 defines the shape
  backend?: SiteBackend                 // Phase 5 defines the shape, same meaning as AppPlan.backend
  locale: "en" | "ar"
}
export function isSitePlan(plan: unknown): plan is SitePlan
export function pageFilePath(page: PlannedPage): string // "app/(marketing)/about/page.tsx", "app/(app)/account/bookings/page.tsx", "app/(admin)/admin/page.tsx"; "/" → "app/(marketing)/page.tsx"
```

`projects.plan` stays one jsonb column; its TypeScript type becomes `AppPlan | SitePlan`, and code narrows by `project.platform` (mobile code keeps getting `AppPlan` through `isMobilePlatform`).

- `lib/generated-site/directions.ts`:

```ts
export const DIRECTION_IDS = ["editorial", "warm-organic", "refined-luxury", "bold-modern", "calm-clinical", "playful"] as const
export type DirectionId = (typeof DIRECTION_IDS)[number]
export const SITE_COLOR_TOKENS = ["background", "surface", "surface-muted", "border", "foreground", "muted-foreground", "primary", "primary-foreground", "accent", "accent-foreground", "success", "warning", "danger"] as const
export type SiteTheme = { id: string; name: string; mode: "light" | "dark"; colors: Record<SiteColorToken, string> }
export type DesignDirection = {
  id: DirectionId; name: string; description: string; suitedTo: string[]   // business types, for the planner
  fonts: { display: SiteFont; text: SiteFont }                              // SiteFont = { family: string; nextFontName: string; weights: number[] }
  typeScale: number; radius: string; shadow: string; motion: { fastMs: number; slowMs: number; easing: string }
  themes: SiteTheme[]                                                       // exactly 5
}
export const DESIGN_DIRECTIONS: Record<DirectionId, DesignDirection>
export function contrastRatio(a: string, b: string): number
export function themeContrastProblems(theme: SiteTheme): string[]          // [] when every pair is WCAG AA
```

- `lib/generated-site/site-files.ts`: `generatedSiteFiles(plan: SitePlan): SiteFile[]` — deterministic files the agent may not edit: `app/globals.css` (tokens), `lib/fonts.ts`, `lib/schemas/*.ts` and `lib/schemas/index.ts` (zod, from collections), `lib/types.ts`, `lib/env.ts`, `lib/backend/*` (local provider in Phase 2; Phase 5 adds CloudHike), `server/http.ts` (`fail()`, `jsonError()`), and `loading.tsx` / `error.tsx` / `not-found.tsx` for each route group. `GENERATED_SITE_PATHS: (path: string) => boolean` says which paths these are.
- `SITE_ALLOWED_PACKAGES: readonly string[]` in `lib/generated-site/packages.ts`, matching exactly what `site-template/package.json` installs.
- `site-template/components/ui/*` (the kit) and `site-template/components/sections/*` (the section library), all styled only from the tokens; listed in `SECTION_LIBRARY` in `lib/generated-site/sections.ts` as `{ name, file, purpose, props }` so agents can be told what exists. These are template-owned (added to `TEMPLATE_OWNED`).
- A rebuilt template snapshot.

## Phase 3 produces: planning and building

- `site_pages` table: `project_id`, `page_id`, `name`, `path`, `position`, `kind`, `access`, `status` (`ScreenStatus` values), `review_notes text`, PK `(project_id, page_id)`. Page code lives in `site_files`.
- `lib/agent/web/instructions.ts`: `webPlannerInstructions(state: WebPlannerState)`, `SITE_FOUNDATION_INSTRUCTIONS`, `SITE_SHELL_INSTRUCTIONS`, `SITE_COMPONENT_INSTRUCTIONS`, `SITE_PAGE_INSTRUCTIONS`, `SITE_REVIEW_INSTRUCTIONS`, and prompt builders for each.
- `lib/agent/web/planner.ts`: `runWebPlannerTurn(...)`, same signature as `runPlannerTurn`, with tools named as mobile's (`propose_plan`, `confirm_plan`, `update_app`, `set_theme`, `setup_backend`, `register_service`, `request_backend`) but web schemas. The agent route branches by platform to it.
- `lib/agent/web/build-step.ts`: `runSiteBuildStep(log: BuildLog, project: Project): Promise<boolean>`, called by `POST /api/jobs/build-step` for web projects. Step order: foundation → shell → each component → each page (build, render check, design review) → quality gate.
- `lib/agent/web/validate-site-file.ts`: `siteFileProblems(file: SiteFile, ctx: { plan: SitePlan; existing: SiteFile[] }): string[]`.
- `SiteRunner` gains (in Phase 3): `openForBuild(input: { projectId; userId }): Promise<"running" | "starting" | "unavailable">` (build allowance, not the preview allowance), `request(projectId, path, init?): Promise<{ status: number; headers: Record<string, string>; body: string }>`, `exec(projectId, cmd: string, args: string[], timeoutMs: number): Promise<{ exitCode: number; stdout: string; stderr: string }>`. `lib/plans.ts` gains `siteBuildDailyMs`.
- `lib/agent/web/page-check.ts`: `checkPage(projectId, path): Promise<{ ok: true } | { ok: false; problem: string }>` (200, no Next error overlay, no compile error).
- `lib/agent/web/quality-gate.ts`: `runQualityGate(projectId, opts: { build: boolean }): Promise<{ ok: true } | { ok: false; step: "format" | "lint" | "types" | "tests" | "build"; output: string }>`.
- Credits: `buildCostParts` counts pages for web; `chargeForBuild` accepts `SitePlan`.
- `components/workspace/site/page-plan-card.tsx`, the website chat in `SiteWorkspace`, and `ProjectSummary.platform` with a "Website" label on cards.

## Phase 4 produces: editing

- `SitePendingChanges` and web `update_app` handling in `lib/agent/web/changes.ts`: `planSiteChanges(...)`.
- `lib/generated-site/stamp.ts`: `stampSource(path: string, code: string): string` (adds `data-af-source="<file>:<line>:<tag>"`), used only when writing to the preview VM, never stored, exported or published.
- `site-template/appx/inspector.tsx` (dev-only client script included by the template's dev layout wrapper) speaking `lib/site-inspector-protocol.ts` messages over `postMessage`.
- `lib/site-element-source.ts`: `applySiteElementEdit(code, edit: SiteElementEdit): string` (className tokens and text).
- Instant themes through the inspector, saved by `PUT /api/projects/[projectId]/site-theme`.

## Phase 5 produces: data and sign-in

- `SitePlan.backend: SiteBackend` = `{ apiPath: string; authUrl: string | null; authKey: string | null }`.
- Generated `lib/backend/cloudhike.ts`, `lib/backend/local.ts`, `lib/backend/hooks.ts` in the site with `useCollection`, `useStoredValue`, `useAuth`, `uploadFile`, keeping `x-device-id` in `localStorage`.
- Owner admin access:
  - `POST /api/projects/[projectId]/site-admin-link` returns `{ url }`, a link to the site's `/api/appx/owner?t=<token>&to=/admin`.
  - The generated (not agent-written) `app/api/appx/owner/route.ts` verifies the `owner` token, which is signed with `siteOwnerSecret(projectId)` (added to `lib/site-sandbox/token.ts`). It then sets an HttpOnly owner cookie for that site.
  - The generated `server/owner.ts` exports `requireOwner(request)`, which admin pages and admin server routes call.
- `unique` field support in `lib/cloudhike/app-schema.ts`, additive.
- The sign-in proxy only if Phase 1's CORS check failed.

## Phase 6 produces: publishing

- `site_publishes` table: `project_id PK`, `vercel_project_id`, `name` (unique), `status` (`idle | deploying | ready | failed | suspended`), `deployment_id`, `live_url`, `error`, `badge boolean`, `custom_domain`, `custom_domain_status`, timestamps.
- `lib/publish/site/vercel.ts`: every Vercel REST/SDK call (projects, env, deployments, domains). `lib/publish/site/publish.ts`: `startSitePublish(project, user)`, `refreshSitePublish(projectId)`. `lib/publish/site/names.ts`: `siteNameFor(siteName)`, `RESERVED_SITE_NAMES`, `isValidSiteName`. `lib/publish/site/bundle.ts`: `publishFiles(plan, files, { badge })`.
- `SITES_DOMAIN` (default `appxprompt.com`), `SITES_VERCEL_TEAM_ID`, `SITES_VERCEL_TOKEN`.
- Routes: `POST/GET /api/projects/[projectId]/publish/site`, `PUT /api/projects/[projectId]/publish/site/name`, admin `POST /api/admin/sites/[projectId]/suspend`.
- Domain mitigations: AppxPrompt cookies host-only; `lib/same-origin.ts` `assertSameOrigin(request)` on state-changing AppxPrompt routes.

## Phase 7 produces: server functions

- Web server routes are `app/api/**/route.ts` in the site; `lib/agent/web/server-builder.ts` with `SITE_SERVER_BUILDER_INSTRUCTIONS`; `server_routes` rows reused with web paths.
- `SiteRunnerDeps.credentials` returns the project's connected credentials; `allowedHosts` adds the services' hosts.
- Self-test through `SiteRunner.request`.
- Published sites get credentials as sensitive Vercel env vars (`lib/publish/site/vercel.ts`).
- `POST /api/apps/[projectId]/site-report`: scrubbed failure reports from live sites into `server_route_calls`.

## Phase 8 produces: domains, export, launch

- Custom domains (Pro): `PUT/DELETE /api/projects/[projectId]/publish/site/domain`, verification status.
- `lib/generated-site/export.ts`: `exportedSiteFiles(plan, files)` for ZIP and GitHub.
- Home page copy and chips per platform, pricing copy, docs; `WEB_PROJECTS` on for everyone.
