# AppxPrompt: App Builder Roadmap

## Done

- **Chapter 1: Home Screen Layout.** Header, prompt composer, projects section (placeholder data).
- **Chapter 2: Auth + DB Setup.** CloudHike Auth, `users` table with free signup credits.
- **Chapter 5 + 6 (first pass): AppxPrompt Agent.** OpenAI Agents SDK on CloudHike AI (`lib/agent/`). The agent starts on its own when the workspace opens, proposes a screen plan in the chat (`propose_plan`), revises it from chat feedback, and builds the screens one at a time after confirmation (button or `confirm_plan` in chat). Everything streams from `POST /api/projects/[id]/agent` as NDJSON events.

- **Screen building and live preview.** After confirmation the agent generates a foundation (a theme package and shared sample data), then builds the screens one at a time. See "How generated apps run" below.
- **Chapter 8 (first pass): Edit by chat.** Once an app is built, the agent changes it from chat: `update_app` adds, edits, renames, and removes screens, picks the screen the app opens on, and adds to its data, and `set_theme` switches or adds themes. Changes run as a normal build (`lib/agent/changes.ts`, tracked in `plan.pendingChanges`), and only the affected screens are regenerated. An edited screen keeps running its old code until the new code is ready. Version history isn't built yet.

- **Chapter 10 (first pass): Export and sharing.** `lib/generated-app/export-project.ts` turns an app into a complete Expo project, which the ZIP download and GitHub push both send. Its dependency versions come from `bundledNativeModules.json` in expo@54, so moving to a new SDK means updating them along with `SNACK_SDK_VERSION`. A project's first push goes to the default branch only if the repository is empty, and every other push goes to a new `appxprompt/...` branch, so nothing already on GitHub is overwritten (`lib/github/push.ts`). Sharing is per person and view-only: the owner adds an existing account by email, and `lib/project-access.ts` decides who can open a project. Every route that changes a project still only accepts its owner.

- **Server functions, first pass (phase 3, with phases 1 and 2).** Outside services and keys, research, sandboxed server code, and the Activity tab, with these since added: a turn time budget, a proactive backend (`request_backend`), owner-only failure diagnostics, server builder rules for a 30-second call, a self-test before handover, and "Fix it" in Activity with per-service lessons (`add_service_lesson`). See "Server functions while building" below and "Remaining" for what isn't built. Migrations 0019 and 0020 must be applied first.

- **Website projects, phase 1: live preview.** Behind `WEB_PROJECTS=1`, the home page can create a Website project, and its workspace shows the site running live in a browser frame. See "Website previews (phase 1)" below. Migrations 0021, 0022 and 0023 must be applied first.

- **Website projects, phase 2: design system.** Six design directions with five AA themes each, the UI kit and section library in the site template, the generated site files, and a sample site generated from a direction. See "Website design system (phase 2)" below.

- **Website projects, phase 3: planning and building.** The web planner interviews the owner and proposes a site plan, and confirming it builds the site page by page on CloudHike Jobs, checked in the site's own VM. The workspace has the canvas, the live Code tab and the coming-soon header. See "Website planning and building (phase 3)" below. Migration 0024 must be applied first.

- **Website projects, phase 4: editing.** The owner clicks an element in the live site and edits its classes, text, section copy and images by hand, switches themes instantly, and asks the web planner for changes, which rebuild only what they touch. See "Website editing (phase 4)" below. Migration 0025 must be applied first.

- **Website projects, phase 5: data and sign-in.** A website keeps its data in CloudHike once its backend is connected, visitors can sign up and see their own records, and the owner opens an admin that lists everyone's. Unique fields stop double bookings, and the preview loads data again while the site builds. See "Website data and sign-in (phase 5)" below. No new migration.

- **Publish.** The Publish button exports `.aab`, `.apk`, or `.ipa` files. Nothing builds on Vercel, see "How publishing works" below.

## How plans and credits work

- **Plans** (`lib/plans.ts`). Every limit and price is defined here, and the pricing page and popups read them from it. Free has 2 projects, 5 screens per project, and no native builds. Pro has unlimited projects, up to 10 screens per project (`MAX_PLAN_SCREENS`), and native builds. ZIP downloads and Push to GitHub aren't limited by plan.
- **Costs.** 10 credits per new screen, 5 per round of changes, and 1 per AI image in edit mode. A small app of 4 screens is 40, which is where "2 small apps and 4 edits" and "25 small apps or 200 edits" come from. Chatting, plans, and theme switches are free, but the agent won't take a message from someone with under 5 credits.
- **Two balances** (`users.credits`, `users.monthly_credits`). `credits` never expires and `monthly_credits` is Pro's, which is spent first. A renewal replaces `monthly_credits`, and ending Pro zeroes it, so Free credits survive both. Refunds go to `credits`.
- **Charging** (`lib/billing/credits.ts`). `chargeForBuild` takes the credits before anything about the build is saved, in one conditional `UPDATE`, so two tabs can't go below zero. The agent's tools check first only so its reply can say why, and the charge decides. Picking up an interrupted build isn't charged again.
- **Failures.** `buildCost` works from what's unbuilt, so a failed build refunds exactly what trying again would charge. Each refund has a unique `reference`, so a retried step can't pay out twice.
- **Ledger** (`credit_transactions`). Every change is a row. `reference` is unique, which is also what makes refunds and renewals idempotent.
- **Stripe** (`lib/billing/stripe.ts`). Everything that depends on the provider is in this file. Checkout starts Pro. Webhooks (`POST /api/billing/webhook`) set the plan from the subscription, which is read again from Stripe because events can arrive out of order. Credits only come from a paid `subscription_create` or `subscription_cycle` invoice. Downgrading sets `cancel_at_period_end`, so Pro lasts until the paid period ends, when the `deleted` event moves the person to Free.
- **Downgraded people** keep their projects and bigger apps, and can edit them, but can't add more than Free allows.
- **Upgrade prompts.** API errors from a limit carry `code` (an `UpgradeReason`), and the agent stream has an `upgrade` event. Both open the same dialog (`components/billing/upgrade-dialog.tsx`).

## How publishing works

- **Flow** (`lib/publish/builds.ts`). `POST /api/projects/[id]/publish` saves an `app_builds` row, makes sure the app has an EAS project, uploads the exported project as a tarball, and starts an EAS workflow run, then returns. EAS does all of the building. GitHub isn't involved, and Push to GitHub stays a separate feature.
- **Expo's API** (`lib/publish/expo.ts`). This uses the GraphQL API behind the EAS CLI, as `eas workflow:run` does, because the documented REST dispatch needs a linked repository and a git ref. It isn't a documented API, so everything depending on its shape stays in this file.
- **Status.** There's no webhook. A build with a run is compared with Expo when someone looks at it (`refreshBuilds`), at most every 15 seconds. The result is saved, so closing the tab loses nothing, but a build only moves on when the dialog is open.
- **Identity** (`project_publishing`). The slug, `android.package`, and `ios.bundleIdentifier` are set once at the first build, with a suffix from the project id, because names change and can repeat. ZIP downloads and pushes use them too, along with `eas.json`. EAS keeps `versionCode` and `buildNumber` (`appVersionSource: remote`).
- **Secrets.** The Expo token is encrypted with `CLOUDHIKE_ENCRYPTION_KEY`, never sent to the browser, and only used from this server.
- **Android signing.** Builds with nobody at a terminal won't create a keystore, so `ensureAndroidKeystore` has Expo generate one and registers it. An app with a keystore is never given a new one.
- **iOS.** Apple credentials can't be made without the person. If EAS has none for the app's bundle id, the dialog shows setup steps instead of starting a build.
- **Web** (`lib/publish/web.ts`, `web_publishes`). Publish as Web uses the same Expo connection and identity, and runs an EAS workflow with a `deploy` job, which exports the app and deploys it to EAS Hosting with `prod: true`. The identity keeps the EAS project, and so the `https://<name>.expo.app` address, the same across publishes. `ensureWebDomain` assigns that name up front, with the person's token, because a deploy from a workflow may not be allowed to. A project has one row, separate from `app_builds`, so an update doesn't wait for a native build. `live_url` only changes when a publish succeeds, since the old version stays online if an update fails. The workspace follows an active publish even with the dialog closed, and the App Preview tab shows the address. Generated apps keep `web.output: "single"`, so screens never have to render in Node. An app's `apiUrl` comes from `NEXT_PUBLIC_APP_URL`, so publish from a deployed AppxPrompt, not localhost, if the app has a backend.

## How the home page lists projects

- **Lists.** Signed-in people see their own projects (`GET /api/projects`) and what's shared with them. Visitors see `GET /api/projects/public`: the 24 most recently edited apps that are public and `ready`, so an app in the middle of a build waits until it's done. It only ever shows the author's name, never an email.
- **Public or private** (`projects.is_public`). Off by default, and only the owner can change it, from the share dialog. It doesn't open the workspace to anyone: it only allows the list and the preview route.
- **Previews.** There are no stored screenshots: a card runs the app itself in the same sandboxed frame as the workspace, not tappable, so it always shows the latest screens. Each frame is a whole running app, so a card loads its app when it gets near the screen and stops it once it's scrolled away.
- **Sample data only.** `GET /api/projects/[id]/preview` removes `plan.backend`, which puts the app on the local provider. Strangers trying an app can't reach the owner's backend, and what they do stays in their browser (`demo:<id>` in localStorage, apart from the workspace's data).
- **Duplicate and delete.** Both wait for the agent to finish. A copy gets the chat, screens, and files, but starts private and without a backend. Deleting removes the project's rows and uploaded files, but not its website, repository, or CloudHike backend, which the dialog says.

## How builds run

- **Planning** still runs in the agent route's process (`lib/agent/runs.ts`). **Screen generation** runs on CloudHike Jobs, one step per run: the foundation, then each screen (`runBuildStep`). Each step queues the next, so a build isn't limited by one run's timeout (5 minutes on Free).
- **Streaming.** Jobs only returns a run's final answer, so the worker (`POST /api/jobs/build-step`) saves batched events to `build_events`, and `POST /api/projects/[id]/agent` streams them to the browser as the same NDJSON as before. It works across processes, and a browser that reconnects gets a replay from the start of the build.
- **Duplicates and retries.** Jobs delivers at least once. A delivery of an earlier step is ignored (`builds.step`). A retry of the current step takes over `builds.lease`, which stops the older execution at its next write.
- **Failures.** While a browser is following a build, it checks the Jobs run every 10 seconds, and fails the build if the run failed or the chain stopped. A build nobody is watching shows as building until the workspace is opened again.
- **Local development.** Jobs refuses localhost, so set `JOBS_PUBLIC_URL` to a tunnel to the dev server.

## How generated apps run

- **Preview runtime** (`preview-runtime/`, bundled by `scripts/build-preview-runtime.mjs` before `dev` and `build`). Generated Expo code runs on `react-native-web` in a frame sandboxed without `allow-same-origin`, because it's AI-generated code and must not reach this site's cookies or storage. It talks to the workspace through `lib/preview-protocol.ts`.
- **Themes** (`lib/themes.ts`). Screens only use tokens from `@/theme`, and `lib/agent/validate-screen.ts` sends back any screen with literal colors. In the preview, tokens are CSS variables, so a theme switch only sets those variables. In the Expo app, it only changes `activeThemeId` in `theme/themes.ts`.
- **Backend** (`lib/generated-app/project-files.ts`). Screens only use the hooks from `@/lib/backend`, which sit on the `BackendProvider` interface. An app starts on the local provider, and the preview keeps its data in the workspace's localStorage. Once it has a CloudHike backend, `lib/backend/config.ts` switches it to `lib/backend/cloudhike.ts`. No screen changes.
- **Shared components** (`lib/agent/components.ts`). After the foundation, one step writes the library of reusable components (`components/<Name>.tsx`), and screens import them from `@/components/<Name>`. They only draw what they're given as props, and only the tab bar navigates, so they can't reach the backend. A component only imports ones listed before it, so imports can't form a circle. Chat edits go through `update_app`'s `addComponents` and `editComponents`: one step per component (`pendingChanges.components`), with no screen rewritten, and a component that doesn't come out right keeps its old code. Stored in `projects.plan.components`. Apps built earlier have none, and start using them when the agent adds one.
- **Inline editing.** The Edit icon on a canvas screen puts its frame in edit mode, where a click picks an element instead of pressing it (`preview-runtime/inspector.ts`). Every rendered element is stamped `data-af-source="<file>:<line>:<type>"` when the code is compiled, because the compiler gives no column. Two of the same type on one line can't be told apart, so those only take edits through the AI. An edit reaches every frame as an override on top of the running code, which re-renders only that element and never restarts the app. Shortly after, `lib/element-source.ts` splices it into the source and `PUT /api/projects/[id]/files` saves it. Frames keep running the code they compiled until the agent changes the file or the page reloads, so their stamps stay valid, and each save re-applies all edits to that same base (`hooks/use-inline-editor.ts`). The selected element goes to the agent with the chat message as a `<selected-element>` block saved in the message. Custom colors are literal values, which don't follow theme switches. Validation keeps colors already in the file or named in the request, while the agent's other colors must still be tokens.
- **Shared tab layout** (`lib/generated-app/project-files.ts`). Each tab in a plan has `screen.tab` (a label and an Ionicons name). Tab screens live in `app/(tabs)/`, which doesn't change their routes, and `app/(tabs)/_layout.tsx` is generated from the plan, so adding or renaming a tab rewrites no screen. The web preview draws the bar itself and Snack uses `@react-navigation/bottom-tabs`. Tab apps built before this have no `screen.tab` and keep drawing the bar in each screen.
- **On a real device** (`lib/generated-app/snack-project.ts`, `hooks/use-expo-snack.ts`). Scan QR Code puts the app online as an Expo Snack on SDK 54, from the browser tab, so it stays online until the tab closes. Every code change, including inline edits, goes straight to connected phones. Snack has no path aliases and runs generated apps more reliably on React Navigation, so imports become relative, `App.js` replaces `app/_layout.tsx`, and "expo-router" becomes a small file on top of React Navigation. `router.replace` doesn't animate there, as in the web preview, because tab bars switch with it and a slide makes each tab look like a new page. Screens and the web preview don't change. It needs Expo Go for SDK 54: newer versions refuse the app, and the published `snack-sdk` doesn't go past 54 yet.
- **Images** (`lib/imagekit.ts`, `app/api/projects/[projectId]/images/route.ts`). A selected image can be replaced, generated, or transformed from a prompt in edit mode. The server waits for ImageKit's AI to finish before the app gets a url, since a phone can't show ImageKit's "still preparing" page. A generated image stays at its generation url, and a transformed one is saved as its own file in `/appxprompt/<projectId>`. The new url is a normal inline edit, so it shows in the frames at once, and is saved in the screen's code without regenerating anything. Images that come from an app's data aren't changed this way. With `IMAGEKIT_ENABLED=true` and both keys set, the agent also writes ImageKit's generation url (`<endpoint>/ik-genimg-prompt-<description>/<name>.jpg`) where an image goes. The build moves it to the project's folder, signs it, and waits for the image before saving, up to 8 per build step, with placeholders past that or on failure. Otherwise agents use placeholder images and edit mode only has the image url field.
- **Stored in** `projects.plan` as `themePackage` and `collections`, so no migration is needed. Projects built earlier have neither: they still run, but with their own colors and no theme switcher, until rebuilt.

## How CloudHike backends work

- **Connecting** (`/api/projects/[id]/backend/connect`, `/api/cloudhike/callback`). The Connect Backend dialog sends the browser to CloudHike's `/connect`. A random `state` in an HttpOnly cookie ties the callback to that browser and project. The access token is one per person (`cloudhike_connections`), and each app has its own row in `project_backends`. Tokens and project credentials are encrypted with `CLOUDHIKE_ENCRYPTION_KEY`.
- **Deploying** (`setUpBackend` in `lib/cloudhike/backend.ts`). Runs from the agent's `setup_backend` tool and on its own at the end of any build of a connected app. Each app gets its own CloudHike project. It always deploys Postgres, and adds Auth or Storage when the screens' code uses `useAuth` or `uploadFile`. It's safe to repeat, because it only adds what's missing.
- **The agent never touches CloudHike MCP directly.** `lib/cloudhike/client.ts` calls MCP's `create_project` and `deploy_services` from server code. Raw MCP tools would let the model read secrets through `get_environment` and reach the person's other projects. Status and the .env come from the REST API, whose formats are documented.
- **The app's data** (`/api/apps/[id]/...`, `lib/cloudhike/gateway.ts`). Apps can't hold database or storage credentials, and CloudHike Functions isn't available yet, so this site answers for them. When Functions launches, this is what moves there.
- **The app's tables** (`lib/cloudhike/app-schema.ts`). In the person's own database, each collection is an `app_<name>` table with `id`, `owner_id`, timestamps, and a typed column for each field (`string` is `text`, `number` is `double precision`, `boolean` is `boolean`, `string[]` is `text[]`). A field with `references` gets a foreign key that empties when the record it points to is deleted. Saved values (`useStoredValue`) are in `appxprompt_values`, the only JSON column, since a value can be anything. A write with an unknown field or a value of the wrong type is refused with a 400, so nothing is silently lost.
- **Keeping tables up to date** (`prepareAppDatabase`). Runs in one locked transaction from `setUpBackend`, and from the first data request in each process after the plan's collections change. Tables and columns are only added: removing a field from a plan leaves its column. Apps from before tables existed have their records moved from `appxprompt_records`, which is then renamed `appxprompt_records_legacy` and kept as a backup. Only `apiPath`, `authUrl`, and the publishable `authKey` ship inside the app (`plan.backend`).
- **Who sees what.** A record's owner is the signed-in person (the token is checked with the project's Auth), or else one install, by a random id. Collections are private to their owner unless `shared`, and only an owner can change a record. Email only goes to the signed-in person's own address. Jobs and Redis deploy, but apps can't use them until there's server code to call them.
- **Sync.** Screens load their records when they open. Only preview frames poll, every 5 seconds, and only while the agent is building or changing screens. Writes need a connection: there's no offline queue.
- **Local development.** Open the workspace at `NEXT_PUBLIC_APP_URL`, since that's where the state cookie has to be, and register that exact callback URL in CloudHike.

## How services and credentials work

- **Storage** (`project_credentials`, `project_services`). Credentials are sealed with `seal()` from `lib/cloudhike/crypto.ts`, and public values are stored plain. Service definitions live in `project_services`. Only the project owner can see or change either.
- **Flag.** `APP_INTEGRATIONS=1` turns on the planner's `register_service` tool, its instructions, and the "Services & keys" header button. Paste protection, the 0015 chat-history redaction migration, and Sentry scrubbing are always on.
- **OAuth callback.** Owners register `<NEXT_PUBLIC_APP_URL>/api/oauth/callback` as the redirect URL in their own OAuth client, such as Google Cloud Console.
- **Research.** The agent researches services with `web_search` (Tavily, `TAVILY_API_KEY`) and `read_page`, which only reads public https addresses and connects through a DNS check that blocks private ones. Research notes are saved on the service (`project_services.definition.notes`), never contain credential values, and are reused by later build steps.
- **Phase 1.** Credentials never reach screens; only server functions can use them (see Server functions while building).

## Server functions while building

- **Where the code lives.** Server code is stored in the `server_routes` table. The server builder writes it as Expo Router API routes (`app/api/**/+api.ts`) plus helpers in `server/`.
- **Where it runs.** Only inside a Vercel Sandbox microVM (`@vercel/sandbox`), one per project. It never runs in AppxPrompt's own functions. AppxPrompt only compiles it with sucrase.
- **Turning it on.** `SANDBOX_PROVIDER=vercel` turns it on. Any other value answers "unavailable". On Vercel, auth is automatic (OIDC). Locally, run `vercel link` and `vercel env pull`, or set `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` and `VERCEL_TOKEN`.
- **Migrations.** Apply migrations 0016, 0017, 0018, 0019 and 0020 before deploying this code (`npm run db:push`). With `APP_INTEGRATIONS` off, nothing reads the new tables, but 0016 (server routes and sandbox state), 0017 (credit reason), 0018 (activity), 0019 (`server_route_calls.detail`, failure diagnostics) and 0020 (`server_routes.self_test` and `self_test_detail`, the self-test result) are still expected.
- **Who may use it.** `SANDBOX_ALLOWED_USERS` is a comma-separated list of user ids. When it's set, only those owners get a sandbox token (the token route answers 404 and the workspace gives none), and the proxy refuses any other token with 403 `preview`. Unset or empty means everyone. Set this to your own user id for the first production run.
- **Egress.** The allow-list is the project's connected services' `allowedHosts` (`networkPolicy`). Before serving, every new VM runs two self-checks: a host that isn't allowed must be unreachable, and the number of credentials it received must match. If either check fails, the VM is stopped and calls answer "unavailable".
- **Credentials.** They reach the VM only over stdin, never through env, args, files, or logs.
- **Sandbox token.** Only the owner gets one. It lasts 1 hour and the workspace renews it. Shared viewers and public visitors never get a token and never see server code.
- **Server key and gateway.** `APPXPROMPT_SERVER_KEY` is sealed and lives in the hidden service `appxprompt`. The gateway mode is set by `x-appxprompt-as: caller|app`.
- **Fair-use caps.** 60 requests per minute per project, 30 seconds per request in the VM, 1 MB bodies, and 3 hours of sandbox time per project per day. Vercel Hobby plan sessions last at most 45 minutes.
- **Time limits.** The proxy route runs for up to 300 seconds. One call gets 270 seconds in all: a dead VM is only restarted when at least 80 seconds are left, and if a VM is still starting at the deadline the call answers "starting" while the start finishes and saves its VM for the next call. A VM that is discarded before its session ends gives its unused time back to the day's total.
- **Activity tab.** Owner-only list of recent calls: time, function, result, service, and duration. The newest 200 are kept. Bodies, headers, and queries are never stored.
- **Failure diagnostics** (`server_route_calls.detail`, migration 0019). For a failed call, the owner also sees the hosts the function called, their answers, timeouts and blocked hosts, and the thrown error with the whole message scrubbed of credentials. People using the app still get only the generic message.
- **Rules for server code.** The server builder writes for a 30-second call: slow jobs are started and their results fetched in a later call, errors meant for the user go through `fail()`, replies stay small, input is parsed defensively, and nothing is kept in memory, because the VM can be replaced between calls.
- **Self-test before handover** (`server_routes.self_test`, `self_test_detail`, migration 0020). After a build writes a server function, it is called once in the sandbox with a cheap sample request, taken from a `// testBody` comment in the route. A failure goes back to the server builder with the diagnosis, up to 2 rounds. A route marked `// testBody: skip` is not run, which is how routes that send messages or spend money are kept out. Only this build's routes are reported, and earlier failures are kept. The Code tab shows Tested, Test failed or Not tested yet. The test costs no AppxPrompt credits.
- **Fix it in Activity.** The button sends the scrubbed failure to the agent as a chat message. The agent explains the cause in plain words and fixes the route, then saves the lesson with `add_service_lesson` into the service's notes (`project_services.definition.notes`, never credential values), so the next app using that service starts right.
- **Turn time budget.** Planner turns stop before Vercel's 300-second limit and always save a reply (`turnReply`), and a stopped turn that had already started a build says so. Research tools check the same budget. `register_service` only claims what it registered. Key dialogs queue, one per service. A screen fed by a server function calls it when it opens, and shows a "Sample" badge until real data arrives.
- **Proactive backend.** When the app needs accounts, data, uploads, email, or server functions that use app data, the agent calls `request_backend`, which opens the Connect Backend dialog for the owner and leaves a reminder card in the chat. It doesn't tell the owner to find the button. `setUpBackend` runs automatically after connecting.
- **Local development.** Data functions need a public `NEXT_PUBLIC_APP_URL` (a tunnel, e.g. `ngrok http 3000`), since the sandbox has to call back to the app.

## Website previews (phase 1)

- **What runs.** A Website project's files (`site_files`) are a Next.js site. Its preview is that site's `next dev` in a Vercel Sandbox VM, one per project, started from a template snapshot. Nothing from the site runs in AppxPrompt's own functions.
- **The template** (`site-template/`). Based on next-starter, with the launcher in `site-template/appx/` and `proxy.ts`. The project's files are written into `/vercel/sandbox/site/` over the template, and the template's own files (`package.json`, `next.config.ts`, `proxy.ts`, `appx/` and the rest of `TEMPLATE_OWNED` in `lib/generated-site/files.ts`) are never replaced.
- **Building the snapshot.** Run `node --env-file=.env scripts/build-site-template.mjs` with `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` and `VERCEL_TOKEN` set. It installs the template, warms the dev cache, checks the gate from outside the VM (and refuses to snapshot if anything leaks), then prints the `SITE_TEMPLATE_SNAPSHOT_ID=...` line to put in the env. Build a new one whenever `site-template/` changes.
- **The launcher** (`site-template/appx/launcher.mjs`). Its settings and secrets arrive as one JSON line on stdin, never through env, args, files or logs. `next dev` listens on 127.0.0.1 only, on a port the VM doesn't expose. The public port (3000) is a small front server (`front-gate.mjs`) that checks every request and websocket upgrade first, because `next dev` answers its own dev endpoints before `proxy.ts` runs. `/_next/mcp` and the Node inspector endpoint are never served, even to the owner.
- **The token gate.** Only the owner gets a preview, from `POST /api/projects/[id]/site-preview`, and `SANDBOX_ALLOWED_USERS` limits it the same way as server functions. A running preview's answer is an `/appx-enter?t=...` address with a signed token that lasts 1 hour (`lib/site-sandbox/token.ts`). `proxy.ts` checks it and sets the `appx_preview` cookie on the VM's own origin, and the front gate lets through only requests with that cookie. AppxPrompt's own health and self-check probes use the `x-appxprompt-internal` header instead. Both secrets are derived per project from `CLOUDHIKE_ENCRYPTION_KEY`.
- **Starting.** The first open claims the start (for up to 2 minutes), answers "starting" and starts the VM in the background. The workspace asks again every 2 seconds while it starts. The VM is healthy when `/appx-internal/health` answers, then must pass the self-check (egress blocked and every credential arrived) or it's discarded. A start that doesn't become healthy in 90 seconds is discarded. A running VM whose health probe doesn't answer gets one more probe a second later before it's replaced.
- **Failed starts.** A failed start is charged the VM time it used (from creating the VM until it failed), and the rest of the session is given back; a start that fails before a VM exists costs nothing. The failure is counted on the project (`site_sandboxes.failure_count` and `last_failed_at`) and logged as a fixed reason such as `creating the VM` or `the self-check: egress is not blocked`, with no ids or values. After a failure, opens answer "unavailable" without starting a VM for 30 seconds, then 60 seconds after a second failure in a row. After 3 in a row they answer "unavailable" until the owner presses "Try again", which posts `{ "retry": true }` and clears the streak. A start that works resets it. A start ended by stop, by the project's deletion or by another start taking over its claim isn't counted.
- **Hidden tabs.** A tab nobody can see asks nothing: no keep-alive pings, no waiting for a free spot, no retries after errors, and a tab opened in the background doesn't ask until it's seen. The one exception is following a start already in flight until it finishes. Coming back to the tab asks again.
- **Egress.** The VM can reach only AppxPrompt itself (`NEXT_PUBLIC_APP_URL`), the ImageKit endpoint when one is set, `fonts.googleapis.com` and `fonts.gstatic.com`.
- **Caps.** 2 vCPUs per VM. A session is 10 minutes, extended by 5 minutes whenever an open comes with under 5 minutes left, up to 4 hours. The workspace pings once a minute while the tab is visible, so a preview nobody looks at stops within 10 minutes. Daily preview time per UTC day: Free 45 minutes per project and 45 minutes per person, Pro 3 hours per project and 5 hours per person (`lib/plans.ts`), shown as "paused" until midnight UTC once used. At most `SITE_PREVIEW_MAX_RUNNING` previews run at once across the platform (default 100), counting starts in flight; past that the answer is "busy". Time a VM never used is given back.
- **Start times** (measured 2026-12-05 with `scripts/measure-site-preview.mjs`, which starts the VM exactly as the runner does but without the database and the workspace route). 5 cold starts: create the VM 0.84 s, healthy 3.19 s, self-check passed ("running") 3.56 s, first page (first compile of `/`) 4.87 s, the next load of `/` 0.34 s (medians). The slowest cold start was 5.12 s to running and 6.62 s to the first page. 5 opens of a running VM: health probe 0.32 s, page 0.35 s, 0.67 s in all. That is well under the 20-second target. What the person sees adds the route and up to one 2-second poll on top of the VM's time.
- **Browser sign-in check** (`scripts/check-auth-cors.mjs`, 2026-12-05, against AppxPrompt's own CloudHike Auth). The `POST /sign-in/email` preflight answers 204 with `access-control-allow-origin: *` and `access-control-allow-headers: authorization, content-type, x-api-key` for a `vercel.run` preview, an `appxprompt.com` subdomain and a custom domain alike. So a site in the browser can call CloudHike Auth directly with the `x-api-key` header that generated apps already send. A header named `x-publishable-key` would be refused, so Phase 5 must keep `x-api-key`. The wildcard origin only works without cookies: sign-in has to keep using bearer tokens, not credentialed requests.
- **Turning it on.** `WEB_PROJECTS=1` together with `SANDBOX_PROVIDER=vercel` shows the Website choice and turns on previews. `SITE_TEMPLATE_SNAPSHOT_ID` must be set too, or previews answer "unavailable". Auth is the same as server functions (OIDC on Vercel, or `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` and `VERCEL_TOKEN`).
- **Migrations.** Apply 0021 (the `web` project platform), 0022 (`site_files`, `site_sandboxes` and `site_preview_usage`) and 0023 (`site_sandboxes.failure_count` and `last_failed_at`, for the failed-start backoff) before deploying this code (`npm run db:push`). With `WEB_PROJECTS` off nothing reads the new tables, but they're still expected.

## Website design system (phase 2)

- **Six directions** (`lib/generated-site/directions.ts`). Each sets a display and a text face from Google Fonts, an Arabic pair, a type-scale ratio, radius, shadow and motion (100–300 ms, its own easing), plus a header and footer layout (`DIRECTION_SHELL`):
  - editorial: Newsreader and Libre Franklin (Arabic: Noto Naskh Arabic, IBM Plex Sans Arabic), 1.333, centered header
  - warm-organic: Fraunces and Nunito Sans (El Messiri, Almarai), 1.25, bar header
  - refined-luxury: Cormorant and Jost (Amiri, Markazi Text), 1.333, square corners, centered header
  - bold-modern: Bricolage Grotesque and DM Sans (Alexandria, Readex Pro), 1.414, hard offset shadow, bar header
  - calm-clinical: Manrope and Atkinson Hyperlegible Next (Noto Kufi Arabic, IBM Plex Sans Arabic), 1.2, bar header
  - playful: Fredoka and Figtree (Baloo Bhaijaan 2, Tajawal), 1.25, a little overshoot in its easing, split header

  Inter, Roboto, Arial, Helvetica, Space Grotesk and system fonts are never a primary face (`BANNED_PRIMARY_FONT`).
- **Themes** (`lib/generated-site/palettes.ts`). Five per direction, light and dark, two light/dark pairs each (`THEME_PAIRS`). A paired theme ships both modes with a toggle; an unpaired one ships only its own mode, with no toggle, and stays that way whatever the visitor's system prefers. The palettes are hand-made, so none of them is a stock Tailwind 300–700 shade.
- **Contrast rules** (`CONTRAST_PAIRS`, tested for every theme). 4.5:1 for text, muted text, primary, both foregrounds on their fills and the status colours on every surface they sit on; 3:1 for the accent. Primary and accent keep their hue within 25° (OKLCH) across a light/dark pair. They're told apart by lightness (0.15) or by colour (one at chroma 0.09 or more). Because contrast is checked on each colour as it is, kit and section text is never faded with `/85`-style opacity (tested).
- **The kit** (`site-template/components/ui/`). It's shadcn/ui on the tokens: accordion, badge, button, calendar, card, checkbox, dialog, field, image placeholder, input, label, native select, section heading, separator, sheet, skeleton, skip link, textarea, theme provider and theme toggle. Every control is at least 44 px, has the same focus ring, and has a hover state and a different pressed state in both modes. Motion stops under `prefers-reduced-motion`, and there are only logical sides.
- **The section library** (`site-template/components/sections/`, described to the agent in `lib/generated-site/sections.ts`). It holds:
  - headers: bar, centered and split. Bar shows its links from lg, or from xl past five links; centered from md; split from lg. Below that the links go in a Sheet menu.
  - footers: columns and minimal
  - four heroes: split, editorial, media and statement
  - a CTA band: solid, split or quiet
  - content sections: FeatureGrid (list by default, cards, numbered), ServiceList, Testimonials (feature, grid), Pricing, FAQ, Team and Gallery
  - the BookingWidget and ContactSection forms

  All copy comes through props, and headings follow a `headingLevel`, so a page has one `h1`.
- **Generated paths and who owns them.** AppxPrompt generates these from the plan (`GENERATED_SITE_PATHS`, `lib/generated-site/site-files.ts`), and agents can't edit them:
  - `app/globals.css` (the tokens) and `lib/fonts.ts`
  - `app/layout.tsx`, `app/not-found.tsx`, `app/icon.svg`, `app/opengraph-image.tsx`, `app/robots.ts` and `app/sitemap.ts`
  - each route group's `layout`, `loading`, `error` and `not-found`
  - `lib/env.ts`, `lib/site-config.ts`, `lib/site-hosts.json`, `lib/types.ts`, `lib/schemas/`, `lib/backend/` and `server/http.ts`

  The template owns the configs, `proxy.ts`, `appx/`, `lib/utils.ts`, `lib/security-headers.ts`, the kit and the sections (`TEMPLATE_OWNED`), which are never replaced. Pages, the site's own components and its server routes belong to the agent. Robots rules block each private page with a query string too (`/members?` beside `/members$`). Site paths with hidden or reordering characters (including U+00AD, U+061C and U+2060) are refused.
- **Contract changes in this phase.** The starter's `lib/fonts.ts`, `lib/site-config.ts`, `app/sitemap.ts`, `app/robots.ts`, `env.mjs`, share image and favicons became generated. They were deleted from the template. `lib/site-config.ts` doesn't import env, so client components can use it. The root `tsconfig.json` excludes `site-template`, which type-checks in its own folder. `lib/security-headers.ts` and `lib/server-only-stub.ts` live in the template's `lib/`, never in the preview-only `appx/`. New Website projects start with the sample site (`lib/generated-site/sample-site.ts`, a five-page physiotherapy clinic), and `scripts/sample-site.mjs` writes it into the template, cleans it out and checks every direction.
- **Test prerequisite.** The root tests that check fonts against next/font's data and metrics, type-check generated files and compile the stylesheets use the template's own packages, so run `npm ci --prefix site-template` before `npm test`. Without them, those tests fail with "run npm ci --prefix site-template first" (`tests/generated-site/template-deps.ts`). They never skip.
- **Start times with the new snapshot** (2026-12-06, `scripts/measure-site-preview.mjs`, 5 cold starts with the sample site). These are medians:
  - create 0.84 s, healthy 3.38 s and running 3.69 s
  - the first page took 6.55 s, against Phase 1's 4.87 s: the sample site is bigger and its first compile now builds the kit, the sections and two Google fonts
  - the next load of `/` took 0.46 s, and an open of a running VM 0.76 s

  Phase 1 measured 3.19 s to healthy. Everything is still well under the 20-second target.
- **Hand check** (2026-12-05, headless Chromium against the launcher running locally on the sample site). axe-core replaced the Lighthouse accessibility audit, and the Next.js "N" indicator was checked on that local launcher with the template's own `next.config.ts`, not in a VM framed by the workspace. It covered the six directions plus editorial in dark mode, bold-modern on the unpaired Signal theme, warm-organic in Arabic, refined-luxury on Velvet and bold-modern on Acid. All five pages were screenshotted at 390, 834 and 1280 px. The final pass found:
  - no horizontal scroll at 360, 390, 834 or 1280
  - one `h1` and no skipped levels on every page
  - no serious or critical axe findings
  - every control reachable by Tab, with a visible ring
  - the menu traps focus, closes on Escape and gives focus back to its button
  - reduced motion takes transitions to 0
  - a booked slot shows as taken, also after a reload
  - Arabic is mirrored, in its own faces, with no heading tracking
  - no Next.js dev indicator

  The first pass found and fixed these:
  - the solid CTA band's lede at 85% opacity, which fell to 4.1:1 on Sherbet
  - bar headers wrapping the name and links at 768–1023 px
  - the feature quote 15 lines tall beside its heading at 834 px
  - numbered items whose titles didn't line up
  - pressed outline and ghost buttons, range days and the dark-mode theme toggle that looked the same as hover
  - Velvet's primary and accent reading as one colour
  - five stock Tailwind colours

  The review then found HeroMedia's panel losing its column from lg up. Its `lg:col-span-7` reset the start that `md:col-start-1` had set, because Tailwind 4's `col-span-N` is `span N / span N`. The panel moved into a new column beside the photo and squeezed the 12 columns, on the Book page of every direction at 1280 px. It now restates `lg:col-start-1`, and a test checks every section for a span that drops a start set below it. Next also has no fallback metrics for Atkinson Hyperlegible Next, and logged a font-override warning on every compile of a calm-clinical site. Such faces now load with `adjustFontFallback: false` and a generic `fallback`, which silences both webpack and Turbopack.
- **Follow-ups.**
  - Pricing's narrow action column wraps a long button label onto two lines at 1280 px.
  - The feature quote is still very large on long quotes at lg.

## Website planning and building (phase 3)

- **Planning** (`lib/agent/web/planner.ts`, `lib/agent/web/site-plan.ts`). Website projects get their own planner on the shared streaming loop (`lib/agent/planner-run.ts`). It asks numbered-choice questions, one per reply, and a reply can be just the number. It doesn't plan until it's sure enough, or until the owner says something like "just build it" (the same first-plan gate as mobile). `propose_plan` saves a `SitePlan`: pages with paths and access, the header and footer links and their layouts, a design direction and theme, and the site's name, which becomes the project title unless the owner renamed it (`projects.title_by_owner`). The plan card shows the pages, the navigation sketch, the direction with its two fonts and five swatches, and the cost of 10 credits per page. Page limits are the screen limits (Free 5, Pro 10), and a bigger plan on Free opens the upgrade popup. `set_theme` switches the theme or direction and rewrites only the generated files. Mobile projects keep their own planner, and `tests/mobile-guard` pins its prompts, tools and turns.
- **The step machine** (`lib/agent/web/build-step.ts`). Confirming charges the build (`chargeForBuild`), then each Jobs delivery runs one step, chosen from what's stored (`nextSiteStep`):
  1. foundation: the collections with their sample records, and up to 6 of the site's own components
  2. shell: the generated files from the plan, with no model call; files the plan no longer produces and the sample site's leftover pages are removed
  3. each component, in order, so a page only imports what's already written
  4. each page in three stages (`site_pages.stage`): write, check, review
  5. the quality gate, one command per delivery, then up to 2 gate-fix rounds
  6. finish: the project status, any refund, and the summary message
  
  A page's write streams to the Code tab. It goes through the validator (`validate-site-file.ts`): any problem gets one rewrite, a fatal one that remains means the page fails, and style problems go on to the review. Generated ImageKit images are filled in before saving. Without ImageKit, or when one fails, sites get an inline `data:image/svg+xml` placeholder instead of picsum, since `next/image` and the site's CSP accept it.
- **The page check** (`lib/agent/web/page-check.ts`). The page is synced into the VM and requested as the owner, through the `x-appxprompt-internal` header with the preview cookie. It fails on a status other than 200, Next's error page, a Suspense boundary the server gave up on (except the bail-out to client rendering), or a dev-log error line that names the page's file or a file it imports. A failure gets a fix from the model and another check, up to 2 fix rounds, and then the page fails. Errors that only happen in the browser can't be seen here. When the VM is starting, a delivery waits up to 60 s for it. After 5 deliveries without a running VM the build stops waiting, and the count goes back to zero whenever a check or gate command actually runs.
- **The review pass.** A design review of each checked page against the plan and the first finished page returns up to 6 fixes, and one rewrite applies them. The rewrite is kept only if it passes the page check, and otherwise the checked code stays. Either way the page is done.
- **The quality gate** (`lib/agent/web/quality-gate.ts`, `site_builds`). Each command is one delivery (`site_builds.gate_step`), so each stays well under the worker's 300 s:
  - format: `SiteRunner.format` on the agent's files, which writes them unstamped, runs Biome's `nursery/useSortedClasses` fix (20 s) and `biome check --write` (40 s), reads them back, writes them stamped again and saves what changed
  - lint: `biome lint` on the agent's files, 60 s. It's the linter only, because the VM's copy carries the preview's source stamps and its longer lines would fail the formatter check.
  - types: `tsc --noEmit` on the whole site, 120 s
  - tests: `vitest run --passWithNoTests`, 90 s
  
  `next build` (220 s, plus cleanup) exists as a step, but builds don't run it. A failure goes to a gate fix of up to 3 of the agent's files that the output names, and then the gate starts again from format. If it still fails, every finished page that imports a named file fails too.
- **Build allowance** (`PLANS[plan].siteBuildDailyMs`). This is VM time per person per UTC day, across all their projects: Free 1 hour and Pro 4 hours. It's separate from the preview allowance and counted in `site_preview_usage.build_usage_ms`. A build uses the preview's VM when one is running, and otherwise starts one charged to builds (`site_sandboxes.charged_to`). Once the allowance is used up, the VM answers "unavailable" and the build finishes with what it has.
- **Refunds.** A failed build refunds the unbuilt pages through `refundUnfinishedBuild`, the same sum that trying again charges. When the gate failed but named none of the agent's files, the whole build is refunded (`all: true`). Only one refund is paid per build. VM time that isn't used goes back to whichever allowance paid for it. A Website build that arrives with `WEB_PROJECTS` off is refused, and its build is failed.
- **The workspace** (`components/workspace/site/`). It uses the mobile shell: chat, canvas, and a Preview, Code and Activity panel, with the mobile layout's three-way switcher on small screens. The chat shows the plan card and the build's statuses (designing, writing, checking, fixing, reviewing, polishing) along with the file being written.
  - **The live code view** (`lib/site-code-follow.ts`). It follows each file as it streams, keeps showing the last file written between files, and lands on the saved code at the end.
  - **The canvas** (`lib/site-canvas.ts`). Each page is one 1280-px desktop frame, scaled into a fitted grid with the column count that gives the largest zoom. Labels keep their size on screen. A page shows its wireframe until it's done, and then the live page. Only frames in view load.
  - **Header buttons** that are still "coming soon": Connect Backend (Phase 5), Services & keys (Phase 7), Publish (Phase 6), and Export's Download ZIP and Push to GitHub (Phase 8). Share works now.
  - **Project cards** say Website or Mobile app.
  - **The preview VM** starts only once the build has written the shell, so the interview starts none, and builds follow `SANDBOX_ALLOWED_USERS` like the preview does.
- **Phase 3 limits.**
  - There's no editing by chat yet: after the build, the agent answers questions and can switch the theme or direction. Phase 4 adds it.
  - No server functions or backend for sites. Data stays in the browser through the local provider.
  - No visitor sign-in. `signIn` is always false, and signed-in pages are refused until Phase 5.
  - Static paths only: `/`, or up to 3 lowercase segments, with no `[params]`.
  - Owner (`/admin`) pages are allowed, but they show sample records and this browser's own submissions until owner sign-in exists. The admin layout has no auth check, so publishing must not ship before that gate does.
- **Measured page-step times** (2026-12-06, a throwaway script on `@vercel/sandbox`, two runs on a warm 2-vCPU VM from the current snapshot with the sample site). The model calls (write, fix, review) aren't included, and they take up most of a step:
  - the first compile of `/` (layout, kit and fonts) took 2.90–3.81 s, and 0.46 s after that
  - syncing one file took 0.22–0.25 s
  - a page check as `checkPage` does it (`wc`, the request, `wc`, `tail`) took 1.38–2.49 s on a page's first request, which compiles it (`/services`, `/about`, `/book`), and 1.05–1.24 s on the second request. The three execs are 0.54–0.88 s of that.
  - format took 0.40 s and lint 0.25 s (7 files), `tsc --noEmit` 1.9–2.1 s and Vitest 0.6–1.1 s
  - a page check right after the gate took 1.7 s
  
  This is far under the 60-second line where the step budget would need rethinking. The full chat-to-build check by hand waits for migration 0024 and a public Jobs URL.

## Website editing (phase 4)

- **Source stamps, in the VM only** (`lib/generated-site/stamp.ts`, `stamp-marks.ts`). On its way into the preview VM, each JSX element of the agent's files gets `data-af-source="<file>:<line>:<tag>"` and a `data-af-version`. Stored files never have them, and a write that holds one is refused. Sections and kit parts pass the stamps through to their root. `unstampText` takes stamps out of every dev log, page check and gate output before the model or the Activity tab sees it, and writers strip any a model copies. `SiteRunner.format` formats clean code: it writes the files unstamped, runs Biome's class sort and `biome check --write`, reads them back, then writes them stamped again. The Phase 3 gate's format step uses it too.
- **The inspector** (`site-template/appx/inspector.ts`). `instrumentation-client.ts` loads it in `next dev` only, and it does nothing unless the page is framed. It hears and posts only to one parent origin, the first `frameAncestors` entry of `lib/site-hosts.json`, which AppxPrompt writes at every start and the agent can't edit. Neither side trusts the other's messages: each one is a claim. The workspace checks each source's shape, rect numbers and paths, ignores selections while Edit mode is off, and opens a file only after the server's `siteFileOwner` check.
- **Click-to-edit** (`lib/site-element-source.ts`, `lib/site-class-tokens.ts`, `components/workspace/site/site-element-editor.tsx`). In Edit mode a click picks an element. Its Tailwind classes (spacing, type sizes and colour tokens), its text, the section's literal string props and the copy inside its lists (`items[i].field`, from literal arrays of objects) are edited by hand. Spread and expression props stay chat-only. An image takes an https address on one of the site's image hosts (`lib/site-image-hosts.ts`), or an AI image for 1 credit through the images route. A paid image whose element changed while it was being made isn't placed. Its URL is kept and offered as "Use this image", so the credit isn't wasted.
- **Saving** (`PUT /api/projects/[id]/site-files`, `maxDuration` 300). An edit is formatted by Biome in the VM, so saving needs a running preview: without one it answers 503 and the VM goes back to the stored file. It's refused with 409 while the site builds or the agent works, checked again after formatting. It's refused on a new fatal check problem, but never on a style rule, since it's the owner's copy. It saves only if the stored file is still the code the edit began from (compare-and-set). The gate saves its formatting the same way. Files are capped at 50,000 bytes.
- **Instant themes** (`PUT /api/projects/[id]/site-theme`, `lib/generated-site/theme.ts`). The switcher posts the theme's colours to every open frame at once, then saves the plan and rewrites each generated file whose stored content differs from what the plan gives, so a failed write repairs itself on the next save. It's free, it's refused while building, and it waits while the agent works. Another direction comes only through the agent's `set_theme`.
- **Change rounds** (`lib/agent/web/changes.ts`, `build-step.ts`). The planner's `update_app` adds, edits, renames, moves and removes pages, adds and edits components, and changes the navigation, site name and contact details, all checked by the plan's own rules. A change to the navigation, site name or contact details alone is `free`: only the generated files change, and nothing is rebuilt or charged. Anything else costs `EDIT_CREDITS` (5) plus 10 per new page; a rename or move alone is a paid round too (5), with no page price. Only the changed pages and components are rebuilt, through the usual write, check and review stages. An edited page keeps its last good code in `site_pages.previous_code`, which it goes back to if its rebuild fails or the round is stopped. A component that fails keeps its old file. A summary message says what changed and what was kept.
- **Migration 0025** (`site_pages.previous_code`) must be applied before deploying, with 0024.
- **Phase 4 limits.**
  - List items can't be added or removed by hand, only edited. Adding or removing one goes through chat.
  - The header and footer are generated, so they can't be clicked to edit. They change through chat (navigation, site name, contact) or the theme.
  - A paid image that wasn't placed (`refusedImage`) is kept in memory only, so a reload loses its URL, and leaving the page doesn't warn about it.

## Website data and sign-in (phase 5)

- **The site's backend client** (`lib/generated-site/generate/backend.ts`). The generated `lib/backend/` has the mobile contract and hooks (`useCollection`, `useStoredValue`, `useAuth`, `sendEmailToMe`, `authHeaders()`) on two providers:
  - The local provider keeps records in the visitor's browser. In production it refuses sign-in and sign-up, so a published site without a backend never pretends to have accounts.
  - Once CloudHike is connected, only `lib/backend/config.ts` changes. The CloudHike provider then calls AppxPrompt's data API (`<NEXT_PUBLIC_APP_URL>/api/apps/<id>`) and CloudHike Auth with the publishable `x-api-key`. Sessions are bearer tokens sent with `credentials: "omit"`, never cookies, because CloudHike Auth answers any origin with `*`. `lib/site-hosts.json` lets CloudHike Auth through the CSP once the plan has a backend (`projectSiteHosts`).
  - On CloudHike every list starts empty, on the server and while hydrating, so CloudHike pages never show sample records. The seed is the local provider's only.
- **Server data** (`server/data.ts`, `lib/generated-site/server-files.ts`). Routes and server components read through `data.asCaller(request)` (the caller's own records) or `data.asApp()` (every record). Only this file holds the site's server key, and it sends it only to the baked API URL, with `redirect: "error"`. `insertOnce(values, key)` is the server's idempotent insert. `server/http.ts`'s `jsonError` answers the named errors: `RecordConflictError` as 409 `conflict` with `field`, `BackendNotConnected` as 503 `not_connected`, `SignInRequired` as 401 and `RecordInputError` as 400. Gateway answers are checked with each collection's schema as `partial().extend({ id })`, and unique fields are nullable, so one record with an empty field can't break a list.
- **Connecting** (`lib/cloudhike/backend.ts`, `lib/generated-site/refresh.ts`). Connect Backend works for websites when `WEB_PROJECTS` is on, and answers 409 while the site builds. The planner has `request_backend` (it sets `plan.backendNeeded`) and `setup_backend`. `setUpBackend`'s web branch saves the backend with `mergeSitePlan` and emits `site-plan`. It then rewrites each generated file whose stored content changed, but only once the shell exists, and syncs them into the running VM. The preview reloads on the CloudHike config without a restart. Disconnecting stops the VM, since the disconnect rotated the server key it holds. It also rewrites the files back to the local provider and sends them to the workspace.
- **Backend setup after a build** (`finishBackend` in `lib/agent/web/build-step.ts`). A build or change round of a linked site where nothing failed gets one more Jobs step. The first finish notes the build id in `plan.buildSteps.backendBuild` and asks for another step, and that step runs `setUpBackend`, which is safe to repeat. A failed setup never fails the build: the site is ready, and the summary says the backend failed. The summary's backend sentence appears only when the plan has collections. Without a backend it says the data is saved in this browser.
- **Owner secrets** (`lib/site-sandbox/token.ts`, `secrets.ts`). `siteRuntimeSecrets(projectId, target)` gives the VM `APPX_OWNER_SECRET` and the server key `APPXPROMPT_SERVER_KEY` over stdin. The owner secret is derived separately for `"preview"` and `"live"`, so model-written code in the preview VM never holds the live site's.
- **Owner links and the session cookie** (`lib/generated-site/owner-files.ts`, `lib/site-sandbox/admin-link.ts`). Open admin calls `POST /api/projects/[id]/site-admin-link`. The route is for the owner only, follows `SANDBOX_ALLOWED_USERS`, never starts a VM, and answers `no-store`. Its link goes through the preview gate's `/appx-enter` to the site's `/api/appx/owner`, carrying a 5-minute owner-link token. That route answers 303 with a relative `Location`, because `request.url` is next dev's internal address. It also sets `__Host-appx_owner` (HttpOnly, Secure, SameSite=Lax, 12 hours), an HMAC with its own `owner-session` purpose. `target: "live"` answers 409 `siteNotPublished` until Phase 6. In the workspace, Open admin shows when the plan has an owner page. It opens the tab straight away with no opener, checks the link before navigating, and closes the tab if that fails.
- **The preview-cookie rule.** In the preview, the `appx_preview` cookie also proves the owner, since only the owner is ever given one. It is verified with `APPX_PREVIEW_SECRET`, which only the preview VM has, so a published site never accepts it.
- **The admin routes** (`app/api/appx/admin/[collection]` with GET and POST, `[collection]/[id]` with PATCH and DELETE). They serve only the plan's collections, read as the app, answer `no-store`, and parse a body only for POST and PATCH. Every handler calls `requireOwner` first. A change (anything but GET, HEAD or OPTIONS) also needs an `Origin` whose host is the request's, or it gets 403 `forbidden`. Admin pages read records only through `useAdminCollection` (`lib/backend/admin.ts`). On CloudHike it uses these routes, and on the local provider it uses the browser's own data.
- **The admin gate is presentation only.** `app/(admin)/layout.tsx` shows anyone but the owner a notice that the page is owner-only. Page code under it still renders for whoever asks, so `requireOwner` in the routes is the real check.
- **Data rules** (`lib/agent/web/data-rules.ts`, `validate-site-data.ts`). `siteDataProblems` has two severities.
  - Fatal problems stop the file from being saved:
    - the server key's name or headers outside `server/data.ts`
    - `useCollection` in an admin file
    - an admin file that reaches `@/server/data`, directly or through the site's own files, or has `"use server"`
    - a page that calls `data.asApp()` on a collection that isn't shared, or in a shape the check can't follow
    - `uploadFile`
  - Style problems get one rewrite:
    - `useAdminCollection`, or a component from `components/admin/`, outside the admin
    - a signed-in page not wrapped in `<SignedInOnly>`
- **Visitor sign-in.** `SITE_VISITOR_ACCOUNTS` is on. A plan with a signed-in page saves `signIn: true` and must have a public app page at `/sign-in`, which the header then links to. `<SignedInOnly>` shows its children to a signed-in visitor and a sign-in link that comes back (`next`) to anyone else, and renders `noindex, nofollow`. An expired session is dropped once and the request is retried as the device.
- **Unique fields** (`lib/cloudhike/app-schema.ts`, `gateway.ts`). A string or number field with `"unique": true` gets an `appxprompt_uq_<hash>` unique index. `prepareAppDatabase` adds these indexes after the foreign keys and before the sample records, each in its own savepoint, so one that can't be built never blocks the prepare. A column whose rows already repeat a value is skipped and logged, and tried again on the next prepare. Indexes are never dropped. A violation answers 409 `{ message, code: "unique", field }`, naming the field but never the value. Postgres treats NULLs as distinct, so an owner's own records without an idempotency key don't collide. Bookings make `slot` and `idempotencyKey` unique.
- **Idempotent retries.** A booking keeps one `crypto.randomUUID()` key across retries. On any unique 409, both the browser provider and `insertOnce` look the key up, whatever field the gateway names, because Postgres may report the slot first:
  - A record with that key that holds what was sent is returned as the success. The comparison (`SITE_HOLDS_SOURCE`) allows blank fields left out and numbers that come back as text.
  - A record with that key and different details is `keyReused` (409 `conflict`). So is a key that's taken with no visible record, for example when the visitor is signed in as someone else or the record is past the list limit.
  - With no record for the key, a taken slot stays "just taken".
- **Sync while building** (`lib/site-backend-protocol.ts`, `hooks/use-site-backend-sync.ts`). When its backend starts, the site posts `appx:backend-ready` to its parent. The workspace answers `appx:syncing`, saying whether the agent is building, only to the frame's exact origin, and posts again when that changes. While syncing, the site reloads its lists every 5 seconds, admin lists included. The site only listens to `APP_ORIGIN`, and never in production. The preview panel and the canvas's live frames both sync.
- **Redaction.** `siteOutputSecrets` is async and lists the preview's owner secret and the server key, beside the internal and preview secrets. The server key matches no key pattern, so it's redacted only because it's listed. A failed load throws, so the page check and the gate never show unredacted output.
- **Uploads are deferred.** File uploads on CloudHike websites need either a gateway upload proxy or a per-app storage origin with bucket CORS. The storage origin is per app and encrypted, so it isn't in `plan.backend`. Both providers refuse `uploadFile` with "uploads aren't ready", the data rules refuse it, and the planner tells owners uploads are coming. Phase 6 or 7 picks this up.
- **The sign-in proxy wasn't needed.** Task 11's check sent a real `POST /sign-in/email` with made-up credentials to CloudHike Auth from `appxprompt.com`, a `sb-*.vercel.run` preview and a custom domain. Each got 401 `INVALID_EMAIL_OR_PASSWORD` with `access-control-allow-origin: *`. A fourth try, from `*.appxprompt.com`, hit a 429 rate limit, not a 403. No origin was refused, so the browser calls CloudHike Auth directly.
- **What Phases 6 and 7 build on** (the contract):
  - A published site gets `APPX_PROJECT_ID` as a plain value, and `siteRuntimeSecrets(id, "live")` as sensitive ones. It never gets `APPX_PREVIEW_SECRET`.
  - The gateway's unique 409 is `{ message, code: "unique", field }`.
  - Phase 7 extends `siteRuntimeSecrets` with the services' secrets, and builds on `server/data.ts`, `insertOnce` and `authHeaders()`.
- **Template snapshot.** Phase 5's `site-template/biome.json` ignores the new generated paths (`server/data.ts`, `server/owner.ts`, `app/api/appx/**`), so the snapshot was rebuilt. Preview VMs started from the old snapshot keep their old ignores until they stop.
- **Migrations.** Phase 5 adds none. 0024 and 0025 are still needed first.
- **Hand check.** Not run yet. It needs a public https `NEXT_PUBLIC_APP_URL`, CloudHike and two browsers.
- **Phase 5 limits.**
  - No file uploads on websites (see above).
  - The visitor's device id and session token are in `localStorage`, where any script on the site can read them. Bearer tokens without cookies leave no other choice under CloudHike Auth's `*` CORS. The site's CSP limits where a stolen token could be sent.
  - In caller mode, a rotated server key reads as `SignInRequired`, so visitors are asked to sign in rather than told the backend is down.
  - A gateway 429 reaches visitors as a 500, not "unavailable".
  - During a build on CloudHike, every live canvas frame syncs every 5 seconds from the owner's browser. Revisit this if the gateway's per-IP limit bites.

## Remaining

- **Per-user daily sandbox cap and a platform-wide concurrency ceiling.** Today only the per-project caps above exist. Build these before opening server functions to many owners, and run the first production test as a normal user while watching sandbox usage in Vercel.
- **Phase 4: AI agents inside generated apps** (Agent tab, instructions the owner edits and end users can't see). See `docs/superpowers/plans/2026-11-23-integrations-phase-4-agents.md`.
- **Phase 5: publishing to the owner's own EAS Hosting**, so published apps call their own servers with the owner's keys. Published apps don't run server functions until then. See `docs/superpowers/plans/2026-11-23-integrations-phase-5-publishing.md`.

## Planned Chapters

### Chapter 3: Project Creation + Save to Database
Covers the data and API side only. No new UI pages.

1. **Schema**
   - `projects`: id, userId, title, prompt, platform, status (`planning` | `building` | `ready` | `failed`), createdAt, updatedAt
   - `messages`: id, projectId, role (`user` | `assistant`), content, createdAt
2. **API**
   - `POST /api/projects`: check the session, insert the project and its first user message, return the id
   - `GET /api/projects`: list the signed-in user's projects
   - `GET /api/projects/[id]`: one project with its messages (owner only)
3. **Prompt composer** ([prompt-composer.tsx](../components/home/prompt-composer.tsx) TODO): if the user is signed out, open sign-in. Otherwise call `POST /api/projects` and go to `/project/[id]`.
4. **Home projects section** ([projects-section.tsx](../components/home/projects-section.tsx) TODO): replace the `lib/home-data.ts` placeholders with real projects.

### Chapter 4: Workspace Layout (`/project/[id]`)
UI only, with no AI yet.

- Resizable two-panel layout (`react-resizable-panels`)
  - **Left:** chat panel that shows the project's messages, plus an input box
  - **Right:** tabs for **Preview** (phone frame, empty state for now) and **Code** (empty for now)
- Workspace header: project title, back to home, credits
- Loading, not-found, and not-your-project states

### Chapter 5: AI Planning Step (Screen Selection)
See the decision below. The AI reads the prompt and proposes a list of screens. The user selects or deselects them, then confirms.

### Chapter 6: AI Generation Agent
Generate code only for the selected screens, one screen at a time. Stream progress into the chat, save the generated files to the DB, and deduct credits.

### Chapter 7: Live Preview + Code Viewer
Render the generated app inside the phone frame (Expo Snack or React Native Web sandbox). Show the files in the code tab with `shiki` / `code-block`.

### Chapter 8: Edit by Chat
Follow-up prompts change existing files. Keep version history and allow restoring an earlier version.

### Chapter 9: Credits + Billing
Show the credit balance, block generation at zero credits, add a pricing/checkout page.

### Chapter 10: Export + Deploy
Download a zip, open the app in Expo Go with a QR code, create a shareable link.

---

## Decision: Show the Screen Plan First, or Generate Directly?

**Recommendation: show the plan first.** Display the proposed screens as a selectable grid before generating any code.

### Why

- **Saves credits and money.** Planning is one small, cheap LLM call. Full generation is expensive. Building screens the user didn't want wastes both.
- **Sets expectations.** The user sees what will be built before waiting for it.
- **Better generation quality.** A confirmed screen list gives the agent a clear structure. It can generate screen by screen and show real progress ("Building 3/6: Profile").
- **Fewer correction loops.** It's cheaper to fix a plan than to regenerate code.
- **Same approach as other tools.** Plan-then-build is a common pattern in AI builders.

### How to keep it low-friction

- All screens are **preselected**. A user who doesn't want to customize just clicks **Build**.
- Each card shows: screen name, a one-line description, and an icon or simple wireframe.
- Allow **Add custom screen** and editing a screen's name or description.
- Mark required screens (for example Home) as locked or always on.
- Planning is free or costs very few credits. Show the estimated cost of the build on the Build button.
- Optional later: a "Skip planning" setting for power users.

### Where it lives in the flow

Show the plan **inside the workspace chat**, after the project is created, not on the home screen. That way:

- the plan is saved in the DB (it's refresh-safe and part of the chat history)
- the project `status` can track it: `planning` → `building` → `ready`
- the home screen stays a single prompt box

### Separate plan page vs. inside the workspace

Another option was a separate page before the workspace (`/project/[id]/plan`).

| | Separate plan page | Inside workspace (chosen) |
|---|---|---|
| Space for the grid | Full screen | Large right panel, so still plenty |
| Page changes | Home → Plan → Workspace (2 jumps) | Home → Workspace (1 jump) |
| Plan in chat history | No | Yes ("Here's the plan…") |
| Change the plan by chatting ("add a settings screen") | Hard | Natural |
| Revisit the plan later | Needs a separate route | It stays in the chat |
| Extra work | A new page, routing, and handoff | Reuses the Chapter 4 layout |

**Decision: inside the workspace, using the right panel.**

- While `status = planning`, the **right panel** (where the preview will be) shows the **screen selection grid** in place of the empty phone frame.
- The **left chat** shows the AI message: "I've planned 6 screens for your app. Select the ones you want and click Build."
- After **Build** is clicked, the right panel switches to the build progress and then to the live preview.
- The grid gets the space of a full page, without an extra page.

### Final Flow

```
Home prompt
  → (sign in if needed)
  → Create project + save prompt          [Chapter 3]
  → Open /project/[id] workspace          [Chapter 4]
  → AI proposes screens → user selects    [Chapter 5]
  → Build selected screens, streamed      [Chapter 6]
  → Live preview + code                   [Chapter 7]
  → Iterate by chat                       [Chapter 8]
```
