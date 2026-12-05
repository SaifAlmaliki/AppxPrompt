# Web apps: build and host websites for businesses, alongside mobile apps

## Intent

AppxPrompt builds Expo mobile apps only. Current users are asking for websites, and the people Lovable serves (business owners who want a site for their business, not a phone app) leave or settle for a mobile app shown in a browser. Today's "Publish as a website" is exactly that: the React Native app exported to `https://<name>.expo.app`, and it needs the user's own Expo account.

This design adds a second, fully independent kind of project: **Website**. A business owner picks it on the home page, describes the business, confirms a plan of pages, watches the site being built in a real browser preview, edits it by chat or by clicking, and publishes it. **AppxPrompt hosts it on its own account** at `<name>.<sites domain>`, so the owner never needs a hosting, Expo or Vercel account. Pro owners can attach their own domain.

A website here is both things Lovable makes (agreed, option 3): public marketing pages that Google and link previews can read, **and** real features behind them: bookings, contact forms, customer sign-up and sign-in, a "my bookings" area, a private admin page, and payments or other outside services through server functions.

**What success looks like**

1. On the home page, a Pro owner (7 pages is over Free's 5) picks **Website** and types "a site for my physiotherapy clinic with online booking".
2. The agent proposes pages (Home, Services, Pricing, About, Book, My bookings, Admin) and the site's navigation. They confirm.
3. Within a minute or two they're looking at the real site in a desktop browser frame, and can switch it to tablet and phone widths. Pages appear as they're built.
4. They change copy and colours by chat and by clicking, and switch themes instantly.
5. They connect CloudHike, and bookings and sign-in work for real.
6. They click Publish and get `physio-clinic-x7k2.<sites domain>` that same day. On Pro, they attach `physioclinic.com`.

## Goals

1. **A Website project type**, chosen once at creation and never changed. Mobile and web are independent: each has its own agent instructions, code checks, file generation, preview and publishing. *(Agreed: "web and mobile should be independent depending on what the user selects when he starts the project".)*
2. **Generated sites are Next.js (App Router) + TypeScript + Tailwind CSS**, run on a real server. *(Agreed: approach B.)*
3. **Live preview on a real server**: each web project's site runs with `next dev` in a Vercel Sandbox, shown in the workspace in an iframe, with hot reload as files change.
4. **The same workflow as mobile**: plan first, build in background steps with streamed progress, edit by chat, click-to-edit, instant themes, AI images, Code tab, Activity tab, credits. *(Agreed: "your assumptions are correct".)*
5. **CloudHike for data and sign-in**, the same way mobile apps connect today. *(Agreed.)*
6. **Server functions on the live site**: Next.js route handlers that hold the owner's credentials, running in the preview sandbox while building and on the hosted site after publishing. Booking sites, admin pages and payments all work in the first release. *(Agreed.)*
7. **AppxPrompt deploys and hosts the site** in a Vercel Pro team of its own, separate from the team that runs AppxPrompt, at a generated address under a domain AppxPrompt owns (see 8, "Domain for hosted sites"). *(Agreed.)*
8. **Custom domains for Pro** with DNS instructions, verification and automatic HTTPS. *(Agreed plan split.)*
9. **Plans** *(agreed)*:

   | | Free | Pro |
   |---|---|---|
   | Publish to `name.<sites domain>` | Yes | Yes |
   | Own domain | No | Yes |
   | "Made with AppxPrompt" badge | Always shown | Can be removed |
   | Pages per site | 5 | 10 |

10. **Own your code**: ZIP download and Push to GitHub give a standard Next.js project that runs with `npm install && npm run dev`.
11. **The home page speaks to website builders too**, not only "Turn your idea into a mobile app".

## Non-goals

- Changing anything about how mobile projects plan, build, preview, export or publish.
- Converting an existing mobile project into a website, or the other way round. A person who wants both makes two projects.
- A shared code base between a project's mobile app and its website.
- Multi-tenant sites where the owner's customers build their own sites.
- E-commerce beyond what server functions and CloudHike give (no built-in cart, inventory or tax engine).
- A CMS or blog editor for non-technical editing after publish. Content changes go through the AppxPrompt workspace.
- Buying domains through AppxPrompt. Owners bring a domain they already own.
- Analytics dashboards for published sites. *(Designer's call; can come later.)*
- Preview deployments or staging sites per change. One production site per project.

## Anti-goals (failures even if it technically works)

- **Any change in mobile behaviour.** A mobile project created after this ships must get the same prompts, files, preview and publishing as before, and every existing test must keep passing.
- A web project silently getting React Native code, phone frames, the QR code or Expo publishing, or a mobile project getting any of the web path.
- A credential value appearing anywhere outside the sealed column, the preview sandbox's process, and the published site's server-side environment (a **sensitive** environment variable on that site's Vercel project). The rules of `2026-11-22-app-integrations-design.md` otherwise stand unchanged.
- One customer's site able to read another site's data, environment, or files.
- Generated site code running inside AppxPrompt's own functions.
- The live preview URL usable by anyone other than people allowed to open the project.
- A published site that shows a raw error page or broken styles because the production build differs from the preview.
- Sandbox costs AppxPrompt can't bound: an idle tab, a public project card, or a shared viewer keeping a VM running.
- A site published on a Free plan without the badge.

## Constraints

- **Next.js in this repo:** AppxPrompt itself is on Next.js 16, which has breaking changes. Read `node_modules/next/dist/docs/` before writing routes (`AGENTS.md`). Generated sites should also target the current Next.js major, so the agents need instructions that match it, not training-data habits.
- **Hosting:** AppxPrompt runs on Vercel. Generated code never runs in its functions. Long agent work runs on CloudHike Jobs (`lib/jobs.ts`, `POST /api/jobs/build-step`), one step per run.
- **Vercel Sandbox** (`@vercel/sandbox`, already used in `lib/sandbox/vercel-runner.ts`):
  - Ports are exposed at creation and reached at `sandbox.domain(port)` (a public `*.vercel.run` address).
  - Persistent sandboxes snapshot on stop and resume from the snapshot, and snapshots can seed new sandboxes, which is how a pre-installed site template starts fast.
  - Sessions last at most 45 minutes on Hobby and 24 hours on Pro. Hobby allows 10 concurrent sandboxes, so **the AppxPrompt Vercel team must be on Pro** for this feature.
  - Billing is active CPU ($0.128/h) plus provisioned memory ($0.0212/GB-h) on Pro.
  - `networkPolicy` controls egress per sandbox.
- **Vercel deployments and domains API** (`@vercel/sdk`): `POST /v13/deployments` creates a deployment from uploaded files, `addProjectDomain` attaches a domain and returns a TXT verification challenge when needed, and `verifyProjectDomain` completes it. A wildcard domain `*.<sites domain>` on Vercel's nameservers gives every first-level subdomain one wildcard certificate.
- **Existing sandbox rules** stand for web too: credentials reach the VM only over stdin (never env config, args, files or logs), egress is limited to connected services' `allowedHosts` plus what the site needs, and new VMs self-check before serving (`sandbox-runtime/selfcheck.ts`).
- **Who may run sandboxes:** `SANDBOX_PROVIDER=vercel` and `SANDBOX_ALLOWED_USERS` still apply. Without a sandbox provider, web projects can't be created (the home page hides the Website option).
- **CloudHike gateway:** generated sites reach data, auth, files and email through `/api/apps/[projectId]/...` (`lib/cloudhike/gateway.ts`), which already sends CORS `*`. Callers who aren't signed in are identified by `x-device-id` (`lib/cloudhike/gateway-owner.ts`); the web client keeps one in `localStorage`.
- **Encryption:** `seal()` / `unseal()` from `lib/cloudhike/crypto.ts`. A Vercel token for AppxPrompt's team is a new server-only secret.
- **Languages:** all interface text in both `messages/en.json` and `messages/ar.json`, logical CSS classes, `dir="auto"` on user text (`README.md`, "Languages"). `npm test` enforces this.
- **Database:** Drizzle migrations in `drizzle/`, applied before deploying code that reads them, as in `README.md`.
- **The platform column** is a Postgres enum `project_platform` (`ios-android`, `ios`, `android`) in `db/schema.ts`. Today it's only read by the planner prompt (`lib/agent/instructions.ts`) and the native-build check (`lib/publish/builds.ts`).

## Approaches considered

| Approach | What it means | Trade-off | Decision |
|---|---|---|---|
| **A. React + Vite + Tailwind, in-browser preview, hosted on Vercel** | Like today's mobile preview: code compiled in a sandboxed frame, instant themes and click-to-edit reused; Vercel builds at publish, with pre-rendered public pages | Instant and cheap preview, but the preview and the production build run code differently, so publish must catch build failures | Not chosen |
| **B. Next.js sites on a real server, Replit-style** | Each project's site runs `next dev` in a Vercel Sandbox; the same code deploys to Vercel | Preview is exactly what goes live and Google support comes built in. Costs a 30-60 s cold start (reduced by a pre-installed snapshot), paid sandbox minutes, a rebuilt click-to-edit and theme switch, and more complex code for the agent | **Chosen by the owner** |
| **C. Reuse the mobile stack's web export** | Expo Router web output, as today | Cheapest, but still a phone-style site, and it mixes web into the mobile path, breaking independence | Rejected |

Hosting provider: **Vercel**, because AppxPrompt already runs on it, already uses Vercel Sandbox, and its domains API covers subdomains, custom domains and certificates. Cloudflare Pages was considered (cheaper bandwidth) but would add a second platform and a second runtime for server functions. *(Designer's call.)*

## Design

### 1. Project type and independence

- Add `web` to the `project_platform` enum (migration). A project's platform is set at creation and never changes. The existing "iOS & Android", "iOS only", "Android only" values keep their meaning.
- One helper, e.g. `isWebProject(project)`, decides the path. Every place that differs branches **once, at its entry point**, into a web module. Mobile modules are not edited beyond that branch.
- Web code lives in its own folders so mobile files stay untouched:
  - `lib/agent/web/`: planner rules, page/component/layout builders, instructions, validators.
  - `lib/generated-site/`: the Next.js file tree, template, export.
  - `lib/site-sandbox/`: the dev server runner.
  - `lib/publish/site/`: Vercel deployments and domains.
  - `components/workspace/site/`: the browser-frame preview, device toggle, site canvas.
- **Shared and extended, not forked:** auth, projects, messages, the job chain and `build_events` streaming (`lib/agent/builds.ts`, `runBuildStep`), credits and the ledger, CloudHike connect and gateway, the services vault and research tools, the Activity tab, share and public settings, the Code tab's file browser.
- **Guard rails:** tests that snapshot the mobile planner and builder instructions and the mobile generated file tree, so any accidental change fails `npm test`.

### 2. Home page

- The platform dropdown in `components/home/prompt-composer.tsx` gains **Website** with a browser icon, listed first after the mobile options or as a separate toggle. *(Builder's call on exact placement; it must be impossible to miss.)*
- The hero speaks to both audiences, e.g. "Turn your idea into an app **or website**", and the suggestion chips change with the selected type (clinic booking site, restaurant with online orders, portfolio, SaaS landing page). Copy in both languages. *(Designer's proposal; the owner reviews the copy.)*
- Project cards show a "Website" or "Mobile app" label.

### 3. The plan: pages instead of screens

- The web plan is a separate type, e.g. `SitePlan`, stored in `projects.plan` like `AppPlan` and distinguished by the project's platform. It holds:
  - `siteName`, `tagline`, `summary`, `targetUsers`, `design` (style, mode, colours), as mobile does
  - `pages[]`: `{ id (route slug), name, path ("/", "/services", "/book", "/account/bookings"), purpose, keyElements, kind ("marketing" | "app" | "admin"), access ("public" | "signed-in" | "owner") }`
  - `navigation`: header links, footer links, and whether there's a sign-in button
  - `themePackage`, `collections`, `components`, `serverRoutes`, `pendingChanges`, `backend` with the same meaning as mobile
- Public `marketing` pages are server-rendered with metadata (title, description, Open Graph) so Google and link previews read them. `app` and `admin` pages may be client components.
- `owner` pages (the admin area) are only usable by the project owner. Nothing in the code shows CloudHike Auth verifying email addresses, so ownership is **not** decided by matching an email. Instead, the workspace and publish dialog have an "Open admin" button that opens the site with a short-lived token signed by AppxPrompt; a server route on the site checks it and sets an HttpOnly owner cookie for that site. Admin pages read and change records only through server routes using the app's server key (`x-appxprompt-as: app`), so the gateway's ownership rules don't change. *(Designer's call.)*
- The plan card shows page cards with their path and access, plus a small sketch of the navigation. A page counts as a screen for limits and credits (`lib/plans.ts`: 5 Free, 10 Pro, 10 credits each, 5 per round of changes).

### 4. Agents for websites

- The **planner** keeps its tool loop and tools (`propose_plan`, `confirm_plan`, `update_app`, `set_theme`, `setup_backend`, `register_service`, `request_backend`), but a web project gets **web instructions**: a senior web designer and Next.js engineer, business-site conventions (hero, social proof, clear calls to action, booking and contact), SEO basics, responsive layouts, accessibility. Tool schemas for web take pages and navigation instead of screens and tabs.
- **Foundation** (themes and collections) is shared in substance; the web version emits themes as CSS custom properties consumed by Tailwind (`@theme` in `app/globals.css`), five themes as on mobile.
- **Site shell**: a step that writes `app/layout.tsx`, the header, footer and navigation from the plan, so adding or renaming a page rewrites no page (mirrors how `app/(tabs)/_layout.tsx` is generated on mobile).
- **Components** and **pages** builders write Tailwind-styled React for Next.js: server components by default, `"use client"` only where needed, `next/link`, `next/image`, colours only through theme tokens (Tailwind classes mapped to the theme variables), no literal colours, same as `validate-screen.ts` enforces on mobile.
- **Server functions** are Next.js route handlers, `app/api/**/route.ts`, plus helpers in `server/`. The rules in `SERVER_BUILDER_INSTRUCTIONS` (30-second calls, `fail()`, defensive parsing, nothing in memory, `// testBody`) carry over. The self-test and "Fix it" flow carry over.
- **Allowed packages**: a fixed web allow-list pre-installed in the sandbox template (Next.js, React, Tailwind, a small UI kit such as shadcn/ui components copied into the project, `lucide-react`, a date library, `zod`). The validator refuses imports outside it. No `npm install` at build time in v1. *(Designer's call: keeps the sandbox offline from npm and starts fast.)*
- **Validation after every page**: the build step writes the file into the sandbox, requests the page from the dev server, and checks for a 200 with no Next.js error overlay and no compile error in the dev server's output. A failure goes back to the builder with the error, up to 2 rounds (mirroring the server self-test), then the page is marked failed and its credits refunded as today.

### 5. The live preview

- **One persistent Vercel Sandbox per web project**, separate from the server-function sandbox mobile projects use. It's created from a **template snapshot**: a Next.js project with every allowed package installed and a warm `.next` cache, rebuilt when the template changes.
- **Source of truth is the database**, not the VM. Page, component, layout and server files are stored per project (the builder picks the table shape; `screens` can't simply be reused because its `layout` enum and `filePath` are mobile). On start or resume, AppxPrompt writes the project's files into the VM and starts `next dev`. A VM can be thrown away at any time.
- **Starting**: the workspace shows a "Starting your site..." state with progress while the VM resumes or boots. Target under 20 seconds from a warm snapshot. *(Builder measures; if it's slower, say so before building the rest.)*
- **Hot reload**: each build step writes its file into the running VM and Next's fast refresh updates the frame.
- **Who sees it**: the `*.vercel.run` address is public, so the template includes a middleware that refuses requests without a short-lived signed preview token. AppxPrompt hands the token only to people who may open the project. The iframe stays sandboxed without `allow-same-origin` relative to AppxPrompt's origin.
- **Credentials and egress**: as for server functions today. A small launcher in the VM reads credentials from stdin and starts `next dev` with them in its own process environment. Egress is limited to the connected services' `allowedHosts`, AppxPrompt's gateway (`NEXT_PUBLIC_APP_URL`), and image hosts (ImageKit). The self-check runs before the preview is shown.
- **Idle**: the VM stops when no workspace tab has pinged it for 10 minutes. The workspace pings only while the tab is visible. *(Designer's call on the 10 minutes.)*
- **Caps** (all in scope for the first release, in `lib/plans.ts`): a per-project daily allowance, a per-user daily allowance (larger on Pro), and a platform-wide ceiling on running preview VMs. Build steps (writing files and per-page checks) have their own allowance, so a build never fails because the owner used their preview time. When the preview allowance runs out, the preview pauses with a plain message and a time it resumes; chat, plan, Code tab and publishing keep working, and builds keep going. When the platform ceiling is hit, the preview waits in a short queue with a message. *(Designer's call; starting numbers are the builder's, tuned from Vercel usage.)*
- **No VM for anyone else**: home page cards, public visitors and shared viewers never start a VM. Cards show the published site in a non-interactive frame if there is one, otherwise the page wireframes. No screenshots in v1. *(Designer's call.)*

### 6. The workspace for a web project

- The preview tab shows a **browser frame** (address bar showing the page path, back and reload) with a **Desktop / Tablet / Phone** width toggle. No phone bezel, QR code or Expo Go.
- The canvas shows one frame per page at desktop width, scaled down, while building. Each frame is the same preview server at a different path, so the canvas costs no extra VMs. Before code exists, frames show a page wireframe by `kind`.
- **Click-to-edit**: before files are written to the preview VM, AppxPrompt stamps each JSX element with `data-af-source="<file>:<line>:<tag>"` using the parser already in the repo (`@babel/parser`, as in `lib/element-source.ts`). Stamps never reach exports or the published site. An inspector script in the template's dev-only layout reports clicks to the workspace over `postMessage`. Edits change **Tailwind classes and text** (spacing, font size, colours from theme tokens, alignment, image URL) instead of React Native style props, then splice into the source and save, the same pattern as mobile's `hooks/use-inline-editor.ts`. The edited file is written to the VM and fast refresh shows it.
- **Instant themes**: the inspector script sets the theme's CSS variables in the frame, so switching rebuilds nothing; the chosen theme is saved and written into `globals.css`.
- **AI images**: the ImageKit flow works unchanged; a new URL is a normal inline edit.
- The Code, Activity and Services panels are shared. Server code stays owner-only as today.

### 7. CloudHike data and sign-in

- Connecting and `setUpBackend` (`lib/cloudhike/backend.ts`) work unchanged. Tables come from the plan's collections exactly as on mobile.
- The generated site gets a web version of `lib/backend` with the same hooks (`useCollection`, `useStoredValue`, `useAuth`, `uploadFile`), backed by `fetch` and `localStorage` instead of AsyncStorage, talking to `/api/apps/[projectId]/...`.
- Until connected, the site uses the local provider (data in the browser), as mobile does.
- **What customers see of others' data**: a record belongs to whoever created it (`lib/cloudhike/gateway.ts`). Anything a customer needs that spans other people's records, such as which booking slots are taken, goes through a server route that returns only what's safe (taken times, never names). The planner and builder instructions say so; `shared` collections are only for data meant to be public.
- **Sign-in from the browser**: the generated client calls CloudHike Auth directly (`authRequest` in `lib/generated-app/project-files.ts`), which the mobile preview already does from a browser frame. Step 1 of the build order confirms that CloudHike Auth accepts calls from `*.vercel.run`, `*.<sites domain>` and custom domains. If it doesn't, sign-in goes through a small proxy on AppxPrompt's gateway instead. *(Builder verifies early.)*
- Server functions reach the gateway with the server key, as in the integrations design.

### 8. Publishing

- **Where**: one Vercel project per site, named from the project id, so each site has its own environment variables, domains and deployments, and no site can read another's. *(Designer's call; builder checks Vercel's per-team project limits and raises it if they're a problem.)*
- **A separate Vercel team for customer sites** (Pro plan), with its own token (`SITES_VERCEL_TEAM_ID`, `SITES_VERCEL_TOKEN`, names the builder's), so the key that creates customer sites can't touch AppxPrompt's own project. The existing `VERCEL_TEAM_ID` / `VERCEL_PROJECT_ID` / `VERCEL_TOKEN` stay for AppxPrompt and its sandboxes. *(Agreed.)*
- **Domain for hosted sites** (`<sites domain>`, one setting, e.g. `SITES_DOMAIN`): sites get `<name>.<sites domain>` through a wildcard domain on Vercel's nameservers in the sites team. Which domain is the open point at the end of this document.
- **Flow**: `POST /api/projects/[id]/publish` for a web project:
  1. Build the clean Next.js project (no stamps, no inspector, the badge on Free).
  2. Ensure the site's Vercel project, its sensitive environment variables (the owner's credentials, the CloudHike `apiPath` and auth keys, the server key), and its `<name>.<sites domain>` domain.
  3. Create a production deployment from the files and save it in a `site_publishes` row (separate from `web_publishes`, which stays mobile's Expo website).
  4. Follow its status (`QUEUED` → `BUILDING` → `READY` / `ERROR`) the same way `refreshWebPublish` follows EAS: on look, at most every 15 s, and while the workspace has an active publish.
  5. `live_url` only changes on success; a failed build leaves the old version online and shows the build error in plain words, with a "Fix it" that sends it to the agent.
- **Name**: generated at first publish from the site name plus a short random suffix (e.g. `physio-clinic-x7k2`), so it's unique without asking. The owner can change it later to any free name of lowercase letters, digits and hyphens. Reserved names (`www`, `app`, `api`, `admin`, `mail`, ...) are refused. *(Agreed: "a random name for each website".)*
- **Custom domain (Pro)**: a "Your domain" section in the publish dialog. AppxPrompt adds the domain to the site's Vercel project, shows the DNS records to create (and the TXT record when verification is needed), checks again on request, and shows Connected once verified. A downgrade to Free keeps the domain attached until the next publish, which then removes it and adds the badge back. *(Designer's call.)*
- **Badge**: a small fixed "Made with AppxPrompt" link, injected by the publish step, not by the agent, so the model can't drop it. Pro owners have a toggle.
- **Updates**: every publish is a full new deployment. Changing credentials updates the environment variables and redeploys.
- **Taking a site down**: `site_publishes` has a `suspended` state. An AppxPrompt admin (a server-side list of user ids, like `SANDBOX_ALLOWED_USERS`) can suspend a site for abuse, which removes its domains and shows a plain "This site is unavailable" page; unsuspending restores them. Traffic and function costs on hosted sites are bounded by Vercel's spend management on the team, not per site, in v1. Inactive sites stay up. *(Designer's call.)*
- **Deleting a project** removes its Vercel project and domain. *(Designer's call; this differs from mobile's Expo website, which AppxPrompt doesn't own. The delete dialog says so.)*

### 9. Export

- ZIP and GitHub push send a standard Next.js project: `package.json` pinned to the template's versions, `next.config`, `tsconfig`, Tailwind config, `.env.example` listing variable names (never values), and a README on running it. Server code is included for the owner only, as today. Reuses the plumbing in `lib/github/push.ts`.

### 10. Credits and plans

- Pages cost what screens cost: 10 credits per new page or server route, 5 per round of changes, 1 per AI image. Planning, chatting and theme switches are free. The foundation and site-shell steps are free, as the mobile foundation and tab layout are.
- `maxScreens` applies to pages, and every page counts, including account and admin pages. *(Designer's call.)* Copy on the pricing page and upgrade dialog mentions websites and pages.
- New Pro features in `lib/plans.ts`: `customDomain` and `removeBadge`.
- Sandbox time for the preview isn't charged in credits, but is capped per project per day as today. A per-user daily cap is needed before opening this to everyone (see Remaining in `docs/app-builder-roadmap.md`).

### 11. Languages

- All new interface text goes in both message files.
- Generated sites follow the project's chat language for their content, and a site built in Arabic sets `dir="rtl"` and `lang="ar"` on `<html>` and uses logical Tailwind classes. *(Designer's call, matching the mobile localisation design.)*

## Build order

Each step ships behind a `WEB_PROJECTS=1` flag, so mobile is unaffected while it's built.

1. **Template and preview sandbox**: the Next.js template snapshot, the runner (start, resume, write files, stop on idle, token middleware, self-check), the per-project, per-user and platform caps, and a hand-written test site shown in the workspace's browser frame. Measure start times, and confirm CloudHike Auth accepts browser calls from the preview and hosted addresses.
2. **Project type and plan**: the enum migration, the Website option, the web planner instructions, `SitePlan` and the page plan card.
3. **Building**: foundation, site shell, components and pages through the job chain, with per-page validation and refunds.
4. **Editing**: chat edits, click-to-edit with Tailwind, instant themes, AI images.
5. **CloudHike**: the web backend client, sign-in and owner pages.
6. **Publishing**: Vercel project per site, sites-domain subdomain, badge, status, errors.
7. **Server functions on the live site**: route handlers in the preview and in production, credentials as sensitive variables, self-test and Fix it.
8. **Custom domains** for Pro.
9. **Export**: ZIP and GitHub.
10. **Home page copy**, pricing and docs, then turn the flag on **for everyone, Free included**, with tight daily preview limits on Free and larger ones on Pro. `SANDBOX_ALLOWED_USERS` stays available for a staged rollout but is empty at launch. *(Agreed.)*

## Open point: the domain for hosted sites

The owner owns `appxprompt.com` and proposed `xxx.appxprompt.com` for sites. AppxPrompt itself runs on `appxprompt.com`, so customer sites there would be the **same site** as AppxPrompt in the browser's eyes:

- AI-written code on any customer site could set cookies for all of `appxprompt.com`, which can interfere with AppxPrompt's sign-in.
- The browser's same-site cookie protections treat requests from customer sites as coming from AppxPrompt itself.
- If one customer publishes a phishing page, Google Safe Browsing and spam filters can flag the whole domain, including AppxPrompt and `support@appxprompt.com` email.

This is why Lovable, Vercel and Netlify host customer sites on separate domains (`lovable.app`, `vercel.app`, `netlify.app`). **Recommendation: register a separate domain for sites** (for example `appxprompt.site` or `appxprompt.app`) and keep `appxprompt.com` for AppxPrompt alone. Since the domain is one setting, the rest of the design doesn't change either way.

## Left to the builder

- Table shapes for web files and `site_publishes`, and migration numbering.
- Exact web allow-list of packages and the UI kit.
- How the template's inspector script, token middleware and badge are wired (dev-only versus production).
- How the dev server's compile errors are read for per-page validation.
- Timings: idle stop, ping interval, status polling.
- Wireframes for pages before code exists, and the canvas layout.
- Exact wording of instructions for the web agents, within the rules above.
