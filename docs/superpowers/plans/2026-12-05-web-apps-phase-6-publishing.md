# Website projects, Phase 6: publishing to `<name>.appxprompt.com` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Behind `WEB_PROJECTS=1`, the owner of a Website project clicks Publish and the site goes live at `<name>.appxprompt.com`, hosted in AppxPrompt's own separate Vercel team. Before that, AppxPrompt's cookies and state-changing routes are hardened so that customer sites on the same registrable domain can't read, plant or ride them.

**Architecture:** First come the domain mitigations. Every AppxPrompt cookie becomes `__Host-`-prefixed and host-only, and signed-in users are migrated without being logged out. A root `proxy.ts` refuses cross-origin state-changing `/api` requests, and site names are checked against a reserved list. Then a site publisher (`lib/publish/site/`) does five things:
1. It assembles the clean production tree: the template's files from the repo, plus the project's `site_files`, minus preview-only code, with the badge injected.
2. It runs Phase 3's quality gate with `build: true` in the preview sandbox.
3. It ensures one Vercel project per site in the sites team (`site-<projectId>`) and upserts that project's environment variables, secrets as `sensitive`.
4. It uploads the files and creates a production deployment.
5. On later looks (at most every 15 s), it follows the deployment and, once it's `READY`, reconciles the project's domains.

All Vercel calls live in `lib/publish/site/vercel.ts`. A one-time **holding project** owns the wildcard `*.appxprompt.com`. Any subdomain that no site project claims falls through to it, and it shows "This site is unavailable". That's how suspension works: suspending a site just removes its domains.

**Tech Stack:** Next.js 16.4 (App Router, `proxy.ts`, `after()`), Vercel REST API via `fetch`, Drizzle ORM + Postgres, `@babel/parser`, Vitest 4, next-intl.

**Spec:** `docs/superpowers/specs/2026-12-05-web-apps-design.md` (build-order step 7; §8 Publishing, the plans table in Goals 9, §10, "Domain for hosted sites", §14). Contract: `docs/superpowers/plans/2026-12-05-web-apps-contract.md`.

**Vercel client decision:** plain `fetch` in one module instead of `@vercel/sdk`. We call about ten endpoints, adding the SDK would mean a new dependency, and a fake `fetch` is how `lib/publish/expo.ts` is already tested.

## Contract changes

Folded into the contract on 2026-12-05. Specific to this plan's internals:
- The service OAuth state cookie is renamed to `appxprompt_service_oauth_state`. It shared the name `appxprompt_oauth_state` with the social sign-in state cookie, which only worked because the two had different paths, and `__Host-` requires `Path=/`.
- `publishFiles`' `opts.template` exists only for tests.
- Phase 5 already names the owner cookie `__Host-appx_owner`; Task 1's test only confirms it.

## Global Constraints

- Mobile and web stay independent. `tests/mobile-guard/` snapshots are never updated. Mobile publishing (`app/api/projects/[projectId]/publish/route.ts`, `publish/web/route.ts`, `lib/publish/web.ts`, `builds.ts`, `expo.ts`, `components/workspace/publish-dialog.tsx`) is not edited.
- Read the named file in `node_modules/next/dist/docs/` before writing any route, `proxy.ts`, `cookies()` or `after()` code (`AGENTS.md`).
- All Vercel deployment and domain calls go in `lib/publish/site/vercel.ts` and use only `SITES_VERCEL_TOKEN` / `SITES_VERCEL_TEAM_ID`, never `VERCEL_TOKEN` / `VERCEL_TEAM_ID`. The one exception is the operator script in Task 13.
- `SITES_DOMAIN` defaults to `appxprompt.com`. Sites live at `<name>.<SITES_DOMAIN>`.
- Vercel builds the adapted `Skolaczk/next-starter` template exactly as `site-template/package-lock.json` pins it (Next 16.4.6, TypeScript 7), using `npm ci` on Node `24.x`. These are the same versions the quality gate's `next build` ran in the sandbox, and nothing in the deployment upgrades them.
- Credential values exist only in the sealed column, the preview VM's process, and the site project's **sensitive** env vars. They never appear in logs, Sentry, API responses, `error` / `error_output`, or request bodies quoted in errors. Build output is scrubbed before it's stored.
- Published files carry no `data-af-source` stamps, no inspector, no preview gate (`proxy.ts`), no launcher, and nothing under `appx/`. The badge is injected by the publish step, never by the agent.
- `live_url` only changes when a deployment is `READY`. A failed build leaves the old version online.
- Vercel is asked about a deployment at most every 15 s per project (`CHECK_EVERY_MS` from `lib/publish/builds.ts`), and only while someone is looking (a GET).
- Web publishing is allowed on Free. On Free the badge is always included; Pro can turn it off.
- Every multi-step operation (project, env, upload, deployment, domains, suspend, delete) is safe to repeat and resumes from what already exists.
- Website publishing reports itself unavailable while legacy (unprefixed) session cookies are still accepted (Task 1), so no customer site goes live while a tossed legacy cookie could still sign someone in.
- Everything is behind `webProjectsEnabled()` and `isWebPlatform(project.platform)`.
- All interface text goes in both `messages/en.json` and `messages/ar.json` (the Copy section below), with logical classes and `dir="auto"` on user text. Addresses and build output are shown `dir="ltr"`.
- Migrations ship before the code that reads them.
- Tests: `npx vitest run <path> --configLoader runner`, `npm test`, `npx tsc --noEmit`.

## Review Focus

1. **A publish request dies part way**, after Vercel created the project, or after it created the deployment but before its id was saved. Publishing again should reuse the project (409 → read it), adopt the orphan deployment by `meta.appxAttempt`, and never create a second one. Test in Task 8.
2. **Two Publish clicks, or two tabs.** Exactly one attempt runs; the second gets 409 `sitePublishRunning`, and only one deployment exists. Test in Task 8.
3. **An update fails after an earlier success.** The old version stays online, `live_url` doesn't change, and the status is `failed` with a plain error, the scrubbed build output and Fix it. The next publish works. Test in Task 8.
4. **Odd site names**:
   - Generated from an all-Arabic or emoji site name, or one containing "AppxPrompt", the name falls back to `site-xxxx`.
   - Typed as `Physio-Clinic`, `www`, `a--b`, `xn--abc` or a 41-character name, input is normalized or refused with the right message.
   - When two projects claim the same free name at once, exactly one wins.

   Tests in Tasks 3 and 9.
5. **A signed-in person who only has the old `appxprompt_session` cookie.** During the migration window they stay signed in and are moved to `__Host-appxprompt_session`. After it, they're shown as signed out with no error, and the old cookie is cleared. Test in Task 1.
6. **A stale or local `lib/site-hosts.json`.** The stored file was written when the site was generated, maybe by a local AppxPrompt (`NEXT_PUBLIC_APP_URL=http://localhost:3000`) or before an ImageKit or app address change. A publish regenerates it from the current AppxPrompt env and never ships a loopback (`http://localhost`, `http://127.0.0.1`) frame-ancestor or connect host. Test in Task 6.
7. **A site name or tagline the share image's default font can't draw** (emoji, CJK, Arabic on an English site): the `next/og` image falls back to the colour-only layout Phase 2 uses for Arabic sites, instead of boxes. Test in Task 6.

## Copy (both message files, identical key paths)

`errors.*`:

| Key | English | Arabic |
|---|---|---|
| `sitePublishUnavailable` | Publishing websites isn't set up on this server yet. | نشر المواقع غير مُعدّ على هذا الخادم بعد. |
| `sitePublishRunning` | This site is already being published. Wait for it to finish. | يجري نشر هذا الموقع الآن. انتظر حتى ينتهي. |
| `siteSuspended` | This site has been taken down by AppxPrompt. Contact support to find out more. | أوقفت AppxPrompt هذا الموقع. تواصل مع الدعم لمعرفة المزيد. |
| `sitePublishAgentBusy` | Wait for the agent to finish, then publish. | انتظر حتى ينتهي الوكيل، ثم انشر. |
| `sitePublishNothingBuilt` | Build your site's pages before publishing it. | أنشئ صفحات موقعك قبل نشره. |
| `sitePublishMissingEnv` | Your site needs settings that aren't connected yet: {names}. Connect them, then publish. | يحتاج موقعك إلى إعدادات غير متصلة بعد: {names}. اربطها ثم انشر. |
| `sitePublishBuildFailed` | Your site has a problem that stops it from building, so it wasn't published. The version that was online stays online. | في موقعك مشكلة تمنع بناءه، لذلك لم يُنشر. تبقى النسخة المنشورة سابقًا متاحة. |
| `sitePublishCheckUnavailable` | We couldn't check your site before publishing. Try again in a few minutes. | تعذّر فحص موقعك قبل النشر. حاول مرة أخرى بعد بضع دقائق. |
| `sitePublishStartFailed` | Publishing couldn't start. Try again. | تعذّر بدء النشر. حاول مرة أخرى. |
| `sitePublishNeverReached` | Publishing stopped before it finished. Try again. | توقف النشر قبل أن يكتمل. حاول مرة أخرى. |
| `sitePublishCancelled` | Publishing was cancelled. Try again. | أُلغي النشر. حاول مرة أخرى. |
| `siteNameInvalid` | Use 3 to 40 lowercase letters, digits and single hyphens, starting and ending with a letter or digit. | استخدم من 3 إلى 40 حرفًا إنجليزيًا صغيرًا أو رقمًا أو شرطة مفردة، على أن يبدأ وينتهي بحرف أو رقم. |
| `siteNameReserved` | That address is reserved. Choose another. | هذا العنوان محجوز. اختر عنوانًا آخر. |
| `siteNameTaken` | Another site already uses that address. Choose another. | يستخدم موقع آخر هذا العنوان. اختر عنوانًا آخر. |
| `siteNameBusy` | Wait for publishing to finish before changing the address. | انتظر حتى ينتهي النشر قبل تغيير العنوان. |
| `siteNameStillInUse` | That address is still being released. Try again in a minute. | لا يزال هذا العنوان قيد التحرير. حاول مرة أخرى بعد دقيقة. |
| `siteDeleteFailed` | We couldn't take the website offline, so the project wasn't deleted. Try again. | تعذّر إيقاف الموقع، لذلك لم يُحذف المشروع. حاول مرة أخرى. |
| `siteBadgeLocked` | Removing the badge is part of Pro. | إزالة الشارة جزء من خطة Pro. |
| `siteCheckFailed` | Couldn't check on your site. Try again. | تعذّر التحقق من موقعك. حاول مرة أخرى. |

`workspace.site.publish.*`:
- `button`: Publish / نشر
- `publishing`: Publishing… / جارٍ النشر…
- `title`: Publish your website / انشر موقعك
- `intro`: Your site goes online at its own address. Publishing is free on every plan. / يصبح موقعك متاحًا على عنوانه الخاص. النشر مجاني في كل الخطط.
- `publish`: Publish / انشر
- `update`: Publish changes / انشر التغييرات
- `tryAgain`: Try again / حاول مرة أخرى
- `steps.checking`: Checking your site / فحص موقعك
- `steps.uploading`: Uploading / الرفع
- `steps.building`: Building / البناء
- `steps.going-live`: Going live / الإطلاق
- `closeHint`: You can close this. Publishing carries on. / يمكنك إغلاق هذه النافذة، فالنشر مستمر.
- `live`: Your site is live / موقعك متاح الآن
- `publishedAgo`: Published {time} / نُشر {time}
- `open`: Open site / افتح الموقع
- `openAdmin`: Open admin / فتح لوحة الإدارة
- `stillOnline`: Your last version is still online. / لا تزال نسختك السابقة متاحة.
- `details`: What the build said / ما أظهره البناء
- `fixIt`: Fix it / أصلحها
- `fixItMessage`: Publishing failed because the site didn't build. Fix it so it builds. Here's what the build said: / فشل النشر لأن الموقع لم يُبنَ. أصلحه حتى يُبنى. هذا ما أظهره البناء:
- `address.label`: Address / العنوان
- `address.change`: Change / تغيير
- `address.save`: Save / حفظ
- `address.cancel`: Cancel / إلغاء
- `address.moving`: Your new address is saved. The site moves to it within a few minutes, and the old address stops working. / حُفظ عنوانك الجديد. سينتقل الموقع إليه خلال دقائق، وسيتوقف العنوان القديم عن العمل.
- `badge.label`: Show "Made with AppxPrompt" / إظهار «صُنع باستخدام AppxPrompt»
- `badge.nextPublish`: Takes effect the next time you publish. / يسري التغيير عند النشر التالي.
- `badge.pro`: Remove it with Pro / أزلها مع Pro
- `badge.returns`: On Free, the badge is shown. It comes back the next time you publish. / في الخطة المجانية تظهر الشارة، وستعود عند النشر التالي.
- `suspendedTitle`: This site has been taken down / أُوقف هذا الموقع

`upgrade.remove-badge`:
- `title`: Remove the badge with Pro / أزل الشارة مع Pro
- `description`: On Free, published sites show a small "Made with AppxPrompt" link. Join Pro to turn it off. / تُظهر المواقع المنشورة في الخطة المجانية رابطًا صغيرًا «صُنع باستخدام AppxPrompt». انضم إلى Pro لإخفائه.

`projects.delete.descriptionWebsite`:
- English: Its pages, chat, and files are gone for good, including for anyone it's shared with. Its published website goes offline too. Its GitHub repository and CloudHike backend stay where they are.
- Arabic: تُحذف صفحاته ومحادثته وملفاته نهائيًا، حتى لمن شوركت معهم. ويتوقف موقعه المنشور أيضًا. يبقى مستودع GitHub وواجهة CloudHike الخلفية كما هما.

Badge text on sites: `BADGE_TEXT = { en: "Made with AppxPrompt", ar: "صُنع باستخدام AppxPrompt" }`. Holding page: "This site is unavailable" / "It may have been moved or taken down." and "هذا الموقع غير متاح" / "ربما نُقل أو أُوقف."

Each task adds the keys its code references, so `ErrorKey` type-checks.

---

### Task 1: Host-only `__Host-` cookies, with a graceful session migration

**Files:**
- Create: `lib/cookies.ts`
- Modify: `lib/session.ts`, `app/api/auth/session/route.ts`
- Modify (state cookies):
  - `app/api/auth/social/[provider]/route.ts`, `app/api/auth/social/complete/route.ts`
  - `lib/services/oauth.ts`, `app/api/projects/[projectId]/services/[slug]/oauth/start/route.ts`, `app/api/oauth/callback/route.ts`
  - `app/api/projects/[projectId]/github/connect/route.ts`, `app/api/github/callback/route.ts`
  - `app/api/projects/[projectId]/backend/connect/route.ts`, `app/api/cloudhike/callback/route.ts`
- Modify: `i18n/config.ts`, `i18n/request.ts`, `components/language-toggle.tsx`
- Modify: `tests/services/oauth.test.ts:40` (the renamed constant), `.env.example` (`SESSION_COOKIE_LEGACY_UNTIL=`)
- Create: `tests/publish/site/fixtures.ts`
- Test: `tests/security/cookies.test.ts`, `tests/security/session-migration.test.ts`

**Interfaces:**
- Produces (`lib/cookies.ts`, pure, safe on client and server):
  - `secureCookies(): boolean` — `process.env.NODE_ENV === "production"`
  - `hostCookieName(base: string, secure: boolean): string` — `` `__Host-${base}` `` when `secure`, else `base` (browsers refuse `__Host-` cookies without `Secure`, and local dev is plain http)
  - `hostCookieOptions(maxAge: number, secure = secureCookies()): { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: number }`, which never has a `domain`
- Produces (`lib/session.ts`):
  - `SESSION_COOKIE = "appxprompt_session"` (the base, unchanged) and `LEGACY_SESSION_COOKIE = "appxprompt_session"`
  - `sessionCookieName(secure = secureCookies())`
  - `legacySessionAccepted(now = Date.now(), env = process.env): boolean` — true only when `secureCookies()` and `now < Date.parse(env.SESSION_COOKIE_LEGACY_UNTIL)`. Unset or invalid means false.
  - `readSessionToken(jar: { get(name: string): { value: string } | undefined }, now?: number): { token: string; legacy: boolean } | null` — the new cookie wins, and the legacy cookie counts only while it's accepted
  - `getSessionToken()` uses `readSessionToken`
  - `migrateSessionCookie(): Promise<void>` — called only from a Route Handler. With a valid legacy-only session, it sets the new cookie and deletes the legacy one. With a legacy cookie that's no longer accepted, it deletes the legacy cookie.
  - `clearSessionCookie()` deletes both names
- Produces (`i18n/config.ts`): `localeCookieName(secure: boolean)`. `requestLocale()` reads the `__Host-` name first, then the legacy one.
- Produces (state cookies): each setter uses `hostCookieName(<base>, secureCookies())` with `hostCookieOptions(<maxAge>)`, so `Path=/` everywhere. Each delete uses `{ name, path: "/" }`. `lib/services/oauth.ts` `OAUTH_STATE_COOKIE` becomes `"appxprompt_service_oauth_state"`. State cookies get no legacy fallback: they last ten minutes at most, and a flow in progress during the deploy just shows its existing "link expired" or "error" result once.
- Produces (`tests/publish/site/fixtures.ts`):
  - `SITE_PLAN: SitePlan` — "Physio Clinic", locale `"en"`, pages `/` (marketing) and `/book` (app), one `bookings` collection, `backend` set
  - `SITE_PLAN_AR` — the same with `locale: "ar"` and `siteName: "عيادة العلاج"`
  - `SITE_PROJECT: Project` with `platform: "web"`
  - `FREE_USER`, `PRO_USER: SessionUser`

- [ ] **Step 1: Write the failing tests**

```ts
// cookies.test.ts
expect(hostCookieName("appxprompt_session", true)).toBe("__Host-appxprompt_session")
expect(hostCookieName("appxprompt_session", false)).toBe("appxprompt_session")
expect(hostCookieOptions(60, true)).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 60 })
const jar = (c: Record<string, string>) => ({ get: (n: string) => (n in c ? { value: c[n] } : undefined) })
// stubEnv NODE_ENV=production, SESSION_COOKIE_LEGACY_UNTIL=2026-12-20T00:00:00Z; BEFORE/AFTER are Date.parse values either side
expect(readSessionToken(jar({ "__Host-appxprompt_session": "new", appxprompt_session: "old" }), BEFORE)).toEqual({ token: "new", legacy: false })
expect(readSessionToken(jar({ appxprompt_session: "old" }), BEFORE)).toEqual({ token: "old", legacy: true })
expect(readSessionToken(jar({ appxprompt_session: "old" }), AFTER)).toBeNull()
// with SESSION_COOKIE_LEGACY_UNTIL unset → null
it("sets no cookie with a Domain anywhere", () => {
  // every .ts/.tsx under app, lib, components, i18n, hooks: for each match of /cookies\.set\(|store\.set\(|document\.cookie\s*=/,
  // the next 300 characters don't match /domain/i
})
it("names every cookie through hostCookieName", ...) // each file in COOKIE_SETTERS (the eight setters above + language-toggle) contains "hostCookieName(" or "sessionCookieName(" or "localeCookieName("
expect(SERVICE_OAUTH_STATE).not.toBe(SOCIAL_OAUTH_STATE) // the two OAUTH_STATE_COOKIE constants
it("makes the generated site's owner cookie host-only", () => {
  const all = generatedSiteFiles(SITE_PLAN).map((f) => f.content).join("\n")
  expect(all).toContain('"__Host-appx_owner"')
  expect(all).not.toMatch(/["']appx_owner["']/)                        // no unprefixed name left anywhere
  expect(generatedSiteFiles(SITE_PLAN).find((f) => f.path === "app/api/appx/owner/route.ts")!.content).not.toMatch(/domain\s*[:=]/i)
})

// session-migration.test.ts: mock next/headers cookies() with an in-memory jar recording set/delete, and getAuthSession/ensureUser
it("keeps a legacy session signed in during the window and moves it to __Host-", ...)
// GET /api/auth/session → body.user set; set("__Host-appxprompt_session", "old", { secure: true, path: "/", httpOnly: true }); delete("appxprompt_session")
it("shows a legacy-only session as signed out after the window, clears it, and answers 200", ...)
it("sign-out clears both cookies", ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/security --configLoader runner`
Expected: FAIL (`lib/cookies` missing, readSessionToken undefined).

- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/cookies.md` first (setting cookies is only allowed in Route Handlers and Server Functions, which is why the migration lives in `GET /api/auth/session`, the route every page load already calls from `lib/auth-client.tsx`).
  - `app/api/auth/session/route.ts` calls `migrateSessionCookie()` after `getCurrentUser()`.
  - The language toggle writes `` `${localeCookieName(location.protocol === "https:")}=${next}; path=/; max-age=31536000; samesite=lax${secure ? "; secure" : ""}` `` and expires the legacy `appxprompt-locale`.
  - Leave `sidebar_state` (`components/ui/sidebar.tsx`) as it is: the server never reads it, so a tossed value only flips a sidebar. Record that in Task 13's audit table.
  - The owner-cookie test passes as soon as it's written: Phase 5 already names it `__Host-appx_owner`. It guards against a regression.

- [ ] **Step 4: Run** `npx vitest run tests/security tests/services --configLoader runner`, then `npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add lib/cookies.ts lib/session.ts lib/services/oauth.ts lib/github lib/cloudhike/connect-state.ts app/api i18n components/language-toggle.tsx tests/security tests/services/oauth.test.ts tests/publish/site/fixtures.ts .env.example
git commit -m "fix(security): host-only __Host- cookies with a graceful session migration"
```

---

### Task 2: Refuse cross-origin state-changing requests

**Files:**
- Create: `lib/same-origin.ts`
- Create: `proxy.ts` (repo root; AppxPrompt has no proxy or middleware today)
- Test: `tests/security/same-origin.test.ts`, `tests/security/origin-coverage.test.ts`

**Interfaces:**
- Produces (`lib/same-origin.ts`):
  - `ORIGIN_CHECK_EXEMPT: readonly { prefix: string; reason: string }[]` =
    - `/api/apps/` — the generated apps' and sites' gateway. It sends CORS `*` and uses no AppxPrompt cookies.
    - `/api/jobs/` — CloudHike Jobs, signed.
    - `/api/billing/webhook` — Stripe, signed.
  - `appOrigins(request: Request, env = process.env): string[]` — `new URL(NEXT_PUBLIC_APP_URL).origin`, plus `new URL(request.url).origin` when `env.VERCEL_ENV !== "production"` (local dev and AppxPrompt's own preview deployments). When `NEXT_PUBLIC_APP_URL` is unset, it's the request's origin only.
  - `originCheckApplies(method: string, pathname: string): boolean` — the method isn't GET, HEAD or OPTIONS, and the path is under `/api/` and not under any exempt prefix.
  - `assertSameOrigin(request: Request, env = process.env): Response | null`. When the check applies:
    - With an `Origin` header, the request is allowed only if the origin is exactly in `appOrigins`. Anything else is refused, including `null`, another scheme, a sibling subdomain, or a longer host.
    - Without `Origin`, the request is allowed when `Sec-Fetch-Site` is absent (non-browser clients carry no ambient cookies) or is `same-origin`, and refused otherwise.
    - A refusal is `403`, JSON `{ code: "cross-origin" }` with no text, since only attackers ever see it.
- Produces (`proxy.ts`): `proxy(request: NextRequest)` returns `assertSameOrigin(request) ?? NextResponse.next()`, with `config = { matcher: "/api/:path*" }`.

- [ ] **Step 1: Write the failing tests**

```ts
// stubEnv NEXT_PUBLIC_APP_URL=https://appxprompt.com, VERCEL_ENV=production
const post = (headers: Record<string, string>, path = "/api/projects") => new Request(`https://appxprompt.com${path}`, { method: "POST", headers })
expect(assertSameOrigin(post({ origin: "https://appxprompt.com" }))).toBeNull()
it.each(["https://physio-x7k2.appxprompt.com", "https://appxprompt.com.evil.com", "http://appxprompt.com", "null"])("refuses Origin %s", async (origin) => {
  const refused = assertSameOrigin(post({ origin }))!
  expect(refused.status).toBe(403)
  expect(await refused.json()).toEqual({ code: "cross-origin" })
})
expect(assertSameOrigin(post({}))).toBeNull()                                   // curl, server-to-server
expect(assertSameOrigin(post({ "sec-fetch-site": "same-origin" }))).toBeNull()
expect(assertSameOrigin(post({ "sec-fetch-site": "same-site" }))!.status).toBe(403) // a sibling site with Origin stripped
expect(assertSameOrigin(new Request("https://appxprompt.com/api/projects", { headers: { origin: "https://evil.appxprompt.com" } }))).toBeNull() // GET
expect(assertSameOrigin(post({ origin: "https://evil.example" }, "/api/apps/p1/data/x"))).toBeNull() // exempt gateway
// VERCEL_ENV=preview: a request to https://appxprompt-git-x.vercel.app with that Origin → null
// proxy(): a refused request gets 403; an allowed one has the x-middleware-next header

// origin-coverage.test.ts
it("covers every state-changing API route except the listed exemptions", () => {
  // walk app/api/**/route.ts; for files exporting POST|PUT|PATCH|DELETE (function or const), turn the file path into a URL path
  // (strip "app", "/route.ts"; [x] → "x"), and expect originCheckApplies("POST", path) to be true unless it starts with an exempt prefix
})
it("lists no stale exemption", ...) // each ORIGIN_CHECK_EXEMPT prefix matches at least one existing route file
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/security --configLoader runner` → FAIL.

- [ ] **Step 3: Implement both files.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md` first.

- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit`
Expected: PASS. Existing route tests call handlers directly, so they're unaffected.

- [ ] **Step 5: Check by hand.** With `npm run dev`, sign in, then from a page on another origin run `fetch("http://localhost:3000/api/projects", { method: "POST", credentials: "include" })`.
Expected: 403. Creating a project in the app still works.

- [ ] **Step 6: Commit**

```bash
git add lib/same-origin.ts proxy.ts tests/security
git commit -m "fix(security): refuse cross-origin state-changing API requests"
```

---

### Task 3: Site names and the plan features

**Files:**
- Create: `lib/publish/site/names.ts`
- Modify: `lib/plans.ts` (`customDomain`, `removeBadge`, `"remove-badge"` reason)
- Modify: `components/billing/upgrade-dialog.tsx` (icon for `"remove-badge"`: `SparklesIcon`)
- Modify: `messages/en.json`, `messages/ar.json` (`upgrade.remove-badge`, `errors.siteName*`)
- Test: `tests/publish/site/names.test.ts`, `tests/billing/plans.test.ts` (or the existing plans test file)

**Interfaces:**
- Produces (`names.ts`, pure):
  - `RESERVED_SITE_NAMES: ReadonlySet<string>` — the spec's list plus names AppxPrompt or mail and DNS may use:
    - Spec: `www app api auth admin mail docs status support billing cdn assets preview`
    - AppxPrompt pages: `blog help dashboard account accounts login signin signup sso oauth id`
    - Assets and services: `static media files img images ws webhooks jobs sandbox sites site`
    - Environments: `dev staging test beta`
    - Mail and DNS: `smtp imap pop ftp ns1 ns2 mx email`
    - Policy and company pages: `security abuse legal privacy terms about pricing store shop pay payments checkout careers news community forum`
    - Developer and system: `developer developers console portal my me root system internal git github`
  - `SITE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/` (3–40 characters)
  - `normalizeSiteName(raw: string): string` — trim and lowercase
  - `siteNameProblem(name: string): "invalid" | "reserved" | null` — `invalid` when the pattern fails, the name contains `--` (this also rules out punycode `xn--`), or it contains `appxprompt`; `reserved` when the name is in the set
  - `isValidSiteName(name: string): boolean` — `siteNameProblem(name) === null`
  - `siteNameFor(siteName: string, random = randomSuffix): string` — NFKD, strip combining marks, lowercase, runs of non-`[a-z0-9]` → `-`, trim `-`, cut to 30 and re-trim. Empty, or containing `appxprompt`, becomes `"site"`. Then `` `${slug}-${random()}` ``.
  - `randomSuffix(): string` — 4 characters from `abcdefghijkmnpqrstuvwxyz23456789`, via `node:crypto` `randomInt`
- Produces (`lib/plans.ts`):
  - `PLANS[*]` gains `customDomain: boolean; removeBadge: boolean` — Free `false/false`, Pro `true/true`
  - `UPGRADE_REASONS` gains `"remove-badge"`

- [ ] **Step 1: Write the failing tests**

```ts
expect(siteNameFor("Physio Clinic", () => "x7k2")).toBe("physio-clinic-x7k2")
expect(siteNameFor("Café Zoë's", () => "x7k2")).toBe("cafe-zoe-s-x7k2")
expect(siteNameFor("عيادة العلاج", () => "x7k2")).toBe("site-x7k2")
expect(siteNameFor("🚀🚀", () => "x7k2")).toBe("site-x7k2")
expect(siteNameFor("My AppxPrompt Shop", () => "x7k2")).toBe("site-x7k2")
expect(siteNameFor("a".repeat(80), () => "x7k2")).toHaveLength(35)
expect(isValidSiteName(siteNameFor("Physio Clinic"))).toBe(true)
expect(normalizeSiteName("  Physio-Clinic ")).toBe("physio-clinic")
it.each(["ab", "-abc", "abc-", "a--b", "xn--abc", "a".repeat(41), "my_site", "appxprompt-help"])("%s is invalid", (n) => expect(siteNameProblem(n)).toBe("invalid"))
it.each(["www", "api", "auth", "admin", "preview", "status"])("%s is reserved", (n) => expect(siteNameProblem(n)).toBe("reserved"))
expect(randomSuffix()).toMatch(/^[a-km-z2-9]{4}$/)
// plans
expect(PLANS.free).toMatchObject({ customDomain: false, removeBadge: false })
expect(PLANS.pro).toMatchObject({ customDomain: true, removeBadge: true })
expect(UPGRADE_REASONS).toContain("remove-badge")
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/publish/site/names.test.ts --configLoader runner` → FAIL.
- [ ] **Step 3: Implement `names.ts` and the plan features; add the icon and the messages.**
- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit` → PASS (i18n key parity included).
- [ ] **Step 5: Commit**

```bash
git add lib/publish/site/names.ts lib/plans.ts components/billing/upgrade-dialog.tsx messages tests/publish/site tests/billing
git commit -m "feat(web): site names with a reserved list, and the badge and domain plan features"
```

---

### Task 4: The `site_publishes` table, its store and the client protocol

**Files:**
- Modify: `db/schema.ts` (enum `site_publish_status`, table `sitePublishes`, type `SitePublish`)
- Generate: `drizzle/00NN_*.sql` (the next free number after Phase 5's)
- Create: `lib/site-publish-protocol.ts`
- Create: `lib/publish/site/store.ts`
- Test: `tests/publish/site/protocol.test.ts`, `tests/publish/site/store.test.ts` (against the memory store from `tests/publish/site/fakes.ts`, which this task creates)

**Interfaces:**
- Produces (`lib/site-publish-protocol.ts`, client-safe):
  - `SITE_PUBLISH_STATUSES = ["idle", "deploying", "ready", "failed", "suspended"] as const`, `type SitePublishStatus`
  - `SITE_PUBLISH_STEPS = ["checking", "uploading", "building", "going-live"] as const`, `type SitePublishStep`
  - `type SitePublishSummary = { status: SitePublishStatus; step: SitePublishStep | null; name: string | null; address: string | null; url: string | null; error: string | null; buildOutput: string | null; publishedAt: string | null; badge: boolean; canRemoveBadge: boolean }`
    - `address` is `https://<name>.<SITES_DOMAIN>` once a name exists.
    - `url` is the live address. It's set only after a `READY`, and stays through failed updates.
    - `badge` is the badge the next publish will use.
  - `type SitePublishState = { available: boolean; site: SitePublishSummary | null }` — what `GET /publish/site` answers
  - `sitePublishPollDelay(site: SitePublishSummary | null, tabVisible: boolean): number | null` — 5000 while `deploying` and visible, else `null`
- Produces (table `site_publishes`):

  | Column | Type |
  |---|---|
  | `project_id` | uuid PK → `projects.id`, cascade |
  | `vercel_project_id` | text |
  | `name` | text, `uniqueIndex("site_publishes_name_idx")` |
  | `status` | `site_publish_status`, default `idle`, not null |
  | `step` | text `$type<SitePublishStep>()` |
  | `attempt_id` | uuid |
  | `deployment_id` | text |
  | `live_url` | text |
  | `error` | text, a `storeFailure` envelope |
  | `error_output` | text, scrubbed, at most 8000 characters |
  | `badge` | boolean, default true, not null |
  | `custom_domain` | text |
  | `custom_domain_status` | text |
  | `started_at`, `checked_at`, `published_at`, `suspended_at` | timestamp |
  | `suspended_by` | integer → `users.id`, set null |
  | `suspended_reason` | text |
  | `created_at`, `updated_at` | timestamp |
- Produces (`store.ts`, the only module touching `site_publishes`): `interface SitePublishStore` and `dbSitePublishStore`, with:
  - `get(projectId): Promise<SitePublish | null>`
  - `beginAttempt(projectId, { attemptId, startedAt }): Promise<SitePublish | null>` — a conditional upsert to `status: "deploying", step: "checking", deploymentId: null, error: null, errorOutput: null`. It keeps `name`, `liveUrl` and `vercelProjectId`, and returns `null` when the row's status is `deploying` or `suspended`.
  - `updateAttempt(projectId, attemptId, patch: Partial<Pick<SitePublish, "step" | "deploymentId" | "vercelProjectId" | "name">>): Promise<SitePublish | null>` — applies only `where attempt_id = attemptId and status = 'deploying'`
  - `finishAttempt(projectId, attemptId, outcome: { status: "ready"; liveUrl: string; publishedAt: Date } | { status: "failed"; error: string; errorOutput: string | null }): Promise<SitePublish | null>` — the same guard, and it also sets `step: null`
  - `markChecked(projectId, at: Date)`
  - `claimName(projectId, name): Promise<boolean>` — an upsert that creates an `idle` row if there's none. It returns false on the unique violation (Postgres `23505`) and refuses rows that are `deploying` or `suspended`; the caller checks those first.
  - `setBadge(projectId, show: boolean)` — upsert
  - `suspend(projectId, { by: number; reason: string | null; at: Date }): Promise<SitePublish>` — upsert to `suspended`, clearing `attempt_id` and `step`
  - `unsuspend(projectId): Promise<SitePublish | null>` — status becomes `liveUrl ? "ready" : "idle"`, and the `suspended_*` columns are cleared
  - `setVercelProject(projectId, id)`
- Produces (`tests/publish/site/fakes.ts`): `memorySitePublishStore(): SitePublishStore & { rows: Map<string, SitePublish> }`, with the same guards as the database store.

- [ ] **Step 1: Write the failing tests**

```ts
expect(sitePublishPollDelay({ ...summary, status: "deploying" }, true)).toBe(5000)
expect(sitePublishPollDelay({ ...summary, status: "deploying" }, false)).toBeNull()
expect(sitePublishPollDelay({ ...summary, status: "ready" }, true)).toBeNull()
// store contract, run against memorySitePublishStore():
it("refuses a second attempt while one is deploying, and any attempt while suspended", ...)
it("ignores an old attempt's writes once a newer attempt began", ...) // updateAttempt(p, oldId, …) → null, row unchanged
it("keeps live_url through a new attempt and a failed finish", ...)
it("lets only one project claim a name", ...) // claimName(A,"x") true, claimName(B,"x") false
it("unsuspends to ready when it was live, else idle", ...)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement the schema, protocol, `dbSitePublishStore` and the memory store.** `dbSitePublishStore.claimName` catches only error code `23505`.
- [ ] **Step 4: Generate the migration** — `npm run db:generate`
Expected: one new file creating `site_publish_status`, `site_publishes` and `site_publishes_name_idx`, and nothing else.
- [ ] **Step 5: Run** `npm test` and `npx tsc --noEmit` → PASS.
- [ ] **Step 6: Commit**

```bash
git add db/schema.ts drizzle lib/site-publish-protocol.ts lib/publish/site/store.ts tests/publish/site
git commit -m "feat(web): site_publishes table, store and publish protocol"
```

---

### Task 5: The Vercel client for the sites team

**Files:**
- Create: `lib/publish/site/config.ts`
- Create: `lib/publish/site/vercel.ts`
- Modify: `.env.example` (`SITES_VERCEL_TEAM_ID=`, `SITES_VERCEL_TOKEN=`, `SITES_DOMAIN=appxprompt.com`, `SITES_HOLDING_PROJECT=`, `SITE_ADMIN_USERS=`)
- Test: `tests/publish/site/vercel.test.ts`, `tests/publish/site/config.test.ts`

**Interfaces:**
- Produces (`config.ts`):
  - `type SitesConfig = { token: string; teamId: string; domain: string; holdingProject: string }`
  - `sitesConfig(env = process.env): SitesConfig | null` — null unless the token, team and holding project are all set. `domain` is `SITES_DOMAIN` lowercased, or `"appxprompt.com"`, and it must match `/^[a-z0-9-]+(\.[a-z0-9-]+)+$/`.
  - `sitePublishingAvailable(env = process.env, now = Date.now()): boolean` — `sitesConfig(env) !== null && Boolean(env.CLOUDHIKE_ENCRYPTION_KEY) && !legacySessionAccepted(now, env)`
  - `siteProjectName(projectId: string): string` — `` `site-${projectId}` ``
  - `siteHost(name: string, config: SitesConfig): string` — `` `${name}.${config.domain}` ``
- Produces (`vercel.ts`, base `https://api.vercel.com`; every call adds `?teamId=<teamId>`, `authorization: Bearer <token>`, `AbortSignal.timeout(30_000)` and `cache: "no-store"`):
  - `class VercelError extends Error { status: number; code: string | null }` — the message holds only the method, the path without query, the status and Vercel's `error.code` / `error.message`, never a request body
  - `type SiteEnvVar = { key: string; value: string; secret: boolean }`
  - `type DeploymentState = "building" | "ready" | "error" | "canceled"` — `QUEUED`, `INITIALIZING`, `BLOCKED` and `BUILDING` map to `"building"`
  - `interface VercelSites`, from `createVercelSites(config: SitesConfig, fetchImpl = fetch)`:

    | Method | Request and behaviour |
    |---|---|
    | `ensureProject(name): Promise<{ id: string }>` | `GET /v9/projects/{name}`; on 404, `POST /v11/projects` `{ name, framework: "nextjs", ssoProtection: { deploymentType: "all_except_custom_domains" } }`; on 409, `GET` again |
    | `upsertEnv(projectId, vars: SiteEnvVar[])` | One `POST /v10/projects/{id}/env?upsert=true` with an array of `{ key, value, type: secret ? "sensitive" : "encrypted", target: ["production"] }`; no-op for `[]` |
    | `uploadFile(data: Buffer): Promise<{ sha: string; size: number }>` | `POST /v2/files`, `content-type: application/octet-stream`, `x-vercel-digest: <sha1 hex>`, `content-length` |
    | `createDeployment({ projectId, name, files: { file: string; sha: string; size: number }[], meta: Record<string, string> }): Promise<{ id: string }>` | `POST /v13/deployments?skipAutoDetectionConfirmation=1` `{ name, project: projectId, target: "production", files, meta, projectSettings: { framework: "nextjs", nodeVersion: "24.x", installCommand: "npm ci" } }` |
    | `getDeployment(id): Promise<{ state: DeploymentState; errorMessage: string \| null }>` | `GET /v13/deployments/{id}` (`readyState`, `errorMessage`) |
    | `findDeploymentByMeta(projectId, key, value): Promise<string \| null>` | `GET /v6/deployments?projectId=&limit=20`, first `deployments[].meta[key] === value` → its `uid` |
    | `buildLogTail(id, lines = 60): Promise<string>` | `GET /v3/deployments/{id}/events?direction=backward&limit=300`; keeps `type` `stdout` / `stderr`, text from `payload.text ?? text`, back in chronological order, the last `lines` lines |
    | `listDomains(projectId): Promise<string[]>` | `GET /v9/projects/{id}/domains` → `domains[].name` |
    | `addDomain(projectId, domain): Promise<void>` | `POST /v10/projects/{id}/domains` `{ name }`. A 400 or 409 while `listDomains` already includes it counts as success; any other 409 throws `VercelError` with status 409. |
    | `removeDomain(projectId, domain)` | `DELETE /v9/projects/{id}/domains/{domain}`; 404 is success |
    | `deleteProject(idOrName)` | `DELETE /v9/projects/{idOrName}`; 404 is success |

  Shapes were checked against the Vercel REST docs: the multi-project platforms reference, create deployment, sensitive env vars, add project domain, and deployment protection.

- [ ] **Step 1: Write the failing tests** (fake `fetch` recording `{ method, url, headers, body }`, answering from a route table)

```ts
it("reuses an existing project", ...)                    // GET 200 → no POST; returns its id
it("creates with Standard Protection and reads it back on 409", ...)
// POST body toEqual { name: "site-<id>", framework: "nextjs", ssoProtection: { deploymentType: "all_except_custom_domains" } }
it("upserts env in one request, secrets as sensitive", ...)
// url contains "/v10/projects/prj_1/env?upsert=true&teamId=team_s"
// body toEqual [{ key: "APPXPROMPT_SERVER_KEY", value: "k", type: "sensitive", target: ["production"] }, { key: "NEXT_PUBLIC_X", value: "v", type: "encrypted", target: ["production"] }]
it("uploads with the sha1 digest", ...)                   // header x-vercel-digest === sha1("hello"), returns { sha, size: 5 }
it("creates a production deployment from sha references", ...) // body.target "production", body.files[0] toEqual { file, sha, size }, body.meta.appxAttempt
it.each([["QUEUED", "building"], ["INITIALIZING", "building"], ["BLOCKED", "building"], ["BUILDING", "building"], ["READY", "ready"], ["ERROR", "error"], ["CANCELED", "canceled"]])("maps %s", ...)
it("treats a domain already on the project as added, and another project's as 409", ...)
it("ignores 404 when removing a domain or deleting a project", ...)
it("sends the sites token and team on every call", ...)    // stubEnv VERCEL_TOKEN="main"; no header contains "main"
it("never puts a request body in an error", ...)           // env upsert answered 400 → error.message does not contain the secret value
expect(sitesConfig({ SITES_VERCEL_TOKEN: "t", SITES_VERCEL_TEAM_ID: "team", SITES_HOLDING_PROJECT: "prj_h" })!.domain).toBe("appxprompt.com")
expect(sitesConfig({ SITES_VERCEL_TOKEN: "t" })).toBeNull()
// sitePublishingAvailable is false while legacySessionAccepted is true (stub NODE_ENV production and a future SESSION_COOKIE_LEGACY_UNTIL)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement `config.ts` and `vercel.ts`.**
- [ ] **Step 4: Run** the tests and `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/publish/site/config.ts lib/publish/site/vercel.ts .env.example tests/publish/site
git commit -m "feat(web): Vercel client for the customer sites team"
```

---

### Task 6: The production file bundle and the badge

**Files:**
- Create: `lib/generated-site/template-files.ts` (the name Phase 8 requires)
- Create: `lib/publish/site/bundle.ts`
- Modify: `next.config.ts` (`outputFileTracingIncludes` / `outputFileTracingExcludes` for the site publish route)
- Modify: `lib/generated-site/generate/server.ts` (`siteHostsFile` gains `{ publish?: boolean }`)
- Modify: `lib/generated-site/generate/shell.ts` (`openGraphImage`: the colour-only fallback for text the default font can't draw)
- Test: `tests/publish/site/bundle.test.ts`, `tests/generated-site/server-files.test.ts`, `tests/generated-site/shell.test.ts`

**Interfaces:**
- Consumes: `SiteFile`, `isSafeSitePath` (Phase 1), `SitePlan` (Phase 2).
- Produces (`template-files.ts`, synchronous, server only):
  - `siteTemplateFiles(): SiteFile[]` and `siteTemplateBinaryFiles(): { path: string; data: Buffer }[]`
  - Both walk `path.join(process.cwd(), "site-template")` with `readdirSync` / `readFileSync`, using POSIX relative paths and skipping `node_modules/`, `.next/`, `.git/` and `.env*`.
  - A file is text when `Buffer.from(buf.toString("utf8"), "utf8").equals(buf)`; otherwise it's binary.
  - The walk runs once per process (cached in module scope), and the results are sorted by path.
  - `package-lock.json` is a text file and is published, because Vercel's `npm ci` needs it to install exactly the pinned versions.
- Produces (`bundle.ts`):
  - `BADGE_PATH = "components/appx-badge.tsx"`, `BADGE_TEXT` (from the Copy section)
  - `PUBLISH_STUBS: Record<string, string>` — starts as `{}` (see Step 3)
  - `isPublishedPath(path: string): boolean` — false for `proxy.ts` (the preview gate), `instrumentation-client.ts` (Phase 4's dev-only inspector loader), anything under `appx/` (preview-only), `node_modules/`, `.next/`, `.git/` or `.github/` (Phase 8's export adds its own `ci.yml`), and `.env*`. Template-owned production code (`lib/security-headers.ts`, Phase 7's `lib/appx-server/**`) is published like any other `lib/` file.
  - `class PublishBundleError extends Error { reason: "preview-import" | "stamp" | "no-body"; path: string }`
  - `publishFiles(plan: SitePlan, files: SiteFile[], opts: { badge: boolean; template?: SiteFile[] }): SiteFile[]`:
    1. Merge `files` (the project's own) over `opts.template ?? siteTemplateFiles()` by path, with project files winning.
    2. Drop paths where `!isPublishedPath`, and always drop any incoming `BADGE_PATH`.
    3. Add `PUBLISH_STUBS`.
    4. Throw `stamp` if any content contains `data-af-source`.
    5. For each `.ts`, `.tsx`, `.js` or `.mjs`, resolve every `import … from "x"`, `export … from "x"` and `import("x")` specifier: `@/a/b` → `a/b`, relative ones against the file's folder. Throw `preview-import` if one lands under `appx/` or on `proxy`.
    6. When `opts.badge`, add `BADGE_PATH` and inject it into `app/layout.tsx` as shown below.
    7. Replace `lib/site-hosts.json` with `siteHostsFile(plan.backend, { publish: true })`, built from the current AppxPrompt env at publish time and never the stored copy. With `publish: true`, the loopback origins Phase 2 adds for a local AppxPrompt (`localHttpOrigin`) are left out. If any `http:` origin or a `localhost`/`127.0.0.1`/`[::1]` host is still in `frameAncestors`, `connect` or `images`, it throws `PublishBundleError` with reason `"loopback-host"`. Publishing from a local AppxPrompt therefore fails with a plain error instead of shipping a site that a local page may frame.

    The output is sorted by path.
- `PublishBundleError.reason` gains `"loopback-host"`.
- Share image (`openGraphImage` in Phase 2's `shell.ts`): `next/og`'s default font draws Latin text only. When `siteName` or `tagline` has a character outside `/^[\p{Script=Latin}\p{Script=Common}]*$/u` minus emoji (`\p{Extended_Pictographic}`), for example CJK, Arabic, Hebrew or an emoji, the image uses Phase 2's colour-only layout (today chosen only for `locale === "ar"`), whatever the locale. Loading a font file into `ImageResponse` is left for later; it would need a font per script in the bundle.
- Preview start (Phase 3, Task 9) does the same regeneration with `publish` off, so the preview always has the current hosts.
- Badge component: a server component `export function AppxBadge()` rendering one `<a href="<NEXT_PUBLIC_APP_URL or https://appxprompt.com>/?ref=badge" target="_blank" rel="noopener">`. It uses inline `style` only: `position: "fixed"`, `insetBlockEnd: 16`, `insetInlineEnd: 16`, `zIndex: 2147483000`, `minHeight: 28`, padding `6px 12px`, radius 999, `background: "#111"`, `color: "#fff"`, `font: "500 12px/1.2 system-ui, sans-serif"`, `textDecoration: "none"`. The text is `BADGE_TEXT[plan.locale]`, written with `JSON.stringify`, and the link carries `lang` and `dir` for that locale.
- Injection algorithm (the tests don't determine it):

```text
parse app/layout.tsx with @babel/parser (sourceType module, plugins jsx + typescript)
find JSXElements whose openingElement name is `body`; exactly one, else throw no-body
insert "<AppxBadge />" at body.closingElement.start
insert `import { AppxBadge } from "@/components/appx-badge"\n` after the last ImportDeclaration (or after the directive prologue if none)
apply the two splices from the end of the string backwards so offsets stay valid
```

- [ ] **Step 1: Write the failing tests**

```ts
const layout = { path: "app/layout.tsx", content: 'import "./globals.css"\nexport default function L({ children }: { children: React.ReactNode }) {\n  return <html lang="en"><body className="x">{children}</body></html>\n}\n' }
const template = [{ path: "proxy.ts", content: "x" }, { path: "instrumentation-client.ts", content: "x" }, { path: "appx/launcher.mjs", content: "x" }, { path: "appx/inspector.ts", content: "x" }, { path: ".github/workflows/lint.yml", content: "x" }, { path: ".env.example", content: "X=" }, { path: "package.json", content: "{}" }, { path: "app/layout.tsx", content: "template default" }]
const tree = [layout]                         // the project's files; its layout overrides the template's
// every call below passes { template } unless it says otherwise
const out = publishFiles(SITE_PLAN, tree, { badge: true, template })
expect(out.map((f) => f.path)).toEqual(["app/layout.tsx", BADGE_PATH, "package.json"])
const injected = out.find((f) => f.path === "app/layout.tsx")!.content
expect(injected).toContain('import { AppxBadge } from "@/components/appx-badge"')
expect(injected.indexOf("<AppxBadge />")).toBeLessThan(injected.indexOf("</body>"))
expect(() => parse(injected, { sourceType: "module", plugins: ["jsx", "typescript"] })).not.toThrow()
expect(out.find((f) => f.path === BADGE_PATH)!.content).toContain("Made with AppxPrompt")
expect(publishFiles(SITE_PLAN_AR, tree, { badge: true }).find((f) => f.path === BADGE_PATH)!.content).toContain("صُنع باستخدام AppxPrompt")
expect(publishFiles(SITE_PLAN, tree, { badge: false }).find((f) => f.path === "app/layout.tsx")!.content).toBe(layout.content)
expect(publishFiles(SITE_PLAN, [...tree, { path: BADGE_PATH, content: "export const AppxBadge = () => null" }], { badge: false }).some((f) => f.path === BADGE_PATH)).toBe(false)
expect(() => publishFiles(SITE_PLAN, [{ path: "app/layout.tsx", content: "export default () => null" }], { badge: true })).toThrow(PublishBundleError) // no-body
expect(() => publishFiles(SITE_PLAN, [layout, { path: "app/page.tsx", content: '<p data-af-source="app/page.tsx:1:p" />' }], { badge: false })).toThrow(/stamp/)
expect(() => publishFiles(SITE_PLAN, [layout, { path: "app/x.tsx", content: 'import { Inspector } from "@/appx/inspector"' }], { badge: false })).toThrow(/preview-import/)
expect(() => publishFiles(SITE_PLAN, [layout, { path: "components/y.tsx", content: 'export * from "../appx/preview-auth"' }], { badge: false })).toThrow(/preview-import/)
it("regenerates lib/site-hosts.json from the current env, without loopback hosts", () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  const stale = { path: "lib/site-hosts.json", content: '{"connect":["http://localhost:3000"],"frameAncestors":["http://localhost:3000"],"images":[]}\n' }
  const hosts = JSON.parse(publishFiles(SITE_PLAN, [layout, stale], { badge: false, template }).find((f) => f.path === "lib/site-hosts.json")!.content)
  expect(hosts.frameAncestors).toEqual(["https://appxprompt.com"]); expect(JSON.stringify(hosts)).not.toMatch(/localhost|127\.0\.0\.1/)
})
it("refuses to publish from a local AppxPrompt", () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000")
  expect(JSON.parse(siteHostsFile(null, { publish: true })).frameAncestors).toEqual([])
  expect(JSON.parse(siteHostsFile(null)).frameAncestors).toEqual(["http://localhost:3000"])   // the preview keeps Phase 2's local frame-ancestor
})
it.each(["Café 🌿", "鍼灸院", "عيادة", "שלום"])("draws the share image without text for %s", (siteName) => {
  const og = generatedSiteFiles({ ...SITE_PLAN, siteName }).find((f) => f.path === "app/opengraph-image.tsx")!.content
  expect(og).not.toContain("{siteConfig.name}")                                            // the colour-only layout
})
expect(generatedSiteFiles({ ...SITE_PLAN, siteName: "Harbour Physio" }).find((f) => f.path === "app/opengraph-image.tsx")!.content).toContain("{siteConfig.name}")
it("bundles the real template with the sample site and the generated files", () => {
  const files = publishFiles(SITE_PLAN, [...generatedSiteFiles(SITE_PLAN), ...sampleSiteFiles("Physio Clinic")], { badge: true }) // no template option: the real one
  for (const p of ["package.json", "package-lock.json", "next.config.ts", "tsconfig.json"]) expect(files.some((f) => f.path === p)).toBe(true)
  expect(files.some((f) => f.path.startsWith("appx/") || f.path === "proxy.ts" || f.path === "instrumentation-client.ts")).toBe(false)
  expect(files.some((f) => f.path === "lib/security-headers.ts")).toBe(true)          // next.config.ts imports it
  expect(siteTemplateBinaryFiles().every((f) => !f.path.startsWith("node_modules/"))).toBe(true)
})
```

- [ ] **Step 2: Run to verify they fail** → FAIL.

- [ ] **Step 3: Implement `template-files.ts` and `bundle.ts`.** Production template code lives outside `appx/` by contract (Phase 2's `lib/security-headers.ts`, Phase 7's `lib/appx-server/**`), and Phase 4's inspector loads only through the excluded `instrumentation-client.ts`, so `PUBLISH_STUBS` should stay `{}`. If the real-template test still finds a kept file importing a module under `appx/`, move that module to the template's `lib/` (and `TEMPLATE_OWNED`) rather than stubbing it.

- [ ] **Step 4: Ship the template with the publish route.** Read `node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/output.md` first. In `next.config.ts`, add `"/api/projects/*/publish/site": ["./site-template/**/*"]` to `outputFileTracingIncludes` (keys are picomatch globs, as the existing comment says). Add `outputFileTracingExcludes: { "/api/projects/*/publish/site": ["./site-template/node_modules/**", "./site-template/.next/**"] }`.

- [ ] **Step 5: Run** the tests and `npx tsc --noEmit` → PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/generated-site lib/publish/site/bundle.ts next.config.ts tests/publish/site tests/generated-site
git commit -m "feat(web): clean production bundle for published sites, with the injected badge, fresh hosts and a share image every name can use"
```

---

### Task 7: The site's production environment

**Files:**
- Create: `lib/publish/site/env.ts`
- Test: `tests/publish/site/env.test.ts`

**Interfaces:**
- Consumes:
  - `siteRuntimeSecrets(projectId, "live"): Promise<Record<string, string>>` (Phase 5, `lib/site-sandbox/secrets.ts`). In this phase it holds `APPX_OWNER_SECRET` and `APPXPROMPT_SERVER_KEY`, so publishing doesn't derive the owner secret or read the server key itself. *(Updated 2026-12-12, Phase 5 ruling P5-R14b.)* The live site's `APPX_OWNER_SECRET` is `siteOwnerSecret(projectId, "live")`, which differs from the preview VM's (`"preview"`), so model code in the preview never holds the live site's owner secret. The server key is the same value the preview gets. `SITE_ENV_SOURCES` picks only the names it lists from it.
  - `SERVER_KEY_NAME` from `lib/services/protocol`.
- Phase 5's generated `lib/env.ts` declares `APPX_PROJECT_ID`, `APPX_OWNER_SECRET`, `APPX_PREVIEW_SECRET` and `APPXPROMPT_SERVER_KEY`, all `.optional()`. Optional means the build passes without them, but the live site's admin pages and server data wouldn't work. Production therefore sets every sourced variable whether or not the schema requires it, and must **never** set `APPX_PREVIEW_SECRET`: Phase 5's `ownerFromCookies` would then accept preview cookies on the live site.
- Produces:
  - `type EnvRequirement = { name: string; scope: "server" | "client" }`
  - `envRequirements(envSource: string): EnvRequirement[]` — finds the `createEnv({...})` call with `@babel/parser` and returns the keys of its `server` and `client` object literals. A key is required unless its value's member chain includes `.optional(` or `.default(`. A file with no `createEnv` call yields `[]`.
  - `type SiteEnvContext = { projectId: string; appUrl: string; siteUrl: string; runtimeSecrets: Record<string, string>; credentials: Record<string, string> }`
  - `SITE_ENV_SOURCES: Record<string, { secret: boolean; value: (ctx: SiteEnvContext) => string | null }>`:
    - at least `APPX_PROJECT_ID` (not secret, `ctx.projectId`) and Phase 2's `SITE_URL` (not secret, `ctx.siteUrl`)
    - `NEXT_PUBLIC_APP_URL` (not secret, `ctx.appUrl`; it's inlined at build time by Phase 5's `lib/backend/config.ts`)
    - `APPX_OWNER_SECRET` and `APPXPROMPT_SERVER_KEY` (secret, from `ctx.runtimeSecrets`)
    - one entry for any other name the generated `lib/env.ts` from Phases 2 and 5 declares. Read those names from the `generatedSiteFiles` output; don't invent them.
  - `siteEnvVars(required: EnvRequirement[], ctx: SiteEnvContext): { vars: SiteEnvVar[]; missing: string[] }`
    - `vars` holds every source with a non-null value, plus every `ctx.credentials` entry (all secret, whether or not the file requires it).
    - `missing` holds the required names with no value from either.
    - A `client` (`NEXT_PUBLIC_*`) var is never secret. If a credential name starts with `NEXT_PUBLIC_`, that's an error to throw, not to send.
  - `publishedSiteCredentials(projectId: string): Promise<Record<string, string>>` — returns `{}`; the body says it's Phase 7's hook (the contract's "Published sites get credentials as sensitive Vercel env vars")
  - `MAX_BUILD_OUTPUT = 8000`
  - `scrubSecrets(text: string, secrets: string[]): string` — replaces every secret of 6 or more characters with `[hidden]`, longest first, then keeps the last `MAX_BUILD_OUTPUT` characters

- [ ] **Step 1: Write the failing tests**

```ts
const src = `import { createEnv } from "@t3-oss/env-nextjs"\nimport { z } from "zod"\nexport const env = createEnv({\n  server: { APPXPROMPT_SERVER_KEY: z.string().min(1), OPTIONAL_X: z.string().optional(), WITH_DEFAULT: z.string().default("a") },\n  client: { NEXT_PUBLIC_SITE_URL: z.string().url() },\n  runtimeEnv: {},\n})\n`
expect(envRequirements(src)).toEqual([{ name: "APPXPROMPT_SERVER_KEY", scope: "server" }, { name: "NEXT_PUBLIC_SITE_URL", scope: "client" }])
expect(envRequirements("export const x = 1")).toEqual([])
it("has a production source for every variable the generated lib/env.ts requires", () => {
  const env = generatedSiteFiles(SITE_PLAN).find((f) => f.path === "lib/env.ts")!.content
  for (const { name } of envRequirements(env)) expect(name in SITE_ENV_SOURCES).toBe(true)
})
it("sources every non-preview variable the generated lib/env.ts declares, optional or not", ...) // keys of server/client minus the preview-only names ⊆ SITE_ENV_SOURCES
it("never sources a preview-only variable", () => {
  for (const name of ["APPX_PREVIEW_SECRET", "APPX_INTERNAL_SECRET", "APPX_SELFCHECK"]) expect(name in SITE_ENV_SOURCES).toBe(false)
})
it("doesn't skip validation", () => expect(generatedSiteFiles(SITE_PLAN).find((f) => f.path === "lib/env.ts")!.content).not.toMatch(/skipValidation/))
const ctx = { projectId: "p1", appUrl: "https://appxprompt.com", siteUrl: "https://physio-clinic-x7k2.appxprompt.com", runtimeSecrets: { APPX_OWNER_SECRET: "o".repeat(43), APPXPROMPT_SERVER_KEY: "k".repeat(43) }, credentials: {} }
const { vars, missing } = siteEnvVars([{ name: SERVER_KEY_NAME, scope: "server" }], ctx)
expect(vars).toContainEqual({ key: SERVER_KEY_NAME, value: "k".repeat(43), secret: true })
expect(vars).toContainEqual({ key: "APPX_OWNER_SECRET", value: "o".repeat(43), secret: true })
expect(vars).toContainEqual({ key: "APPX_PROJECT_ID", value: "p1", secret: false })
expect(vars.some((v) => v.key === "APPX_PREVIEW_SECRET")).toBe(false)
expect(missing).toEqual([])
expect(siteEnvVars([{ name: "STRIPE_SECRET_KEY", scope: "server" }], ctx).missing).toEqual(["STRIPE_SECRET_KEY"])
expect(siteEnvVars([{ name: "STRIPE_SECRET_KEY", scope: "server" }], { ...ctx, credentials: { STRIPE_SECRET_KEY: "sk_test_1234" } }).missing).toEqual([])
expect(() => siteEnvVars([], { ...ctx, credentials: { NEXT_PUBLIC_LEAK: "x" } })).toThrow()
expect(scrubSecrets("key=abc123secret ok", ["abc123secret", "abc"])).toBe("key=[hidden] ok")
expect(scrubSecrets("x".repeat(9000), [])).toHaveLength(MAX_BUILD_OUTPUT)
expect(await publishedSiteCredentials("p")).toEqual({})
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement `env.ts`.** Fill `SITE_ENV_SOURCES` from the names Phase 2 and 5's generated `lib/env.ts` actually uses.
- [ ] **Step 4: Run** the tests and `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/publish/site/env.ts tests/publish/site
git commit -m "feat(web): production env for published sites from the generated lib/env.ts"
```

---

### Task 8: The publisher: start, follow, domains, resume, delete

**Files:**
- Create: `lib/publish/site/reconcile.ts`
- Create: `lib/publish/site/publish.ts`
- Modify: `tests/publish/site/fakes.ts` (add `fakeVercel()`, `settle()`)
- Modify: `messages/en.json`, `messages/ar.json` (the `errors.sitePublish*` keys and `siteNameStillInUse`)
- Test: `tests/publish/site/publish.test.ts`, `tests/publish/site/reconcile.test.ts`

**Interfaces:**
- Consumes: Tasks 3–7; `getSiteRunner().openForBuild`, `.sync`, and `runQualityGate(projectId, { build: true })` (Phase 3); `listSiteFiles` (Phase 1); `activeBuild` from `lib/agent/builds`; `PublishBlockedError`, `CHECK_EVERY_MS`, `NEVER_STARTED_AFTER_MS` from `lib/publish/builds`; `applicationFailure`, `storeFailure`, `failureText` from `lib/publish/errors`.
- Produces (`reconcile.ts`; Phase 8 owns a separate, pure `domains.ts`): `reconcileSiteDomains(vercel: VercelSites, config: SitesConfig, row: SitePublish & { vercelProjectId: string; name: string }, plan: PlanId): Promise<"done" | "in-use">`.
  - The wanted domains are `siteHost(row.name, config)`, plus `row.customDomain` when `PLANS[plan].customDomain`.
  - It adds each wanted domain missing from `listDomains`, then removes every listed domain that isn't wanted. That includes the automatic `<project>.vercel.app` domain, a former name's `*.SITES_DOMAIN`, and a custom domain after a downgrade.
  - A 409 from `addDomain` returns `"in-use"`.
  - It's never called for a `suspended` row.
- Produces (`publish.ts`):

```ts
export type GateResult = { ok: true } | { ok: false; reason: "unavailable" } | { ok: false; reason: "failed"; output: string }
export type SitePublishDeps = {
  store: SitePublishStore
  vercel: VercelSites
  config: SitesConfig
  siteFiles(projectId: string): Promise<SiteFile[]>
  builtPages(projectId: string): Promise<number>                       // site_pages rows with status "done" (Phase 3's listSitePages)
  template(): { text: SiteFile[]; binary: { path: string; data: Buffer }[] }   // siteTemplateFiles + siteTemplateBinaryFiles
  gate(projectId: string, userId: number): Promise<GateResult>  // openForBuild, poll every 2 s up to SITE_PREVIEW_LIMITS.startWaitMs, sync, runQualityGate({ build: true })
  runtimeSecrets(projectId: string): Promise<Record<string, string>>  // siteRuntimeSecrets(projectId, "live") (Phase 5)
  credentials(projectId: string): Promise<Record<string, string>>  // publishedSiteCredentials
  ownerPlan(projectId: string): Promise<PlanId | null>
  agentBusy(projectId: string): Promise<boolean>
  keepAlive(work: Promise<unknown>): void                          // after() in production
  now(): number
  randomSuffix(): string
}
export function createSitePublisher(deps: SitePublishDeps): {
  start(project: Project, user: SessionUser): Promise<SitePublish>
  refresh(projectId: string): Promise<SitePublish | null>
  rename(project: Project, user: SessionUser, raw: string): Promise<SitePublish>
  setBadge(project: Project, user: SessionUser, show: boolean): Promise<SitePublish>
  teardown(projectId: string): Promise<void>
}
export function startSitePublish(project: Project, user: SessionUser): Promise<SitePublish>
export function refreshSitePublish(projectId: string): Promise<SitePublish | null>
export function renameSite(project: Project, user: SessionUser, raw: string): Promise<SitePublish>
export function setSiteBadge(project: Project, user: SessionUser, show: boolean): Promise<SitePublish>
export function deleteSiteHosting(projectId: string): Promise<void>
export function toSiteSummary(row: SitePublish | null, plan: PlanId, config: SitesConfig, t: Translator<"errors">): SitePublishSummary | null
export function productionSiteDeps(): SitePublishDeps                                // throws PublishBlockedError("sitePublishUnavailable") without sitesConfig(); the suspend route uses it too
export function productionSitePublisher(): ReturnType<typeof createSitePublisher>  // createSitePublisher(productionSiteDeps()), cached
```

- `start(project, user)`:
  1. Refuse with `PublishBlockedError`:
     - `sitePublishUnavailable` (400) when `!sitePublishingAvailable()`
     - `siteSuspended` (403) when the row is suspended
     - `sitePublishAgentBusy` (409) when `agentBusy`
     - `sitePublishNothingBuilt` (409) when no `site_pages` row is `done` (Phase 3; the generated shell alone puts many files under `app/`)
  2. `refresh` the previous row, so a publish whose request died doesn't block this one.
  3. Make sure there's a name: when the row has none, `claimName(siteNameFor(plan.siteName, randomSuffix))`, retrying up to 5 suffixes.
  4. `beginAttempt` with a new `crypto.randomUUID()`. A null result means `sitePublishRunning` (409).
  5. `keepAlive(run(attemptId))` and return the row.
- `run(attemptId)` (private; every write goes through the attempt-guarded store methods, so a stale run can't touch a newer one or a suspended row):
  1. Load the plan, `siteFiles`, `template` and the effective badge (`row.badge || !PLANS[plan].removeBadge`). Build `files = publishFiles(plan, siteFiles, { badge, template: template.text })`.
  2. Read `required = envRequirements(files["lib/env.ts"] ?? "")` and call `siteEnvVars` with `{ projectId, appUrl: NEXT_PUBLIC_APP_URL, siteUrl: https://siteHost(name), runtimeSecrets, credentials }`. `secretValues` = the values of the secret vars. When names are missing, fail `sitePublishMissingEnv { names: missing.join(", ") }` before any Vercel call.
  3. Run the `gate`.
     - `unavailable` → fail `sitePublishCheckUnavailable`.
     - `failed` → fail `sitePublishBuildFailed` with `errorOutput = scrubSecrets(output, secretValues)`.
  4. `ensureProject(siteProjectName(project.id))` → `setVercelProject`. Then `upsertEnv`.
  5. Step `uploading`: upload every file (text as UTF-8, plus `template.binary` filtered by `isPublishedPath`), with at most 8 uploads at once.
  6. `createDeployment({ meta: { appxAttempt: attemptId, appxProject: project.id } })` → `updateAttempt({ deploymentId, step: "building" })`.
  7. A `PublishBundleError` or `VercelError` anywhere fails `sitePublishStartFailed`, logged without values.
- `refresh(projectId)` always returns the current row (null when there's none), refreshed first when due. It does nothing unless the row is `deploying`, or is `ready` with `liveUrl` not equal to `https://siteHost(name)` (a rename still moving). It also returns early when `now − checkedAt < CHECK_EVERY_MS`; otherwise it calls `markChecked` first. Then, for a deploying row:
  - **No `deploymentId`.** Once `now − startedAt > NEVER_STARTED_AFTER_MS`, try `findDeploymentByMeta("appxAttempt", attemptId)`. If found, adopt it (save the id, step `building`); otherwise fail `sitePublishNeverReached`.
  - **`building`:** stays as it is.
  - **`ready`:** set step `going-live`, then `reconcileSiteDomains`. `done` → finish `ready` with `liveUrl = https://siteHost(name)` and `publishedAt = now`. `in-use` → fail `siteNameStillInUse`. Any other error → stay and retry on the next look.
  - **`error`:** fail `sitePublishBuildFailed` with `errorOutput = scrubSecrets(errorMessage + "\n" + buildLogTail, secretValues)`.
  - **`canceled`:** fail `sitePublishCancelled`.

  A failure never touches `liveUrl`.
- `rename` and `setBadge` — see Task 9. `rename` calls `normalizeSiteName`, `siteNameProblem` (`siteNameInvalid` / `siteNameReserved`, 400), refuses `deploying` (`siteNameBusy`, 409) and `suspended` (`siteSuspended`, 403), then `claimName` (false → `siteNameTaken`, 409). It then reconciles domains immediately when the site is live; errors are swallowed and retried by `refresh`.
- `teardown(projectId)`. Without `sitesConfig()`: return if there's no row or `vercelProjectId`, otherwise throw. With it: when the row is suspended and has a custom domain, `removeDomain(holdingProject, customDomain)`; then `deleteProject(siteProjectName(projectId))`. Deleting by name also catches a project whose id was never saved.

- [ ] **Step 1: Write the failing tests** (memory store, `fakeVercel()` recording calls with scripted deployment states, a fake gate and a fake clock; `settle()` awaits everything passed to `keepAlive`)

```ts
it("publishes: gate, project, env, upload, production deployment; the address goes live only after READY", async () => {
  const row = await publisher.start(SITE_PROJECT, FREE_USER)
  expect(row).toMatchObject({ status: "deploying", step: "checking", name: "physio-clinic-x7k2", liveUrl: null })
  await settle()
  expect(vercel.calls.createDeployment[0]).toMatchObject({ projectId: "prj_1", name: `site-${SITE_PROJECT.id}`, meta: { appxAttempt: row.attemptId } })
  expect(vercel.calls.upsertEnv[0].vars).toContainEqual({ key: SERVER_KEY_NAME, value: SERVER_KEY, secret: true })
  expect((await publisher.refresh(SITE_PROJECT.id))!.liveUrl).toBeNull()   // still building
  vercel.state("dpl_1", "ready"); clock.advance(15_000)
  const live = (await publisher.refresh(SITE_PROJECT.id))!
  expect(live).toMatchObject({ status: "ready", liveUrl: "https://physio-clinic-x7k2.appxprompt.com", step: null })
  expect(vercel.calls.addDomain).toEqual([["prj_1", "physio-clinic-x7k2.appxprompt.com"]])
  expect(vercel.calls.removeDomain).toContainEqual(["prj_1", `site-${SITE_PROJECT.id}.vercel.app`])
})
// Added 2026-12-12 (P5-R14b): the live site gets the live owner secret, never the preview's.
it("sets the live owner secret in the publish env", ...)                 // runtimeSecrets wired as in productionSiteDeps (siteRuntimeSecrets(id, "live"), loadProjectEnvironment mocked): upsertEnv vars' APPX_OWNER_SECRET === siteOwnerSecret(id, "live") and !== siteOwnerSecret(id, "preview")
it("adds the badge on Free even when the preference is off", ...)          // uploaded files include BADGE_PATH
it("leaves the badge off for a Pro owner who turned it off", ...)
it("refuses a second publish while one runs, with one deployment", ...)   // second start rejects PublishBlockedError key sitePublishRunning, status 409
it.each([["the agent is working", "sitePublishAgentBusy"], ["nothing is built", "sitePublishNothingBuilt"], ["the site is suspended", "siteSuspended"], ["legacy cookies are accepted", "sitePublishUnavailable"]])("refuses when %s", ...)
it("fails on the quality gate without calling Vercel and keeps the old address", ...)
// row before: ready with liveUrl L; gate → failed "Type error: … sk_live_abc123 …"; after settle: status failed, liveUrl L,
// failureText(error) is the sitePublishBuildFailed text, errorOutput contains "[hidden]" and not "sk_live_abc123"; no ensureProject call
it("fails on a Vercel build error with the scrubbed log tail and keeps the old version", ...)
it("refuses missing env names before any Vercel call", ...)
it("asks Vercel at most every 15 seconds", ...)                            // two refreshes 5 s apart → one getDeployment
it("resumes after a request died: reuses the project and adopts the deployment", ...)
// fake: ensureProject → existing prj_1; row deploying without deploymentId, startedAt 11 min ago; findDeploymentByMeta → "dpl_orphan"
// refresh → deploymentId "dpl_orphan", step building; createDeployment never called
it("fails a publish that never reached Vercel after 10 minutes", ...)
it("ignores a late write from an older attempt", ...)
it("retries the generated name when it's taken", ...)                      // claimName false then true → second suffix used
it("moves a renamed live site to the new address and drops the old one", ...)
it("removes the custom domain at the next publish after a downgrade", ...)  // owner plan free, row.customDomain "physio.com" → removeDomain(prj_1, "physio.com")
it("fails with siteNameStillInUse while another project still holds the address", ...) // addDomain → VercelError 409
it("teardown deletes the Vercel project by name even without a row", ...)  // deleteProject(`site-${id}`)
it("teardown refuses when the sites team isn't configured but a project exists", ...)
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/publish/site --configLoader runner` → FAIL.

- [ ] **Step 3: Implement `reconcile.ts` and `publish.ts`; add the messages.** `productionSitePublisher()` wires:
  - `dbSitePublishStore`, `createVercelSites(sitesConfig())`, `listSiteFiles`, `siteTemplateFiles` / `siteTemplateBinaryFiles`
  - the gate through `getSiteRunner()` and `runQualityGate`
  - `(id) => siteRuntimeSecrets(id, "live")` (Phase 5), `publishedSiteCredentials`
  - `ownerPlan` from `users.plan` joined through `projects.user_id`
  - `agentBusy` = `Boolean(await activeBuild(projectId))`
  - `keepAlive` = `after` from `next/server`

  Everything is loaded lazily, as `createProductionSiteRunner` does. Read `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md` first.

- [ ] **Step 4: Run** the tests and `npx tsc --noEmit` → PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/publish/site tests/publish/site messages
git commit -m "feat(web): publish sites to the sites team, follow deployments, reconcile domains"
```

---

### Task 9: The publish routes

**Files:**
- Create: `app/api/projects/[projectId]/publish/site/route.ts` (GET, POST)
- Create: `app/api/projects/[projectId]/publish/site/name/route.ts` (PUT)
- Create: `app/api/projects/[projectId]/publish/site/badge/route.ts` (PUT)
- Create: `lib/publish/site/route-access.ts`
- Modify: `lib/site-sandbox/admin-link.ts` (`siteLiveAdminUrl`), `app/api/projects/[projectId]/site-admin-link/route.ts` (Phase 5's; the `"live"` target)
- Modify: messages (`siteBadgeLocked`, `siteCheckFailed`, `siteName*` if not yet added)
- Test: `tests/publish/site/routes.test.ts`, `tests/site-sandbox/admin-link-route.test.ts` (Phase 5's; add cases)

**Interfaces:**
- Produces (`route-access.ts`): `ownedSiteProject(context): Promise<{ failure: Response } | { user: SessionUser; project: Project }>`.
  - 401 `signInRequired` when signed out.
  - 404 `projectNotFound` unless the caller owns the project, `webProjectsEnabled()`, and `isWebPlatform(project.platform)`.
- Produces (routes; all JSON with `cache-control: no-store`; `maxDuration = 300` on the POST file, because the `after()` work counts toward it):
  - `GET /publish/site` → `SitePublishState`. Without `sitesConfig()` it answers `{ available: false, site: null }`. Otherwise it answers `{ available: sitePublishingAvailable(), site: toSiteSummary(await refreshSitePublish(id), user.plan, sitesConfig()!, t) }`. A failure answers 500 `siteCheckFailed`.
  - `POST /publish/site` → `{ site: SitePublishSummary }`. `PublishBlockedError` → `{ error, code }` with its status. Anything else → 500 `sitePublishStartFailed`. No plan check: Free can publish.
  - `PUT /publish/site/name` `{ name: string }` → `{ site }`; errors as in Task 8's `rename`.
  - `PUT /publish/site/badge` `{ show: boolean }` → `{ site }`. `show: false` on Free → 403 `siteBadgeLocked` with `code: "remove-badge"`.
  - Phase 5's `POST /site-admin-link` with `{ target: "live" }`: when the row isn't `suspended` and has a `liveUrl`, it answers 200 `{ url: siteLiveAdminUrl({ projectId, userId, adminPath: adminPathFor(plan), liveUrl, now }) }`, which is `${liveUrl}/api/appx/owner?t=<createSiteOwnerToken(projectId, userId, "live", now)>&to=<encodeURIComponent(adminPath)>` (no preview gate on the live site; the `"live"` target, updated 2026-12-12); otherwise 409 `siteNotPublished`. The access checks stay Phase 5's.

- [ ] **Step 1: Write the failing tests** (pattern of `tests/sandbox/token-route.test.ts`; mock `@/lib/publish/site/publish`, `getCurrentUser`, `getProjectAccess`, `@/lib/i18n/server`)

```ts
it("GET returns the state for the owner of a web project", ...)        // { available: true, site: {...} }
it("GET says unavailable while legacy cookies are accepted", ...)      // available false
it("POST starts a publish for a Free owner", ...)                      // startSitePublish called with (project, FREE_USER); 200
it("POST answers 409 with the running message", ...)
it("401s a signed-out visitor", ...)
it.each([["a viewer", { role: "viewer" }], ["a stranger", null]])("404s %s", ...)
it("404s a mobile project and when WEB_PROJECTS is off", ...)
it("PUT name passes the raw name to renameSite and maps its errors", ...) // "www" → 400 siteNameReserved; taken → 409 siteNameTaken
it("PUT name refuses a missing or non-string name with 400 invalidRequest", ...)
it("PUT badge off on Free → 403 remove-badge; on Pro → 200", ...)
// admin-link-route.test.ts
it("answers the live admin link once the site is live", ...)    // row ready, liveUrl https://physio-clinic-x7k2.appxprompt.com → url starts with it + "/api/appx/owner?t="; the owner token verifies with siteOwnerSecret(id, "live"), not "preview"
it("409s siteNotPublished for target live before a publish, or while suspended", ...)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement the routes.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` and `dynamic-routes.md` first (`params` is a Promise).
- [ ] **Step 4: Run** the tests and `npx tsc --noEmit` → PASS. Also run `npx vitest run tests/security/origin-coverage.test.ts --configLoader runner` → PASS (the new routes are covered).
- [ ] **Step 5: Commit**

```bash
git add "app/api/projects/[projectId]/publish/site" "app/api/projects/[projectId]/site-admin-link" lib/publish/site/route-access.ts lib/site-sandbox/admin-link.ts messages tests/publish/site tests/site-sandbox
git commit -m "feat(web): website publish, address and badge routes"
```

---

### Task 10: Suspending and unsuspending a site

**Files:**
- Create: `lib/publish/site/admins.ts`
- Create: `lib/publish/site/suspend.ts`
- Create: `app/api/admin/sites/[projectId]/suspend/route.ts`
- Test: `tests/publish/site/suspend.test.ts`

**Interfaces:**
- Produces (`admins.ts`): `isSiteAdmin(userId: number, env = process.env): boolean`. `SITE_ADMIN_USERS` is a comma-separated list of ids, parsed like `sandboxAllowedFor`, but **unset or blank allows nobody**.
- Produces (`suspend.ts`):
  - `type SuspendDeps = Pick<SitePublishDeps, "store" | "vercel" | "config" | "ownerPlan">`
  - `suspendSite(deps: SuspendDeps, projectId: string, input: { by: number; reason: string | null }): Promise<SitePublish>`
    1. `store.suspend` first, so publishing refuses straight away.
    2. If `vercelProjectId` is set, remove every domain in `listDomains(vercelProjectId)`.
    3. If `customDomain` is set, `addDomain(config.holdingProject, customDomain)`.
    4. A Vercel error is rethrown and the row stays suspended; calling again finishes the job.
  - `unsuspendSite(deps: SuspendDeps, projectId: string): Promise<SitePublish | null>`
    1. If there's a custom domain, `removeDomain(holdingProject, customDomain)`.
    2. `store.unsuspend`.
    3. When the result is `ready`, `reconcileSiteDomains` with the owner's plan.

  The `*.SITES_DOMAIN` name freed by suspension falls through to the holding project's wildcard and shows "This site is unavailable". The site project then has no public domain at all, and Standard Protection already hides its deployment URLs.
- Produces (route): `POST /api/admin/sites/[projectId]/suspend` with `{ suspended: boolean; reason?: string }` (reason at most 500 characters) → `{ site: { status } }`.
  - 401 when signed out.
  - 404 when `!isSiteAdmin(user.id)`, so the route isn't revealed.
  - 400 `invalidRequest` on a bad body.
  - 502 `siteCheckFailed` on a Vercel error.

  It works for any project id, including ones never published: suspending one creates a `suspended` row, which blocks future publishes.

- [ ] **Step 1: Write the failing tests**

```ts
expect(isSiteAdmin(7, {})).toBe(false)
expect(isSiteAdmin(7, { SITE_ADMIN_USERS: "3, 7" })).toBe(true)
it("suspends: the row first, then removes every domain, and parks the custom domain on the holding project", ...)
// calls in order: store.suspend; removeDomain(prj_1, "physio-clinic-x7k2.appxprompt.com"); removeDomain(prj_1, "physio.com"); addDomain("prj_holding", "physio.com")
it("a publish after suspending is refused", ...)                // createSitePublisher(...).start → siteSuspended
it("finishes a suspension that failed half way when called again", ...)
it("unsuspends a live site back to ready and restores its address", ...)
it("suspends a project that was never published", ...)
it("the route 404s a non-admin and answers an admin", ...)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.
- [ ] **Step 4: Run** the tests, `tests/security/origin-coverage.test.ts`, and `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/publish/site/admins.ts lib/publish/site/suspend.ts "app/api/admin" tests/publish/site
git commit -m "feat(web): AppxPrompt admins can suspend and restore hosted sites"
```

---

### Task 11: Deleting a website project takes its site down

**Files:**
- Modify: `app/api/projects/[projectId]/route.ts` (the `DELETE` handler only)
- Modify: `components/home/project-actions.tsx` (`DeleteDialog` description)
- Modify: messages (`projects.delete.descriptionWebsite`, `errors.siteDeleteFailed`)
- Test: `tests/publish/site/delete-project.test.ts`

**Interfaces:**
- Consumes: `deleteSiteHosting(projectId)` (Task 8), `isWebPlatform`, and `ProjectSummary.platform` (Phase 3).
- Behaviour:
  - In `DELETE`, after the agent-busy check and before `db.delete(projects)`: when `isWebPlatform(project.platform)`, `await deleteSiteHosting(project.id)`. If that throws, log it and answer 502 `siteDeleteFailed` without deleting anything, so AppxPrompt never loses track of a live site it hosts.
  - Mobile projects take exactly the path they take today.
  - `DeleteDialog` shows `t("descriptionWebsite")` when `project.platform === "web"`, else `t("description")`.

- [ ] **Step 1: Write the failing tests**

```ts
it("deletes the site's Vercel project before the database row", ...)   // order: deleteSiteHosting, then db delete
it("keeps the project when the site can't be taken down", ...)          // deleteSiteHosting rejects → 502 siteDeleteFailed; db.delete not called
it("never touches hosting for a mobile project", ...)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.
- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit` → PASS, mobile guards unchanged.
- [ ] **Step 5: Commit**

```bash
git add "app/api/projects/[projectId]/route.ts" components/home/project-actions.tsx messages tests/publish/site
git commit -m "feat(web): deleting a website project removes its hosted site"
```

---

### Task 12: The website Publish dialog

**Files:**
- Create: `hooks/use-site-publish.ts`
- Create: `components/workspace/site/site-publish-dialog.tsx`
- Modify: `components/workspace/site/site-workspace.tsx` (passes the Publish button as `SiteWorkspaceHeader`'s `actions.publish`, which enables the button Phase 3 rendered as "Coming soon for websites"; the dialog is mounted; the hook is owned here)
- Modify: messages (`workspace.site.publish.*`)
- Test: `tests/web-projects/site-publish-protocol.test.ts` (pure helpers), plus the i18n suites

**Interfaces:**
- Consumes: `SitePublishState`, `SitePublishSummary`, `sitePublishPollDelay` (Task 4); `useUpgradeDialog`; `isUpgradeReason`; Phase 3's website chat in `SiteWorkspace`, whose send function receives the Fix it message.
- Produces (`use-site-publish.ts`): `useSitePublish(projectId: string): { state: SitePublishState | null; starting: boolean; error: string | null; publish(): Promise<string | undefined>; rename(name: string): Promise<string | null>; setBadge(show: boolean): Promise<string | undefined>; active: boolean }`.
  - It GETs on mount, and then on `sitePublishPollDelay` only while the tab is visible, resuming on `visibilitychange`. So it follows an active publish with the dialog closed, but only while the workspace is open.
  - It returns the server's `code` so the dialog can open the upgrade dialog.
  - The pattern follows `hooks/use-web-publish.ts`.
- Produces (`site-publish-protocol.ts` additions):
  - `fixItMessage(intro: string, output: string): string` — `` `${intro}\n\n\`\`\`\n${output}\n\`\`\`` ``, where every backtick run of 3 or more in `output` is shortened to two
  - `stepIndex(step: SitePublishStep | null): number`
- `SitePublishDialog` (props: `open`, `onOpenChange`, `publishState: ReturnType<typeof useSitePublish>`, `onFixIt(content: string): void`). It uses `components/ui` (`Dialog`, `Button`, `Input`, `Switch`, `Collapsible`) and AppxPrompt's tokens. States:
  - **Unavailable:** `errors.sitePublishUnavailable`.
  - **Never published:** `intro` and a `publish` button.
  - **Deploying:** a four-step list (`steps.*`, the current one with a spinner and `aria-current="step"`) and `closeHint`.
  - **Ready:** `live`, the address as an `<a dir="ltr" target="_blank" rel="noopener">`, `CopyLinkButton` (from `components/workspace/expo-qr-popover`), `publishedAgo` with `date-fns` `formatDistanceToNow` (with the `ar` locale in Arabic), and an `update` button. When the plan has an `owner` page, an `openAdmin` button opens the live admin the way Phase 5's Open admin does (blank tab first, then `site-admin-link` with `target: "live"`).
  - **Failed:** `role="alert"` with the error. If `url` is set, `stillOnline` plus the link. If `buildOutput` is set, a `Collapsible` `details` with `<pre dir="ltr" class="max-h-64 overflow-auto">` and a `fixIt` button that calls `onFixIt(fixItMessage(t("fixItMessage"), buildOutput))` and closes the dialog. Then `tryAgain`.
  - **Suspended:** `suspendedTitle` and `errors.siteSuspended`, with no buttons.
  - **Address row** (once named, not while deploying or suspended): `label`, the host as `<bdi dir="ltr">`, and a `change` button. That opens an inline `Input` (`dir="ltr"`, `autoCapitalize="off"`, `spellCheck={false}`, the `.<domain>` suffix shown next to it, `maxLength={40}`) with `save` and `cancel`, and shows `address.moving` after saving.
  - **Badge row:** a `Switch` labelled `badge.label` with `badge.nextPublish`. On Free it's checked and disabled, with a `badge.pro` link that calls `openUpgrade("remove-badge")`. When the plan is Free and the saved preference is off, it shows `badge.returns`.

  There's no layout jump between states, everything is keyboard reachable, and it uses logical classes only. The header button shows `publishing` with a spinner while `active`.

- [ ] **Step 1: Write the failing tests**

```ts
expect(fixItMessage("Fix it:", "Type error")).toBe("Fix it:\n\n```\nType error\n```")
expect(fixItMessage("Fix it:", "a ```b``` c")).not.toContain("```b")
expect(stepIndex("checking")).toBe(0)
expect(stepIndex("going-live")).toBe(3)
expect(stepIndex(null)).toBe(-1)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement the hook, the dialog and the `SiteWorkspace` wiring; add the messages.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`
Expected: PASS, including `tests/i18n/no-literal-text.test.ts`, `logical-classes.test.ts` and `tests/mobile-guard`.
- [ ] **Step 5: Check it by hand** with a fake publisher: temporarily point `productionSitePublisher` at `fakeVercel()` in dev, or use the real sites team after Task 13's setup. Walk through every state in English and Arabic, at desktop and phone widths.
Expected: no layout jump, right-to-left correct, and the Fix it message appears in the website chat.
- [ ] **Step 6: Commit**

```bash
git add hooks/use-site-publish.ts components/workspace/site lib/site-publish-protocol.ts messages tests/web-projects
git commit -m "feat(web): website Publish dialog with address, badge and Fix it"
```

---

### Task 13: One-time sites-team setup, the end-to-end check, and docs

**Files:**
- Create: `scripts/setup-sites-domain.mjs`
- Modify: `README.md` (environment variables, "Hosting customer websites" setup, migration order), `docs/app-builder-roadmap.md` (new section "Website publishing (phase 6)" with the cookie audit table)

**Interfaces:**
- Produces (`setup-sites-domain.mjs`; with `SITES_VERCEL_TOKEN`, `SITES_VERCEL_TEAM_ID`, `SITES_DOMAIN`). It's an operator-only one-off. Like Phase 1's `scripts/build-site-template.mjs`, it calls the API directly; the app's own calls stay in `vercel.ts`. Every step is idempotent:
  1. Ensure the project `appx-sites-holding` (framework `null`).
  2. Deploy `index.html` (the holding copy from the Copy section: English first, then Arabic in a `lang="ar" dir="rtl"` block, `<meta name="robots" content="noindex">`, no scripts, no cookies) and `vercel.json` `{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }` to production.
  3. `addDomain` `*.<SITES_DOMAIN>`. If the domain comes back `verified: false`, print the TXT record (`verification[].domain` / `value`) for the operator to create in the AppxPrompt team's DNS zone, then re-run.
  4. Add and then remove `appx-setup-check-<random>.<SITES_DOMAIN>` on a scratch project, reporting whether a subdomain attaches `verified: true` with no challenge.
  5. Print `SITES_HOLDING_PROJECT=<id>`.

- [ ] **Step 1: Write the README setup section**, in this order:
  1. Create a separate Vercel team "AppxPrompt Sites" on Pro and turn on spend management.
  2. Create a token scoped to that team only (`SITES_VERCEL_TOKEN`) and copy the team id (`SITES_VERCEL_TEAM_ID`).
  3. Confirm `appxprompt.com` is on Vercel's nameservers in AppxPrompt's team, so the wildcard certificate's DNS challenge can be answered.
  4. Run `node scripts/setup-sites-domain.mjs`, add the TXT record if asked, re-run until it prints `SITES_HOLDING_PROJECT`, and set all four `SITES_*` variables.
  5. Keep explicit DNS records for any reserved name AppxPrompt uses (they take precedence over the wildcard).
  6. Set `SITE_ADMIN_USERS`.
  7. Cookie migration order:
     - Deploy Tasks 1–2 first, with `SESSION_COOKIE_LEGACY_UNTIL` = deploy time + 7 days (the session's lifetime).
     - Website publishing stays unavailable until then.
     - After that date, remove the variable.
  8. Add `appxprompt.com` to Google Search Console to catch Safe Browsing reports early.
  9. Apply the `site_publishes` migration before deploying code that reads it.
  10. Moving later is one setting (spec): new publishes use the new `SITES_DOMAIN`, and the old wildcard should then be pointed at redirects. Record that the redirect itself is future work.

- [ ] **Step 2: Run the setup** against the real sites team.
Expected: it prints `SITES_HOLDING_PROJECT=prj_…`, and the check subdomain is `verified: true`. **If subdomains need per-site verification, stop and report**: the publish flow assumes they don't.

- [ ] **Step 3: Check end to end** (`WEB_PROJECTS=1`, a Free account, a built sample website):
  1. Publish. The dialog walks through the four steps; the address serves the site with the badge in the bottom-end corner. In page source and response headers there's no `data-af-source`, no inspector, and `/appx-enter` returns 404. `curl -I https://site-<projectId>.vercel.app` doesn't answer 200 with the site.
  2. In the Vercel dashboard, the project's sensitive variables show no values.
  3. Break a page by chat (for example a type error) and publish. The status is failed with plain text and the output; the old version is still online. Fix it sends the output to the chat; the agent fixes it, and publishing again succeeds.
  4. Change the address. Within a few minutes the new one works, and the old one shows "This site is unavailable".
  5. As a Pro account, turn the badge off and publish; the badge is gone. Downgrade to Free and publish again; the badge is back.
  6. Suspend with `curl -X POST -H "cookie: …" https://<app>/api/admin/sites/<id>/suspend -d '{"suspended":true}'`. The address shows "This site is unavailable" and Publish is refused. Unsuspend, and the site is back.
  7. Delete the project. The Vercel project is gone and the address shows "This site is unavailable".
  8. From the published site's console, `fetch("https://appxprompt.com/api/projects", { method: "POST", credentials: "include" })` → 403. `document.cookie = "__Host-appxprompt_session=x; domain=appxprompt.com; path=/; secure"` is ignored by the browser.
  9. Mobile: publish a mobile project's Expo website. It's unchanged.

- [ ] **Step 4: Audit cookies in production.**
  - After email sign-in and Google sign-in, list every cookie on AppxPrompt's host and on `AUTH_URL`'s host (devtools → Application → Cookies), and record name, Domain, Path, Secure, HttpOnly and SameSite in the roadmap table.
  - Expected: every AppxPrompt cookie is `__Host-…` except `sidebar_state` (a UI preference the server never reads).
  - **If `AUTH_URL`'s host is under `SITES_DOMAIN` and sets a cookie with a `Domain` attribute, stop and report.**

- [ ] **Step 5: Record Vercel's project limit** for the Pro sites team from Vercel's limits page in the roadmap. If there is a cap, note what happens when it's reached: `ensureProject` fails, and publishing shows `sitePublishStartFailed`.

- [ ] **Step 6: Write the roadmap section.** Cover the domain mitigations (cookie table, Origin check and exemptions, reserved names), how publishing works (bundle, gate, env from `lib/env.ts`, one project per site, Standard Protection, domain reconcile, holding project), suspension, deletion, the env vars, the migration, and the Phase 7 hook `publishedSiteCredentials`.

- [ ] **Step 7: Run** `npm test` and `npx tsc --noEmit`
Expected: PASS, with `tests/mobile-guard` unchanged.

- [ ] **Step 8: Commit**

```bash
git add scripts/setup-sites-domain.mjs README.md docs/app-builder-roadmap.md
git commit -m "docs(web): sites team setup, holding page script, and the publishing record"
```
