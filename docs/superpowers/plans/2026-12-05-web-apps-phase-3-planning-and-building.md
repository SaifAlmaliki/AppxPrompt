# Website projects, Phase 3: planning and building — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Behind `WEB_PROJECTS=1`, the owner of a Website project chats with a web planner and confirms a plan of pages. The plan card shows each page's path and access, the navigation, and the chosen design direction with its two typefaces and palette swatches. The site is then built through the existing job chain: foundation, site shell, components, then each page. Every page gets a render check in the sandbox (up to 2 fix rounds) and one design review, and the site gets a Biome / `tsc` / Vitest quality gate. Pages cost what screens cost, and a page that fails is refunded. The website workspace has the mobile workspace's shell (spec §6, owner's direction of 2026-12-05): the same header, the same three resizable panels (chat, a page canvas, and Preview / Code / Activity tabs), a Code tab that follows the file being written as it streams in, and a project title taken from the plan. Project cards say "Website" or "Mobile app".

**Architecture:** The agent route and `POST /api/jobs/build-step` each branch once on `isWebPlatform(project.platform)`. A web project goes to `runWebPlannerTurn` and `runSiteBuildStep` in `lib/agent/web/`. Builds reuse `builds`/`build_events`, `BuildLog`, `startBuild`, `failBuild`, the credits ledger and `followBuild`. `startBuild`, `failBuild`, `chargeForBuild` and `refundUnfinishedBuild` each gain a web branch. The site build is a state machine: `nextSiteStep()` is a pure function, and its state lives in `site_pages` (per-page stage and fix rounds), `site_builds` (gate rounds) and `SitePlan.buildSteps`. Each Jobs delivery does exactly one stage and is safe to repeat. The model writes only feature components and pages. Everything else is Phase 2's deterministic `generatedSiteFiles(plan)`: tokens, schemas, env, the root and group layouts with the section library's header and footer, and `lib/site-config.ts` with the navigation. Checks that need Next.js or the toolchain run in the project's preview VM through the new `SiteRunner.openForBuild/request/exec`, never in AppxPrompt's functions.

**Tech Stack:** Next.js 16.4 (AppxPrompt) and the site template from `Skolaczk/next-starter` (Next 16.4.6, TypeScript 7, Tailwind 4, shadcn/ui, Biome, `@t3-oss/env-nextjs`, Vitest), `@openai/agents`, `@vercel/sandbox` 4.1, Drizzle + Postgres, `@babel/parser`, Vitest 4, next-intl.

**Spec:** `docs/superpowers/specs/2026-12-05-web-apps-design.md` (build-order steps 3 and 4: §3, §4, §10, §12, §13, and the card label from §2). Cross-phase names: `docs/superpowers/plans/2026-12-05-web-apps-contract.md`. Style reference: `docs/superpowers/plans/2026-12-05-web-apps-phase-1-live-preview.md`.

## Contract changes

Folded into the contract on 2026-12-05. Specific to this plan's internals:
- Mobile files touched beyond an entry-point branch, none changing behaviour, each covered by Task 0's characterization tests, the existing tests and the unchanged `tests/mobile-guard` snapshots: the planner's streaming loop moves unchanged into `lib/agent/planner-run.ts`; `chat-panel.tsx` exports five presentational pieces; `use-project-agent.ts` exports `readEvents`; `preview-panel.tsx` exports `FileTree` (Task 14; the `export` keyword only, so `tsc` and the existing tests are its coverage); `runs.ts` treats `site-message` like `message`; the rename route (`app/api/projects/[projectId]/route.ts`) gains a web branch in `PATCH` (Task 5; pinned by Task 0's rename test).
- `WorkspaceHeader` is **not** reused for websites. It hardwires `platform: MobilePlatform` and the phone icon, its Export menu carries "Open in Expo Snack", `ServicesButton` rotates the server key through a route that is mobile-only until Phase 7, and a "coming soon" state for four controls plus the per-phase enabling would mean Phases 5–8 each editing a mobile file. `SiteWorkspaceHeader` (Task 13) renders the same pieces with the same classes, and takes each control as a slot that later phases fill.
- The page canvas moved here from Phase 4 (Task 15), so the website workspace has its middle panel from the first building phase.
- The site shell is Phase 2's deterministic output (`generatedSiteFiles`: root and group layouts with the library's `SiteHeader`/`SiteFooter`, and `lib/site-config.ts` with the navigation). The `shell` build step writes it and calls no model, so the model writes only feature components and pages.
- The quality gate's `format` step saves what Biome writes (read back with the template script `appx/read-files.mjs`), so `site_files` stays the source of truth. The launcher tees the dev server's output to `/tmp/appx-dev.log`, and `next.config.ts` honours `APPX_DIST_DIR`.

## Global Constraints

- Mobile is untouched: "A mobile project created after this ships must get the same prompts, files, preview and publishing as before, and every existing test must keep passing." `tests/mobile-guard/__snapshots__` are never updated.
- Everything is behind `webProjectsEnabled()`. Web code lives in `lib/agent/web/`, `lib/generated-site/`, `lib/site-sandbox/`, `components/workspace/site/`, `site-template/`.
- Read the named file in `node_modules/next/dist/docs/` before any step that writes Next.js code (`AGENTS.md`), both for AppxPrompt and for the generated site's layouts and the builders' instructions.
- Generated site code never runs in AppxPrompt's functions. Render checks, Biome, `tsc` and Vitest run only in the project's VM, through `SiteRunner.exec` / `request`.
- Credits (§10): "10 credits per new page or server route, 5 per round of changes, 1 per AI image. Planning, chatting and theme switches are free. The foundation and site-shell steps are free." "`maxScreens` applies to pages, and every page counts, including account and admin pages" (Free 5, Pro 10). The design review and quality gate cost nothing.
- Per-page check: "a 200 with no Next.js error overlay and no compile error in the dev server's output. A failure goes back to the builder with the error, up to 2 rounds, … then the page is marked failed and its credits refunded."
- Quality gate (§13, adapted to the starter): format `biome check --write`, lint `biome check`, `tsc --noEmit`, `vitest run`, and `next build` only before publishing (`opts.build`). Up to 2 fix rounds, then the build is marked failed with the usual refund. The step names stay `format | lint | types | tests | build`.
- Design review: "a reviewer prompt reads the page's code against a short rubric (hierarchy, spacing rhythm, contrast, consistency with the site's other pages, copy quality, banned looks) and returns concrete fixes, applied in one round. This costs no extra credits."
- Content (§12): no lorem ipsum, no filler slogans ("Unlock your potential", "Elevate your experience", "Welcome to our website"), no fake statistics, no emoji used as icons. Icons come from `lucide-react`. Images are ImageKit generations with `alt` text.
- Banned looks (§12): "purple-to-blue gradients on white as a default, generic SaaS blue, glassmorphism, centred-everything layouts, identical three-card rows on every page, more than three typefaces, decorative colour without meaning".
- Fonts come only from the direction (`lib/fonts.ts`), "never Inter, Roboto, Arial, Space Grotesk or system fonts as the primary face".
- Agent-written files never edit `GENERATED_SITE_PATHS` (which include the layout shell) or `TEMPLATE_OWNED`, and import only `SITE_ALLOWED_PACKAGES` (minus tooling) and existing `@/` modules.
- Text that came from tools (dev log, Biome/`tsc`/Vitest output) goes through `cleanToolOutput` before it reaches a model, a log or the browser. It strips ANSI codes, applies `redactKeys` and keeps the last 4,000 characters.
- Every new interface string goes in both `messages/en.json` and `messages/ar.json`. Use logical classes and `dir="auto"` on user and agent text, and `dir="ltr"` on paths.
- The website workspace looks and behaves like the mobile one (spec §6): `workspace-layout.tsx`'s three `ResizablePanel`s (`chat` 24% / min 280 / max 40%, `canvas` 46% / min 320, `preview` 30% / min 340 / max 45%), its `(min-width: 1024px)` switch, and its Chat / Canvas / Preview bar below that. "No VM for anyone else": the workspace holds one `useSitePreview` status, disabled for shared viewers, and the canvas frames only reuse its address.
- Migrations ship before the code that reads them.
- Tests: `npx vitest run <path> --configLoader runner`; at the end of every task, `npx tsc --noEmit` and `npm test`.

## Review Focus

1. **The model proposes bad page paths:** `/api/x`, `/appx-enter`, `//x`, `/Services`, `/a/b/c/d`, `/blog/[slug]`, two pages on `/`, a duplicate path, or a header link to a path that isn't planned. The plan is refused with a sentence the model can act on, and nothing is saved. Tested in Task 2.
2. **`SiteRunner.request` gets a path that doesn't start with exactly one `/`** (`@evil.com`, `//evil.com`, `https://x`). It throws before any fetch, so the VM domain can't be turned into another host. Tested in Task 9.
3. **The dev log or tool output contains a key-like string or ANSI codes.** These are removed before the text reaches the fix prompt, the stored failure or the console. Tested in Task 10.
4. **Jobs delivers a page step twice, or cuts one off mid-stage.** The page resumes at its saved `stage`, `fix_rounds` is never counted twice (the code and the counter are saved in one transaction), and no credits are charged twice. Tested in Task 12.
5. **A page whose checks fail 3 times.** It is marked failed, its file is removed from `site_files` and from the VM (so the gate and the other pages aren't broken by it), and its 10 credits come back. Tested in Task 12.

---

### Task 0: Pin the mobile planner turn before touching shared agent code

This task comes before every edit to `lib/agent/planner.ts`, `lib/agent/runs.ts`, `app/api/projects/[projectId]/route.ts`, `components/workspace/chat-panel.tsx`, `components/workspace/preview-panel.tsx` and `hooks/use-project-agent.ts` (Tasks 1, 5, 13 and 14), and is committed on its own. The two component files and the hook only gain `export` keywords, so `tsc` and the existing tests cover them; the planner and the rename route change shape or gain a branch, so they get the tests below.

**Files:**
- Create: `tests/mobile-guard/planner-turn.test.ts`, `tests/mobile-guard/project-rename.test.ts`

**Interfaces:**
- Consumes: `runPlannerTurn(projectRun, project, assetNames, account)` from `lib/agent/planner.ts`, `MOBILE_PLAN` from `tests/mobile-guard/fixtures.ts`. Mock `@openai/agents` with a scripted model (one turn that streams reasoning and text and calls `propose_plan`, one that streams text only) and `@/db` with the chain helper from `tests/agent/follow-build.test.ts`, as `tests/agent/planner-tools.test.ts` does.
- Consumes (rename): `PATCH` from `app/api/projects/[projectId]/route.ts`, with `getCurrentUser`, `getProjectAccess`, `getRun`, `activeBuild` and `@/db` mocked; it records every `db.update(...).set(values)`.

- [ ] **Step 1: Write the characterization test**

```ts
it("keeps the mobile planner turn's events and saved messages", async () => {
  const { events, saved } = await runScriptedTurn(PROPOSE_SCRIPT)   // collects run.emit(...) and every messages insert/update
  expect(events.map((e) => e.type)).toMatchSnapshot()             // status, reasoning-delta, text-delta, plan, message, ...
  expect(events).toMatchSnapshot()
  expect(saved).toMatchSnapshot()                                 // role, content, plan, handled flags
})
it("keeps a text-only turn", async () => expect(await runScriptedTurn(TEXT_SCRIPT)).toMatchSnapshot())
it("keeps the leaked-call retry", async () => expect(await runScriptedTurn(LEAKED_CALL_SCRIPT)).toMatchSnapshot())
// project-rename.test.ts
it("keeps renaming a mobile project with a plan", async () => {
  const { status, body, sets } = await rename({ platform: "ios-android", plan: MOBILE_PLAN }, "  Habit   Tracker ")
  expect([status, body]).toEqual([200, { name: "Habit Tracker" }])
  expect(sets).toMatchSnapshot()                                  // title plus the plan.appName jsonb_set, nothing else
})
it("keeps renaming a mobile project without a plan", async () => expect((await rename({ platform: "ios", plan: null }, "X")).sets).toMatchSnapshot())
```

Pin ids and clocks (`vi.useFakeTimers`, a fixed `crypto.randomUUID`) so the snapshot is deterministic. Serialise drizzle `sql` chunks to their text and params so the `jsonb_set` lands in the snapshot.

- [ ] **Step 2: Run twice** — `npx vitest run tests/mobile-guard/planner-turn.test.ts tests/mobile-guard/project-rename.test.ts --configLoader runner` → the first run writes the snapshots, the second passes with 0 written.
- [ ] **Step 3: Commit**

```bash
git add tests/mobile-guard/planner-turn.test.ts tests/mobile-guard/project-rename.test.ts tests/mobile-guard/__snapshots__
git commit -m "test: pin the mobile planner turn and rename before sharing them"
```

From here on these snapshots, like Phase 1's, are never updated: they must keep passing after Tasks 1, 5, 13 and 14.

---

### Task 1: Tables, protocol types and events

**Files:**
- Modify: `db/schema.ts` (add `sitePages`, `siteBuilds`; `messages.sitePlan`; `siteSandboxes.buildUsageDay`, `.buildUsageMs`; `projects.titleByOwner`; `projects.plan` typed `$type<AppPlan | SitePlan>()`)
- Modify: `lib/projects.ts` (`mobilePlanOf`), and each mobile reader of `projects.plan` that `tsc` flags after the widening (type narrowing only)
- Generate: `drizzle/00NN_*.sql` (next free number after Phases 1–2)
- Modify: `lib/site-protocol.ts`, `lib/agent-protocol.ts` (`AgentEvent` union only), `lib/agent/runs.ts` (`case "site-message"` falls through with `"message"`)
- Modify: `lib/generated-site/store.ts` (add `deleteSiteFiles`)
- Create: `lib/agent/web/pages-store.ts`, `lib/agent/web/build-state.ts`
- Test: `tests/agent/web/pages-store.test.ts`

**Interfaces:**
- Produces (tables):
  - `site_pages`, with PK `(project_id, page_id)` and columns:
    - `project_id uuid → projects.id cascade`
    - `page_id text`, `name text`, `path text`, `position integer`
    - `kind text $type<PageKind>`, `access text $type<PageAccess>`
    - `status screen_status default 'pending'`
    - `stage text $type<PageStage> default 'write'`
    - `fix_rounds integer default 0 not null`
    - `review_notes text`, `updated_at`
  - `site_builds`:
    - `build_id uuid PK → builds.id cascade`
    - `gate_rounds integer default 0 not null`, `gate_passed boolean default false not null`
    - `gate_failure jsonb $type<GateFailure>`
    - `vm_waits integer default 0 not null`, `vm_unavailable boolean default false not null`
  - `messages.site_plan jsonb $type<SitePlan>`.
  - `site_sandboxes.build_usage_day text`, `.build_usage_ms integer default 0 not null`.
  - `projects.title_by_owner boolean default false not null`: set only when the owner renames a website by hand (Task 5), after which the plan no longer names the project. Mobile code never reads or writes it.
- Produces (`lib/site-protocol.ts`):
  - `PAGE_STAGES = ["write", "check", "review", "done"] as const`, `type PageStage`
  - `type SiteBuildSteps = { foundation: boolean; shell: boolean }`, and `SitePlan.buildSteps?: SiteBuildSteps`
  - `SiteComponent.feature?: string` (kebab-case)
  - `type ProjectPage = { id: string; name: string; path: string; position: number; kind: PageKind; access: PageAccess; status: ScreenStatus; filePath: string; code: string | null }` (`id` is the page id)
  - `type SiteChatMessage = Omit<ChatMessage, "plan"> & { plan?: SitePlan | null }`
  - `type GateStep = "format" | "lint" | "types" | "tests" | "build"`, `type GateFailure = { step: GateStep; output: string }`
  - `siteComponentPath(c: Pick<SiteComponent, "name" | "feature">): string`, which returns `components/${feature ?? "shared"}/${kebab(name)}.tsx`
  - `siteComponentStreamId(name: string): string`, which returns `component:${name}`. A `code-delta`'s `screenId` is the page id for a page and this for a component; page ids are kebab slugs, so the two never collide.
  - `type SiteWritingFile = { path: string; streamId: string; name: string; kind: "page" | "component" }`: the file a build step is writing right now (Tasks 12 and 14)
- Produces (`projects.plan` widening, which Phase 2 deferred to here, the first code that stores a `SitePlan`): the column stays one jsonb, typed `AppPlan | SitePlan`. `mobilePlanOf(project: { platform: ProjectPlatform; plan: AppPlan | SitePlan | null }): AppPlan | null` in `lib/projects.ts` returns the plan only when `isMobilePlatform(project.platform)`. Mobile code gets `AppPlan` through it (or an `isMobilePlatform` check at the point the row enters mobile code), web code through `isSitePlan`. Never widen a mobile type.
- Produces (`AgentEvent` additions): `{ type: "site-plan"; plan: SitePlan }`, `{ type: "site-message"; message: SiteChatMessage }`, `{ type: "pages"; pages: ProjectPage[] }`, `{ type: "page"; page: ProjectPage }`, `{ type: "site-writing"; file: SiteWritingFile | null }` (a model write starts, or `null` when it ends), `{ type: "site-files"; put: SiteFile[]; removed: string[] }` (what a build step saved or deleted), `{ type: "project-title"; title: string }` (Task 5). Only the owner reads agent and build streams (the agent route matches `projects.userId`), so these may carry file contents. The mobile reducer ignores them.
- Produces (`store.ts`): `deleteSiteFiles(projectId: string, paths: string[], tx?: Tx): Promise<void>`.
- Produces (`pages-store.ts`), with `type SitePageRow = typeof sitePages.$inferSelect`:
  - `pageRowsFor(projectId: string, plan: SitePlan): (typeof sitePages.$inferInsert)[]` (pure; `position` is the index in `plan.pages`)
  - `pagesMatchPlan(rows: SitePageRow[], plan: SitePlan): boolean` (pure; same ids, names, paths, kinds and access, in order)
  - `prepareSitePages(projectId, plan): Promise<SitePageRow[]>`. When the rows don't match the plan, it recreates them, keeping rows (and their status) for unchanged page ids. Every page that isn't done goes back to `status: "pending", stage: "write", fixRounds: 0`.
  - `listSitePages(projectId): Promise<SitePageRow[]>` (by position)
  - `setSitePage(projectId, pageId, changes: Partial<Pick<SitePageRow, "status" | "stage" | "fixRounds" | "reviewNotes">>, tx?): Promise<SitePageRow>`
  - `failWaitingSitePages(projectId): Promise<SitePageRow[]>` (pending and generating become failed)
  - `toProjectPage(row: SitePageRow, code: string | null): ProjectPage` (`filePath = pageFilePath(row)`)
  - `sitePageCostRows(projectId): Promise<{ slug: string; code: string | null }[]>`: `code` is the page file's content only when `status === "done"`, otherwise `null`
- Produces (`build-state.ts`): `ensureSiteBuild(buildId): Promise<void>` (insert on conflict do nothing), `getSiteBuild(buildId)`, `updateSiteBuild(buildId, changes)`.

- [ ] **Step 1: Write the failing tests**

```ts
const plan = sitePlanFixture() // 3 pages: "/", "/services" (marketing, public), "/admin" (admin, owner)
expect(pageRowsFor("p1", plan).map((r) => [r.pageId, r.position, r.kind, r.access])).toEqual([["home", 0, "marketing", "public"], ["services", 1, "marketing", "public"], ["admin", 2, "admin", "owner"]])
expect(pagesMatchPlan(rowsFrom(plan), plan)).toBe(true)
expect(pagesMatchPlan(rowsFrom(plan), { ...plan, pages: plan.pages.map((p) => (p.id === "services" ? { ...p, path: "/what-we-do" } : p)) })).toBe(false)
expect(toProjectPage(rowsFrom(plan)[2], null).filePath).toBe("app/(admin)/admin/page.tsx")
expect(siteComponentPath({ name: "BookingForm", feature: "booking" })).toBe("components/booking/booking-form.tsx")
expect(siteComponentPath({ name: "PriceTag" })).toBe("components/shared/price-tag.tsx")
expect(siteComponentStreamId("BookingForm")).toBe("component:BookingForm")
expect(mobilePlanOf({ platform: "ios", plan: MOBILE_PLAN })).toBe(MOBILE_PLAN)
expect(mobilePlanOf({ platform: "web", plan: sitePlanFixture() })).toBeNull()
```

Put `sitePlanFixture()` in `tests/agent/web/fixtures.ts`; later tasks reuse it.

- [ ] **Step 2: Run to verify it fails.** Run `npx vitest run tests/agent/web --configLoader runner`. Expected: FAIL.
- [ ] **Step 3: Implement the schema, the types, the events, `deleteSiteFiles`, `pages-store.ts` and `build-state.ts`.**
- [ ] **Step 4: Widen `projects.plan` and narrow its readers.** Change the column's `$type`, add `mobilePlanOf`, then run `npx tsc --noEmit` and fix each error in mobile code with `mobilePlanOf` or an `isMobilePlatform` check where the row enters mobile code. No behaviour change: `tests/mobile-guard` (including Task 0's snapshot) stays unchanged.
- [ ] **Step 5: Generate the migration.** Run `npm run db:generate`. Expected: one new file that creates `site_pages` and `site_builds` and adds `messages.site_plan`, `site_sandboxes.build_usage_day`, `site_sandboxes.build_usage_ms` and `projects.title_by_owner`, and nothing else (the `projects.plan` change is type-only).
- [ ] **Step 6: Run the tests and types.** Run `npx tsc --noEmit` and `npm test`. Expected: PASS, with the mobile guard snapshots unchanged.
- [ ] **Step 7: Commit**

```bash
git add db/schema.ts drizzle lib/projects.ts lib/site-protocol.ts lib/agent-protocol.ts lib/agent/runs.ts lib/generated-site/store.ts lib/agent/web app components hooks lib tests/agent/web
git commit -m "feat(web): site pages and build state tables, page events"
```

---

### Task 2: SitePlan rules

**Files:**
- Create: `lib/agent/web/site-plan.ts`
- Modify: `lib/site-protocol.ts` (`PAGE_PATH`, `RESERVED_PAGE_SEGMENTS`, `SiteContact`, `SitePlan.contact`)
- Modify: `lib/generated-site/generate/shell.ts` (Phase 2's: `siteConfig.contact` and the footer's `contact`, and public `app` pages in the sitemap)
- Test: `tests/agent/web/site-plan.test.ts`, `tests/generated-site/shell.test.ts`

**Interfaces:**
- Consumes: `DIRECTION_IDS`, `DESIGN_DIRECTIONS` (Phase 2), `slugify` from `lib/agent/changes.ts` (imported, not edited), `PAGE_KINDS`, `PAGE_ACCESS`.
- Produces:
  - `sitePlanSchema` (zod, with no min/max/regex constraints, for the same reason as `planSchema`):
    - `siteName`, `tagline`, `summary`, `targetUsers`
    - `design: { direction: z.enum(DIRECTION_IDS), themeId: z.string() }`
    - `pages: { id, name, path, purpose, keyElements: string[], kind: z.enum(PAGE_KINDS), access: z.enum(PAGE_ACCESS) }[]`
    - `navigation: { header: { label, path }[], footer: { label, path }[], signIn: boolean }`
    - `contact: { address: string | null, phone: string | null, email: string | null, hours: string[] }`: the business's own details, only as the owner gave them (nullable rather than optional, as `planSchema` does for tool arguments)
    - `confidence: number`, `openDecisions: string[]`
  - In `lib/site-protocol.ts`: `type SiteContact = { address?: string; phone?: string; email?: string; hours?: string[] }` (the shape of Phase 2's `SiteFooter` `contact` prop) and `SitePlan.contact?: SiteContact`.
  - `type SitePlanInput = z.infer<typeof sitePlanSchema>`
  - In `lib/site-protocol.ts` (client-safe, because `site-plan.ts` imports `db` and Task 13's browser code needs the path rule):
    - `PAGE_PATH = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*){0,2})?$/`
    - `RESERVED_PAGE_SEGMENTS = ["api", "appx", "appx-enter", "appx-internal", "_next"] as const`
  - `MAX_HEADER_LINKS = 6`, `MAX_FOOTER_LINKS = 12`
  - `normalizeSitePlan(input: SitePlanInput, opts: { maxPages: number; locale: "en" | "ar" }): SitePlan | string`. It returns a fixable sentence for any of these, and otherwise a plan:
    - between 1 and `maxPages` pages
    - every path matches `PAGE_PATH` and its first segment isn't reserved
    - paths are unique, and exactly one page is `/`, which is `marketing` + `public`
    - `marketing` pages are `public`; `admin` pages are `owner`, with a path starting `/admin`; `app` pages are `public` or `signed-in`
    - nav links point to planned paths, within the link limits; `owner` pages never appear in the header or footer
    - page ids are slugified and unique (as mobile does)
    - an unknown `themeId` falls back to the direction's first theme, and `design.mode` comes from the chosen theme
    - the plan is saved with `collections: []`, `components: []`, `serverRoutes: []`, `locale: opts.locale`, and without `confidence` or `openDecisions`
    - `contact` keeps only the fields that are non-empty once trimmed (address at most 200 characters, phone 40, email 254, at most 7 hours lines of 80). An `email` without exactly one `@` and a dot after it is dropped. With nothing left, `contact` is unset.
  - `mergeSitePlan(projectId: string, changes: Partial<SitePlan>): Promise<SitePlan>`, which uses the same `||` jsonb merge as `mergePlan`
- Changes (Phase 2's `shell.ts`):
  - **Contact details.** `siteConfigFile` writes `contact` (only the set fields, through `literal`) when `plan.contact` has any. The root group layouts pass `contact={siteConfig.contact}` to `SiteFooter` only then, so the footer shows the address, phone, email and hours from the plan, and pages read them from `siteConfig.contact` instead of retyping them.
  - **Sitemap decision.** `sitemapPaths` lists every `public` page without a `[param]`, `marketing` or `app` (a public booking or shop page is a page people search for). `signed-in` and `owner` pages stay out, and robots still disallows them.

- [ ] **Step 1: Write the failing tests**

```ts
const ok = normalizeSitePlan(input(), { maxPages: 5, locale: "en" }) as SitePlan
expect(ok.pages.map((p) => p.path)).toEqual(["/", "/services", "/book"])
expect(ok.design.mode).toBe(DESIGN_DIRECTIONS["calm-clinical"].themes[0].mode)
expect(ok).not.toHaveProperty("confidence")
expect(ok.serverRoutes).toEqual([])
it.each(["/api/x", "/appx-enter", "//x", "/Services", "/a/b/c/d", "/blog/[slug]", "services", "/a_b"])("refuses path %s", (path) => {
  expect(typeof normalizeSitePlan(input({ extraPath: path }), { maxPages: 5, locale: "en" })).toBe("string")
})
expect(normalizeSitePlan(input({ pages: 6 }), { maxPages: 5, locale: "en" })).toMatch(/between 1 and 5/)
expect(normalizeSitePlan(input({ twoHomes: true }), opts)).toMatch(/one page at "\/"/)
expect(normalizeSitePlan(input({ headerLink: "/missing" }), opts)).toMatch(/\/missing/)
expect(normalizeSitePlan(input({ adminInHeader: true }), opts)).toMatch(/owner/)
expect(normalizeSitePlan(input({ marketingSignedIn: true }), opts)).toMatch(/public/)
expect((normalizeSitePlan(input({ themeId: "nope" }), opts) as SitePlan).design.themeId).toBe(DESIGN_DIRECTIONS["calm-clinical"].themes[0].id)
expect((normalizeSitePlan(input({ ids: ["Home", "home"] }), opts) as SitePlan).pages.map((p) => p.id)).toEqual(["home", "home-2", "book"])
expect((normalizeSitePlan(input({ contact: { address: " 12 Shore St ", phone: "", email: "not-an-email", hours: ["Mon–Fri 8–6"] } }), opts) as SitePlan).contact)
  .toEqual({ address: "12 Shore St", hours: ["Mon–Fri 8–6"] })
expect(normalizeSitePlan(input({ contact: { address: null, phone: null, email: null, hours: [] } }), opts)).not.toHaveProperty("contact")
// shell.test.ts (Phase 2's)
expect(config({ ...plan, contact: { phone: "0131 496 0000" } }).contact).toEqual({ phone: "0131 496 0000" })
expect(render(withContact, "app/(marketing)/layout.tsx", { children: "x" }).recorded.footer.contact).toEqual({ phone: "0131 496 0000" })
expect(render(plan, "app/(marketing)/layout.tsx", { children: "x" }).recorded.footer).not.toHaveProperty("contact") // no contact in the plan
expect(sitemapOf({ ...plan, pages: [...plan.pages, { ...page, path: "/shop", kind: "app", access: "public" }] })).toContain("/shop")
expect(sitemapOf({ ...plan, pages: [...plan.pages, { ...page, path: "/account", kind: "app", access: "signed-in" }] })).not.toContain("/account")
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement `site-plan.ts`.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/site-plan.ts lib/site-protocol.ts lib/generated-site/generate/shell.ts tests/agent/web/site-plan.test.ts tests/generated-site/shell.test.ts
git commit -m "feat(web): site plan schema and rules for pages, paths, navigation and contact details"
```

---

### Task 3: Credits for pages and the build allowance

**Files:**
- Modify: `lib/plans.ts` (`buildCostParts`/`buildCost` accept a site plan; `siteBuildDailyMs`)
- Modify: `lib/billing/credits.ts` (web branches in `chargeForBuild`, `refundUnfinishedBuild`; `pageLimitMessage`)
- Modify: `messages/en.json`, `messages/ar.json` (`errors.pageLimit`, `errors.pageLimitUpgrade`)
- Test: `tests/billing/site-build-cost.test.ts`, `tests/billing/site-credits.test.ts`

**Interfaces:**
- Produces (`plans.ts`):
  - `type CostPlan = Pick<AppPlan, "screens" | "pendingChanges" | "serverRoutes"> | Pick<SitePlan, "pages" | "pendingChanges" | "serverRoutes">`
  - `buildCostParts(plan: CostPlan, rows, serverRows?)` and `buildCost(...)`: the items are `"pages" in plan ? plan.pages : plan.screens`, and the return shape is unchanged (`screens` holds the page cost)
  - `siteBuildDailyMs: number` on each plan: Free `60 * 60_000`, Pro `4 * 3_600_000`
- Produces (`credits.ts`):
  - `pageLimitMessage(plan: PlanId, t?: ErrorsT): string`
  - `chargeForBuild(project, plan: AppPlan | SitePlan, userPlan, t)`: when `isSitePlan(plan)`, rows come from `sitePageCostRows`, and the limit error is `pageLimitUpgrade` with `UpgradeReason` `"screens"`
  - `refundUnfinishedBuild(buildId: string, opts: { all?: boolean } = {})`: a web project uses `sitePageCostRows`; `all: true` refunds `build.creditsCharged`, with the same `refund:<buildId>` reference, so it can never pay out twice
- Copy:
  - `pageLimit`: "The {plan, select, pro {Pro} other {Free}} plan allows {max, plural, one {# page} other {# pages}} per website." / "تتيح خطة {plan, select, pro {Pro} other {Free}} {max, plural, one {صفحة واحدة} other {# صفحات}} لكل موقع."
  - `pageLimitUpgrade`: "{limit} Upgrade to Pro to build this one, or remove some pages." / "{limit} قم بالترقية إلى Pro لبناء هذا الموقع، أو احذف بعض الصفحات."

- [ ] **Step 1: Write the failing tests**

```ts
// site-build-cost.test.ts
const plan = { pages: [page("home"), page("book")], serverRoutes: [], pendingChanges: undefined }
expect(buildCostParts(plan, [{ slug: "home", code: "x" }])).toEqual({ screens: 10, serverRoutes: 0, edit: 0 })
expect(buildCost(plan, [])).toBe(20)
expect(PLANS.free.siteBuildDailyMs).toBe(3_600_000)
// site-credits.test.ts (db mocked as in tests/server-routes/gate.test.ts; sitePageCostRows mocked)
it("charges 10 per unbuilt page of a site plan", ...)          // spendCreditParts parts[0].amount === 20 for 2 unbuilt pages
it("refuses a 6-page site on Free with the page limit", ...)   // throws PlanLimitError reason "screens", message from pageLimitUpgrade
it("refunds failed pages of a web build from site pages", ...) // sitePageCostRows called, refund = 10 for one failed page
it("refunds the whole charge with all: true, once", ...)       // second call returns 0
```

- [ ] **Step 2: Run to verify they fail.** Run `npx vitest run tests/billing --configLoader runner`. Expected: the new tests FAIL; `build-cost.test.ts` still PASSes.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/plans.ts lib/billing/credits.ts messages tests/billing
git commit -m "feat(web): pages cost and count like screens; site build allowance"
```

---

### Task 4: Web agent instructions

**Files:**
- Create: `lib/agent/web/content-rules.ts`
- Create: `lib/agent/web/instructions.ts`
- Modify: `lib/generated-site/sample-site.ts` (export `STAND_IN_NOTE`; nothing else)
- Test: `tests/agent/web/instructions.test.ts`

Read before writing the builders' rules (they teach the model current Next.js):
- `01-app/01-getting-started/05-server-and-client-components.md`
- `03-api-reference/01-directives/use-client.md`
- `03-api-reference/02-components/link.md`, `image.md`
- `01-app/01-getting-started/14-metadata-and-og-images.md`
- `03-api-reference/04-functions/generate-metadata.md`
- `03-api-reference/03-file-conventions/route-groups.md`

**Interfaces:**
- Produces (`content-rules.ts`):
  - `BANNED_PHRASES = ["lorem ipsum", "unlock your potential", "elevate your experience", "welcome to our website"] as const`
  - `BANNED_LOOKS: readonly string[]`, the §12 list verbatim
  - `REVIEW_RUBRIC = ["hierarchy", "spacing rhythm", "contrast", "consistency with the site's other pages", "copy quality", "banned looks"] as const`
- Produces (`instructions.ts`):
  - `type WebPlannerState = { status: ProjectStatus; plan: SitePlan | null; builtPages: number; assetNames: string[]; account: { plan: PlanId; credits: number }; locale: "en" | "ar" }`
  - `webPlannerInstructions(state: WebPlannerState): string`
  - `SITE_ARCHITECTURE: string`, the shared block that describes the starter-derived tree:
    - root `app/(marketing)`, `app/(app)` and `app/(admin)`
    - `components/ui` (the shadcn/ui kit, template-owned)
    - `components/sections` (the section library, template-owned), listed from `SECTION_LIBRARY` with each section's props
    - `components/<feature>/` for feature components the agent writes
    - `lib/utils.ts` (`cn`), `lib/site-config.ts` (`siteConfig` with the navigation and UI copy, generated), `lib/env.ts` (t3-env, server-only), `lib/fonts.ts`, `lib/schemas`, `lib/backend`
    - the generated layout shell: `app/layout.tsx` and the group layouts, which render the library's `SiteHeader` and `SiteFooter` from `siteConfig` (pages never render a header or footer)
    - `server/`
    - the files the agent may not edit
  - `SITE_FOUNDATION_INSTRUCTIONS`, `SITE_COMPONENT_INSTRUCTIONS`, `SITE_PAGE_INSTRUCTIONS`, `SITE_REVIEW_INSTRUCTIONS`, `SITE_FIX_INSTRUCTIONS`, all strings (no shell instructions: the shell is generated)
  - `siteFoundationPrompt(plan: SitePlan): string`
  - `siteComponentPrompt(input: { plan: SitePlan; component: SiteComponent; earlier: SiteFile[] }): string`
  - `sitePagePrompt(input: { plan: SitePlan; page: PlannedPage; components: SiteFile[]; styleReference: string | null }): string`
  - `siteFixPrompt(input: { path: string; code: string; problem: string }): string`
  - `siteReviewPrompt(input: { plan: SitePlan; page: PlannedPage; code: string; styleReference: string | null; problems: string[] }): string`
- Rules the strings must carry (the wording is the builder's call, as the spec allows):
  - **Planner:**
    - Role: a senior web designer and Next.js engineer.
    - The project flow: interview → plan → confirm, with "A question and a plan never happen in the same turn."
    - An "Interviewing before the plan" section that carries mobile's rules from `plannerInstructions` (`lib/agent/instructions.ts`, that section and "Talking with the person") in substance, so a new website opens with questions exactly as a new app does:
      - only while the current plan is "none yet"; each reply is exactly one question, with no page list, design or tool call
      - at least `MIN_INTERVIEW_REPLIES` questions and never more than `MAX_INTERVIEW_REPLIES` (from `lib/agent/first-plan-gate.ts`, interpolated, not retyped), building each on the last; report honest `confidence` and every `openDecisions` item with the first `propose_plan`
      - two or three concrete options under the question, numbered `1. `, `2. `, `3. ` each on its own line, then one line saying they can reply with a number, several such as "1 and 3", or their own words; a reply of only numbers picks those options (the parsing is `lib/interview-choices.ts`, already shared)
      - what the questions settle for a website: who the site is for, what a visitor must be able to do (book, buy, contact, sign up), which pages that needs, and the real business details still missing from the prompt (name, services, prices, location, opening hours, tone). A detailed first message is still interviewed.
      - don't ask about colours, visual style, the design direction or sign-in: the plan chooses those
      - stop and plan when they say to decide, skip the questions or just build it
      - don't call `propose_plan` or `confirm_plan` in a turn that asks a question
    - Business-site conventions: hero, social proof, clear calls to action, booking and contact.
    - SEO basics, responsive layouts, accessibility.
    - Pages: kinds, access, paths, `PLANS[plan].maxScreens` pages including account and admin pages, and the cost at 10 credits each.
    - Navigation; picking a direction from `DESIGN_DIRECTIONS` (with each direction's name, description, `suitedTo` and two font families) and one of its five themes.
    - Real business content (ask for or infer the name, services, prices, location and tone). The address, phone, email and opening hours go in `contact` only as the owner gave them, never invented.
    - `BANNED_PHRASES`, `BANNED_LOOKS`.
    - Writing in `state.locale`.
    - Data that spans other people's records goes through server routes (later) and is never `shared`.
    - After the build, changing the site by chat arrives in a coming update.
  - **Foundation:** JSON only, with `{ collections, components }`. Collections follow the mobile field rules and carry sample records for this business. Components are at most 6 `{ name (PascalCase), feature (kebab-case), purpose }`, only for UI that two or more pages share, and never re-creating a section or kit component.
  - **Component and page builders:**
    - `SITE_ARCHITECTURE`.
    - Server components by default, with `"use client"` only for state, effects or handlers.
    - `next/link` for internal links and `next/image` with `alt`; generated images use the ImageKit form from `generatedImageUrlStart()` when `isImageKitEnabled()`.
    - Colours and fonts only through the token classes (`bg-background`, `text-foreground`, `bg-primary`, `text-primary-foreground`, `border-border`, `bg-surface`, `text-muted-foreground`, …, from `SITE_COLOR_TOKENS`) and `font-display` / `font-sans`, never palette colours, hex values or `font-[…]`.
    - Mobile-first Tailwind; logical classes (`ms-`, `ps-`, `text-start`).
    - Real `button` / `a` elements with `focus-visible:` styles and at least 44 px targets; no fixed width over 360 px below `sm:`.
    - One `h1` per page with no skipped levels; components never render an `h1`.
    - Marketing pages export `metadata` with `title`, `description` and `openGraph`.
    - Named exports for components, a default export for pages; strict TypeScript, no `any`.
    - Imports only from the allowed packages and existing `@/` modules; never import `lib/env.ts` or `server/` from a client component.
    - Code must pass `biome check` and `tsc --noEmit`.
    - **Nothing from the sample site carries over.** The sample clinic's quotes, people (names, roles, photos), credentials and qualifications, address, phone, email and prices are stand-ins (`lib/generated-site/sample-copy.ts` says so) and never appear in a real site. Contact details come from `siteConfig.contact`. Where the owner hasn't given a detail, the page leaves it out and doesn't invent one.
    - **Testimonials only with real quotes.** `Testimonials` is used only with quotes the owner supplied, in the plan or the chat, attributed as they gave them. Otherwise the section is omitted, with no stand-in quotes or "what our clients say" placeholder. The same goes for `Team` without real people.
    - A page that holds copy the model wrote in place of the owner's (a service description, an FAQ answer) keeps Phase 2's stand-in note (`STAND_IN_NOTE` in `sample-site.ts`, "Sample content: … is a stand-in. Replace each with the business's own, or remove the section.") above its copy, so whoever edits it next knows.
    - A `signed-in` page exports `metadata` with `robots: { index: false, follow: false }` (the `(admin)` layout already does this for owner pages).
    - Reply with only the file.
  - **Review:** score the code against `REVIEW_RUBRIC` and answer JSON `{ "fixes": string[] }` with at most 6 concrete, code-level fixes, or `[]`.
  - **Fix:** rewrite the complete file so the given error goes away, keeping everything else.

- [ ] **Step 1: Write the failing tests**

```ts
const text = webPlannerInstructions(state({ plan: null, account: { plan: "free", credits: 100 } }))
for (const id of DIRECTION_IDS) expect(text).toContain(DESIGN_DIRECTIONS[id].name)
expect(text).toContain("5 pages")
for (const phrase of ["Unlock your potential", "Elevate your experience", "Welcome to our website"]) expect(text).toContain(phrase)
expect(text).not.toMatch(/React Native|Expo/)
expect(webPlannerInstructions(state({ locale: "ar" }))).toMatch(/Arabic/)
// interview-first, as mobile
expect(text).toContain("Interviewing before the plan")
expect(text).toContain(`at least ${MIN_INTERVIEW_REPLIES}`); expect(text).toContain(String(MAX_INTERVIEW_REPLIES))
for (const must of ['"1. "', "reply with a number", "exactly one question", "Don't call `propose_plan` or `confirm_plan` in a turn where you ask a question", "opening hours"]) expect(text).toContain(must)
expect(webPlannerInstructions(state({ plan: sitePlanFixture() }))).toContain("Once a plan is on screen")
for (const s of [SITE_COMPONENT_INSTRUCTIONS, SITE_PAGE_INSTRUCTIONS]) {
  for (const must of ['"use client"', "next/link", "next/image", "lib/site-config.ts", "lib/env.ts", "components/ui", "biome check", "focus-visible"]) expect(s).toContain(must)
}
expect(SITE_PAGE_INSTRUCTIONS).toContain("openGraph")
for (const must of ["Testimonials", "quotes the owner supplied", "omitted", STAND_IN_NOTE, "siteConfig.contact", "index: false"]) expect(SITE_PAGE_INSTRUCTIONS).toContain(must) // STAND_IN_NOTE exported from sample-site.ts and interpolated, not retyped
expect(SITE_PAGE_INSTRUCTIONS).toMatch(/never appear in a real site/)
expect(sitePagePrompt({ plan, page: plan.pages[1], components: [], styleReference: null })).not.toMatch(/Example Lane|EX0 0EX/) // no sample-site copy reaches the prompt
expect(webPlannerInstructions(state({ plan: null }))).toMatch(/never invented/)
expect(SITE_REVIEW_INSTRUCTIONS).toContain('"fixes"')
expect(sitePagePrompt({ plan, page: plan.pages[1], components: [], styleReference: null })).toContain(plan.pages[1].path)
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement both files.**
- [ ] **Step 4: Run** `npx vitest run tests/agent/web tests/mobile-guard --configLoader runner`. Expected: PASS, with the mobile snapshots unchanged.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/content-rules.ts lib/agent/web/instructions.ts lib/generated-site/sample-site.ts tests/agent/web/instructions.test.ts
git commit -m "feat(web): web planner and site builder instructions"
```

---

### Task 5: The web planner

**Files:**
- Create: `lib/agent/planner-run.ts` (a move from `lib/agent/planner.ts`, no behaviour change)
- Modify: `lib/agent/planner.ts` (import the moved functions; nothing else)
- Create: `lib/agent/web/planner.ts`
- Modify: `lib/agent/web/site-plan.ts` (`sitePlanTitle`)
- Modify: `app/api/projects/[projectId]/route.ts` (`PATCH`: one web branch for the name; nothing else)
- Modify: `messages/en.json`, `messages/ar.json` (`agentMessages.sitePlanProposed`)
- Test: `tests/agent/web/planner.test.ts`, `tests/web-projects/site-rename.test.ts`

**Interfaces:**
- Produces (`planner-run.ts`):
  - `streamAgentRun<C extends { confirmed: boolean; changes: unknown; proposedPlan: unknown }>(agent: Agent<C>, projectRun: ProjectRun, context: C, input: AgentInputItem[], before: string, signal: AbortSignal, opts: { maxTurns: number; toolStatus: Record<string, StatusKey> }): Promise<{ text: string; leaked: string | null; toolRan: boolean; stopped: boolean }>`: `streamPlannerRun`'s body, with the agent and `TOOL_STATUS` passed in
  - `toInputItems` (which turns a number-only reply into the option text with `expandNumberReply` from `lib/interview-choices.ts`), `leakedCallNudge`, `declinesInterview`, and the `RawChunk` type, all moved unchanged
- Produces (`lib/agent/web/planner.ts`):
  - `type WebPlannerContext = WebPlannerState & { project; projectId; run: ProjectRun; pageRows: { slug: string; code: string | null }[]; proposedPlan: SitePlan | null; confirmed: boolean; changes: null; priorAssistantReplies: number; latestUserMessage: string; interviewBlocked: boolean; turnStartedAt: number }`
  - `webPlannerTools(): Tool<WebPlannerContext>[]`, in this order: `propose_plan`, `confirm_plan`, `update_app`, `set_theme`, `setup_backend`, `request_backend`
  - `runWebPlannerTurn(projectRun, project, assetNames, account): Promise<{ confirmed: boolean; plan: SitePlan | null; changes: null }>`. It has the same flow as `runPlannerTurn`: thread of unhandled messages (reading `site_plan` as the message's plan), hard stop, one retry on a leaked call, `turnReply`. The reply is saved with `sitePlan: ctx.proposedPlan` and emitted as `site-message`. `planProposed` uses the new `sitePlanProposed` copy: "Here's the plan for your site. Confirm it to start building, or tell me what to change." / "هذه خطة موقعك. أكّدها لبدء البناء، أو أخبرني بما تريد تغييره."
- Tool behaviour:
  - `propose_plan`:
    - Refuses while building.
    - Refuses when `builtPages > 0`: "The site is already built. Changing it by chat arrives in a coming update."
    - Applies `firstPlanGate` with `declinesInterview`.
    - When there are more than `maxScreens` pages: Free emits `{ type: "upgrade", reason: "screens" }` and the answer uses `pageLimitMessage`.
    - Runs `normalizeSitePlan`, keeps `buildSteps` unset, saves `plan` and `status: "planning"`, and emits `site-plan`.
    - **Names the project from the plan.** Mobile never does this (no planner or `lib/agent` code writes `projects.title`; a mobile project keeps the name `projectNameFromPrompt` gave it, and a site prompt usually gives "Website App"), so it's web-only. In the same update, unless `project.titleByOwner`, it sets `title: sitePlanTitle(plan)` when that is non-null and differs from the current title, and then emits `{ type: "project-title", title }`. Each revised plan renames again; `confirm_plan` doesn't (the plan it confirms was already proposed).
  - `sitePlanTitle(plan: Pick<SitePlan, "siteName">): string | null` (in `site-plan.ts`, pure): `siteName` trimmed, inner whitespace collapsed, cut to `MAX_PROJECT_NAME_LENGTH` (from `lib/projects.ts`) and trimmed again; `null` when empty.
  - **Rename route, web branch.** `PATCH` keeps every check. Where it writes, `isWebPlatform(project.platform)` sets `{ title: name, titleByOwner: true }` and leaves `plan` alone (the site's own name is site content; Phase 4 changes it by chat). The mobile write is the same line as today, which Task 0's rename snapshot pins.
  - `confirm_plan`: the same as mobile, with `buildCost(plan, pageRows)` for the credit check.
  - `set_theme({ direction: DirectionId | null, themeId: string | null })`:
    - Validates the theme against `DESIGN_DIRECTIONS[direction ?? plan.design.direction].themes`, and runs `mergeSitePlan({ design })`.
    - When `plan.buildSteps?.shell` (the generated files exist), it calls `putSiteFiles(generatedSiteFiles(next))` and then `getSiteRunner().sync(...)`.
    - Emits `site-plan` and answers "Done. The whole site now uses this theme."
  - `update_app`, `setup_backend` and `request_backend` answer `WEB_NOT_YET = "This isn't available for websites yet. Tell the person it arrives in a coming update."`. Their schemas are minimal `{ request: string }`. Later phases replace these answers: Phase 4 enables `update_app`, Phase 5 `setup_backend` and `request_backend`, and Phase 7 adds `register_service`, `read_service_notes`, `add_service_lesson` and the research tools. `SitePlan.serverRoutes` is always `[]` in this phase.

- [ ] **Step 1: Write the failing tests** (mock `@openai/agents`, `@/db` and the stores as `tests/agent/planner-tools.test.ts` does)

```ts
expect(names(webPlannerTools())).toEqual(["propose_plan", "confirm_plan", "update_app", "set_theme", "setup_backend", "request_backend"])
it("saves a valid plan and emits site-plan", ...)            // db.update called with status "planning"; run.emit({ type: "site-plan", plan }) with plan.locale from ctx
it("refuses six pages on Free and opens the upgrade popup", ...) // result starts "Plan not saved:", emit({ type: "upgrade", reason: "screens" })
it("refuses before the interview is done", ...)              // priorAssistantReplies: 0, no db write
it("asks first on a new website instead of planning", ...)  // runWebPlannerTurn on a thread of one user message, "a site for my physiotherapy clinic"; the scripted model calls propose_plan, then writes a question with "1. … 2. … 3. …":
  // the tool answer starts "Plan not saved. Ask exactly one question now."; no projects update with a plan; no site-plan or project-title event;
  // the saved site-message has plan null and chatPieces(content, true) contains a "choices" piece
it("plans at once when the person says to just build it", ...) // latestUserMessage "just build it" → plan saved on the first turn
it("reads a number reply as the option", ...)                   // thread: assistant question with "1. Online booking\n2. Phone only", user "1" → the model's input has "Online booking"
it("names the project from the plan's site name", ...)          // titleByOwner false, title "Website App", siteName "  Physio   Clinic " → update sets title "Physio Clinic"; emit({ type: "project-title", title: "Physio Clinic" })
it("keeps a name the owner chose", ...)                         // titleByOwner true → update has no title; no project-title event
expect(sitePlanTitle({ siteName: "x".repeat(100) })).toHaveLength(MAX_PROJECT_NAME_LENGTH)
expect(sitePlanTitle({ siteName: "   " })).toBeNull()
// site-rename.test.ts (mocks as Task 0's project-rename test)
it("renaming a website sets titleByOwner and leaves the plan", ...) // sets === [{ title: "My Clinic", titleByOwner: true }]
it("refuses once pages are built", ...)                       // builtPages: 1 → "already built"
it("checks credits with page costs on confirm", ...)          // credits 10, 2 unbuilt pages → "Not started:" and upgrade "credits"
it("set_theme refuses a theme of another direction", ...)
it("set_theme rewrites generated files once the shell step has written them", ...) // putSiteFiles and runner.sync called; not called before buildSteps.shell
// planner-run move: tests/agent/*.test.ts and tests/mobile-guard still pass unchanged
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Move the stream loop into `planner-run.ts`.** Run `npx vitest run tests/agent tests/mobile-guard --configLoader runner`. Expected: every existing test PASSes, including Task 0's `planner-turn` snapshot with 0 written, before any web code is written.
- [ ] **Step 4: Implement `lib/agent/web/planner.ts`, `sitePlanTitle`, the rename branch and the message copy.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` before the route.
- [ ] **Step 5: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS, with Task 0's `project-rename` snapshot unchanged.
- [ ] **Step 6: Commit**

```bash
git add lib/agent/planner-run.ts lib/agent/planner.ts lib/agent/web/planner.ts lib/agent/web/site-plan.ts app/api/projects/[projectId]/route.ts messages tests/agent/web/planner.test.ts tests/web-projects/site-rename.test.ts
git commit -m "feat(web): web planner turn with page plans and direction themes"
```

---

### Task 6: Branch the agent route, the build chain and the worker by platform

**Files:**
- Modify: `app/api/projects/[projectId]/agent/route.ts` (remove its `mobileOnly` call; branch in `respond` and `confirm`)
- Modify: `lib/agent/builds.ts` (`startBuild(project, plan: AppPlan | SitePlan, …)` web branch; `failBuild` web branch)
- Modify: `app/api/jobs/build-step/route.ts` (remove `mobileOnly`; branch to `runSiteBuildStep`)
- Create: `lib/agent/web/build-step.ts` with only `runSiteBuildStep` throwing `"not implemented"` (Task 12 fills it in)
- Modify: `tests/web-projects/guard.test.ts` (take both routes out of `MOBILE_ONLY_ROUTES`; assert each contains `isWebPlatform(`)
- Modify: `messages/en.json`, `messages/ar.json` (`agentMessages.onItSite`, `status.preparingSite`)
- Test: `tests/agent/web/branching.test.ts`

Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` before editing either route.

**Interfaces:**
- Consumes: `runWebPlannerTurn` (Task 5), `prepareSitePages`, `failWaitingSitePages`, `toProjectPage`, `ensureSiteBuild` (Task 1), `listSiteFiles`.
- Changes:
  - **Agent route:** `respond()` calls `isWebPlatform(project.platform) ? runWebPlannerTurn : runPlannerTurn`, and `applyAppChanges` only runs when `changes` is set.
  - **Confirm path:** a site plan gets `onItSite`: "On it! I'll build the {count, plural, one {# page} other {# pages}} one at a time, starting with {name}." / "حاضر! سأبني {count, plural, one {صفحة واحدة} other {# صفحات}} واحدة تلو الأخرى، بدءًا بـ{name}."
  - **`startBuild`, when `isSitePlan(plan)`:**
    - emits `statusEvent("preparingSite", { count: plan.pages.length })`
    - calls `prepareSitePages` and `ensureSiteBuild(build.id)`
    - sets the status to `"building"`
    - emits `pages`, with each page's code taken from `site_files`
    - leaves screens and server routes alone
  - **`failBuild`, for a web project:** calls `failWaitingSitePages` and emits `page` events instead of screen ones (it reads `projects.platform` next to `chatLanguage`).
  - **Worker:** `const more = isWebPlatform(project.platform) ? await runSiteBuildStep(log, project) : await runBuildStep(log, project)`.
- Copy: `status.preparingSite`: "Getting {count, plural, one {# page} other {# pages}} ready to build" / "جارٍ تجهيز {count, plural, one {صفحة واحدة} other {# صفحات}} للبناء".

- [ ] **Step 1: Write the failing tests** (mock `@/db` with the chain helper from `tests/agent/follow-build.test.ts`, and mock both planners and the stores)

```ts
it("sends a web project's message to the web planner only", ...)    // POST action "message" → runWebPlannerTurn called, runPlannerTurn not
it("sends a mobile project's message to the mobile planner only", ...)
it("confirms a site plan with the page wording", ...)                // reply content from onItSite with count 3, name "Home"
it("startBuild prepares pages for a site plan and never touches screens", ...) // prepareSitePages + ensureSiteBuild called; prepareScreens not; emits { type: "pages" }
it("failBuild fails waiting pages of a web build and emits page events", ...)
it("the worker runs runSiteBuildStep for a web project", ...)
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement the branches and the copy.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS, including `tests/web-projects/guard.test.ts` and the mobile guard.
- [ ] **Step 5: Commit**

```bash
git add app/api/projects/[projectId]/agent/route.ts app/api/jobs/build-step/route.ts lib/agent/builds.ts lib/agent/web/build-step.ts messages tests
git commit -m "feat(web): agent route, builds and worker branch once for websites"
```

---

### Task 7: The site file validator

**Files:**
- Create: `lib/agent/web/validate-site-file.ts`
- Modify: `lib/generated-site/packages.ts` (add `SITE_TOOLING_PACKAGES`)
- Modify: `lib/generated-site/sections.ts` (add `SITE_UI_KIT_FILES`, derived from Phase 2's `UI_KIT` entries' `file`)
- Test: `tests/agent/web/validate-site-file.test.ts`

**Interfaces:**
- Consumes: `GENERATED_SITE_PATHS`, `generatedSiteFiles`, `TEMPLATE_OWNED`, `isSafeSitePath`, `SITE_ALLOWED_PACKAGES`, `SECTION_LIBRARY`, `UI_KIT`, `pageFilePath`, `siteComponentPath`, `BANNED_PHRASES`, and Phase 2's `literalColorProblems`, `physicalClassProblems` and `bannedLookProblems` from `lib/generated-site/token-check.ts` (imported, not re-implemented). Parse with `@babel/parser` (`jsx`, `typescript`) and walk the AST with a recursive visitor, as `lib/element-source.ts` does.
- Produces:
  - `SITE_TOOLING_PACKAGES: readonly string[]`: the dev tools in `site-template/package.json` (Biome, TypeScript, Vitest, `@types/*`, Tailwind's build packages). These can't be imported, except `vitest` in `*.test.ts`.
  - `SITE_UI_KIT_FILES: readonly string[]`: every file in `site-template/components/ui/`, kept equal to the directory by a test.
  - `type SiteFileKind = "page" | "component"`
  - `siteFileKind(path: string, plan: SitePlan): SiteFileKind | null`. It returns `null` when the agent may not write the path at all.
  - `packageOf(source: string): string`, e.g. `"next/link"` → `"next"`, `"@radix-ui/react-slot/x"` → `"@radix-ui/react-slot"`
  - `siteFileCheck(file: SiteFile, ctx: { plan: SitePlan; existing: SiteFile[] }): { fatal: string[]; style: string[] }`
  - `siteFileProblems(file, ctx): string[]` = `[...fatal, ...style]` (the contract signature)
  - `scannedForTokens(path: string): boolean`: whether a whole-tree token scan reads the file (false for `lib/site-config.ts`, `lib/backend/seed*` and `lib/schemas/**`)
- **Fatal** (the file is never saved):
  - the path isn't the agent's (`siteFileKind === null`, or the path is generated, which covers the layout shell, or template-owned)
  - it doesn't parse
  - a page has no default export, or a component has no named export of its PascalCase name
  - a bare import isn't in `SITE_ALLOWED_PACKAGES` minus tooling
  - a `node:` import
  - an `@/` import that resolves to no file among `existing`, `generatedSiteFiles(plan)`, `SECTION_LIBRARY[].file`, `SITE_UI_KIT_FILES` and `lib/utils.ts` (trying `.ts`, `.tsx` and `/index.ts(x)`)
  - a relative import
  - a `"use client"` file that imports `server-only`, `@/server/…` or `@/lib/env`
- **Style** (one rewrite, then passed on to the design review):
  - **Where the token checks look.** `literalColorProblems`, `physicalClassProblems` and `bannedLookProblems` run only on class and style text: string and template-literal values of `className` and `style` JSX attributes, and the string arguments of `cn(`, `clsx(` and `cva(`. They never run on prose, so a page saying "call #123" or "the left entrance" passes. When a whole tree is scanned (Task 10's gate summary, the design review's problems), the generated data files `lib/site-config.ts`, `lib/backend/seed*` and `lib/schemas/**` are skipped, because their copy and sample records aren't classes. Each hit reads "<line>: <match>", as `token-check.ts` reports it.
  - **Literal colours** (`literalColorProblems`): hex, `rgb(`, `hsl(`, `oklch(`, or a Tailwind palette class such as `bg-blue-500`, `text-white`, `from-violet-400`, `bg-[#…]`.
  - **Physical sides, which break the Arabic (RTL) layout** (`physicalClassProblems`): `ml-`/`mr-`/`pl-`/`pr-`, `left-`/`right-`, `text-left`/`text-right`, `rounded-l`/`-r`, `border-l`/`-r`, `space-x-`, `divide-x`, `float-left`/`-right`. The sentence names the logical class to use (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`, `text-start`, `rounded-s`, `border-s`, `gap-x-`).
  - **Pricing badge.** A `Pricing` whose `tiers` has `highlighted: true` (in the JSX or in a `const` in the same file) without a `highlightLabel` prop ("A highlighted tier needs highlightLabel, such as "Most popular", or no badge shows."). Phase 2's `SECTION_LIBRARY` entry says the same.
  - **Search indexing.** A page whose plan access is `signed-in` and whose `metadata` lacks `robots: { index: false, follow: false }`.
  - **Fonts:** `font-[…]`, `fontFamily`, or a `next/font` import.
  - **Headings:** a page with zero or several `h1`s (a library hero counts as its `h1`), a skipped heading level in source order, or a component with an `h1`.
  - **Images:** an `img` or `Image` without `alt`.
  - **Metadata:** a marketing page without `export const metadata` (or `generateMetadata`) containing `title`, `description` and `openGraph`, or a marketing page marked `"use client"`.
  - **Interactive elements:**
    - `onClick` on anything but `button`, `a`, `Link` or a capitalised component
    - an `a` without `href`, or an `a` with an internal `href` (use `Link`)
    - `outline-none` without a `focus-visible:` class in the same `className`
    - a `button`, `a` or `Link` whose `className` has `h-N` with N < 11 and no `min-h-11`
  - **Fixed widths:** a `w-[Npx]`/`min-w-[Npx]` with N > 360, or `w-N` with N ≥ 96, without a breakpoint prefix; `style` widths over 360.
  - **Banned looks and copy:** `bannedLookProblems` (`backdrop-blur`, gradients, gradient text, fixed widths over 360 px); emoji (`\p{Extended_Pictographic}`) in JSX text; any of `BANNED_PHRASES` (case-insensitive).
  - **Types:** `: any`, `as any` or `<any>`.

- [ ] **Step 1: Write the failing tests** (small fixtures built from `sitePlanFixture()`)

```ts
const ctx = { plan, existing: [] }
expect(siteFileProblems(goodMarketingPage, ctx)).toEqual([])
expect(siteFileCheck({ path: "app/globals.css", content: "x" }, ctx).fatal[0]).toMatch(/can't edit/)
expect(siteFileCheck({ path: "proxy.ts", content: "x" }, ctx).fatal).not.toEqual([])
expect(siteFileCheck(page(`import fs from "node:fs"`), ctx).fatal[0]).toMatch(/node:fs/)
expect(siteFileCheck(page(`import x from "left-pad"`), ctx).fatal[0]).toMatch(/left-pad/)
expect(siteFileCheck(page(`import { z } from "zod"`), ctx).fatal).toEqual([])
expect(siteFileCheck(clientComponent(`import { env } from "@/lib/env"`), ctx).fatal[0]).toMatch(/client/)
expect(siteFileCheck(page(`import { Hero } from "@/components/sections/nope"`), ctx).fatal[0]).toMatch(/doesn't exist/)
expect(siteFileCheck(page(`<div className="bg-blue-500" />`), ctx).style[0]).toMatch(/token/)
expect(siteFileCheck(page(`<h1>A</h1><h1>B</h1>`), ctx).style.join()).toMatch(/one h1/)
expect(siteFileCheck(page(`<h1>A</h1><h3>B</h3>`), ctx).style.join()).toMatch(/skips/)
expect(siteFileCheck(page(`<Image src="/a.jpg" width={1} height={1} />`), ctx).style.join()).toMatch(/alt/)
expect(siteFileCheck(marketingPageWithoutOpenGraph, ctx).style.join()).toMatch(/openGraph/)
expect(siteFileCheck(page(`<div onClick={f}>x</div>`), ctx).style.join()).toMatch(/button/)
expect(siteFileCheck(page(`<div className="w-[720px]" />`), ctx).style.join()).toMatch(/360/)
expect(siteFileCheck(page(`<div className="md:w-[720px]" />`), ctx).style).toEqual([])
expect(siteFileCheck(page(`<p>Unlock your potential 🚀</p>`), ctx).style).toHaveLength(2)
expect(siteFileCheck(page(`<div className="backdrop-blur-md" />`), ctx).style.join()).toMatch(/glass/)
expect(siteFileCheck(page(`<div className="ml-4 text-left" />`), ctx).style.join()).toMatch(/ms-4/)        // RTL: physical sides
expect(siteFileCheck(page(`<div className={cn("pr-2", x)} />`), ctx).style.join()).toMatch(/pe-/)
expect(siteFileCheck(page(`<p>Call #123, the left entrance, bg-blue-500 in our brochure</p>`), ctx).style).toEqual([]) // prose isn't checked
expect(siteFileCheck(page(`<Pricing title="Plans" tiers={[{ ...tier, highlighted: true }]} />`), ctx).style.join()).toMatch(/highlightLabel/)
expect(siteFileCheck(page(`<Pricing title="Plans" highlightLabel="Most popular" tiers={[{ ...tier, highlighted: true }]} />`), ctx).style).toEqual([])
expect(siteFileCheck(signedInPage(`export const metadata = { title: "Account" }`), ctx).style.join()).toMatch(/index: false/)
expect(siteFileCheck(signedInPage(`export const metadata = { title: "Account", robots: { index: false, follow: false } }`), ctx).style).toEqual([])
```

Add `scannedForTokens(path: string): boolean` (false for `lib/site-config.ts`, `lib/backend/seed*` and `lib/schemas/**`) and test it with those three paths and one page:

```ts
for (const p of ["lib/site-config.ts", "lib/backend/seed.ts", "lib/schemas/booking.ts"]) expect(scannedForTokens(p)).toBe(false)
expect(scannedForTokens("app/(marketing)/page.tsx")).toBe(true)
expect(packageOf("@radix-ui/react-slot/dist")).toBe("@radix-ui/react-slot")
expect([...SITE_UI_KIT_FILES].sort()).toEqual(readdirSync("site-template/components/ui").map((f) => `components/ui/${f}`).sort())
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement.** Each problem is a sentence that says what to do instead, as `validate-screen.ts` phrases them.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/validate-site-file.ts lib/generated-site/packages.ts lib/generated-site/sections.ts tests/agent/web/validate-site-file.test.ts
git commit -m "feat(web): site file validator for tokens, headings, imports and paths"
```

---

### Task 8: Retiring stale files when the shell is written

The layout shell itself is Phase 2's (`siteShellFiles` inside `generatedSiteFiles`: `app/layout.tsx`, the group layouts with `SiteHeader`/`SiteFooter`, `lib/site-config.ts` with the navigation, the boundary and SEO files). This task only works out which stored files the shell step deletes.

**Files:**
- Create: `lib/generated-site/stale.ts`
- Test: `tests/generated-site/stale.test.ts`

**Interfaces:**
- Consumes: `generatedSiteFiles`, `GENERATED_SITE_PATHS` (Phase 2), `TEMPLATE_OWNED`, `pageFilePath`, `siteComponentPath`.
- Produces: `staleSitePaths(files: SiteFile[], plan: SitePlan): string[]`: stored paths that aren't generated (`GENERATED_SITE_PATHS`), aren't a planned page's `pageFilePath` or a planned component's `siteComponentPath`, and aren't under `public/`. This removes the sample site's unplanned pages and components, and Phase 1's `components/site-header.tsx` / `site-footer.tsx` on projects created before Phase 2.

- [ ] **Step 1: Write the failing tests**

```ts
const stored = [...sampleSiteFiles("X"), { path: "components/site-header.tsx", content: "" }] // Phase 2's sample plus a Phase 1 leftover
expect(staleSitePaths(stored, plan)).toEqual(expect.arrayContaining(["app/(marketing)/about/page.tsx", "app/(marketing)/book/page.tsx", "components/booking/booking-form.tsx", "components/site-header.tsx"]))
for (const kept of ["app/layout.tsx", "app/(marketing)/page.tsx", "app/(marketing)/services/page.tsx", "lib/site-config.ts"]) expect(staleSitePaths(stored, plan)).not.toContain(kept)
expect(staleSitePaths([{ path: "public/logo.svg", content: "<svg/>" }], plan)).toEqual([])
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/generated-site/stale.ts tests/generated-site/stale.test.ts
git commit -m "feat(web): find stored site files the plan no longer has"
```

---

### Task 9: Build access to the VM: `openForBuild`, `request`, `exec`

**Files:**
- Modify: `lib/site-sandbox/runner.ts`, `lib/site-sandbox/vercel-site-runner.ts`, `lib/site-sandbox/state.ts` (`addBuildUsage`)
- Modify: `site-template/appx/launcher.mjs` and `launch-config.mjs` (`DEV_LOG_PATH`; tee the child's output to it, truncated at each start)
- Create: `site-template/appx/read-files.mjs`
- Modify: `site-template/next.config.ts` (`distDir: process.env.APPX_DIST_DIR || ".next"`). ImageKit images already work: Phase 2's `next.config.ts` builds `images.remotePatterns` from the generated `lib/site-hosts.json`, and Phase 2's `vitest.config.ts` already sets `passWithNoTests`.
- Test: `tests/site-sandbox/site-runner-build.test.ts`, `tests/site-sandbox/launch-config.test.ts` (extend)

Read first: `03-api-reference/05-config/01-next-config-js/distDir.md`.

**Interfaces:**
- Produces (`runner.ts`):

```ts
export interface SiteRunner {
  open(...): Promise<SitePreviewStatus>            // unchanged
  sync(...): Promise<boolean>; stop(...): Promise<void>
  openForBuild(input: { projectId: string; userId: number }): Promise<"running" | "starting" | "unavailable">
  request(projectId: string, path: string, init?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }): Promise<{ status: number; headers: Record<string, string>; body: string }>
  exec(projectId: string, cmd: SiteExecCommand, args: string[], timeoutMs: number): Promise<{ exitCode: number; stdout: string; stderr: string }>
}
export const SITE_EXEC_COMMANDS = ["node", "node_modules/.bin/biome", "node_modules/.bin/tsc", "node_modules/.bin/vitest", "env", "rm", "tail", "wc"] as const
export type SiteExecCommand = (typeof SITE_EXEC_COMMANDS)[number]
export const SITE_BUILD_LIMITS = { requestTimeoutMs: 30_000, maxBodyBytes: 200_000, maxOutputBytes: 64_000 }
export class SiteNotRunningError extends Error {}
```

- `SiteRunnerDeps` gains `userPlan(userId: number): Promise<PlanId>`. `SiteSandboxSdk`'s handle gains `runCommand(params: { cmd: string; args: string[]; cwd: string; env?: Record<string, string>; signal?: AbortSignal }): Promise<{ exitCode: number; stdout(): Promise<string>; stderr(): Promise<string> }>` (the non-detached form of `@vercel/sandbox`).
- `openForBuild`:
  - Running and healthy → `"running"`. When `deadline − now < extendWhenMs`, extend by `extendByMs`, charged only to the project's build usage (`addBuildUsage`), and skip the extension once that is over `PLANS[userPlan].siteBuildDailyMs`.
  - Not running → `claimStart`. On losing the claim, return `"starting"`. At the platform ceiling, release the claim and return `"starting"`. Charge `sessionMs` to build usage; over the allowance, refund, release and return `"unavailable"`. Otherwise start exactly as `open` does (same self-check and refusal rules) and return `"starting"`.
- **Fresh hosts at every start.** `open` and `openForBuild` both write `lib/site-hosts.json` from `siteHostsFile()`, built from the current AppxPrompt env, into the files they hand the VM, over the stored copy, before the launcher starts. It's also put back into `site_files` when it differs. The stored copy may come from an earlier `NEXT_PUBLIC_APP_URL` or ImageKit endpoint, and the CSP, `connect-src` and `images.remotePatterns` are built from it. Phase 6 does the same at publish, with loopback hosts refused.
  - `webProjectsEnabled()` off → `"unavailable"`.
- `request`:
  - Throws `TypeError` unless `path` starts with exactly one `/` and has no `\` or control characters.
  - Throws `SiteNotRunningError` without a running VM.
  - Fetches `${domain}${path}` with `x-appxprompt-internal: <siteInternalSecret(projectId)>` (which Phase 1's `proxy.ts` lets through to any path) and `cookie: appx_preview=<createSitePreviewToken(projectId, row.userId)>` (so owner-only pages render as they do for the owner), `redirect: "manual"`, and a timeout of `requestTimeoutMs`. Caller-supplied `headers` can't override either.
  - Truncates the body to `maxBodyBytes` and lowercases the header names.
- `exec`:
  - Throws `SiteNotRunningError` without a VM.
  - Runs with `cwd: "/vercel/sandbox/site"` and `signal: AbortSignal.timeout(timeoutMs)`.
  - Keeps the last `maxOutputBytes` of `stdout` and `stderr`.
  - A timeout returns `exitCode: 124` and `stderr` "timed out after Ns".
- Launcher: `DEV_LOG_PATH = "/tmp/appx-dev.log"`. The child's stdout and stderr are piped to the parent and appended to the log; the log still never contains env values (the launcher prints none).
- `read-files.mjs`: `node appx/read-files.mjs <paths…>` prints `JSON.stringify({ [path]: content })` for paths that pass the same rules as `isSafeSitePath` and exist. It reads nothing outside the site.

- [ ] **Step 1: Write the failing tests** (fake SDK and store from `tests/site-sandbox/site-runner.test.ts`)

```ts
it("starts a VM for a build on the build allowance, not the preview allowance", ...) // preview usage unchanged; build usage = sessionMs
it("answers unavailable when today's build allowance is used up, and refunds", ...)
it("answers starting at the platform ceiling without charging", ...)
it("extends a running VM for a build charging only build usage", ...)
it.each(["@evil.com", "//evil.com", "https://evil.com", "", "/\\x", "/a\nb"])("request refuses path %j before fetching", async (p) => {
  await expect(runner.request(A, p)).rejects.toThrow(TypeError); expect(fetchCalls).toHaveLength(0)
})
it("request sends this project's internal header and preview cookie and does not follow redirects", ...) // header x-appxprompt-internal === siteInternalSecret(A); verifyPreviewToken(cookie) true; init.redirect === "manual"
it("request throws SiteNotRunningError with no VM", ...)
it("exec runs in the site folder and caps output", ...)   // cwd "/vercel/sandbox/site"; stdout length ≤ 64_000
it("exec reports a timeout as exit code 124", ...)
it("writes lib/site-hosts.json from the current env at every start", ...) // stored {"frameAncestors":["https://old.example"]}, NEXT_PUBLIC_APP_URL https://appxprompt.com → the files written to the VM before the launcher hold frameAncestors ["https://appxprompt.com"]; site_files updated once; same for open and openForBuild
// launch-config.test.ts
expect(DEV_LOG_PATH).toBe("/tmp/appx-dev.log")
```

- [ ] **Step 2: Run to verify it fails.** Run `npx vitest run tests/site-sandbox --configLoader runner`. Expected: FAIL.
- [ ] **Step 3: Implement the runner, the state and the template changes.** Wire `userPlan` in `createProductionSiteRunner()` from `users.plan`.
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS.
- [ ] **Step 5: Rebuild the template snapshot.** Run `node scripts/build-site-template.mjs`. Expected: a new `SITE_TEMPLATE_SNAPSHOT_ID=snap_…` (put it in `.env`). In that sandbox, `node_modules/.bin/biome --version`, `node_modules/.bin/tsc --version` (7.x) and `node_modules/.bin/vitest --version` all answer.
- [ ] **Step 6: Commit**

```bash
git add lib/site-sandbox site-template tests/site-sandbox
git commit -m "feat(web): build access to the site VM with its own daily allowance"
```

---

### Task 10: Page check and quality gate

**Files:**
- Create: `lib/agent/web/tool-output.ts`, `lib/agent/web/page-check.ts`, `lib/agent/web/quality-gate.ts`
- Test: `tests/agent/web/page-check.test.ts`, `tests/agent/web/quality-gate.test.ts`

Read first: `01-app/01-getting-started/10-error-handling.md` (what an error page looks like in dev).

**Interfaces:**
- Produces (`tool-output.ts`): `cleanToolOutput(text: string, max = 4000): string`. It strips ANSI escape codes, applies `redactKeys(text).text`, and keeps the last `max` characters.
- Produces (`page-check.ts`):
  - `type PageCheck = { ok: true } | { ok: false; problem: string }`
  - `DEV_ERROR_LINE = /^\s*(?:⨯|Error:|Failed to compile|Module not found|Type error)/m`
  - `pageCheckProblem(response: { status: number; body: string }, devOutput: string): string | null`. It returns a problem for:
    - a status other than 200
    - a body containing `id="__next_error__"`
    - a `DEV_ERROR_LINE` match in the new dev output
  - `createPageChecker(runner: Pick<SiteRunner, "request" | "exec">): (projectId: string, path: string) => Promise<PageCheck>`:
    1. `wc -c /tmp/appx-dev.log` gives the size before the request.
    2. Make `request(path)`.
    3. Read `tail -c +<size+1> /tmp/appx-dev.log`.
    4. Return `pageCheckProblem`, with the problem passed through `cleanToolOutput`.
  - `checkPage(projectId, path): Promise<PageCheck>`, bound to `getSiteRunner()` (the contract name)
- Produces (`quality-gate.ts`):
  - `type GateResult = { ok: true } | { ok: false; step: GateStep; output: string }`
  - `GATE_COMMANDS`, run in this order:
    - **`format`:** `biome check --write <paths>`, 60 s; its exit code is ignored and it's followed by a read-back.
    - **`lint`:** `biome check <paths>`, 60 s.
    - **`types`:** `tsc --noEmit -p tsconfig.json`, 120 s.
    - **`tests`:** `vitest run --passWithNoTests`, 90 s.
    - **`build`:** `env APPX_DIST_DIR=.next-build node_modules/.bin/next build`, 240 s, only when `opts.build`.
  - `agentWrittenPaths(files: SiteFile[]): string[]`: paths that are neither `GENERATED_SITE_PATHS` (which covers the layout shell), nor `TEMPLATE_OWNED`, nor under `public/`, nor non-code
  - `filesInOutput(output: string, paths: string[]): string[]`: which of `paths` the output names
  - `createQualityGate(deps: { runner: Pick<SiteRunner, "exec" | "sync">; files(projectId: string): Promise<SiteFile[]>; save(projectId: string, files: SiteFile[]): Promise<void> }): (projectId: string, opts: { build: boolean }) => Promise<GateResult>`:
    - The format step runs `node appx/read-files.mjs <paths>` and calls `save` with the files whose content changed.
    - Any step's non-zero exit returns `{ ok: false, step, output: cleanToolOutput(stdout + stderr) }`.
    - A missing command (exit 127) or a timeout is reported the same way.
  - `runQualityGate(projectId, opts)`, bound to `getSiteRunner()`, `listSiteFiles` and `putSiteFiles`

- [ ] **Step 1: Write the failing tests**

```ts
expect(pageCheckProblem({ status: 200, body: "<html>" }, "")).toBeNull()
expect(pageCheckProblem({ status: 500, body: "" }, "")).toMatch(/500/)
expect(pageCheckProblem({ status: 200, body: '<html id="__next_error__">' }, "")).toMatch(/error/)
expect(pageCheckProblem({ status: 200, body: "<html>" }, " ⨯ ./app/(marketing)/page.tsx\nModule not found")).toMatch(/Module not found/)
expect(cleanToolOutput("\u001b[31mError\u001b[0m sk-live-abcdefghijklmnopqrstuvwx")).not.toMatch(/\u001b|sk-live-abc/)
expect(cleanToolOutput("x".repeat(5000))).toHaveLength(4000)
it("reads only the dev output written after the request", ...) // fake exec: wc → "120 /tmp/appx-dev.log"; tail args ["-c", "+121", "/tmp/appx-dev.log"]
// quality-gate
it("runs format, lint, types, tests in order and passes", ...)       // exec calls by cmd; build not run
it("runs next build only when asked", ...)                            // args[0] === "APPX_DIST_DIR=.next-build"
it("saves files Biome rewrote, and only those", ...)                  // save called with the one changed file
it("stops at the first failing step with cleaned output", ...)        // lint exit 1 → { ok: false, step: "lint" }; types not run
it("treats a timeout as a failure of that step", ...)                 // exitCode 124 → step "types"
expect(agentWrittenPaths([f("app/(marketing)/page.tsx"), f("app/globals.css"), f("lib/site-config.ts"), f("app/(marketing)/layout.tsx"), f("components/booking/booking-form.tsx")])).toEqual(["app/(marketing)/page.tsx", "components/booking/booking-form.tsx"])
expect(filesInOutput("app/(marketing)/page.tsx:3:1 error", ["app/(marketing)/page.tsx", "components/x.tsx"])).toEqual(["app/(marketing)/page.tsx"])
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/tool-output.ts lib/agent/web/page-check.ts lib/agent/web/quality-gate.ts tests/agent/web
git commit -m "feat(web): per-page render check and the Biome, tsc and Vitest quality gate"
```

---

### Task 11: The site writers (model calls)

**Files:**
- Create: `lib/agent/web/writers.ts`
- Modify: `lib/generated-site/generate/data.ts` (Phase 2's `checkSiteCollections` gains `RESERVED_TYPE_NAMES`)
- Test: `tests/agent/web/writers.test.ts`, `tests/generated-site/data.test.ts`

**Interfaces:**
- Consumes: the instructions and prompts (Task 4), `siteFileCheck` (Task 7), `checkSiteCollections` and `SitePlanError` (Phase 2), `visibleCode` from `lib/agent/validate-screen.ts` (imported only), `BUILDER_MODEL`, `fillGeneratedImages` and `hasGeneratedImages` from `lib/imagekit`.
- Produces:
  - `generateSiteFoundation(plan: SitePlan, opts: { signal?: AbortSignal }): Promise<{ collections: DataCollection[]; components: SiteComponent[] }>`:
    - two attempts, falling back to `{ collections: [], components: [] }`
    - collections normalised with the mobile rules (identifier names, references only to known collections, string item ids)
    - **refused, not quietly fixed:** a field named `id`, `createdAt` or `updatedAt` (the document fields every record already has), a field named after an `Object.prototype` member (`__proto__`, `constructor`, `toString`, `hasOwnProperty`, `valueOf` and the rest of Phase 2's `OBJECT_MEMBERS`), or a type name in `RESERVED_TYPE_NAMES`. The normalised collections go through `checkSiteCollections`. A `SitePlanError` makes the attempt bad, and the second attempt's prompt quotes its message ("Your last answer was refused: Collection "bookings": the field "constructor" needs another name…"), so the model fixes that one thing.
    - components: at most 6, PascalCase names, kebab-case `feature`, unique names
  - `RESERVED_TYPE_NAMES` (in `data.ts`, refused by `checkSiteCollections` for `typeName` and for `New<typeName>`): the names `lib/backend/types.ts` and `lib/types.ts` export (`Document`, `NewDocument`, `Collection`, `KeyValueStore`, `StoredFile`, `FileStorage`, `AuthUser`, `Auth`, `BackendProvider`, `BackendError`, `CollectionName`, `CollectionRecords`), and TypeScript and DOM globals a page uses (`Record`, `Partial`, `Required`, `Readonly`, `Pick`, `Omit`, `Array`, `Object`, `String`, `Number`, `Boolean`, `Date`, `Error`, `Map`, `Set`, `Promise`, `File`, `Blob`, `Image`, `Request`, `Response`, `Headers`, `URL`, `Event`, `Node`, `Element`, `Text`, `Comment`, `Location`, `History`, `Storage`, `Notification`, `Metadata`). The message: "the type name "Document" is already used by the site's code; call it something like "ClinicDocument"".
  - `type WriteInput = { prompt: string; path: string; ctx: { plan: SitePlan; existing: SiteFile[] }; signal: AbortSignal; onDelta(delta: string): void; onRewrite?(): void }`
  - `writeSiteFile(kind: "component" | "page", input: WriteInput): Promise<{ code: string; style: string[] } | { failed: string[] }>`:
    1. Streams the visible code through `onDelta`.
    2. Runs `siteFileCheck`. If there's any problem, makes one rewrite with the problems listed, calling `onRewrite`.
    3. Remaining fatal problems return `{ failed }`; remaining style problems are returned with the code.
  - `fixSiteFile(input: WriteInput & { code: string; problem: string }): Promise<string | null>`: one `SITE_FIX_INSTRUCTIONS` attempt. It returns `null` when the result has fatal problems.
  - `reviewSitePage(input: { plan: SitePlan; page: PlannedPage; code: string; styleReference: string | null; problems: string[]; signal: AbortSignal }): Promise<string[]>`: parses `{ fixes }`, keeps at most 6 non-empty strings, and returns `[]` on any failure
  - `MAX_STYLE_REFERENCE = 8000`

- [ ] **Step 1: Write the failing tests** (mock `@openai/agents` `run` to return scripted outputs or streams, as `tests/agent/server-builder.test.ts` does)

```ts
it("falls back to empty collections and components after two bad answers", ...)
it.each(["id", "createdAt", "updatedAt", "__proto__", "constructor", "toString", "hasOwnProperty"])("refuses the field name %s and says why on the second attempt", ...)
  // first answer has bookings.fields [{ name: <it>, type: "string" }] → second run's input contains `Collection "bookings"` and the field name; second answer valid → its collections returned
it.each(["Document", "Record", "Date", "File", "Response", "AuthUser"])("refuses the type name %s", ...) // both answers use it → { collections: [], components: [] }; the second prompt names it
// data.test.ts (Phase 2's)
for (const typeName of ["Document", "Record", "Date", "File"]) expect(() => checkSiteCollections([{ ...bookings, typeName }])).toThrow(/already used by the site's code/)
expect(() => checkSiteCollections([{ ...bookings, typeName: "Document2" }])).not.toThrow()
expect(() => checkSiteCollections([{ ...bookings, typeName: "Collection" }])).toThrow(SitePlanError)   // a lib/backend export
it("drops components with non-PascalCase names and keeps six at most", ...)
it("rewrites once when the file has problems and returns the remaining style problems", ...) // run called twice; result.style has the leftover
it("fails a page whose rewrite still imports a forbidden package", ...)                      // { failed: [/left-pad/] }
it("streams only visible code, without the markdown fence", ...)                              // onDelta never receives "```"
it("returns no review fixes when the reviewer answers garbage", ...)                          // []
it("keeps at most six review fixes", ...)
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/writers.ts lib/generated-site/generate/data.ts tests/agent/web/writers.test.ts tests/generated-site/data.test.ts
git commit -m "feat(web): foundation, component, page, fix and review writers"
```

---

### Task 12: The site build step

**Files:**
- Modify: `lib/agent/web/build-step.ts` (created in Task 6)
- Create: `lib/agent/web/summary.ts`
- Modify: `messages/en.json`, `messages/ar.json` (the `status.*` and `agentMessages.*` keys below)
- Test: `tests/agent/web/next-step.test.ts`, `tests/agent/web/build-step.test.ts`, `tests/agent/web/summary.test.ts`

**Interfaces:**
- Produces (`build-step.ts`):

```ts
export const MAX_PAGE_FIX_ROUNDS = 2, MAX_GATE_FIX_ROUNDS = 2, MAX_VM_WAITS = 5, VM_WAIT_MS = 60_000, VM_POLL_MS = 3_000
export type SiteBuildSnapshot = {
  plan: SitePlan
  pages: Pick<SitePageRow, "pageId" | "position" | "status" | "stage" | "fixRounds">[]
  filePaths: ReadonlySet<string>
  build: { gateRounds: number; gatePassed: boolean; gateFailure: GateFailure | null; vmUnavailable: boolean }
}
export type SiteStep =
  | { kind: "foundation" } | { kind: "shell" } | { kind: "component"; name: string }
  | { kind: "page"; pageId: string; stage: "write" | "check" | "review" }
  | { kind: "gate" } | { kind: "gate-fix" } | { kind: "finish" }
export function nextSiteStep(s: SiteBuildSnapshot): SiteStep
export type SiteBuildDeps = {
  pages: { list(projectId: string): Promise<SitePageRow[]>; set: typeof setSitePage; failWaiting: typeof failWaitingSitePages }
  files: { list: typeof listSiteFiles; put: typeof putSiteFiles; remove: typeof deleteSiteFiles }
  build: { get: typeof getSiteBuild; update: typeof updateSiteBuild }
  mergePlan: typeof mergeSitePlan
  setProjectStatus(projectId: string, status: ProjectStatus): Promise<void>
  saveMessage(projectId: string, content: string, markHandled: boolean): Promise<ChatMessage>
  runner: Pick<SiteRunner, "openForBuild" | "sync" | "exec">
  checkPage: typeof checkPage; runQualityGate: typeof runQualityGate
  writers: { foundation: typeof generateSiteFoundation; write: typeof writeSiteFile; fix: typeof fixSiteFile; review: typeof reviewSitePage }
  fillImages: typeof fillGeneratedImages
  refund: typeof refundUnfinishedBuild
  sleep(ms: number): Promise<void>; now(): number
}
export function productionSiteBuildDeps(): SiteBuildDeps
export function createSiteBuildStep(deps: SiteBuildDeps): (log: BuildLog, project: Project) => Promise<boolean>
export const runSiteBuildStep: (log: BuildLog, project: Project) => Promise<boolean> // contract name
```

- `nextSiteStep` order:
  1. `foundation` (unless `buildSteps.foundation`)
  2. `shell` (unless `buildSteps.shell`)
  3. the first plan component whose `siteComponentPath` isn't in `filePaths`
  4. the first page by position that is `pending` or `generating`, at its `stage`. When `vmUnavailable` is set, skip to `finish`.
  5. When any page is done and the gate hasn't passed: `gate` if there's no `gateFailure`; `gate-fix` if `gateRounds < MAX_GATE_FIX_ROUNDS`; otherwise `finish`.
  6. Otherwise `finish`.
- **Live code for every file the model writes** (spec §6, Lovable-style; Task 14 shows it). Today only the page write streams. Every model write streams, whatever its kind: the component write, the page write, the page fix, the review rewrite and each gate-fix file. Each one:
  1. emits `{ type: "site-writing", file: { path, streamId, name, kind } }`, where `streamId` is the page id for a page and `siteComponentStreamId(name)` for a component (a gate-fix finds which by `siteFileKind`)
  2. passes `onDelta: (delta) => log.emit({ type: "code-delta", screenId: streamId, delta })` to `writeSiteFile` / `fixSiteFile`, and on `onRewrite` emits the same `site-writing` again, so the browser restarts the file
  3. ends with `{ type: "site-writing", file: null }`
  
  Every `files.put` and `files.remove` a step makes (shell, component, page save, a restored pre-review version, a failed page, the gate's format save, gate-fix) is followed by `log.emit({ type: "site-files", put, removed })` with exactly what it stored or deleted, so the Code tab always ends on the stored code. `BuildLog` already merges consecutive `code-delta`s of one `screenId`, so components need no change there.
- What each step does (one step per Jobs delivery, after which it returns `true` unless it's `finish`):
  - **foundation:**
    - Emits `designingFoundation`. Calls `generateSiteFoundation` and fills generated images in the collections.
    - Merges `{ collections, components, buildSteps: { foundation: true, shell: false } }`.
    - Emits `site-plan`.
  - **shell** (deterministic, no model call, free):
    - Emits `writingSiteShell`.
    - Puts `generatedSiteFiles(plan)` (tokens, fonts, schemas, backend, env, the layout shell with the library's header and footer, `lib/site-config.ts` with the navigation, and the boundary and SEO files), and deletes `staleSitePaths`.
    - When the VM runs, syncs the files and runs `rm -f` on the stale paths.
    - Merges `buildSteps.shell = true`.
  - **component:**
    - Emits `writingSiteComponent { name }`. Calls `writeSiteFile("component")`, streaming as above with `streamId: siteComponentStreamId(name)`.
    - On success, fills images, puts and syncs. On failure, removes the component from `plan.components` (pages then draw it themselves, as on mobile).
  - **page / write:**
    - Sets `generating` and emits `page`. Emits `designingPage` with `{ name, position, total }`, then `writingPage`, and `polishingPage` on a rewrite.
    - Streams `code-delta` with `screenId: pageId`, then fills images.
    - In one transaction, saves the file and sets the stage to `check` (or to `review`, carrying the style problems in `review_notes`). Then syncs.
    - `{ failed }` → page failed (see below).
  - **page / check:**
    - `openForBuild` decides what happens first:
      - `"starting"`: poll it every `VM_POLL_MS`, up to `VM_WAIT_MS`. If it's still starting, `vmWaits += 1` and return `true`; at `MAX_VM_WAITS`, set `vmUnavailable`.
      - `"unavailable"`: set `vmUnavailable`.
    - `running` → emits `checkingPage` and calls `checkPage(page.path)`. When the check passes, the stage becomes `review`.
    - When the check fails and `fixRounds < 2`:
      - emits `fixingPage`
      - calls `fixSiteFile` with the problem
      - saves the code with `fixRounds + 1` in one transaction, keeping the stage at `check`, then syncs
    - When the check fails and `fixRounds === 2`, or the fix returns `null` → page failed.
  - **page / review:**
    - Emits `reviewingPage` and calls `reviewSitePage` with the page's leftover style problems and the code of the first finished page as the style reference.
    - When there are fixes:
      1. emits `polishingPage`
      2. one `writeSiteFile("page")` with the fixes as the request
      3. keeps the new code only if it has no fatal problems and `checkPage` passes after a sync; otherwise restores and syncs the previous code
    - Saves `review_notes` (the fixes, one per line) and sets `status: "done", stage: "done"` in one transaction, then emits `page`. No credits are charged.
  - **page failed:** set `status: "failed"`, delete the page file from `site_files`, `rm -f` it in the VM, and emit `page`.
  - **gate:**
    - `openForBuild` must answer `running`, as in the check stage. Emits `checkingSiteQuality`.
    - Runs `runQualityGate(projectId, { build: false })`.
    - On `ok`, sets `gatePassed`; otherwise saves `gateFailure`.
  - **gate-fix:**
    - Emits `fixingSiteQuality`.
    - Calls `fixSiteFile` for each agent-written file named by `filesInOutput(gateFailure.output, …)`, at most 3, saving and syncing each.
    - Sets `gateRounds += 1, gateFailure: null`. When it names no file, it sets `gateRounds = MAX_GATE_FIX_ROUNDS` so the next step finishes.
  - **finish:**
    - When `vmUnavailable` is set, fail every waiting page (`failWaitingSitePages`).
    - When the gate failed after its rounds, mark the pages named in `filesInOutput` failed; if none are named, refund with `all: true`.
    - The status is `ready` only if every page is done and the gate passed (or no page was built); otherwise `failed`.
    - `refundUnfinishedBuild` when failed.
    - Saves the summary message (all messages marked handled when the status is ready) and emits it as `message`. Emits `project-status`. Returns `false`.
- Produces (`summary.ts`): `siteBuildSummary(input: { siteName: string; done: string[]; failed: string[]; gateFailed: boolean; unavailable: boolean; refunded: number }, locale: Locale): string`, using `listNames` and isolate-wrapped names as `builder.ts` does.
- Copy (en / ar):
  - `status.writingSiteShell`: "Setting up the header, footer and navigation" / "جارٍ إعداد الترويسة والتذييل والتنقّل"
  - `status.writingSiteComponent`: "Building {name}" / "جارٍ بناء {name}"
  - `status.designingPage`: "Designing page {position} of {total}: {name}" / "جارٍ تصميم الصفحة {position} من {total}: {name}"
  - `status.writingPage`: "Writing {name}" / "جارٍ كتابة {name}"
  - `status.polishingPage`: "Polishing {name}" / "جارٍ تحسين {name}"
  - `status.checkingPage`: "Opening {name} in the preview" / "جارٍ فتح {name} في المعاينة"
  - `status.fixingPage`: "Fixing an error on {name}" / "جارٍ إصلاح خطأ في {name}"
  - `status.reviewingPage`: "Reviewing the design of {name}" / "جارٍ مراجعة تصميم {name}"
  - `status.checkingSiteQuality`: "Checking the site's code" / "جارٍ فحص شيفرة الموقع"
  - `status.fixingSiteQuality`: "Fixing what the check found" / "جارٍ إصلاح ما وجده الفحص"
  - `status.startingSiteForBuild`: "Starting the site to check it" / "جارٍ تشغيل الموقع لفحصه"
  - `agentMessages.siteReady`: "{siteName} is ready! I built all {count, plural, one {# page} other {# pages}}: {names}. Open each one in the preview and try it at phone, tablet and desktop widths." / "{siteName} جاهز! بنيت {count, plural, one {الصفحة} other {كل الصفحات الـ#}}: {names}. افتح كل صفحة في المعاينة وجرّبها بعرض الهاتف والجهاز اللوحي والحاسوب."
  - `agentMessages.siteFailedSome`: "I built {built, number, integer} of {total, number, integer} pages. {names} didn't come out right.{refundNote} Say \"try again\" and I'll retry {count, plural, one {it} other {them}}, keeping the finished pages." / "بنيت {built, number, integer} من {total, number, integer} صفحات. لم تنجح {names}.{refundNote} قل «حاول مجددًا» وسأعيد المحاولة مع الإبقاء على الصفحات المكتملة."
  - `agentMessages.siteFailedNone`: "I couldn't build the pages this time.{refundNote} Say \"try again\" and I'll have another go." / "لم أتمكن من بناء الصفحات هذه المرة.{refundNote} قل «حاول مجددًا» وسأحاول مرة أخرى."
  - `agentMessages.siteGateFailed`: "The pages are written, but the site's code check still fails.{refundNote} Say \"try again\" and I'll fix it." / "كُتبت الصفحات، لكن فحص شيفرة الموقع ما زال يفشل.{refundNote} قل «حاول مجددًا» وسأصلحه."
  - `agentMessages.siteBuildUnavailable`: "I couldn't start your site to check its pages today.{refundNote} Try again later." / "لم أتمكن اليوم من تشغيل موقعك لفحص صفحاته.{refundNote} حاول لاحقًا."

- [ ] **Step 1: Write the failing tests**

```ts
// next-step.test.ts
expect(nextSiteStep(snap({ buildSteps: undefined }))).toEqual({ kind: "foundation" })
expect(nextSiteStep(snap({ buildSteps: { foundation: true, shell: false } }))).toEqual({ kind: "shell" })
expect(nextSiteStep(snap({ components: [{ name: "BookingForm", feature: "booking" }], files: [] }))).toEqual({ kind: "component", name: "BookingForm" })
expect(nextSiteStep(snap({ pages: [done("home"), pend("services", "check", 1)] }))).toEqual({ kind: "page", pageId: "services", stage: "check" })
expect(nextSiteStep(snap({ pages: [done("home")], build: { gateFailure: null } }))).toEqual({ kind: "gate" })
expect(nextSiteStep(snap({ pages: [done("home")], build: { gateFailure: f, gateRounds: 1 } }))).toEqual({ kind: "gate-fix" })
expect(nextSiteStep(snap({ pages: [done("home")], build: { gateFailure: f, gateRounds: 2 } }))).toEqual({ kind: "finish" })
expect(nextSiteStep(snap({ pages: [pend("home", "check", 0)], build: { vmUnavailable: true } }))).toEqual({ kind: "finish" })
expect(nextSiteStep(snap({ pages: [failed("home")] }))).toEqual({ kind: "finish" })
// build-step.test.ts (in-memory deps)
it("fails a page after the check fails three times, removes its file and refunds", ...) // checkPage fails; fixRounds 0→1→2; then status failed; files.remove(["app/(marketing)/services/page.tsx"]); exec("rm", ["-f", …]); finish → refund called; message from siteFailedSome
it("resumes a page at its saved stage when the step runs again", ...) // run the check step twice with the same snapshot; fixRounds saved once per fix, together with the code
it("keeps the pre-review code when the reviewed version fails its check", ...)
it("waits for a starting VM, then marks the build unavailable after five waits", ...) // fake sleep; vmWaits 1..5; finish fails waiting pages; siteBuildUnavailable
it("finishes ready when every page is done and the gate passed", ...) // project status "ready"; messages handled; no refund
it("refunds the whole build when the gate fails on files the agent didn't write", ...) // refund({ all: true })
it("never charges credits", ...) // deps contain no spend function; credits module not imported by build-step
it("streams a component's code under its stream id", ...) // writer calls onDelta("export "); events: site-writing { path: "components/booking/booking-form.tsx", streamId: "component:BookingForm", kind: "component" }, code-delta { screenId: "component:BookingForm" }, site-writing null, site-files { put: [that file], removed: [] }
it("streams a page fix and restarts the file on a rewrite", ...) // check step fails once → site-writing for the page, code-delta { screenId: "services" }; onRewrite → a second site-writing with the same file
it("emits site-files for every save and removal", ...)    // shell: put = generatedSiteFiles(plan), removed = staleSitePaths; failed page: removed = [its path]; restored review: put = [previous code]
// summary.test.ts: en and ar wording for ready / some failed / none / gate / unavailable; names isolated in ar
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement `nextSiteStep`, `createSiteBuildStep`, `productionSiteBuildDeps`, `summary.ts` and the copy.** The streamed code and statuses go through `log.emit`. Call `await log.flush()` before every database write that finishes a stage, as `builder.ts` does, so a superseded execution stops before it writes.
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/build-step.ts lib/agent/web/summary.ts messages tests/agent/web
git commit -m "feat(web): build websites page by page with checks, review and the quality gate"
```

---

### Task 13: The website workspace in the mobile shell: header, panels, chat, page plan card and build progress

The owner tried Phase 1 and asked for the website workspace to look and behave like a mobile project's (spec §6, owner's direction). This task replaces Phase 1's full-width preview with `workspace-layout.tsx`'s shell. Tasks 14 and 15 fill its Code tab and its canvas.

**Files:**
- Modify: `components/workspace/chat-panel.tsx` (add `export` to `MessageText`, `UserMessage`, `AgentAvatar`, `ActivityLine`, `Reasoning`; nothing else)
- Modify: `hooks/use-project-agent.ts` (add `export` to `readEvents`; nothing else)
- Create: `lib/site-agent-state.ts`, `hooks/use-site-agent.ts`, `lib/site-plan-view.ts`
- Create: `components/workspace/site/site-workspace-header.tsx`, `site-chat-panel.tsx`, `page-plan-card.tsx`, `site-build-progress.tsx`
- Modify: `components/workspace/site/site-workspace.tsx` (rewritten as the three-panel shell), `site-preview.tsx` (`preview` and `path` props; the hook moves out), `hooks/use-site-preview.ts` (`enabled`), `lib/site-preview-protocol.ts` (`withPreviewPath`, `framedPreviewUrl`)
- Modify: `app/workspace/[projectId]/page.tsx` (the web branch passes the credits, chat, plan and pages; nothing else changes)
- Modify: `messages/en.json`, `messages/ar.json` (`sitePlanCard.*`, `workspace.site.*`; remove Phase 1's `workspace.site.chatNotice`)
- Test: `tests/web-projects/site-agent-state.test.ts`, `tests/web-projects/site-plan-view.test.ts`, `tests/web-projects/site-workspace-header.test.ts`

Read first: `03-api-reference/03-file-conventions/page.md` (for the workspace page edit) and `01-app/01-getting-started/05-server-and-client-components.md`. Then read `components/workspace/workspace-layout.tsx`, `workspace-header.tsx`, `preview-panel.tsx` and `chat-panel.tsx`: this task copies their structure and classes, and edits none of them beyond the exports above.

**Interfaces:**
- Produces (`lib/site-agent-state.ts`):
  - `type SiteAgentState = { messages: SiteChatMessage[]; status: ProjectStatus; plan: SitePlan | null; pages: ProjectPage[]; title: string; busy: boolean; activity: Activity | null; streamingText: string; reasoning: string; error: string | null }` (Task 14 adds `files` and `writing`)
  - `siteAgentReducer(state, action: { type: "begin"; optimistic?: SiteChatMessage } | { type: "reconnect" } | { type: "event"; event: AgentEvent } | { type: "fail"; message: string; removeId?: string } | { type: "end" }): SiteAgentState`. It handles `status`, `reasoning-delta`, `text-delta`, `message`, `site-message` (both de-duplicated by id), `site-plan`, `project-status`, `project-title`, `pages`, `page`, `code-delta` (by page id), `error`, and ignores anything else.
- Produces (`hooks/use-site-agent.ts`): `useSiteAgent(projectId: string, initial: Pick<SiteAgentState, "messages" | "status" | "plan" | "pages" | "title">, readOnly: boolean): SiteAgentState & { send(request: AgentRequest): Promise<boolean> }`. It uses the same POST, reconnect loop (`readEvents`, at most 5 reconnects), upgrade dialog and start-on-mount rule as `useProjectAgent`.
- Produces (`lib/site-plan-view.ts`): `planCardView(plan: SitePlan): { directionName: string; fonts: { display: string; text: string }; swatches: string[]; pages: { id: string; name: string; path: string; purpose: string; access: PageAccess; kind: PageKind }[]; header: { label: string; path: string }[]; footer: { label: string; path: string }[]; signIn: boolean }`. `swatches` are the active theme's `background`, `surface`, `foreground`, `primary` and `accent`.
- Produces (`site-preview-protocol.ts`):
  - `withPreviewPath(url: string, path: string): string`, which replaces the enter URL's `to` (and keeps it `/` unless `path` matches `PAGE_PATH`).
  - `framedPreviewUrl(status: SitePreviewStatus | null, appOrigin: string): string | null`: `status.url` when `status.state === "running"` and `isSafePreviewUrl(status.url, appOrigin)`, otherwise `null`. It's Phase 1's rule inside `SitePreview`, moved here so the canvas (Task 15) frames exactly what the preview frames.
- Produces (`hooks/use-site-preview.ts`): `useSitePreview(projectId: string, enabled = true)`. With `enabled` false it never asks, never listens for visibility, and `status` stays `null`. The workspace holds the only call, so the preview tab, the canvas and the build share one status and one VM.
- Produces (`site-preview.tsx`): `SitePreview({ preview, title, path }: { preview: ReturnType<typeof useSitePreview>; title: string; path: string })`. It calls no hook of its own for the status, and frames `withPreviewPath(framedPreviewUrl(...), path)`. The rest of Phase 1's frame is unchanged.
- Produces (`site-workspace-header.tsx`):
  - `SITE_HEADER_ACTIONS = ["backend", "services", "export", "publish"] as const`, `type SiteHeaderAction`
  - `headerActionsFor(readOnly: boolean): SiteHeaderAction[]`: all four for the owner, `["export"]` for a shared viewer, as mobile shows them
  - `SiteWorkspaceHeader({ name, status, credits, readOnly, actions = {} }: { name: string; status: ProjectStatus; credits: number; readOnly: boolean; actions?: Partial<Record<SiteHeaderAction, React.ReactNode>> })`
- Consumes: `ActivityPanel({ projectId, onFix })` from `components/workspace/activity-panel.tsx`, unchanged. It reads `/api/projects/[projectId]/activity`, which isn't mobile-only and answers the owner with `{ calls: [] }` for a website, so it shows its own empty state. Phase 7 passes `onFix`.
- UI (AppxPrompt's design system, `components/ui`; real loading and empty states; keyboard accessible; RTL-correct):
  - **`SiteWorkspaceHeader`:** the same `<header>` grid and classes as `WorkspaceHeader`, with the same pieces in the same places: the `Logo` link home (`header.homeLabel`), the title (`dir="auto"`, truncated, `title` attribute), the status pill (`STATUS_STYLES[status].dot`, `projects.status.*`), the platform pill with `GlobeIcon` and `platforms.web` ("Website"), the "View only" pill for viewers, `LanguageToggle`, and the credits link to `/pricing`. Then each of `headerActionsFor(readOnly)`, in order: `actions[slot]` when a later phase passes one, otherwise a **coming-soon control** drawn exactly like the mobile control it stands for:
    - `backend`: ghost button, `DatabaseIcon`, `workspace.header.backend.connect` (enabled by Phase 5)
    - `services`: ghost button, `KeyRoundIcon`, `services.menu.label` (enabled by Phase 7)
    - `export`: outline button, `DownloadIcon`, `workspace.header.export`, `ChevronDownIcon`. **Enabled from Phase 3** as a menu (Ruling 2026-12-05: owners must be able to share a website, and mobile's Share lives in this menu): "Share project" works now and opens the existing `ShareDialog`, which is platform-neutral (it uses `app/api/projects/[projectId]/shares`, not on the mobile-only list); "Download ZIP" and "Push to GitHub" are coming-soon items with the same tooltip until Phase 8 enables them. Viewers don't get the menu, as on mobile.
    - `publish`: the gradient button, `RocketIcon`, `workspace.header.publish` (enabled by Phase 6)
    
    A coming-soon control is the `TooltipTrigger` of a `Tooltip` reading `workspace.site.comingSoon`. It has `aria-disabled="true"`, no click handler and `opacity-60 cursor-not-allowed`, and stays focusable (not `disabled`), so hover and keyboard focus both show the tooltip. The header never changes shape as phases land.
  - **`PagePlanCard({ plan, state: PlanCardState, pages, disabled, onConfirm })`:**
    - Header: site name and tagline.
    - Design row: the direction's name, "Display · Text" font names, and five swatches with `title` set to the hex values.
    - Pages list: name, path (`dir="ltr"`, monospace) and an access badge (Public / Signed-in customers / Only you), with an "Admin" kind badge where it applies.
    - A navigation sketch: a header bar with its links and a sign-in pill when `signIn` is set, and a footer row.
    - The confirm button: "Confirm & build {count} pages", with "{count} credits" from `buildCost(plan, pages as cost rows)`.
    - `PlanCardState` is imported as a type from `plan-card.tsx`.
  - **`SiteBuildProgress({ pages, onOpenPage })`:** the `BuildProgress` card's look (title, count, gradient progress bar, one row per page with the same dots and spinner). A done page is a button that opens it in the Preview tab. (Task 14 adds the file being written.)
  - **`SiteChatPanel({ agent, readOnly, onOpenPage })`:** `ChatPanel`'s layout and classes (the `h-11` title row with the agent name and "Working", the scrolling thread that follows the bottom unless the person scrolls up, the gradient composer, the support line), built from the exported chat pieces, including numbered interview choices that can be tapped (`chatPieces`, `numberReply`, as `ChatPanel` does).
    - Plan cards sit where mobile's do: on messages with a plan, plus the waiting plan when the message holding it was archived; the latest one is pending while the status is `planning`/`failed`.
    - It shows streaming text, reasoning and the activity line, `SiteBuildProgress` while building, the error with "Try again", and the composer (locked while building).
    - Shared viewers get the read-only note. There's no element attach and no new-session button in Phase 3.
  - **`SiteWorkspace`:**
    - Props: `project: { id; title; status; plan: SitePlan | null }`, `credits: number`, `messages: SiteChatMessage[]`, `pages: ProjectPage[]`, `readOnly: boolean`.
    - State: `agent = useSiteAgent(...)`; `preview = useSitePreview(project.id, !readOnly)`; `useAuth()` refreshed on `agent.busy`/`agent.status` changes, as `workspace-layout.tsx` does; `path` (`"/"`); `rightTab: "preview" | "code" | "activity"` (`"preview"`); `isDesktop` from `useSyncExternalStore` on `(min-width: 1024px)` with `true` on the server; `mobileView: "chat" | "canvas" | "preview"` (`"chat"`). The few lines of media-query plumbing are written here, not imported from `workspace-layout.tsx`, so that file stays untouched.
    - Header: `SiteWorkspaceHeader` with `name={agent.title}`, `credits={user?.credits ?? credits}` and no `actions` yet.
    - **Desktop:** `ResizablePanelGroup orientation="horizontal"` with the same three panels, ids, sizes and handle classes as `workspace-layout.tsx`: `chat` (`24%`, min 280, max `40%`), `canvas` (`46%`, min 320), `preview` (`30%`, min 340, max `45%`).
    - **Below `lg`:** the same view switcher as mobile: one view at a time over a three-button `nav` with `workspace.sections.label`, `chat` (`MessageSquareIcon`), `canvas` (`LayoutGridIcon`) and `preview` (`GlobeIcon`), labelled `workspace.sections.*`, with the same classes.
    - **Chat slot:** `SiteChatPanel`.
    - **Canvas slot:** a `bg-neutral-50` panel with the canvas's empty state (`workspace.site.canvas.empty`) until Task 15 puts `SiteCanvas` there.
    - **Right panel:** `Tabs` with `value={rightTab}`, laid out as `PreviewPanel`'s: an `h-11` row with a rounded `TabsList` and triggers `preview` (`GlobeIcon`, `workspace.site.tabs.preview`), `code` (`Code2Icon`, `workspace.site.tabs.code`) and, for the owner only, `activity` (`ActivityIcon`, `workspace.site.tabs.activity`).
      - Preview (`keepMounted`, so switching tabs never reloads the site): the owner gets `SitePreview` with `preview` and `path`; a viewer gets Phase 1's read-only card (`workspace.site.readOnly.*`).
      - Code: `preview.code.emptyTitle` with `workspace.site.code.awaitingPlan` until Task 14.
      - Activity: `ActivityPanel` with no `onFix`.
    - `openPage(page)` sets `path`, switches `rightTab` to `preview` and, below `lg`, `mobileView` to `preview`.
    - Phase 1's "building by chat arrives" notice is gone.
  - **Workspace page, web branch:**
    - loads the non-archived thread, mapped to `SiteChatMessage` (`plan: sitePlan`), and `listSitePages`
    - maps the pages with `toProjectPage(row, code)`, the code from `site_files`, for owners and viewers alike (pages aren't server code; mobile shows viewers its screens' code too)
    - narrows `project.plan` with `isSitePlan`, and passes `credits={user.credits}`
- Copy:
  - `sitePlanCard.label`: "Plan for {name}" / "خطة {name}"
  - `sitePlanCard.title`: "Website plan" / "خطة الموقع"
  - `sitePlanCard.direction`: "Design direction" / "اتجاه التصميم"
  - `sitePlanCard.fonts`: "{display} · {text}"
  - `sitePlanCard.pages`: "{count, plural, one {# page} other {# pages}}" / "{count, plural, one {صفحة واحدة} other {# صفحات}}"
  - `sitePlanCard.access.public`: "Public" / "عامة"
  - `sitePlanCard.access.signed-in`: "Signed-in customers" / "للعملاء المسجّلين"
  - `sitePlanCard.access.owner`: "Only you" / "لك وحدك"
  - `sitePlanCard.kind.admin`: "Admin" / "الإدارة"
  - `sitePlanCard.navigation`: "Navigation" / "التنقّل"
  - `sitePlanCard.header`: "Header" / "الترويسة"
  - `sitePlanCard.footer`: "Footer" / "التذييل"
  - `sitePlanCard.signIn`: "Sign in" / "تسجيل الدخول"
  - `sitePlanCard.confirm`: "Confirm & build {count, plural, one {# page} other {# pages}}" / "أكّد وابنِ {count, plural, one {صفحة واحدة} other {# صفحات}}"
  - `sitePlanCard.cost`, `.earlier`, `.confirmed`, `.showDetails`, `.hideDetails`: the same texts as their `planCard.*` counterparts
  - `workspace.site.tabs.preview`: "Preview" / "المعاينة"
  - `workspace.site.tabs.code`: "Code" / "الشيفرة"
  - `workspace.site.tabs.activity`: "Activity" / "النشاط"
  - `workspace.site.comingSoon`: "Coming soon for websites" / "قريبًا للمواقع"
  - `workspace.site.canvas.empty`: "Your pages appear here once there's a plan." / "تظهر صفحاتك هنا بعد وضع الخطة."
  - `workspace.site.code.awaitingPlan`: "Once you confirm the plan, each page's code streams in here as the agent writes it." / "بعد تأكيد الخطة، تظهر شيفرة كل صفحة هنا أثناء كتابتها."
  - `workspace.site.empty`: "Describe your business and the site you want." / "صف نشاطك التجاري والموقع الذي تريده."
  - `workspace.site.openPage`: "Open {name}" / "افتح {name}"

- [ ] **Step 1: Write the failing tests**

```ts
// site-agent-state.test.ts
const s1 = siteAgentReducer(initial, { type: "event", event: { type: "site-message", message: { id: "m1", role: "assistant", content: "Plan", plan } } })
expect(s1.messages.at(-1)!.plan).toBe(plan)
expect(siteAgentReducer(s1, { type: "event", event: { type: "site-message", message: { id: "m1", role: "assistant", content: "Plan", plan } } }).messages).toHaveLength(s1.messages.length)
const withPages = siteAgentReducer(initial, { type: "event", event: { type: "pages", pages: [p("home"), p("book")] } })
expect(siteAgentReducer(withPages, { type: "event", event: { type: "code-delta", screenId: "book", delta: "x" } }).pages[1].code).toBe("x")
expect(siteAgentReducer(withPages, { type: "event", event: { type: "page", page: { ...p("home"), status: "done" } } }).pages[0].status).toBe("done")
expect(siteAgentReducer(initial, { type: "event", event: { type: "project-title", title: "Physio Clinic" } }).title).toBe("Physio Clinic")
expect(siteAgentReducer(initial, { type: "event", event: { type: "screens", screens: [] } as AgentEvent })).toBe(initial)
// site-plan-view.test.ts
const view = planCardView(plan)
expect(view.directionName).toBe(DESIGN_DIRECTIONS[plan.design.direction].name)
expect(view.fonts).toEqual({ display: DESIGN_DIRECTIONS[plan.design.direction].fonts.display.family, text: DESIGN_DIRECTIONS[plan.design.direction].fonts.text.family })
expect(view.swatches).toHaveLength(5)
expect(view.pages.find((p) => p.path === "/admin")!.access).toBe("owner")
expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x&to=%2F", "/services")).toBe("https://a.vercel.run/appx-enter?t=x&to=%2Fservices")
expect(withPreviewPath("https://a.vercel.run/appx-enter?t=x&to=%2F", "//evil.com")).toContain("to=%2F")
const running = { state: "running", url: "https://a.vercel.run/appx-enter?t=x&to=%2F" } as const
expect(framedPreviewUrl(running, "https://appxprompt.com")).toBe(running.url)
expect(framedPreviewUrl({ state: "starting" }, "https://appxprompt.com")).toBeNull()
expect(framedPreviewUrl({ state: "running", url: "javascript:alert(1)" }, "https://appxprompt.com")).toBeNull()
// site-workspace-header.test.ts
expect(headerActionsFor(false)).toEqual(["backend", "services", "export", "publish"])
expect(headerActionsFor(true)).toEqual(["export"])
const header = readFileSync("components/workspace/site/site-workspace-header.tsx", "utf8")
expect(header).not.toMatch(/SmartphoneIcon|openSnack|components\/workspace\/workspace-header/)
expect(header).toContain('"workspace.site"'); expect(header).toContain("comingSoon")
const shell = readFileSync("components/workspace/site/site-workspace.tsx", "utf8")
for (const must of ['defaultSize="24%"', 'defaultSize="46%"', 'defaultSize="30%"', "(min-width: 1024px)", "useSitePreview(project.id, !readOnly)"]) expect(shell).toContain(must)
expect(readFileSync("components/workspace/site/site-preview.tsx", "utf8")).not.toMatch(/useSitePreview\(/)
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement the state, the hook changes, the view helper, the header, the components, the workspace shell, the page wiring and the copy.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS, including `tests/i18n/no-literal-text.test.ts`, `logical-classes.test.ts` and the mobile guard. `git diff --stat components/workspace/workspace-layout.tsx components/workspace/workspace-header.tsx components/workspace/preview-panel.tsx` is empty.
- [ ] **Step 5: Check by hand.** Open a Website project and a mobile project side by side at 1440 px and at 390 px. Expected: the same header layout (the website's pill reads "Website", and Connect Backend, Services & keys, Export and Publish show "Coming soon for websites" on hover and on Tab focus and do nothing on click), the same three panels with the same default widths and drag handles, and the same Chat / Canvas / Preview bar on the phone. A shared viewer's workspace sends no `site-preview` request (Network tab) and sees only the Export placeholder.
- [ ] **Step 6: Commit**

```bash
git add components/workspace hooks lib/site-agent-state.ts lib/site-plan-view.ts lib/site-preview-protocol.ts app/workspace messages tests/web-projects
git commit -m "feat(web): website workspace in the mobile shell, with chat, page plan card and build progress"
```

---

### Task 14: Live code view, Lovable-style

Spec §6: "While a build runs, the Code tab follows the file being written: the file tree marks it as writing, the code view switches to it and shows the code appearing as the agent writes it, auto-scrolling until the person scrolls up themselves. The chat's build progress names the file being written, and clicking it opens that file in the Code tab. After the build, the Code tab is the normal file browser (owner sees server code; viewers don't)." Task 12 streams every model-written file (pages and components) and reports every save with `site-files`; this task shows it.

**Files:**
- Create: `lib/site-code-follow.ts`, `lib/generated-site/roles.ts`, `components/workspace/site/site-code-view.tsx`
- Modify: `components/workspace/preview-panel.tsx` (add `export` to `FileTree`; nothing else)
- Modify: `lib/site-agent-state.ts` (`files`, `writing`; the `site-writing` and `site-files` events; component deltas), `hooks/use-site-agent.ts` (`files` in `initial`)
- Modify: `components/workspace/site/site-build-progress.tsx`, `site-chat-panel.tsx` (`onOpenFile`), `site-workspace.tsx` (the Code tab; `files` prop)
- Modify: `app/workspace/[projectId]/page.tsx` (web branch: `files`)
- Modify: `messages/en.json`, `messages/ar.json` (`workspace.site.code.*`, `workspace.site.progress.*`)
- Test: `tests/web-projects/site-code-follow.test.ts`, `tests/web-projects/site-agent-state.test.ts` (extend), `tests/generated-site/roles.test.ts`

**Interfaces:**
- Consumes: `SiteWritingFile`, `siteComponentStreamId`, the `site-writing` and `site-files` events (Task 1, emitted by Task 12); `FileTree` (exported here, used with `serverTests={{}}`); `CodeBlock*` from `components/ui/code-block`; `useHighlightedCode` and `languageForPath` as `preview-panel.tsx`'s `CodeFile` uses them; `buildFileTree` from `lib/workspace-data`.
- Produces (`lib/generated-site/roles.ts`, pure):
  - `isSiteServerFile(path: string): boolean`: true for `app/api/**` and `server/**`, generated server plumbing included (`server/http.ts`, `server/data.ts`, `server/auth.ts`, `server/owner.ts`, `app/api/appx/**`)
  - `siteFilesForRole<T extends { path: string }>(files: T[], role: ProjectRole): T[]`: owners get everything, viewers the files without `isSiteServerFile`. Phase 8's export uses these two, unchanged.
- Produces (`lib/site-agent-state.ts`):
  - `SiteAgentState` gains `files: SiteFile[]` (every stored file the person may see) and `writing: (SiteWritingFile & { code: string }) | null`.
  - `site-writing` with a file sets `writing = { ...file, code: "" }` and, when `kind === "page"`, sets that page's `code` to `""`; with `null` it clears `writing`.
  - `code-delta` appends to `writing.code` when its `screenId` is `writing.streamId`, and to the page with that id (as in Task 13). A component's delta changes no page. A delta for neither returns the state unchanged.
  - `site-files` replaces or adds each `put` file and drops each `removed` path in `files`, sets the matching page's `code` for page paths, and clears `writing` when its path is among them.
- Produces (`lib/site-code-follow.ts`, pure):

```ts
export type CodeFollowState = Pick<SiteAgentState, "status" | "writing">
export const FOLLOW_BOTTOM_PX = 48
export function isWriting(path: string, state: CodeFollowState): boolean                 // building, and writing?.path === path
export function followTarget(state: CodeFollowState, manualSelection: string | null): string | null // the person's pick wins; else the file being written while building; else null
export function selectCodeFile(path: string, state: CodeFollowState): string | null        // picking the file being written returns null: follow again
export function codeViewFiles(files: SiteFile[], writing: SiteAgentState["writing"]): { path: string; code: string }[] // the stored files, with the file being written shown as streamed so far (added if new)
export function activeCodePath(files: { path: string }[], state: CodeFollowState, manualSelection: string | null): string | null // followTarget when it's among files, else files[0]?.path, else null
export function atBottom(metrics: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean // within FOLLOW_BOTTOM_PX of the end
```

- Produces (`site-code-view.tsx`): `SiteCodeView({ files, state, selection, onSelect }: { files: SiteFile[]; state: CodeFollowState; selection: string | null; onSelect(selection: string | null): void })`, laid out as mobile's `CodeView`: the empty state when there's nothing (`preview.code.emptyTitle` with `workspace.site.code.awaitingPlan`), otherwise the `grid-cols-[minmax(140px,38%)_1fr]` split with the "Files" tree on the start side and the file on the other.
  - The tree is `FileTree` over `buildFileTree(codeViewFiles(...).map(path))` with `writingPath` = the file being written while building (its pulsing "Being written" dot) and `onSelect={(path) => onSelect(selectCodeFile(path, state))}`.
  - The file is a `CodeBlock size="sm" dir="ltr"` with the path as its title, a `workspace.site.code.writing` badge while `isWriting`, a copy button, and `CodeBlockContent lineNumbers` with a `ref` and `onScroll`, highlighted with `useHighlightedCode`.
  - **Following:** `stuck` is true whenever the shown path changes to a file being written. While `stuck` and writing, each new chunk scrolls the content to the bottom (a layout effect on the code's length). Scrolling so that `atBottom` is false sets `stuck` false; scrolling back sets it true. While writing and not `stuck`, a "Jump to latest" pill (`workspace.site.code.jumpToLatest`, a real `button`) sits over the bottom centre; it scrolls to the end and sets `stuck`. A file that isn't being written opens at its top.
- `SiteBuildProgress({ pages, writing, onOpenPage, onOpenFile })`: under the page rows, while `writing` is set, a row with the spinner, `workspace.site.progress.writing` and the file's path as a button (`dir="ltr"`, monospace, `aria-label` from `workspace.site.progress.openFile`) that calls `onOpenFile(writing.path)`, then the last 6 lines of `writing.code` in the dark tail block `BuildProgress` uses. Components show here too, though they aren't rows.
- `SiteChatPanel` passes `onOpenFile` through. `SiteWorkspace` gains `files: SiteFile[]` and `codeSelection: string | null` (`null`); `openFile(path)` sets `rightTab` to `code`, `codeSelection` to `selectCodeFile(path, agent)` and, below `lg`, `mobileView` to `preview`. The Code tab renders `SiteCodeView`.
- Workspace page, web branch: `files = siteFilesForRole(await listSiteFiles(project.id), role)`. Viewers never get the agent stream (the agent route is the owner's), so a viewer's Code tab is that list.
- Copy:
  - `workspace.site.code.writing`: "Writing…" / "قيد الكتابة…"
  - `workspace.site.code.jumpToLatest`: "Jump to latest" / "انتقل إلى الأحدث"
  - `workspace.site.progress.writing`: "Writing" / "جارٍ كتابة"
  - `workspace.site.progress.openFile`: "Open {path} in the Code tab" / "افتح {path} في تبويب الشيفرة"

- [ ] **Step 1: Write the failing tests**

```ts
// site-code-follow.test.ts
const page = { path: "app/(marketing)/page.tsx", streamId: "home", name: "Home", kind: "page" as const, code: "" }
const building = { status: "building" as const, writing: page }
expect(followTarget(building, null)).toBe("app/(marketing)/page.tsx")
expect(followTarget(building, "lib/site-config.ts")).toBe("lib/site-config.ts")
expect(followTarget({ status: "ready", writing: null }, null)).toBeNull()
expect(isWriting("app/(marketing)/page.tsx", building)).toBe(true)
expect(isWriting("app/(marketing)/page.tsx", { ...building, status: "ready" })).toBe(false)
expect(selectCodeFile("app/(marketing)/page.tsx", building)).toBeNull()
expect(selectCodeFile("lib/site-config.ts", building)).toBe("lib/site-config.ts")
expect(codeViewFiles([{ path: page.path, content: "old" }], { ...page, code: "new" })).toEqual([{ path: page.path, code: "new" }])
expect(codeViewFiles([], { ...page, code: "x" }).map((f) => f.path)).toEqual([page.path])
expect(activeCodePath([{ path: "a.tsx" }, { path: "b.tsx" }], { status: "ready", writing: null }, "gone.tsx")).toBe("a.tsx")
expect(activeCodePath([], { status: "ready", writing: null }, null)).toBeNull()
expect(atBottom({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 })).toBe(true)   // 40 px from the end
expect(atBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 })).toBe(false)  // 100 px
// site-agent-state.test.ts (added)
const form = { path: "components/booking/booking-form.tsx", streamId: siteComponentStreamId("BookingForm"), name: "BookingForm", kind: "component" as const }
const w = siteAgentReducer(withPages, ev({ type: "site-writing", file: form }))
const d = siteAgentReducer(w, ev({ type: "code-delta", screenId: form.streamId, delta: "export const" }))
expect(d.writing!.code).toBe("export const"); expect(d.pages).toEqual(withPages.pages)
const saved = siteAgentReducer(d, ev({ type: "site-files", put: [{ path: form.path, content: "export const BookingForm = () => null\n" }], removed: [] }))
expect(saved.writing).toBeNull(); expect(saved.files.find((f) => f.path === form.path)!.content).toContain("BookingForm")
const pageWrite = siteAgentReducer({ ...withPages, pages: [{ ...p("home"), code: "old" }, p("book")] }, ev({ type: "site-writing", file: { path: "app/(marketing)/page.tsx", streamId: "home", name: "Home", kind: "page" } }))
expect(pageWrite.pages[0].code).toBe("")
const both = siteAgentReducer(pageWrite, ev({ type: "code-delta", screenId: "home", delta: "x" }))
expect([both.writing!.code, both.pages[0].code]).toEqual(["x", "x"])
expect(siteAgentReducer(saved, ev({ type: "site-files", put: [], removed: [form.path] })).files.some((f) => f.path === form.path)).toBe(false)
expect(siteAgentReducer(saved, ev({ type: "code-delta", screenId: "component:Nope", delta: "x" }))).toBe(saved)
// roles.test.ts
expect(isSiteServerFile("app/api/availability/route.ts")).toBe(true); expect(isSiteServerFile("server/http.ts")).toBe(true)
expect(isSiteServerFile("app/(marketing)/page.tsx")).toBe(false)
expect(siteFilesForRole([f("server/http.ts"), f("app/(marketing)/page.tsx")], "viewer").map((x) => x.path)).toEqual(["app/(marketing)/page.tsx"])
expect(siteFilesForRole([f("server/http.ts")], "owner")).toHaveLength(1)
```

- [ ] **Step 2: Run to verify it fails.** Run `npx vitest run tests/web-projects tests/generated-site/roles.test.ts --configLoader runner`. Expected: FAIL.
- [ ] **Step 3: Implement the helpers, the reducer additions, the code view, the progress row, the wiring and the copy.** The only change to `preview-panel.tsx` is the `export` keyword on `FileTree`.
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS, including the mobile guard; `git diff components/workspace/preview-panel.tsx` shows one changed line.
- [ ] **Step 5: Check by hand.** Start a build of a 4-page site with one shared component, with the Code tab open. Expected: the tree marks each file as it's written (components first, then pages), the view switches to it and the code appears and scrolls as it streams; scrolling up stops the scrolling and shows "Jump to latest", which resumes it; picking another file stays on it while the build goes on, and picking the file being written follows again; clicking the path in the chat's build progress opens that file in the Code tab (on a phone it switches to the Preview view's Code tab). After the build the tree has the generated files, the components and the pages. A shared viewer's Code tab lists the pages and generated files but nothing under `server/` or `app/api/`.
- [ ] **Step 6: Commit**

```bash
git add lib/site-code-follow.ts lib/generated-site/roles.ts lib/site-agent-state.ts hooks/use-site-agent.ts components/workspace app/workspace messages tests
git commit -m "feat(web): live code view that follows the file being written"
```

---

### Task 15: The page canvas

Spec §6: "The canvas is in the first building phase … one scaled, non-interactive frame per page at desktop width, with wireframes before code exists." "Each frame is the same preview server at a different path, so the canvas costs no extra VMs." Moved here from Phase 4.

**Files:**
- Create: `lib/site-canvas.ts`, `components/workspace/site/site-canvas.tsx`, `components/workspace/site/page-wireframe.tsx`
- Modify: `components/workspace/site/site-workspace.tsx` (the canvas slot), `messages/en.json`, `messages/ar.json` (`workspace.site.canvas.*`)
- Test: `tests/web-projects/site-canvas.test.ts`

**Interfaces:**
- Consumes: `DEVICE_WIDTHS`, `withPreviewPath`, `framedPreviewUrl` (Task 13), `ProjectPage`, `SitePlan`, and the one `useSitePreview` status the workspace holds (Task 13). The board's gestures and look come from `components/workspace/canvas-panel.tsx`, read but not edited.
- Produces (`lib/site-canvas.ts`, pure):

```ts
export const CANVAS_FRAME = { width: DEVICE_WIDTHS.desktop, height: 800, gap: 96, label: 28 } as const
export const CANVAS_ZOOM = { min: 0.05, max: 1, step: 1.2 } as const
export type CanvasView = { x: number; y: number; zoom: number }
export type CanvasFrame = { pageId: string; name: string; path: string; kind: PageKind; status: ScreenStatus | "planned"; src: string | null; x: number; y: number }
export function canvasFrames(plan: SitePlan | null, pages: ProjectPage[], previewUrl: string | null): CanvasFrame[]
export function fitCanvasView(count: number, viewport: { width: number; height: number }, padding = 48): CanvasView
export function zoomCanvasAt(view: CanvasView, zoom: number, cx: number, cy: number): CanvasView
```

  - `canvasFrames`: the built pages when their ids match the plan's pages in order, otherwise the plan's pages with status `"planned"` (mobile's `canvasItems` rule), in a row: `x = i * (width + gap)`, `y = 0`. `src` is `withPreviewPath(previewUrl, page.path)` only when `previewUrl` is set and the page is `done`; otherwise `null`, and the frame shows its wireframe. The workspace passes `framedPreviewUrl(preview.status, location.origin)` for the owner and `null` for a viewer, so a viewer only ever sees wireframes.
  - `fitCanvasView`: every frame plus its label fits inside the padded viewport, at most `CANVAS_ZOOM.max`, centred; `count === 0` gives `{ x: 0, y: 0, zoom: 1 }`.
  - `zoomCanvasAt`: clamps to `CANVAS_ZOOM` and keeps the point `(cx, cy)` still, as `canvas-panel.tsx`'s `zoomAt` does.
- Produces (`page-wireframe.tsx`): `PageWireframe({ kind, name }: { kind: PageKind; name: string })`, a token-only, `aria-hidden` sketch filling its box: `marketing` (header bar, hero block, two section rows, footer), `app` (header bar, list or form blocks), `admin` (slim bar and a table). Phase 8's home page cards reuse it.
- `SiteCanvas({ plan, pages, previewUrl, activity, onOpenPage })`: the mobile canvas's board. A `bg-neutral-50` section whose viewport has the same dotted `radial-gradient` background moving and scaling with the view, frames on one transformed layer, each with its name and path (`dir="ltr"`) in the label space above it, and the same floating bottom toolbar (zoom out, the zoom percentage, zoom in, fit; `canvas.tools.*` and `canvas.toolbar`). Dragging the board pans, the wheel pans, Ctrl/⌘ + wheel zooms (a native non-passive listener, as mobile), and it fits on mount, on resize and whenever the set of frames changes. Each frame:
  - a `button` card (`aria-label` from `workspace.site.canvas.open`) that calls `onOpenPage(page)`, which opens that path in the Preview tab
  - with `src`: an iframe at `CANVAS_FRAME.width × CANVAS_FRAME.height`, with the Phase 1 sandbox attributes, `title`, `tabIndex={-1}`, `aria-hidden`, `inert`, `pointer-events-none` and `loading="lazy"`
  - without: `PageWireframe`, with the `BuildProgress` spinner while the page is `generating`, a "Not built yet" note (`workspace.site.canvas.noCode`) while pending or planned, and the failed mark when failed
  
  With no frames it shows the empty state (`workspace.site.canvas.empty`), with the agent's activity line while it works. The canvas never calls `site-preview` or `useSitePreview`, so it opens no VM: every frame reuses the owner's one preview address, which changes only when `useSitePreview` swaps it. Click-to-edit (Phase 4) and the backend sync (Phase 5) listen only to the Preview tab's frame.
- Copy: `workspace.site.canvas.open`: "Open {name}" / "افتح {name}"; `.noCode`: "Not built yet" / "لم تُبنَ بعد"; `.frameTitle`: "{name} page" / "صفحة {name}".

- [ ] **Step 1: Write the failing tests**

```ts
const url = "https://a.vercel.run/appx-enter?t=x&to=%2F"
const frames = canvasFrames(plan, [page("home", "/", "done"), page("services", "/services", "generating"), page("book", "/book", "pending", null)], url)
expect(frames.map((f) => f.src)).toEqual([url, null, null])                     // only finished pages are framed
expect(frames.map((f) => f.x)).toEqual([0, 1376, 2752])
expect(canvasFrames(plan, [page("services", "/services", "done")], url)[0].src).toContain("to=%2Fservices")
expect(canvasFrames(plan, builtPages, null).every((f) => f.src === null)).toBe(true) // a viewer, or no running preview: wireframes only
expect(canvasFrames(plan, [], url).map((f) => [f.pageId, f.status])).toEqual(plan.pages.map((p) => [p.id, "planned"]))
const v = fitCanvasView(3, { width: 1000, height: 600 })
expect(v.zoom).toBeCloseTo(904 / 4032); expect(v.x).toBeCloseTo(48)
expect(fitCanvasView(0, { width: 1000, height: 600 })).toEqual({ x: 0, y: 0, zoom: 1 })
expect(zoomCanvasAt({ x: 0, y: 0, zoom: 0.5 }, 1, 100, 100)).toEqual({ x: -100, y: -100, zoom: 1 })
expect(zoomCanvasAt({ x: 0, y: 0, zoom: 0.5 }, 9, 0, 0).zoom).toBe(CANVAS_ZOOM.max)
const source = readFileSync("components/workspace/site/site-canvas.tsx", "utf8")
expect(source).not.toMatch(/site-preview["'`]|useSitePreview\(/)                 // never opens a VM
expect(source).toContain("inert"); expect(source).toContain("pointer-events-none")
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement the helper, the wireframes, the canvas and its slot in `SiteWorkspace`; add the messages.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS (including `no-literal-text` and `logical-classes`).
- [ ] **Step 5: Check by hand.** Start a build of a 4-page site. Expected: the canvas shows four wireframes in a row on the dotted board, each turns into a live scaled frame as its page finishes, the Vercel dashboard shows one sandbox, panning and zooming feel like a mobile project's canvas, clicking a frame opens that page in the Preview tab, and nothing inside a frame reacts to the mouse or keyboard. A shared viewer's canvas shows wireframes and makes no `site-preview` request.
- [ ] **Step 6: Commit**

```bash
git add lib/site-canvas.ts components/workspace/site messages tests/web-projects
git commit -m "feat(web): page canvas with one scaled frame per page and wireframes before code"
```

---

### Task 16: Project cards say "Website" or "Mobile app"

**Files:**
- Modify: `lib/projects.ts` (`ProjectSummary.platform: ProjectPlatform`)
- Modify: `lib/project-summaries.ts` (`platform: projects.platform`; `appName` reads `coalesce(projects.plan->>'appName', projects.plan->>'siteName')`; `toProjectSummary` copies `platform`)
- Modify: `components/home/project-card.tsx` (a platform pill next to the status pill; a web project renders `SiteCardFrame` instead of the phone bezel)
- Create: `components/home/site-card-frame.tsx` (a non-interactive browser-shaped frame with the site's initials and "Your website appears here once it's built"; it never starts a VM)
- Modify: `messages/en.json`, `messages/ar.json` (`projects.card.website`: "Website" / "موقع ويب"; `projects.card.mobileApp`: "Mobile app" / "تطبيق جوال"; `projects.card.noSitePreview`: "Your website appears here once it's built" / "يظهر موقعك هنا بعد بنائه")
- Test: `tests/web-projects/project-summary.test.ts`

**Interfaces:**
- Consumes: `isWebPlatform`. `useProjectPreview` is only called with `seen && project.hasPreview && !isWebPlatform(project.platform)`; change that in `projects-section.tsx` and in the public-cards caller.

- [ ] **Step 1: Write the failing test**

```ts
expect(toProjectSummary({ ...row, platform: "web" }, "owner", null).platform).toBe("web")
expect(toProjectSummary({ ...row, platform: "ios" }, "owner", null).platform).toBe("ios")
expect(String(SUMMARY_COLUMNS.appName.queryChunks?.map(String).join(""))).toMatch(/siteName/)
```

- [ ] **Step 2: Run to verify it fails.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/projects.ts lib/project-summaries.ts components/home messages tests/web-projects
git commit -m "feat(web): label project cards Website or Mobile app"
```

---

### Task 17: Check it end to end and record it

**Files:**
- Modify: `docs/app-builder-roadmap.md` (a new section, "Website planning and building (phase 3)")
- Modify: `README.md` (the new migration; no new env vars)

- [ ] **Step 1: Run everything.** Run `npx tsc --noEmit` and `npm test`. Expected: PASS, with `tests/mobile-guard` unchanged (`git diff --stat tests/mobile-guard` is empty).
- [ ] **Step 2: Check it by hand.**
  - Setup: `WEB_PROJECTS=1`, `SANDBOX_PROVIDER=vercel`, the new `SITE_TEMPLATE_SNAPSHOT_ID`, and the migrations applied.
  - On a Pro account: create a Website project with "a site for my physiotherapy clinic with online booking". The agent asks numbered-choice questions first, one per reply, and doesn't plan until they're answered (or until you say "just build it"). Answer them, some with a number only, and check the plan card:
    - pages with paths and access, including `/admin` as "Only you"
    - the navigation sketch
    - the direction name, two fonts and five swatches
    - the cost of 10 credits per page
    - the header title changes from "Website App" to the plan's site name; rename the project by hand, revise the plan, and the name you chose stays
  - The workspace has the mobile layout (Task 13's check).
  - Confirm. The canvas turns each wireframe into a live frame as its page finishes, the Code tab follows each file as it's written, and the chat shows checking, fixing and reviewing statuses with the file being written.
  - After the build, run `biome check` and `tsc --noEmit` in the VM by hand. Both are clean.
  - On a Free account: a plan with 6 pages is refused, and the upgrade popup opens.
  - In both languages: an Arabic site has `dir="rtl"`.
  - A mobile project is unchanged: the same prompts, plan card and build.
  - Expected: all of the above. **If the per-page check takes more than 60 s on a warm VM, stop and report it with the measurements**, since the step budget depends on it.
- [ ] **Step 3: Write the roadmap section.** Cover:
  - the step machine and its stages
  - the per-page check and its two rounds
  - the review pass
  - the gate commands and their timeouts
  - the build allowance numbers
  - the refunds
  - the workspace shell, the live code view and the canvas, and which header buttons are still "coming soon" (Connect Backend: Phase 5; Publish: Phase 6; Services & keys: Phase 7; Export: Phase 8)
  - the Phase 3 limits: no editing by chat, no server functions, no backend for sites, static paths only
  - the measured page-step times
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add docs/app-builder-roadmap.md README.md
git commit -m "docs(web): record how websites are planned and built"
```
