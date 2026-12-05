# Website projects, Phase 1: project type and live preview server — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Behind `WEB_PROJECTS=1`, a signed-in owner can create a **Website** project from the home page and see a hand-written two-page Next.js site running live on a real `next dev` server in a Vercel Sandbox, inside a browser frame with Desktop / Tablet / Phone widths — with mobile projects provably unchanged.

**Architecture:** A new `web` value on `project_platform`, branched once at each entry point. The site's files live in a new `site_files` table (the source of truth). A new site runner (`lib/site-sandbox/`) starts a disposable VM from a pre-built **template snapshot** (`site-template/`, a Next.js 16 + Tailwind 4 project with `node_modules` installed), writes the project's files, and starts `next dev` through a launcher that receives secrets over stdin. A template `proxy.ts` admits only requests carrying a short-lived HMAC token signed by AppxPrompt with a per-project secret. Usage is capped per project, per user and platform-wide. VMs are **not** persistent sandboxes: every session starts fresh from the shared template snapshot and gets the project's files from the database. The spec allows this (the VM is disposable), and it avoids paying snapshot storage for every project. Task 10 measures whether start time still meets the spec's 20-second target.

**Tech Stack:** Next.js 16.4 (App Router, `proxy.ts`), React 19.2, Tailwind CSS 4, `@vercel/sandbox` 4.1, Drizzle ORM + Postgres, Vitest 4, next-intl.

**Spec:** `docs/superpowers/specs/2026-12-05-web-apps-design.md` (this plan implements build-order step 1, plus the slice of steps 2–3 needed to reach a Website project: the enum, the flag, and the home option).

## Phases after this one

Each gets its own plan, written after the previous phase ships (Phase 1 measures start time and browser sign-in, which later phases depend on):

2. Design directions, section library and the generated site architecture (spec §12, §13; build step 2).
3. Web planner, `SitePlan`, plan card, and building pages through the job chain with per-page checks, design review and the quality gate; project cards show "Website" (steps 3–4).
4. Editing: chat edits, click-to-edit with Tailwind, instant themes, AI images (step 5).
5. CloudHike web client, sign-in, owner pages, unique constraints (step 6).
6. Publishing: domain mitigations, Vercel project per site, `<name>.appxprompt.com`, badge (step 7).
7. Server functions in preview and production, production failure reports (step 8).
8. Custom domains (step 9), export (step 10), launch copy and flag on for everyone (step 11).

## Global Constraints

- Mobile and web are independent: "A mobile project created after this ships must get the same prompts, files, preview and publishing as before, and every existing test must keep passing."
- Read `node_modules/next/dist/docs/` before writing any Next.js route, page or `proxy.ts` (`AGENTS.md`). `middleware.ts` is deprecated; the template uses `proxy.ts` exporting `proxy`.
- Generated site code never runs in AppxPrompt's own functions — only inside the Vercel Sandbox VM.
- Credentials reach the VM only over stdin, never through Sandbox env config, command args, files or logs.
- The preview is never served from AppxPrompt's origin. The iframe may use `allow-same-origin` **only** because the preview origin (`*.vercel.run`) differs from AppxPrompt's; code must refuse a preview URL whose origin equals AppxPrompt's.
- Only the project **owner** gets a preview token or starts a VM. Shared viewers, public visitors and home page cards never start a VM.
- `SANDBOX_PROVIDER=vercel` and `SANDBOX_ALLOWED_USERS` apply to website previews too. Without `SANDBOX_PROVIDER=vercel`, the Website option is hidden and `web` is refused.
- All interface text goes in both `messages/en.json` and `messages/ar.json` with identical key paths; logical classes only (`ms-*`, `ps-*`, `text-start`); `npm test` enforces this.
- Migrations ship before code that reads them (`README.md`).
- Encryption/signing secrets derive from `CLOUDHIKE_ENCRYPTION_KEY`, as `lib/sandbox/token.ts` does.
- Follow `lib/sandbox/vercel-runner.ts`: dependencies injected so tests never touch Vercel; everything Vercel-SDK-shaped stays in the production factory.
- The site template starts from [Skolaczk/next-starter](https://github.com/Skolaczk/next-starter), adapted as the contract's "The site template's base" table says: flattened out of `src/`, without next-auth, Drizzle, Neon, the Stripe wiring, next-intl routing, Jest, Playwright or git hooks. Versions are pinned from the starter's lock file (Next 16.4.6, React 19.3, TypeScript 7, Tailwind 4).

## Review Focus

1. **Two tabs (or a double click) open the preview at once** → exactly one VM is created; the second caller gets `starting` and then the same VM. Test in Task 6.
2. **A preview token for project A presented to project B's VM, or an expired token** → refused with 401, because each VM only knows its own project's secret. Test in Task 4.
3. **The enter URL's `to` parameter set to `//evil.com`, `https://evil.com`, `/\evil.com` or containing control characters** → the redirect goes to `/`. Test in Task 4.
4. **The daily allowance is reached exactly, or a session crosses UTC midnight** → the preview pauses with `resumesAt` = the next UTC midnight; nothing is charged twice and a refused start refunds its charge. Test in Task 6.
5. **A site file path that escapes or overrides the template** (`../x`, `/etc/x`, `proxy.ts`, `appx/launcher.mjs`, `package.json`, `next.config.ts`, `node_modules/x`, backslashes) → refused before it is stored or written. Test in Task 3.

---

### Task 1: Guard tests that pin the mobile path

**Files:**
- Create: `tests/mobile-guard/instructions.test.ts`
- Create: `tests/mobile-guard/generated-files.test.ts`
- Create: `tests/mobile-guard/fixtures.ts`

**Interfaces:**
- Consumes: `plannerInstructions(state: PlannerState)`, `FOUNDATION_INSTRUCTIONS`, `COMPONENT_LIBRARY_INSTRUCTIONS`, `COMPONENT_INSTRUCTIONS`, `BUILDER_INSTRUCTIONS`, `SERVER_BUILDER_INSTRUCTIONS` from `lib/agent/instructions.ts`; `generatedAppFiles(plan, server?)` from `lib/generated-app/project-files.ts`.
- Produces: `MOBILE_PLANNER_STATE: PlannerState` and `MOBILE_PLAN: AppPlan` in `fixtures.ts` (a fixed 3-screen tabs plan with one collection, `platform: "ios-android"`, `integrations: true`).

- [ ] **Step 1: Write the snapshot tests**

```ts
it("keeps the mobile planner instructions byte-for-byte", () => {
  vi.stubEnv("IMAGEKIT_ENABLED", "")
  expect(plannerInstructions(MOBILE_PLANNER_STATE)).toMatchSnapshot()
})
it.each(["FOUNDATION_INSTRUCTIONS", "COMPONENT_LIBRARY_INSTRUCTIONS", "COMPONENT_INSTRUCTIONS", "BUILDER_INSTRUCTIONS", "SERVER_BUILDER_INSTRUCTIONS"])("keeps %s", (name) => {
  expect(instructions[name]).toMatchSnapshot()
})
it("keeps the generated Expo file tree and contents", () => {
  const files = generatedAppFiles(MOBILE_PLAN)
  expect(files.map((f) => f.path).sort()).toMatchSnapshot()
  expect(Object.fromEntries(files.map((f) => [f.path, f.contents ?? f]))).toMatchSnapshot()
})
```

Stub any env the instructions read (ImageKit, `DEFAULT_SCREEN_COUNT`) so the snapshot is deterministic; use whatever field `PreviewFile` uses for contents.

- [ ] **Step 2: Run to create the snapshots, then run again**

Run: `npx vitest run tests/mobile-guard --configLoader runner` twice.
Expected: first run writes `tests/mobile-guard/__snapshots__/*.snap`; second run PASS with 0 written.

- [ ] **Step 3: Commit** (snapshots included)

```bash
git add tests/mobile-guard
git commit -m "test: pin mobile instructions and generated files before website work"
```

From here on, **no task may update these snapshots.** A diff in them means the mobile path changed.

---

### Task 2: The `web` platform, the flag, and mobile-only guards

**Files:**
- Modify: `lib/projects.ts`
- Create: `lib/web-projects/flags.ts`
- Create: `lib/web-projects/guard.ts`
- Modify: `lib/agent/instructions.ts:22,28` (type only)
- Modify: `components/workspace/workspace-layout.tsx`, `workspace-header.tsx`, `publish-dialog.tsx` (type only: `ProjectPlatform` → `MobilePlatform`)
- Modify: the mobile-only routes listed in Step 5
- Generate: `drizzle/0021_*.sql` (adds `web` to `project_platform`)
- Modify: `messages/en.json`, `messages/ar.json` (`errors.webNotYet`, `platforms.web`)
- Test: `tests/web-projects/platform.test.ts`, `tests/web-projects/guard.test.ts`

**Interfaces:**
- Produces (in `lib/projects.ts`):
  - `MOBILE_PLATFORMS = ["ios-android", "ios", "android"] as const`, `type MobilePlatform`
  - `PROJECT_PLATFORMS = [...MOBILE_PLATFORMS, "web"] as const` (feeds the DB enum), `type ProjectPlatform`
  - `PLATFORM_LABELS: Record<MobilePlatform, string>` (unchanged values)
  - `isMobilePlatform(value: unknown): value is MobilePlatform`
  - `isWebPlatform(value: unknown): value is "web"`
  - `resolveNewProjectPlatform(value: unknown, webEnabled: boolean): ProjectPlatform | null` — `"web"` only when `webEnabled`.
  - `composerPlatforms(webEnabled: boolean): readonly ProjectPlatform[]` — mobile options, then `"web"` when enabled.
- Produces (in `lib/web-projects/flags.ts`): `webProjectsEnabled(): boolean` — `WEB_PROJECTS === "1" && SANDBOX_PROVIDER === "vercel"`.
- Produces (in `lib/web-projects/guard.ts`): `mobileOnly(project: { platform: ProjectPlatform }): Promise<Response | null>` — `errorResponse("webNotYet", 409)` for `web`, else `null`.
- `isProjectPlatform` is removed; its one caller (`app/api/projects/route.ts`) moves to `resolveNewProjectPlatform` in Task 8.

- [ ] **Step 1: Write the failing tests**

```ts
// platform.test.ts
expect(resolveNewProjectPlatform("web", false)).toBeNull()
expect(resolveNewProjectPlatform("web", true)).toBe("web")
expect(resolveNewProjectPlatform("ios", false)).toBe("ios")
expect(resolveNewProjectPlatform("windows", true)).toBeNull()
expect(composerPlatforms(false)).toEqual(["ios-android", "ios", "android"])
expect(composerPlatforms(true)).toEqual(["ios-android", "ios", "android", "web"])
expect(isMobilePlatform("web")).toBe(false)
// webProjectsEnabled: true only with WEB_PROJECTS=1 and SANDBOX_PROVIDER=vercel (stubEnv each combination)

// guard.test.ts
expect(await mobileOnly({ platform: "ios-android" })).toBeNull()
expect((await mobileOnly({ platform: "web" }))!.status).toBe(409)
it("every mobile-only route calls mobileOnly", () => {
  for (const file of MOBILE_ONLY_ROUTES) expect(readFileSync(file, "utf8")).toContain("mobileOnly(")
})
```

`MOBILE_ONLY_ROUTES` is the list in Step 5, kept in the test file. Phase 1 guards every route on it; a later phase that gives one of them a web branch removes it from this list in the same task. Mock `@/lib/i18n/server` as `tests/sandbox/token-route.test.ts` does.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/web-projects --configLoader runner`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement `lib/projects.ts`, `flags.ts`, `guard.ts`; add the message keys**

`platforms.web`: "Website" / "موقع ويب". `errors.webNotYet`: "This isn't available for websites yet." / "هذه الميزة غير متاحة للمواقع بعد."

- [ ] **Step 4: Narrow the mobile types**

`PlannerState.platform` becomes `MobilePlatform`. The three workspace components take `MobilePlatform`. Fix each resulting TypeScript error by narrowing with `isMobilePlatform` at the point where a project row enters mobile code, never by widening `PLATFORM_LABELS`.

- [ ] **Step 5: Call `mobileOnly(project)` right after access is checked in each mobile-only route**

`app/api/projects/[projectId]/agent`, `files`, `export`, `github`, `images`, `preview`, `publish`, `publish/web`, `theme`, `duplicate`, `session`, `server-key`, `sandbox-token`, `backend/connect`, and `app/api/jobs/build-step` (after it loads the build's project). Return its response when non-null.

- [ ] **Step 6: Generate the migration**

Run: `npm run db:generate`
Expected: `drizzle/0021_*.sql` containing `ALTER TYPE "public"."project_platform" ADD VALUE 'web';` and nothing else.

- [ ] **Step 7: Run everything**

Run: `npx tsc --noEmit` then `npm test`
Expected: no type errors; all tests PASS, including Task 1's snapshots unchanged and the i18n checks.

- [ ] **Step 8: Commit**

```bash
git add lib/projects.ts lib/web-projects lib/agent/instructions.ts components/workspace app/api drizzle messages tests/web-projects
git commit -m "feat(web): add the web platform behind WEB_PROJECTS, mobile routes refuse it"
```

---

### Task 3: Site files table, path rules and the sample site

**Files:**
- Modify: `db/schema.ts` (add `siteFiles`, `siteSandboxes`, `sitePreviewUsage`)
- Generate: `drizzle/0022_*.sql`
- Create: `lib/generated-site/files.ts`
- Create: `lib/generated-site/store.ts`
- Create: `lib/generated-site/sample-site.ts`
- Test: `tests/generated-site/files.test.ts`, `tests/generated-site/sample-site.test.ts`

**Interfaces:**
- Produces tables:
  - `site_files`: `project_id uuid → projects.id cascade`, `path text`, `content text not null`, `updated_at`; PK `(project_id, path)`.
  - `site_sandboxes`: `project_id uuid PK → projects.id cascade`, `user_id integer → users.id cascade not null`, `sandbox_id text`, `domain text`, `starting_until timestamp`, `session_started_at timestamp`, `deadline_at timestamp`, `usage_day text`, `usage_ms integer default 0 not null`, `updated_at`; index on `deadline_at`.
  - `site_preview_usage`: `user_id integer → users.id cascade`, `day text`, `usage_ms integer default 0 not null`; PK `(user_id, day)`.
- Produces (`files.ts`):
  - `type SiteFile = { path: string; content: string }`
  - `TEMPLATE_OWNED: readonly string[]` = `["proxy.ts", "next.config.ts", "package.json", "package-lock.json", "tsconfig.json", "postcss.config.mjs", "next-env.d.ts"]` plus every path under `appx/`, `node_modules/`, `.next/`.
  - `isSafeSitePath(path: string): boolean` — relative, POSIX `/` only, no `..` segment, no leading `/` or `.`-segment, no control chars or backslash, at most 200 chars, extension in `.ts .tsx .css .json .md .svg .txt`, first segment one of `app components lib server public data`, and not template-owned.
  - `siteFilesSignature(files: SiteFile[]): string` — sha256 over sorted `path\0content\0`.
- Produces (`store.ts`): `listSiteFiles(projectId: string): Promise<SiteFile[]>`; `putSiteFiles(projectId: string, files: SiteFile[], tx?: Tx): Promise<void>` — throws `UnsafeSitePathError` on the first unsafe path before writing anything; upserts.
- Produces (`sample-site.ts`): `sampleSiteFiles(siteName: string): SiteFile[]`, which returns:
  - `app/layout.tsx` (the root layout), which renders the header and footer around `children`
  - `app/globals.css`, which imports Tailwind 4 and maps the theme variables in `@theme`
  - `app/(marketing)/page.tsx`: a home page with a hero, three services and a call to action
  - `app/(marketing)/about/page.tsx`
  - `components/site-header.tsx`, with links to `/` and `/about` through `next/link`
  - `components/site-footer.tsx`

  Page paths use Phase 2's route groups (`pageFilePath`: `/` → `app/(marketing)/page.tsx`), so Phase 2 replaces the sample without moving files. Style with Tailwind utility classes, and keep literal colours out of everything except the variables in `app/globals.css`. This sample stands in until Phase 2's design directions replace it, so keep it tasteful and small. The project's `app/layout.tsx` and `app/globals.css` override the template's minimal defaults from Task 5.

- [ ] **Step 1: Write the failing tests**

```ts
it.each(["app/(marketing)/page.tsx", "components/site-header.tsx", "app/(marketing)/about/page.tsx", "public/logo.svg"])("accepts %s", (p) => expect(isSafeSitePath(p)).toBe(true))
it.each(["../x.ts", "/etc/passwd", "app/../proxy.ts", "proxy.ts", "appx/launcher.mjs", "package.json", "next.config.ts", "node_modules/x/index.ts", ".next/x", "app\\page.tsx", "app/page.exe", "app/\u0000.ts", "./app/page.tsx", "secrets/x.ts", "a".repeat(201) + ".ts"])("refuses %s", (p) => expect(isSafeSitePath(p)).toBe(false))
expect(siteFilesSignature([a, b])).toBe(siteFilesSignature([b, a]))
expect(siteFilesSignature([a])).not.toBe(siteFilesSignature([{ ...a, content: a.content + " " }]))
// sample-site.test.ts
expect(sampleSiteFiles("Physio Clinic").every((f) => isSafeSitePath(f.path))).toBe(true)
expect(sampleSiteFiles("Physio Clinic").find((f) => f.path === "app/(marketing)/page.tsx")!.content).toContain("Physio Clinic")
// and every sample file compiles: parse each .tsx with @babel/parser (plugins: jsx, typescript) without throwing
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/generated-site --configLoader runner` → FAIL.

- [ ] **Step 3: Implement the schema, `files.ts`, `store.ts`, `sample-site.ts`**

The site name is inserted as JSX text, escaped (`{"…"}` with `JSON.stringify`), never interpolated raw into code.

- [ ] **Step 4: Generate the migration** — `npm run db:generate` → `drizzle/0022_*.sql` creating only the three tables and the index.

- [ ] **Step 5: Run tests and types** — `npx tsc --noEmit` and `npm test` → PASS.

- [ ] **Step 6: Commit**

```bash
git add db/schema.ts drizzle lib/generated-site tests/generated-site
git commit -m "feat(web): store site files with safe paths, add the sample site"
```

---

### Task 4: Preview tokens and the template's request gate

**Files:**
- Create: `lib/site-sandbox/token.ts`
- Create: `site-template/appx/preview-auth.ts`
- Create: `site-template/proxy.ts`
- Test: `tests/site-sandbox/token.test.ts`, `tests/site-sandbox/proxy.test.ts`

**Interfaces:**
- Produces (`lib/site-sandbox/token.ts`, Node `node:crypto`):
  - `SITE_PREVIEW_TOKEN_TTL_SECONDS = 3600`
  - `sitePreviewSecret(projectId: string): string` — base64url HMAC-SHA256 of `site-preview:${projectId}` with a key derived like `lib/sandbox/token.ts` (`sha256("appxprompt-site:" + CLOUDHIKE_ENCRYPTION_KEY)`).
  - `siteInternalSecret(projectId: string): string` — same with `site-internal:${projectId}`.
  - `createSitePreviewToken(projectId: string, userId: number, now = Date.now(), ttl = SITE_PREVIEW_TOKEN_TTL_SECONDS): string` — `${projectId}.${userId}.${expSeconds}.${base64url HMAC-SHA256(sitePreviewSecret(projectId), "projectId.userId.exp")}`.
  - `sitePreviewEnterUrl(domain: string, token: string, to = "/"): string` — `${domain}/appx-enter?t=${token}&to=${encodeURIComponent(to)}`.
- Produces (`site-template/appx/preview-auth.ts`, Web Crypto only, no Node or Next imports, so tests and `proxy.ts` share it):
  - `PREVIEW_COOKIE = "appx_preview"`, `INTERNAL_HEADER = "x-appxprompt-internal"`
  - `verifyPreviewToken(token: string, projectId: string, secret: string, nowSeconds: number): Promise<boolean>` — never throws; constant-time compare.
  - `safeReturnPath(to: string | null): string` — a path starting with exactly one `/`, no `\`, no control chars, else `"/"`.
- Produces (`site-template/proxy.ts`): `proxy(request: NextRequest)` and `config = { matcher: "/:path*" }`:
  - `GET /appx-enter?t&to` — verify `t` against `APPX_PROJECT_ID` / `APPX_PREVIEW_SECRET` (from the launcher's env); on success redirect 303 to `safeReturnPath(to)` and set `appx_preview=<t>; Path=/; Max-Age=<seconds left>; HttpOnly; Secure; SameSite=None; Partitioned`; on failure 401.
  - `/appx-internal/health` and `/appx-internal/selfcheck` — require `INTERNAL_HEADER === APPX_INTERNAL_SECRET`; health → 200 `ok`; selfcheck → `APPX_SELFCHECK` JSON.
  - Anything else — 401 with a short plain-text body unless the `appx_preview` cookie verifies, or the request carries `INTERNAL_HEADER` equal to a non-empty `APPX_INTERNAL_SECRET` (constant-time compare); then `NextResponse.next()`. The internal header lets AppxPrompt's own server-side requests (Phase 3's page checks, Phase 7's self-tests) reach any path.

- [ ] **Step 1: Write the failing tests**

```ts
// token.test.ts (stubEnv CLOUDHIKE_ENCRYPTION_KEY)
const t = createSitePreviewToken(A, 7, NOW)
expect(await verifyPreviewToken(t, A, sitePreviewSecret(A), NOW / 1000)).toBe(true)
expect(await verifyPreviewToken(t, B, sitePreviewSecret(B), NOW / 1000)).toBe(false)       // other project's VM
expect(await verifyPreviewToken(t, A, sitePreviewSecret(A), NOW / 1000 + 3601)).toBe(false) // expired
expect(await verifyPreviewToken(t.slice(0, -2) + "xx", A, sitePreviewSecret(A), NOW / 1000)).toBe(false)
expect(await verifyPreviewToken("garbage", A, sitePreviewSecret(A), NOW / 1000)).toBe(false)
expect(sitePreviewSecret(A)).not.toBe(siteInternalSecret(A))
it.each(["//evil.com", "https://evil.com", "/\\evil.com", "/ok\r\nx", "", null])("safeReturnPath(%s) is /", (to) => expect(safeReturnPath(to)).toBe("/"))
expect(safeReturnPath("/about?x=1")).toBe("/about?x=1")

// proxy.test.ts: import { proxy } from "@/site-template/proxy"; stubEnv APPX_PROJECT_ID, APPX_PREVIEW_SECRET, APPX_INTERNAL_SECRET, APPX_SELFCHECK
// - /appx-enter with a valid token → 303, Location ends with "/about", Set-Cookie contains "appx_preview=", "Partitioned", "SameSite=None", "HttpOnly", "Secure"
// - /appx-enter with B's token → 401
// - / with no cookie → 401; with the valid cookie → passes (x-middleware-next header present)
// - /about with x-appxprompt-internal = APPX_INTERNAL_SECRET and no cookie → passes; with a wrong value → 401; with APPX_INTERNAL_SECRET unset and an empty header → 401
// - /appx-internal/selfcheck without the header → 401; with it → body equals APPX_SELFCHECK
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/site-sandbox --configLoader runner` → FAIL.

- [ ] **Step 3: Implement the three files.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md` first.

- [ ] **Step 4: Run tests** → PASS. `npx tsc --noEmit` → no errors.

- [ ] **Step 5: Commit**

```bash
git add lib/site-sandbox/token.ts site-template/appx/preview-auth.ts site-template/proxy.ts tests/site-sandbox
git commit -m "feat(web): signed preview tokens and the site template's request gate"
```

---

### Task 5: The site template, launcher and template snapshot

**Files:**
- Create: `site-template/package.json`, `site-template/package-lock.json`, `site-template/next.config.ts`, `site-template/tsconfig.json`, `site-template/postcss.config.mjs`, `site-template/app/layout.tsx`, `site-template/app/globals.css`, `site-template/app/(marketing)/page.tsx`, `site-template/.gitignore`
- Create: `site-template/appx/launcher.mjs`, `site-template/appx/launch-config.mjs`
- Create: `scripts/build-site-template.mjs`
- Modify: `tsconfig.json` (`exclude` adds `site-template/node_modules`, `site-template/.next`), `eslint` config to ignore `site-template/.next`, `.env.example` (`WEB_PROJECTS=`, `SITE_TEMPLATE_SNAPSHOT_ID=`, `SITE_PREVIEW_MAX_RUNNING=`)
- Test: `tests/site-sandbox/launch-config.test.ts`

**Interfaces:**
- Produces (`launch-config.mjs`, pure, no I/O):
  - `parseLaunchInput(line: string): { projectId: string; previewSecret: string; internalSecret: string; port: number; secrets: Record<string, string> }` — throws on malformed JSON or missing fields; **throws if any secret name starts with `NEXT_PUBLIC_` or isn't `/^[A-Z][A-Z0-9_]*$/`**.
  - `childEnv(input, base: Record<string, string>, selfcheck: { egressBlocked: boolean; envKeys: number }): Record<string, string>` — `base` + `secrets` + `APPX_PROJECT_ID`, `APPX_PREVIEW_SECRET`, `APPX_INTERNAL_SECRET`, `APPX_SELFCHECK` (JSON), `PORT`, `NEXT_TELEMETRY_DISABLED=1`.
- Produces (`launcher.mjs`): reads one line from stdin, runs the self-check (same rule as `sandbox-runtime/selfcheck.ts`: `https://example.com` must be unreachable; `envKeys` = number of secret names present), then spawns `node_modules/.bin/next dev -p <port> -H 0.0.0.0` in `site-template`'s directory with `childEnv(...)`, inheriting stdout/stderr. Logs never print env values.
- Produces (`scripts/build-site-template.mjs`): with `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID`, `VERCEL_TOKEN`: creates a sandbox (`image: "vercel/sandbox/node:24"`, `vcpus: 2`, network allowed), writes `site-template/` (without `node_modules`, `.next`) to `/vercel/sandbox/site`, runs `npm ci`, starts the launcher with dummy input, requests `/appx-internal/health` until 200 and `/` once (warms the dev cache), stops the process, calls `sandbox.snapshot({ expiration: 0 })`, prints `SITE_TEMPLATE_SNAPSHOT_ID=<id>`.
- Template content (Next.js App Router):
  - `app/globals.css` imports Tailwind 4 and defines the placeholder theme variables (`--color-background`, `--color-foreground`, `--color-primary`, `--color-muted`), mapped in `@theme`.
  - `app/layout.tsx` renders a bare `<html lang="en"><body>{children}</body></html>`, and `app/(marketing)/page.tsx` (the path Phase 2's `pageFilePath("/")` gives) shows a one-line placeholder. There's no `app/page.tsx`: two files for `/` are a Next.js build error. Both are self-contained, so the template runs and warms its cache with no project files; a project's files replace them.
  - `next.config.ts` sets `poweredByHeader: false`.

- [ ] **Step 1: Write the failing test**

```ts
expect(() => parseLaunchInput(JSON.stringify({ ...valid, secrets: { NEXT_PUBLIC_KEY: "x" } }))).toThrow()
expect(() => parseLaunchInput(JSON.stringify({ ...valid, secrets: { "bad-name": "x" } }))).toThrow()
expect(() => parseLaunchInput("not json")).toThrow()
const env = childEnv(parseLaunchInput(JSON.stringify(valid)), { PATH: "/bin" }, { egressBlocked: true, envKeys: 1 })
expect(env.OPENAI_API_KEY).toBe("sk-test")
expect(JSON.parse(env.APPX_SELFCHECK)).toEqual({ egressBlocked: true, envKeys: 1 })
expect(env.NEXT_TELEMETRY_DISABLED).toBe("1")
```

- [ ] **Step 2: Run to verify it fails** → FAIL.

- [ ] **Step 3: Build the template from the starter, then add the launcher**
  1. Copy `Skolaczk/next-starter` at the latest `main` commit into `site-template/`. Record the commit hash in `site-template/README.md`, and keep its licence as `LICENSE-next-starter.md`.
  2. Flatten `src/` to the root.
  3. Remove what the contract's table removes, and the dependencies that go with it.
  4. Replace its `proxy.ts` with Task 4's gate.
  5. Make `app/layout.tsx` and `app/(marketing)/page.tsx` the minimal versions described above (delete the starter's `app/page.tsx`), and keep `globals.css` with the theme variables.
  6. Add Vitest as a dev dependency.
  7. Run `npm install` inside `site-template/` to refresh its lock file.
  8. Check that `npx biome check .` and `npx tsc --noEmit` pass inside `site-template/`.

- [ ] **Step 4: Run the test** → PASS. `npx tsc --noEmit` → no errors.

- [ ] **Step 5: Check the template locally**

Run in `site-template/`: copy the sample files from `sampleSiteFiles("Test")` (a throwaway script or by hand), then `echo '{"projectId":"p","previewSecret":"s","internalSecret":"i","port":3100,"secrets":{}}' | node appx/launcher.mjs`.
Expected: `next dev` serves on 3100; `curl -i localhost:3100/` → 401; `curl -i -H "x-appxprompt-internal: i" localhost:3100/appx-internal/health` → 200. Delete the copied sample files afterwards.

- [ ] **Step 6: Build the snapshot**

Run: `node scripts/build-site-template.mjs`
Expected: prints `SITE_TEMPLATE_SNAPSHOT_ID=snap_…`. Put it in `.env` (not committed).

- [ ] **Step 7: Commit**

```bash
git add site-template scripts/build-site-template.mjs tsconfig.json .env.example eslint.config.* tests/site-sandbox/launch-config.test.ts
git commit -m "feat(web): Next.js site template, launcher and template snapshot script"
```

---

### Task 6: The site runner, its state and the usage caps

**Files:**
- Create: `lib/site-preview-protocol.ts` with only this type for now (Task 9 adds the rest):

```ts
export type SitePreviewStatus =
  | { state: "running"; url: string }                                  // sitePreviewEnterUrl(domain, token)
  | { state: "starting" }
  | { state: "paused"; reason: "project" | "user"; resumesAt: string } // ISO, next UTC midnight
  | { state: "busy" }                                                   // platform ceiling reached
  | { state: "unavailable" }
```

- Create: `lib/site-sandbox/runner.ts` (types, limits, `getSiteRunner()`)
- Create: `lib/site-sandbox/state.ts` (the only module touching `site_sandboxes` and `site_preview_usage`)
- Create: `lib/site-sandbox/vercel-site-runner.ts` (`createSiteRunner(deps)`, `createProductionSiteRunner()`)
- Modify: `lib/plans.ts` (add `sitePreviewDailyMs`)
- Test: `tests/site-sandbox/site-runner.test.ts`, `tests/site-sandbox/allowance.test.ts`

**Interfaces:**
- Produces (`runner.ts`):

```ts
import type { SitePreviewStatus } from "@/lib/site-preview-protocol" // defined in Task 9's file, created here so the client never imports runner code
export interface SiteRunner {
  open(input: { projectId: string; userId: number; plan: PlanId }): Promise<SitePreviewStatus>
  sync(projectId: string, files: SiteFile[]): Promise<boolean>
  stop(projectId: string): Promise<void>
}
export const SITE_PREVIEW_LIMITS = { port: 3000, sessionMs: 10 * 60_000, extendWhenMs: 5 * 60_000, extendByMs: 5 * 60_000, maxSessionMs: 4 * 3_600_000, startClaimMs: 120_000, startWaitMs: 90_000, vcpus: 2, defaultMaxRunning: 100 }
export function getSiteRunner(): SiteRunner // disabled runner (always "unavailable") unless webProjectsEnabled()
```

- Produces (`lib/plans.ts`): `sitePreviewDailyMs: { project: number; user: number }` on each plan — Free `{ project: 45 * 60_000, user: 45 * 60_000 }`, Pro `{ project: 3 * 3_600_000, user: 5 * 3_600_000 }`.
- Produces (`state.ts`): `SiteSandboxStore` with `get(projectId)`, `claimStart(projectId, userId, until)` (conditional upsert, as `dbSandboxState.claimStart`), `releaseClaim(projectId)`, `saveStarted(projectId, { sandboxId, domain, sessionStartedAt, deadlineAt })`, `saveDeadline(projectId, deadlineAt)`, `clearIfCurrent(projectId, sandboxId)`, `addProjectUsage(projectId, ms, day): Promise<number>`, `addUserUsage(userId, ms, day): Promise<number>`, `countRunning(now: Date): Promise<number>` (rows with `sandbox_id` set and `deadline_at > now`), and `dbSiteSandboxStore` implementing it.
- Produces (`vercel-site-runner.ts`): `createSiteRunner(deps: SiteRunnerDeps)` where `SiteRunnerDeps = { sdk: SiteSandboxSdk; state: SiteSandboxStore; files: (projectId: string) => Promise<SiteFile[]>; credentials: (projectId: string) => Promise<Record<string, string>>; allowedHosts: (projectId: string) => Promise<string[]>; fetch; now; snapshotId: string; maxRunning: number; keepAlive?(work: Promise<unknown>): void; sleep?(ms: number): Promise<void> }`. `SiteSandboxSdk` mirrors `SandboxSdk` in `lib/sandbox/vercel-runner.ts`, with `create` taking `source: { type: "snapshot", snapshotId }`.
- Behaviour of `open`:
  1. Running and healthy (`/appx-internal/health` with the internal header answers within 3 s) → extend if `deadline − now < extendWhenMs` and the session stays under `maxSessionMs`, charging `extendByMs` to both allowances first (not extending when either is over); return `running` with a fresh token.
  2. Running but unhealthy → `clearIfCurrent`, stop and delete the VM, refund unused time, continue to start.
  3. Not running → `claimStart`; on losing the claim return `starting`. On winning: `countRunning ≥ maxRunning` → release, `busy`. Charge `sessionMs` to project then user; if either total exceeds the plan's allowance → refund both, release, `paused` with that reason. Otherwise run the start in `keepAlive` and return `starting`.
  4. Start: `create({ name, source: snapshot, ports: [3000], timeout: sessionMs, resources: { vcpus }, persistent: false, networkPolicy: { allow: hosts } })`; write files under `site/`; `runCommand({ cmd: "node", args: ["site/appx/launcher.mjs"], detached: true, stdin })` with the launch JSON line; poll health until `startWaitMs`; read `/appx-internal/selfcheck` and refuse the VM unless `egressBlocked === true` and `envKeys` equals the number of credentials; `saveStarted`. Any failure: discard the VM, clear state, refund both charges.
- `allowedHosts` for Phase 1: the host of `NEXT_PUBLIC_APP_URL`, `fonts.googleapis.com`, `fonts.gstatic.com`, and the ImageKit endpoint's host when set. `credentials` returns `{}` in Phase 1. Both names stay: Phase 5 wires `siteRuntimeSecrets(projectId)` into `credentials`, and Phase 7 extends that function and `allowedHosts`.
- `sync`: when a VM is running, write each file under `site/` (refusing unsafe paths via `isSafeSitePath`) and return `true`; otherwise `false`.

- [ ] **Step 1: Write the failing tests** (fake SDK, in-memory store, fake clock and fetch, as in `tests/sandbox/vercel-runner.test.ts`)

```ts
it("creates one VM when two opens race", async () => {
  const [a, b] = await Promise.all([runner.open(input), runner.open(input)])
  expect([a.state, b.state].sort()).toEqual(["starting", "starting"])
  await settle()
  expect(sdk.created).toHaveLength(1)
  expect((await runner.open(input)).state).toBe("running")
})
it("hands out an enter URL on the VM's domain with a token for this project", ...)   // url starts with the fake domain + "/appx-enter?t=" and verifies with verifyPreviewToken
it("pauses at the project allowance with resumesAt at the next UTC midnight and refunds the charge", ...) // usage = allowance − sessionMs + 1; clock 23:59:30Z → resumesAt "…T00:00:00.000Z" next day; project and user usage unchanged
it("pauses on the user allowance across two projects", ...)
it("answers busy at the platform ceiling without charging", ...)
it("refuses a VM whose self-check reports open egress, discards it and refunds", ...)
it("extends a running VM near its deadline and charges both allowances", ...)
it("does not extend past maxSessionMs or over the allowance", ...)
it("replaces a VM that stops answering health", ...)
it("sends credentials only on stdin", ...) // fake create() options and writeFiles contain no credential value
it("sync writes files under site/ and refuses unsafe paths", ...)
it("is unavailable when WEB_PROJECTS is off", ...) // getSiteRunner()
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/site-sandbox --configLoader runner` → FAIL.

- [ ] **Step 3: Implement `runner.ts`, `state.ts`, `vercel-site-runner.ts`, and the plan limits.** `createProductionSiteRunner()` wires `@vercel/sandbox`, `dbSiteSandboxStore`, `listSiteFiles`, `SITE_TEMPLATE_SNAPSHOT_ID`, `SITE_PREVIEW_MAX_RUNNING ?? 100`, and `after()` from `next/server` for `keepAlive`, all loaded lazily as `createProductionVercelRunner` does.

- [ ] **Step 4: Run tests and types** → PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add lib/site-sandbox lib/site-preview-protocol.ts lib/plans.ts tests/site-sandbox
git commit -m "feat(web): site preview runner with per-project, per-user and platform caps"
```

---

### Task 7: The preview route

**Files:**
- Create: `app/api/projects/[projectId]/site-preview/route.ts`
- Test: `tests/site-sandbox/site-preview-route.test.ts`

**Interfaces:**
- Consumes: `getSiteRunner().open`, `getProjectAccess`, `getCurrentUser`, `sandboxAllowedFor`, `webProjectsEnabled`, `isWebPlatform`.
- Produces: `POST /api/projects/[projectId]/site-preview` → `200 SitePreviewStatus` JSON with `cache-control: no-store`. 401 `signInRequired` when signed out; 404 `projectNotFound` unless the caller is the owner of a `web` project, the flag is on, and `sandboxAllowedFor(user.id)`. The workspace calls it to start, to poll, and as its keep-alive ping.

- [ ] **Step 1: Write the failing tests** (pattern of `tests/sandbox/token-route.test.ts`, mocking the runner)

```ts
it("opens the preview for the owner of a web project", ...)            // runner.open called with { projectId, userId: 7, plan: "free" }; body = runner's status
it("401s a signed-out visitor", ...)
it.each([["a viewer", { role: "viewer" }], ["a stranger", null]])("404s %s without opening a VM", ...)
it("404s a mobile project", ...)
it("404s when WEB_PROJECTS is off", ...)
it("404s an owner outside SANDBOX_ALLOWED_USERS", ...)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement the route.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.
- [ ] **Step 4: Run the tests** → PASS.
- [ ] **Step 5: Commit**

```bash
git add app/api/projects/[projectId]/site-preview tests/site-sandbox/site-preview-route.test.ts
git commit -m "feat(web): owner-only site preview route"
```

---

### Task 8: Creating a Website project from the home page

**Files:**
- Modify: `app/page.tsx` (pass `webProjects={webProjectsEnabled()}`)
- Modify: `components/home/prompt-composer.tsx` (prop `webProjects: boolean`; options from `composerPlatforms(webProjects)`; `GlobeIcon` for `web`, `SmartphoneIcon` otherwise; restoring a draft only accepts platforms in that list)
- Modify: `app/api/projects/route.ts` (use `resolveNewProjectPlatform(platform, webProjectsEnabled())`; for `web`, call `putSiteFiles(projectId, sampleSiteFiles(title), tx)` inside the existing transaction)
- Test: `tests/web-projects/new-project.test.ts`

**Interfaces:**
- Consumes: `composerPlatforms`, `resolveNewProjectPlatform` (Task 2), `putSiteFiles`, `sampleSiteFiles` (Task 3).

- [ ] **Step 1: Write the failing test**

Extract the platform and seed decision into `newProjectSeed(platform: ProjectPlatform, title: string): SiteFile[]` in `lib/generated-site/sample-site.ts` (empty for mobile, `sampleSiteFiles(title)` for web) and test it:

```ts
expect(newProjectSeed("ios-android", "Habit Tracker")).toEqual([])
expect(newProjectSeed("web", "Physio Clinic").map((f) => f.path)).toContain("app/(marketing)/page.tsx")
```

- [ ] **Step 2: Run to verify it fails** → FAIL.
- [ ] **Step 3: Implement the composer, home page and API changes.** The dropdown stays exactly as it is when the flag is off.
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS (Task 1 snapshots unchanged; i18n checks pass).
- [ ] **Step 5: Commit**

```bash
git add app/page.tsx components/home/prompt-composer.tsx app/api/projects/route.ts lib/generated-site tests/web-projects
git commit -m "feat(web): create a Website project from the home page behind the flag"
```

---

### Task 9: The website workspace with a browser-frame preview

**Files:**
- Modify: `lib/site-preview-protocol.ts` (created in Task 6)
- Create: `hooks/use-site-preview.ts`
- Create: `components/workspace/site/site-workspace.tsx`, `components/workspace/site/site-preview.tsx`, `components/workspace/site/device-toggle.tsx`
- Modify: `app/workspace/[projectId]/page.tsx` (one branch right after access: a `web` project renders `<SiteWorkspace>`; nothing else in the page changes)
- Modify: `messages/en.json`, `messages/ar.json` (`workspace.site.*`)
- Test: `tests/web-projects/site-preview-protocol.test.ts`

**Interfaces:**
- Produces (`lib/site-preview-protocol.ts`):
  - `DEVICE_WIDTHS = { desktop: 1280, tablet: 834, phone: 390 } as const`, `type Device = keyof typeof DEVICE_WIDTHS`
  - `nextPollDelay(status: SitePreviewStatus, tabVisible: boolean): number | null` — `starting` 2000; `running` 60000 when visible, `null` when hidden; `busy` 10000; `paused` and `unavailable` `null`.
  - `isSafePreviewUrl(url: string, appOrigin: string): boolean` — `https:` and a different origin from `appOrigin`.
- Produces (`use-site-preview.ts`): `useSitePreview(projectId: string): { status: SitePreviewStatus | null; reload(): void }` — POSTs on mount and on `nextPollDelay`; resumes polling when the tab becomes visible; keeps the iframe `src` stable while the status stays `running` (a fresh token doesn't reload the frame), except that once the frame's token is older than `frameTokenMaxAgeMs` (50 minutes, exported from the protocol file) the next `running` URL replaces it, so the cookie never expires under an open frame.
- `SiteWorkspace` (props: `project: { id, title }`, `readOnly: boolean`): a header (back to home, title, a "Website" badge), a notice that building by chat arrives in a coming update, and `SitePreview`. For `readOnly` (shared viewers) it shows a message instead of starting a preview.
- `SitePreview`: a browser frame using AppxPrompt's existing tokens and `components/ui`, with an address bar showing the current path, reload, and the device toggle (the frame's width is `DEVICE_WIDTHS[device]`, scaled to fit the panel). States: **starting** (a calm progress indicator with "Starting your site…"), **running** (the iframe, `sandbox="allow-scripts allow-same-origin allow-forms allow-popups"`, rendered only if `isSafePreviewUrl`), **paused** (when it resumes, formatted in the person's time zone), **busy** ("Lots of sites are starting right now. Yours is next."), **unavailable**. No layout jump between states; keyboard reachable; correct right to left.

- [ ] **Step 1: Write the failing tests**

```ts
expect(nextPollDelay({ state: "starting" }, true)).toBe(2000)
expect(nextPollDelay({ state: "running", url }, true)).toBe(60000)
expect(nextPollDelay({ state: "running", url }, false)).toBeNull()
expect(nextPollDelay({ state: "paused", reason: "user", resumesAt }, true)).toBeNull()
expect(isSafePreviewUrl("https://abc.vercel.run/appx-enter?t=x", "https://appxprompt.com")).toBe(true)
expect(isSafePreviewUrl("https://appxprompt.com/x", "https://appxprompt.com")).toBe(false)
expect(isSafePreviewUrl("http://abc.vercel.run/", "https://appxprompt.com")).toBe(false)
expect(shouldSwapFrame({ frameSince: 0, now: 49 * 60_000 })).toBe(false)
expect(shouldSwapFrame({ frameSince: 0, now: 51 * 60_000 })).toBe(true)
```

`shouldSwapFrame({ frameSince, now }: { frameSince: number; now: number }): boolean` lives in the protocol file next to `frameTokenMaxAgeMs`.

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement the protocol, hook and components; add the messages in both languages.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS (including `tests/i18n/no-literal-text.test.ts` and `logical-classes.test.ts`).
- [ ] **Step 5: Check it by hand**

With `WEB_PROJECTS=1`, `SANDBOX_PROVIDER=vercel`, `SITE_TEMPLATE_SNAPSHOT_ID` set and migrations 0021–0022 applied: `npm run dev`, create a Website project, open it.
Expected: "Starting your site…", then the sample site in the frame; links between Home and About work; the device toggle resizes the frame; opening the preview URL in a private window without the cookie gives 401; a mobile project's workspace is unchanged. Check in Chrome, Firefox and Safari. **If Safari drops the partitioned cookie, stop and report it** (the fallback needs a design decision).

- [ ] **Step 6: Commit**

```bash
git add lib/site-preview-protocol.ts hooks/use-site-preview.ts components/workspace/site app/workspace messages tests/web-projects
git commit -m "feat(web): website workspace with a live browser-frame preview"
```

---

### Task 10: Measure, check browser sign-in, and record the results

**Files:**
- Create: `scripts/check-auth-cors.mjs`
- Modify: `docs/app-builder-roadmap.md` (new section "Website previews (phase 1)")
- Modify: `README.md` (environment variables: `WEB_PROJECTS`, `SITE_TEMPLATE_SNAPSHOT_ID`, `SITE_PREVIEW_MAX_RUNNING`; migrations 0021 and 0022 before deploying)

**Interfaces:**
- Produces (`check-auth-cors.mjs`): `node scripts/check-auth-cors.mjs <AUTH_URL>` sends an `OPTIONS` preflight for `POST /sign-in/email` with `Origin` set to each of `https://example-x7k2.vercel.run`, `https://physio-clinic-x7k2.appxprompt.com`, `https://physioclinic.com`, and `content-type` and `x-publishable-key` request headers, then prints each origin with `access-control-allow-origin`, `access-control-allow-headers`, and whether the browser would allow the call.

- [ ] **Step 1: Write and run the CORS check** against a real CloudHike project's `AUTH_URL`.
Expected: all three origins allowed. If any is refused, record it; Phase 5 then plans the sign-in proxy (spec §7).

- [ ] **Step 2: Measure start times.** Open a Website project's preview 5 times from cold (no VM) and 5 times while one is running, and record time to first `running` from the browser's network panel, plus the first page load inside the frame.
Expected: cold start median under 20 s (spec §5). **If it's slower, stop and report before Phase 2**, with the measurements.

- [ ] **Step 3: Write the roadmap section** — how website previews run (template snapshot, launcher, token gate, caps and their numbers), the measured times, the CORS result, the env vars, and the migrations. Update the README's environment table.

- [ ] **Step 4: Run** `npm test` → PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/check-auth-cors.mjs docs/app-builder-roadmap.md README.md
git commit -m "docs(web): record website preview start times and browser sign-in check"
```
