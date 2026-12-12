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
| Images | ImageKit |
| Publishing | Expo Application Services (EAS) |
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
| `NEXT_PUBLIC_APP_URL` | This site's address |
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
2. **Don't open website publishing until at least 7 days after that deploy** (until the date has passed). While the old cookie is still accepted, a published site could plant one for anyone who has no `__Host-` cookie yet.
3. The sign-in, GitHub, CloudHike and service state cookies have no fallback. A flow that was in progress during the deploy shows its "link expired" or "error" result once, and starting it again works.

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
  cloudhike/         Backends for generated apps
  publish/           Native builds and web publishing, through Expo
  github/            Push to GitHub
  billing/           Credits and Stripe
preview-runtime/     Runs generated apps in the browser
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
| Credits | 100, one time, never expire | 1,000 a month, unused credits expire at renewal |
| Android and iOS builds | No | Yes |
| Web publishing, ZIP, and GitHub | Yes | Yes |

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
