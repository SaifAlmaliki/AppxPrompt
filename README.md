# AppxPrompt

**Describe an app and get a working one.** AppxPrompt is an AI agent that turns an idea into a real Expo (React Native) mobile app. It plans the screens with you, builds them one at a time, and lets you preview, edit, and publish the result.

## Features

- **Plan first.** The agent proposes a screen plan in chat and builds only after you confirm it.
- **Live generation.** Screens are built one at a time in background jobs, with progress streamed to the workspace.
- **Live preview and code.** Tap through the running app in the browser and browse its files.
- **Edit by chat.** Ask for a change and only the affected screens or components are regenerated.
- **Inline editing.** Click any element to change it, and see the result instantly with no reload.
- **Instant themes.** Every app comes with 5 themes, and switching rebuilds nothing.
- **Reusable components.** Screens share a component library, so one change updates the whole app.
- **AI images.** Generate and transform images with ImageKit.
- **Real backend.** Connect CloudHike to give an app its own database, sign-in, and storage.
- **Test on a phone.** Scan a QR code to run the app in Expo Go, with live updates.
- **Own your code.** Download a complete Expo project as a ZIP, or push it to GitHub.
- **Build and host websites.** Choose Website, confirm a page plan, preview the site, and publish it at `name.appxprompt.com`.
- **Custom domains on Pro.** Connect a domain you own. On Free the site stays at `name.appxprompt.com`, with the badge on.
- **Own a website's code.** Download the Next.js project as a ZIP, or push it to GitHub.
- **Publish.** Export `.aab`, `.apk`, and `.ipa` files, or publish a website, through your own Expo account.
- **Share.** Share a project with someone by email, or make it public on the home page.
- **Free and Pro plans.** Plan limits and usage credits, with subscriptions through Stripe.

## How it works

```mermaid
flowchart LR
    A[Your idea] --> B[Planner agent]
    B --> C[Plan card]
    C -->|confirm| D[Themes and data]
    D --> E[Shared components]
    E --> F[Screens, one at a time]
    F --> G[Running app]
    G -->|ask for changes| B
    G --> H[Export or publish]
```

Six specialized agents share the work. Generated code runs in a sandboxed frame, and each step of a build is a background job, so a build isn't limited by one request's timeout.

- **[docs/project-prompts.md](docs/project-prompts.md)** has every prompt used to build AppxPrompt, chapter by chapter, and every prompt its agents use at runtime.
- **[docs/app-builder-roadmap.md](docs/app-builder-roadmap.md)** explains how builds, previews, backends, publishing, and billing work.

## Tech stack

| Area | Tools |
|---|---|
| App | Next.js 16, React 19, TypeScript |
| UI | Tailwind CSS 4, shadcn/ui, Lucide icons |
| AI | OpenAI Agents SDK with Claude, through Anthropic's OpenAI-compatible API |
| Database | PostgreSQL, Drizzle ORM |
| Auth, storage, and jobs | CloudHike |
| Generated apps | Expo, React Native, `react-native-web` for the preview, Expo Snack for phones |
| Generated sites | Next.js 16, Tailwind CSS 4, shadcn/ui, Biome, and Vitest, on [next-starter](https://github.com/Skolaczk/next-starter) |
| Hosting websites | Vercel |
| Images | ImageKit |
| Publishing | Expo Application Services (EAS) for apps, and Vercel (AppxPrompt's own team by default) for websites |
| Payments | Stripe |

## Getting started

### Prerequisites

- Node.js 20.9 or newer
- A PostgreSQL database and a CloudHike project
- An Anthropic API key

### Setup

```bash
git clone https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder.git
cd appForge-Ai-agent-mobile-app-builder
npm install
cp .env.example .env     # then fill in the values, see below
npm run db:push          # create the database tables
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

`npm run dev` and `npm run build` first bundle the preview runtime automatically.

### Environment variables

[.env.example](.env.example) lists every variable, with notes on where to find each value.

**Needed to build apps:**

| Variables | Used for |
|---|---|
| `NEXT_PUBLIC_APP_URL` | This site's address. Publishing websites needs it to be the public https address |
| `DATABASE_URL`, `DIRECT_URL` | PostgreSQL |
| `AUTH_URL`, `AUTH_PUBLISHABLE_KEY`, `AUTH_SECRET_KEY` | Sign-in, through CloudHike Auth |
| `AI_BASE_URL`, `AI_API_KEY` | The AI agents |
| `JOBS_API_URL`, `JOBS_API_KEY` | Background screen generation, through CloudHike Jobs |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Files attached to prompts, through CloudHike Storage |

**Optional, each turns on a feature:**

| Variables | Turns on |
|---|---|
| `CLOUDHIKE_CLIENT_ID`, `CLOUDHIKE_CLIENT_SECRET` | Connect Backend for generated apps |
| `CLOUDHIKE_ENCRYPTION_KEY` | Encrypts stored tokens. Needed for Connect Backend, Push to GitHub, and Publish |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Push to GitHub |
| `IMAGEKIT_ENABLED`, `IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_URL_ENDPOINT` | AI images. Without them, apps use placeholder images |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID` | Pro subscriptions |
| `STRIPE_TOPUP_100_PRICE_ID`, `STRIPE_TOPUP_400_PRICE_ID`, `STRIPE_TOPUP_1000_PRICE_ID` | One-time credit top-ups ($5, $15, $29) |
| `AI_MODEL`, `AI_BUILDER_MODEL` | Different models. Planning defaults to `anthropic/claude-opus-5.5`; screen code defaults to `anthropic/claude-sonnet-5.5` |
| `DEFAULT_SCREEN_COUNT` | Most screens in a plan unless someone asks for more. Defaults to 3 |
| `WEB_PROJECTS` | Website projects. `1` shows the Website choice and turns on live previews. Needs `SANDBOX_PROVIDER=vercel` too |
| `SITE_TEMPLATE_SNAPSHOT_ID` | The template snapshot website previews start from. Without it, previews answer "unavailable". See "Deploying website previews" below |
| `SITE_PREVIEW_MAX_RUNNING` | Most website previews running at once across the platform. Defaults to 100 |
| `SESSION_COOKIE_LEGACY_UNTIL` | Until when (an ISO date) production still accepts the old `appxprompt_session` cookie. See "Deploying host-only cookies" below |
| `APP_EXTRA_ORIGINS` | Other https origins this site is also served from, comma-separated, e.g. `https://www.appxprompt.com`. State-changing API requests from any origin other than `NEXT_PUBLIC_APP_URL` and these get 403 |
| `SITES_DOMAIN`, `SITES_HOLDING_PROJECT`, `APPXPROMPT_VERCEL_PROJECTS` | Publishing websites, on AppxPrompt's own Vercel team by default. See "Hosting customer websites" below |
| `SITES_VERCEL_TEAM_ID`, `SITES_VERCEL_TOKEN` | Optional: a separate Vercel team for published websites. Each falls back to `VERCEL_TEAM_ID` / `VERCEL_TOKEN`. The token also manages each site's environment variables (its service credentials) |
| `SITE_ADMIN_USERS` | User ids that may suspend and restore published websites, e.g. `12,40`. Empty means nobody |

**Websites.** One line each. The longer notes above still apply.

| Variable | Used for |
|---|---|
| `NEXT_PUBLIC_APP_URL` | This site's public https address. Publishing a website needs it |
| `CLOUDHIKE_ENCRYPTION_KEY` | Encrypts stored tokens. Publishing websites needs it |
| `SANDBOX_PROVIDER` | `vercel` runs website previews in a Vercel Sandbox |
| `SANDBOX_ALLOWED_USERS` | User ids that may start a preview, comma-separated. Empty means everyone |
| `VERCEL_TEAM_ID` | AppxPrompt's Vercel team, for sandboxes |
| `VERCEL_PROJECT_ID` | AppxPrompt's Vercel project, for sandboxes |
| `VERCEL_TOKEN` | Token for AppxPrompt's team, for sandboxes |
| `SITE_TEMPLATE_SNAPSHOT_ID` | The template snapshot a website preview starts from |
| `SITE_PREVIEW_MAX_RUNNING` | Most website previews running at once. Defaults to 100 |
| `SITES_DOMAIN` | Published sites are served at `<name>.<SITES_DOMAIN>`. Defaults to `appxprompt.com` |
| `SITES_VERCEL_TEAM_ID` | Optional Vercel team for published websites. Falls back to `VERCEL_TEAM_ID` |
| `SITES_VERCEL_TOKEN` | Token for that team. Falls back to `VERCEL_TOKEN` |
| `SITE_ADMIN_USERS` | User ids that may suspend and restore published websites. Empty means nobody |
| `GITHUB_CLIENT_ID` | GitHub OAuth client id, for Push to GitHub |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth client secret, for Push to GitHub |
| `IMAGEKIT_ENABLED` | Turns AI images on |
| `IMAGEKIT_PRIVATE_KEY` | ImageKit private key for AI images |
| `IMAGEKIT_URL_ENDPOINT` | ImageKit URL endpoint for AI images |
| `WEB_PROJECTS` | `1` shows the Website choice and turns on live previews. Needs `SANDBOX_PROVIDER=vercel` |

Publishing doesn't need a server-side Expo key, because each person connects their own Expo access token.

### Local development with background jobs

CloudHike Jobs can't call `localhost`, so screen generation needs a tunnel to your dev server:

```bash
ngrok http 3000
```

Then set `JOBS_PUBLIC_URL` in `.env` to the tunnel's address. Planning works without this, but builds won't run.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Starts the dev server |
| `npm run build` | Builds for production |
| `npm start` | Runs the production build |
| `npm test` | Runs the tests, including the language checks |
| `npm run db:generate` | Creates a migration from `db/schema.ts` |
| `npm run db:push` | Applies the schema to the database |
| `npm run db:studio` | Opens Drizzle Studio |

Run `npm ci --prefix site-template` once before `npm test`. Some website tests use the template's own Next, TypeScript and Tailwind from `site-template/node_modules`. Without them, those tests fail with "run npm ci --prefix site-template first".

## Languages

The interface is available in English and Arabic (right to left), with [next-intl](https://next-intl.dev). There are no locale URLs: the language is the `__Host-appxprompt-locale` cookie (`appxprompt-locale` on plain http, and before host-only cookies), set by the EN / ع toggle in the headers, and the first visit follows the browser's `Accept-Language`.

- **Where the text lives.** `messages/en.json` and `messages/ar.json`. Components read it with `useTranslations`, server code with `getTranslations` or `serverT` from `lib/i18n/server.ts`. Setup is in `i18n/`.
- **Adding a key.** Add it to **both** files, with identical key paths. Write counts in Arabic as `{count, number, integer}` instead of a bare `#`, and use all six plural forms for words that take a count. Put links and bold text in the message as tags and fill them with `t.rich`.
- **Layout.** Use logical classes (`ms-*`, `ps-*`, `text-start`, `start-*`) instead of left and right ones, and give user-written text `dir="auto"`.
- **Guards.** `npm test` checks that both files have the same keys, that Arabic counts and plurals work, that nothing is double-escaped, that no component hard-codes visible text, and that no physical left or right classes come back.
- **Deploying this change.** Migration `drizzle/0012_*.sql` adds a nullable `projects.chat_language` column, and every project query now selects it. Apply it to the database (`npm run db:push`, or your own migration process) **before** deploying this code. Applying it first is safe for the version that is running now.

### Deploying the services vault

The services and credentials tables (`drizzle/0014_*.sql`) and the chat-key redaction (`drizzle/0015_redact_message_keys.sql`) go out in this order. Until `APP_INTEGRATIONS=1` is set, the workspace page, the agent, and project duplication don't touch the new tables.

1. Apply the 0014 tables first, with `npm run db:push` or your own migration process. Nothing reads them yet, so this is safe for the version that is running now.
2. Run `drizzle/0015_redact_message_keys.sql` **by hand** with `psql`, first on a scratch copy of the database and then on production. It rewrites saved chat messages, so check the result on the copy before production. Check that `standard_conforming_strings` is `on` first (`SHOW standard_conforming_strings;`), because the patterns in the file rely on it.
3. Deploy the code, then set `APP_INTEGRATIONS=1` when you want the feature on.

### Deploying website previews

Website projects run their preview in a Vercel Sandbox VM, so they use the same `SANDBOX_PROVIDER=vercel` setup as server functions. Until `WEB_PROJECTS=1` is set, nothing reads the new tables.

1. Apply migrations `drizzle/0021_*.sql` (the `web` project platform), `drizzle/0022_*.sql` (`site_files`, `site_sandboxes`, `site_preview_usage`), `drizzle/0023_*.sql` (`site_sandboxes.failure_count` and `last_failed_at`) and `drizzle/0024_*.sql` (website building: the `site_pages` and `site_builds` tables, `messages.site_plan`, `projects.title_by_owner`, and the build allowance's `build_usage_ms` in `site_preview_usage` with `build_usage_day`, `build_usage_ms` and `charged_to` in `site_sandboxes`) and `drizzle/0025_*.sql` (website editing: `site_pages.previous_code`, the code an edited page goes back to if its rebuild fails) **before** deploying this code. The owner applies 0024 and 0025 together with `npm run db:push`, or your own migration process. There are no new env vars for building or editing.
2. Build the template snapshot with `node --env-file=.env scripts/build-site-template.mjs` (it needs `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` and `VERCEL_TOKEN`), and set the `SITE_TEMPLATE_SNAPSHOT_ID=...` it prints. Build a new one whenever `site-template/` changes.
3. Deploy the code, then set `WEB_PROJECTS=1` when you want the feature on.

A failed preview start is charged only the VM time it used. After one, the preview answers "unavailable" for 30 seconds (60 after a second in a row), and after 3 in a row until the owner presses "Try again" in the workspace. Each failure logs a fixed reason (`[site-sandbox] a start failed: ...`) without ids or values.

Website data and sign-in (phase 5) needs nothing new in the environment and no new migration. A collection field marked `unique`, such as a booking's slot, gets its unique index on the next prepare of the app's database, which runs at backend setup or on the first data request after the collections change. While the existing rows still repeat a value, that field's index is skipped and logged, and it is tried again on the next prepare.

`node --env-file=.env --import tsx scripts/measure-site-preview.mjs` times VM starts, and `node scripts/check-auth-cors.mjs <AUTH_URL>` checks whether sites in the browser can call CloudHike Auth. Builds run on CloudHike Jobs like mobile builds, so locally they need `JOBS_PUBLIC_URL` set to a tunnel. See "Website previews (phase 1)", "Website planning and building (phase 3)", "Website editing (phase 4)" and "Website data and sign-in (phase 5)" in [docs/app-builder-roadmap.md](docs/app-builder-roadmap.md).

### Deploying host-only cookies

Published websites live on subdomains of AppxPrompt's own domain, and their code is written by the model, so AppxPrompt's cookies are host-only: in production they're named `__Host-appxprompt_session`, `__Host-appxprompt_oauth_state`, `__Host-appxprompt_service_oauth_state`, `__Host-appxprompt_github_state`, `__Host-appxprompt_cloudhike_state` and `__Host-appxprompt-locale`, all Secure, at `Path=/` and with no `Domain`. A sibling subdomain can't set or replace them. Local development on plain http keeps the unprefixed names.

1. Deploy this to production with `SESSION_COOKIE_LEGACY_UNTIL` set to the deploy time + 7 days (a session's lifetime), e.g. `2026-12-20T00:00:00Z`. **The migration window starts at that production deploy.** Until the date, someone with only the old `appxprompt_session` cookie stays signed in, and their next page load (`GET /api/auth/session`) moves them to `__Host-appxprompt_session` and deletes the old cookie. After it, the old cookie is ignored and cleared, and they're shown as signed out with no error.
2. **Website publishing stays off until that date has passed.** While the old cookie is still accepted, a published site could plant one for anyone who has no `__Host-` cookie yet. The code enforces this: `sitePublishingAvailable` (`lib/publish/site/config.ts`) is false while the old cookie is accepted, so the Publish dialog says publishing isn't set up and a publish is refused. When the date is more than 14 days away, the server logs `SESSION_COOKIE_LEGACY_UNTIL is more than 14 days away…` once per process, without the date. After the date, remove the variable.
3. The sign-in, GitHub, CloudHike and service state cookies have no fallback. A flow that was in progress during the deploy shows its "link expired" or "error" result once, and starting it again works.
4. **Rolling back** to a version from before host-only cookies signs migrated people out once: their old cookie was deleted, and the old code doesn't read `__Host-appxprompt_session`. Signing in again works.

The same deploy adds an `Origin` check (`proxy.ts`, `lib/same-origin.ts`). A `POST`, `PUT`, `PATCH` or `DELETE` to `/api/...` from an origin other than `NEXT_PUBLIC_APP_URL`'s is refused with 403 `{"code":"cross-origin"}`. Signed callers (`/api/jobs/`, `/api/billing/webhook`) and the generated apps' gateway (`/api/apps/`) are exempt. If production is also served from another host, such as `www.` or an alias, list it in `APP_EXTRA_ORIGINS`, or writes from it are refused.

### Hosting customer websites

Published websites get one Vercel project per site (`site-<project id>`), at `<name>.<SITES_DOMAIN>` (`appxprompt.com` by default). By default they live on AppxPrompt's own Vercel team and use `VERCEL_TOKEN` and `VERCEL_TEAM_ID`.

**The shared team's tradeoff.** On the main team, the token that publishes customer sites can also reach AppxPrompt's own projects. The publishing client mitigates this: before any request, it refuses `VERCEL_PROJECT_ID` and every `APPXPROMPT_VERCEL_PROJECTS` entry, it creates or deletes only projects named `site-<uuid>` (or deletes by an unprotected `prj_` id), and it never adds or removes `appxprompt.com`, `www.appxprompt.com` or `*.appxprompt.com` (for whatever `SITES_DOMAIN` is). **Listing AppxPrompt's production project in `APPXPROMPT_VERCEL_PROJECTS` is strongly recommended.** The team's limits and billing are shared too: 40,000 file uploads a day and 6,000 deployments a day per team, shared with the previews and AppxPrompt's own deploys. Turn on spend management on the team, because traffic and build costs on hosted sites are bounded by the team's spend limit, not per site.

**Optional: a separate team.** For an extra barrier, create a separate Vercel team on Pro with spend management on and a token scoped to that team only, and set `SITES_VERCEL_TEAM_ID` and `SITES_VERCEL_TOKEN`. Each falls back to its `VERCEL_*` value when empty. Then the publishing token can't reach AppxPrompt's projects at all, and the limits above are the sites team's own.

Set it up once, in this order:

1. Confirm that `appxprompt.com` is on this team (AppxPrompt's own Vercel team), on Vercel's nameservers. Then `*.appxprompt.com` attaches verified and its certificate can be issued. On a separate team, the script prints a TXT record to create in the domain's DNS first.
2. Set `SITES_DOMAIN` (`appxprompt.com` by default).
3. Set `APPXPROMPT_VERCEL_PROJECTS` to AppxPrompt's production project's id or name (comma-separated for more than one). `VERCEL_PROJECT_ID` is always protected as well.
4. Run `node --env-file=.env scripts/setup-sites-domain.mjs` (with `--dry-run` first, to see the calls it will make). It reads the token and team as publishing does, and on AppxPrompt's own team prints "Using AppxPrompt's own Vercel team for customer sites". It never prints the token, and refuses to use `VERCEL_PROJECT_ID` or an `APPXPROMPT_VERCEL_PROJECTS` entry as its holding or scratch project. Every step is safe to repeat:
   - it creates the `appx-sites-holding` project and deploys the "This site is unavailable" page to it
   - it adds `*.<SITES_DOMAIN>` to that project. When the domain is already on this team, it attaches verified. Otherwise Vercel asks for a TXT record, which the script prints before exiting with code 2: create the record in the domain's DNS zone and run it again
   - it checks that a site's own host attaches with no challenge of its own, on a scratch project it then deletes. If one needs its own verification, it stops with "Stop here and report it", because publishing assumes it doesn't
   - once all that's done, it prints `SITES_HOLDING_PROJECT=prj_…`
5. Set `SITES_HOLDING_PROJECT` to the id it printed.
6. Set `SITE_ADMIN_USERS` to the ids of the people who may suspend sites.
7. Cookie migration order (see "Deploying host-only cookies" above):
   - Deploy the host-only cookies and the Origin check first, with `SESSION_COOKIE_LEGACY_UNTIL` set to the deploy time + 7 days (a session's lifetime).
   - Website publishing stays unavailable until then. The code holds it off by itself, so the rest of Phase 6 can go out in the same deploy.
   - After that date, remove the variable.

Also:

- Keep explicit DNS records for every reserved name AppxPrompt uses, such as `www`. An explicit record takes precedence over the wildcard.
- Add `appxprompt.com` to Google Search Console, so Safe Browsing reports about a customer site reach you early.
- Apply the migrations before deploying the code that reads them, in order: `drizzle/0024_*.sql`, `drizzle/0025_*.sql`, then `drizzle/0026_*.sql`. 0026 adds `site_publishes` (one row per website project, with the publish's `gate_step`), `released_site_names` (a renamed or deleted site's name, held for 90 days) and `site_publish_usage` (publishes per person per UTC day: Free 10, Pro 30). It only adds tables.
- Website server functions (phase 7) add `drizzle/0027_happy_karnak.sql`. Apply 0024, 0025, 0026 and then 0027, before deploying. 0027 is additive:
  - a new `site_rate_limits` table (per-visitor form limits)
  - `server_route_calls.source`
  - `site_publishes.live_files`, `upload_files`, `env_stale`, `env_fingerprint`, `redeploy_day` and `redeploy_count` (credential redeploys)
  - `site_sandboxes.credentials_fingerprint`
- The publishing token, `SITES_VERCEL_TOKEN` or `VERCEL_TOKEN` on the shared team, now also manages each site's environment variables: every publish, and every credential redeploy (at most 10 a day per site), syncs a site's service credentials as sensitive variables. Those calls go only to projects named `site-<uuid>`. `VERCEL_PROJECT_ID` and every `APPXPROMPT_VERCEL_PROJECTS` entry are refused before any request, so keep AppxPrompt's production project listed there.
- Phase 7 changed the template: set `SITE_TEMPLATE_SNAPSHOT_ID` to the latest snapshot (the one ending `2ccu`) in the same deploy, and stop preview VMs started from older snapshots.
- Moving later is one setting: new publishes use the new `SITES_DOMAIN`, and the old wildcard should then answer with permanent redirects to the new addresses. Those redirects aren't built yet.

Publishing also needs:

- `WEB_PROJECTS=1`, `SANDBOX_PROVIDER=vercel` and `SITE_TEMPLATE_SNAPSHOT_ID`, because every publish first runs `next build` in the site's preview VM
- `CLOUDHIKE_ENCRYPTION_KEY`
- CloudHike Jobs with a public URL, because publishing runs as a Jobs chain (`POST /api/jobs/site-publish`)
- a public https `NEXT_PUBLIC_APP_URL`. A published site bakes it in, so publishing is refused without it (`appOriginReady`)

Until all of that is set, the Publish dialog says "Publishing websites isn't set up on this server yet." The end-to-end check and the production cookie audit are the owner checklist in "Website publishing (phase 6)" in [docs/app-builder-roadmap.md](docs/app-builder-roadmap.md). Server functions on websites (`APP_INTEGRATIONS=1`) have their own checklist in "Website server functions (phase 7)".

### Deploying websites

Apply every `drizzle/*.sql` from `0021` upward, in numeric order, **before** deploying the code. Confirm the order against `drizzle/meta/_journal.json`. The files in that range today are:

1. `drizzle/0021_optimal_maria_hill.sql`
2. `drizzle/0022_far_gorilla_man.sql`
3. `drizzle/0023_lame_power_man.sql`
4. `drizzle/0024_eager_ares.sql`
5. `drizzle/0025_hard_true_believers.sql`
6. `drizzle/0026_superb_micromax.sql`
7. `drizzle/0027_happy_karnak.sql`
8. `drizzle/0028_closed_swarm.sql`

`0028` is in that range and has not been applied yet.

## Project structure

```text
app/                 Pages and API routes
  api/projects/      Projects, the agent stream, files, and publishing
  api/jobs/          The background build worker
  workspace/         The chat, canvas, and preview screen
components/
  home/              Landing page and project cards
  workspace/         Chat, canvas, preview, and dialogs
  billing/           Pricing, usage, and upgrade prompts
  ui/                Shared UI components
lib/
  agent/             AI agents, prompts, and build steps
  generated-app/     Turns an agent's output into an Expo project
  generated-site/    The files a generated website is built from, including its export
  site-sandbox/      Live preview VMs for websites
  cloudhike/         Backends for generated apps
  publish/           Native builds and web publishing through Expo, and websites through Vercel
  publish/site/      Publishing a website, its domain, and its badge
  github/            Push to GitHub
  billing/           Credits and Stripe
preview-runtime/     Runs generated apps in the browser
site-template/       The Next.js project a generated website starts from
messages/            English and Arabic interface text
i18n/                Locale detection, formats, and request config
db/                  Database schema
drizzle/             Migrations
docs/                Project documentation
```

## Plans

| | Free | Pro |
|---|---|---|
| Projects | 2 | Unlimited |
| Screens per project | 5 | 10 |
| Pages per website | 5 | 10 |
| Credits | 100, one time, never expire | 1,000 a month, unused credits expire at renewal |
| Android and iOS builds | No | Yes |
| Web publishing, ZIP, and GitHub | Yes | Yes |
| "Made with AppxPrompt" badge | On | Optional |
| Custom domain | No | Yes |

A new screen costs 10 credits, a round of changes costs 5, and an AI image in edit mode costs 1. Chatting, planning, and switching themes are free. All limits are set in [lib/plans.ts](lib/plans.ts).

## Build it chapter by chapter

Each chapter has its own branch holding the finished code for that step. The prompts and explanations are in [docs/project-prompts.md](docs/project-prompts.md).

| # | Chapter | Prompts | Code |
|---|---|---|---|
| 1 | Home Screen Layout | [Prompts](docs/project-prompts.md#chapter-1-home-screen-layout) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/1.-Home-Screen-Layout) |
| 2 | Auth and Database Setup | [Prompts](docs/project-prompts.md#chapter-2-auth-and-database-setup) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/2.-Auth-%26-DB-Setup) |
| 3 | Create New Project | [Prompts](docs/project-prompts.md#chapter-3-create-new-project) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/3.-Create-New-Project) |
| 4 | Workspace Layout | [Prompts](docs/project-prompts.md#chapter-4-workspace-layout) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/4.Workspace-layout) |
| 5 | AI Agent Configuration | [Prompts](docs/project-prompts.md#chapter-5-ai-agent-configuration) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/5.AI-agent-configuration) |
| 6 | Build App Screens | [Prompts](docs/project-prompts.md#chapter-6-build-app-screens) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/6.-Build-App-Screens) |
| 7 | App Backend with CloudHike | [Prompts](docs/project-prompts.md#chapter-7-app-backend-with-cloudhike) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/7.-App-Backed-Integration-with-Cloudhike) |
| 8 | Inline Screen Editing | [Prompts](docs/project-prompts.md#chapter-8-inline-screen-editing) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/8.Inline-Screen-Editing) |
| 9 | Expo Preview with QR Code | [Prompts](docs/project-prompts.md#chapter-9-expo-preview-with-qr-code) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/9.Expo-Preview-with-QR-Code) |
| 10 | ImageKit AI Transformation | [Prompts](docs/project-prompts.md#chapter-10-imagekit-ai-transformation) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/10.Imagekit-AI-Transformation) |
| 11 | Export as ZIP and Push to GitHub | [Prompts](docs/project-prompts.md#chapter-11-export-as-zip-and-push-to-github) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/11.Export-App-as-Zip-and-Push-to-Github) |
| 12 | Android and iOS Build Files | [Prompts](docs/project-prompts.md#chapter-12-android-and-ios-build-files) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/12.-Android-%26-Ios-Build-Files) |
| 13 | Publish as a Website | [Prompts](docs/project-prompts.md#chapter-13-publish-as-a-website) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/13.-Export-and-Dpeloy-as-a-Web) |
| 14 | Projects on the Home Page | [Prompts](docs/project-prompts.md#chapter-14-projects-on-the-home-page) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/14.Display-All-Project-on-Home-Page) |
| 15 | Free and Pro Plans | [Prompts](docs/project-prompts.md#chapter-15-free-and-pro-plans) | [Branch](https://github.com/rrs301/appForge-Ai-agent-mobile-app-builder/tree/15.Free-and-Pro-Plan-Setup) |
