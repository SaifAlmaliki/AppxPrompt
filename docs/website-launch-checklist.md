# Website launch checklist

Not run. No launch date is recorded here. Ticking these boxes against production is the owner's (plan step 2). Leave every box open until its check has been seen. If a cold website preview takes over 20 seconds, or a smoke test fails, stop before **Launch** and report.

Order: apply the migrations, then deploy the code with `WEB_PROJECTS` still unset. The cold preview and the smoke tests need `WEB_PROJECTS=1`, with `SANDBOX_ALLOWED_USERS` limited to the test accounts. That is not Launch. While that list is set, anyone can see the Website choice and create a website, and only those accounts can open a preview. Launch is the last item: it empties the list, so previews work for everyone. If the cold preview takes over 20 seconds or a smoke test fails, unset `WEB_PROJECTS` and stop before Launch. Unsetting it stays the kill switch: it hides the Website option and pauses previews, while published sites stay up.

The roadmap still says launch is not done. Recording a date there is plan step 3, and it is not this file.

## 1. Migrations, then the deploy

Apply every file below to production, in this order, **before** deploying the code that reads those tables. Confirmed against `drizzle/meta/_journal.json` when this list was written: idx 21 through 28 are these eight tags, in this order, with no gap and no swap. `0028_closed_swarm.sql` is generated and, as of this checklist, has not been applied.

- [ ] `drizzle/0021_optimal_maria_hill.sql` (idx 21). Check: `select unnest(enum_range(null::project_platform))` includes `web`.
- [ ] `drizzle/0022_far_gorilla_man.sql` (idx 22). Check: tables `site_files`, `site_sandboxes`, and `site_preview_usage` exist.
- [ ] `drizzle/0023_lame_power_man.sql` (idx 23). Check: `site_sandboxes.failure_count` exists.
- [ ] `drizzle/0024_eager_ares.sql` (idx 24). Check: tables `site_pages` and `site_builds` exist.
- [ ] `drizzle/0025_hard_true_believers.sql` (idx 25). Check: `site_pages.previous_code` exists.
- [ ] `drizzle/0026_superb_micromax.sql` (idx 26). Check: table `site_publishes` exists.
- [ ] `drizzle/0027_happy_karnak.sql` (idx 27). Check: table `site_rate_limits` exists.
- [ ] `drizzle/0028_closed_swarm.sql` (idx 28). Check: `site_publishes.pending_domain` exists.
- [ ] The set, after all eight, in that order. Check: `select unnest(enum_range(null::project_platform))` includes `web`, and the `site_files`, `site_sandboxes`, `site_preview_usage`, `site_pages` and `site_publishes` tables exist.
- [ ] Deploy the code that reads those tables only after the eight migrations. Leave `WEB_PROJECTS` unset on this deploy. Check: production is running this code, and `WEB_PROJECTS` is empty.

## 2. The shared team is the default

Published sites use AppxPrompt's own Vercel team (`VERCEL_TOKEN` and `VERCEL_TEAM_ID`). A separate team is optional.

- [ ] **AppxPrompt's Vercel team is on Pro.** This is needed for sandbox concurrency and session length. Spend management is on, and an alert is set. Check: the team dashboard shows Pro, spend management on, and an alert.
- [ ] **`APPXPROMPT_VERCEL_PROJECTS` lists AppxPrompt's production project.** Check: that project's id or name is in the production value. `VERCEL_PROJECT_ID` is always protected as well.
- [ ] **Holding project.** Run `node --env-file=.env scripts/setup-sites-domain.mjs --dry-run` first, then the same command without `--dry-run`, against the production team. `SITES_HOLDING_PROJECT` is the id it prints. Check: the dry run is read first, the real run prints `SITES_HOLDING_PROJECT=prj_…`, and production has that id. If it says a subdomain needed its own verification, stop and report.
- [ ] **Separate team (optional).** Set `SITES_VERCEL_TEAM_ID` and `SITES_VERCEL_TOKEN` only to put published sites on another team, with the token scoped to that team. Each falls back to `VERCEL_TEAM_ID` and `VERCEL_TOKEN` when empty. Check: both empty and sites use AppxPrompt's team, or both set to the separate team and its token.
- [ ] **Wildcard.** Check: `curl -sI https://launch-check-x7k2.appxprompt.com` reaches Vercel over a valid certificate. One test site publishes to `<name>.appxprompt.com`, and `appxprompt.com` itself still serves AppxPrompt.

## 3. Environment variables, set in production

Diff this list against `.env.example`. Every name there is set in production or consciously left empty. The three `VERCEL_*` names appear in the sandbox comment, not as their own lines. Commented names are listed too. Write the decision here. Do not copy a secret into this file.

`WEB_PROJECTS` stays empty on the deploy in section 1. Set it to `1` for the cold preview and the smoke tests, with `SANDBOX_ALLOWED_USERS` limited to the test accounts. Launch empties that list. `NEXT_PUBLIC_APP_URL` is a public https address. `SANDBOX_ALLOWED_USERS` is empty at launch.

- [ ] `NEXT_PUBLIC_APP_URL`. Check: production is a public `https://` address, not localhost.
- [ ] `SESSION_COOKIE_LEGACY_UNTIL`. Check: an ISO timestamp the owner chose (the production deploy time plus 7 days), or empty on purpose. Empty or invalid means the old cookie is never accepted. This file does not pick the date.
- [ ] `APP_EXTRA_ORIGINS`. Check: comma-separated extra https origins, or empty on purpose.
- [ ] `DATABASE_URL`. Check: set in production.
- [ ] `DIRECT_URL`. Check: set in production.
- [ ] `AUTH_URL`. Check: set in production.
- [ ] `AUTH_PUBLISHABLE_KEY`. Check: set in production.
- [ ] `AUTH_SECRET_KEY`. Check: set in production, and the value is not written here.
- [ ] `S3_ENDPOINT`. Check: set, or empty on purpose.
- [ ] `S3_REGION`. Check: set, or empty on purpose.
- [ ] `S3_BUCKET`. Check: set, or empty on purpose.
- [ ] `S3_ACCESS_KEY_ID`. Check: set, or empty on purpose.
- [ ] `S3_SECRET_ACCESS_KEY`. Check: set, or empty on purpose, and the value is not written here.
- [ ] `JOBS_API_URL`. Check: set, or empty on purpose.
- [ ] `JOBS_API_KEY`. Check: set, or empty on purpose, and the value is not written here.
- [ ] `JOBS_PUBLIC_URL` (commented in `.env.example`). Check: set to the URL Jobs calls, or empty on purpose so it defaults to `NEXT_PUBLIC_APP_URL`.
- [ ] `JOBS_TIMEOUT_SECONDS` (commented in `.env.example`). Check: set, or empty on purpose so it defaults to 300.
- [ ] `CLOUDHIKE_CLIENT_ID`. Check: set, or empty on purpose.
- [ ] `CLOUDHIKE_CLIENT_SECRET`. Check: set, or empty on purpose, and the value is not written here.
- [ ] `CLOUDHIKE_ENCRYPTION_KEY`. Check: set in production, and the value is not written here.
- [ ] `GITHUB_CLIENT_ID`. Check: set in production.
- [ ] `GITHUB_CLIENT_SECRET`. Check: set in production, and the value is not written here.
- [ ] `APP_INTEGRATIONS`. Check: `1` to turn outside services on, or empty on purpose.
- [ ] `IMAGEKIT_ENABLED`. Check: `true` or `false` on purpose.
- [ ] `IMAGEKIT_PRIVATE_KEY`. Check: set when ImageKit is on, or empty on purpose when it is off, and the value is not written here.
- [ ] `IMAGEKIT_URL_ENDPOINT`. Check: set when ImageKit is on, or empty on purpose when it is off.
- [ ] `STRIPE_SECRET_KEY`. Check: set, or empty on purpose, and the value is not written here.
- [ ] `STRIPE_WEBHOOK_SECRET`. Check: set, or empty on purpose, and the value is not written here.
- [ ] `STRIPE_PRO_PRICE_ID`. Check: set, or empty on purpose.
- [ ] `STRIPE_TOPUP_100_PRICE_ID`. Check: set, or empty on purpose.
- [ ] `STRIPE_TOPUP_400_PRICE_ID`. Check: set, or empty on purpose.
- [ ] `STRIPE_TOPUP_1000_PRICE_ID`. Check: set, or empty on purpose.
- [ ] `NEXT_PUBLIC_PRO_PRICE_LABEL` (commented in `.env.example`). Check: set to the price the pricing page shows, or empty on purpose so it defaults to $19.
- [ ] `AI_BASE_URL`. Check: set in production.
- [ ] `AI_API_KEY`. Check: set in production, and the value is not written here.
- [ ] `AI_MODEL` (commented in `.env.example`). Check: an override, or empty on purpose so planning and chat keep the default.
- [ ] `AI_BUILDER_MODEL` (commented in `.env.example`). Check: an override, or empty on purpose so screen code keeps the default.
- [ ] `DEFAULT_SCREEN_COUNT`. Check: set, or empty on purpose.
- [ ] `TAVILY_API_KEY`. Check: set, or empty on purpose, and the value is not written here.
- [ ] `NEXT_PUBLIC_SENTRY_DSN`. Check: set, or empty on purpose.
- [ ] `SENTRY_AUTH_TOKEN` (commented in `.env.example`). Check: set for source-map uploads, or empty on purpose, and the value is not written here.
- [ ] `SANDBOX_PROVIDER`. Check: production is `vercel`.
- [ ] `VERCEL_TEAM_ID` (named in the sandbox comment). Check: AppxPrompt's team id.
- [ ] `VERCEL_PROJECT_ID` (named in the sandbox comment). Check: AppxPrompt's project id.
- [ ] `VERCEL_TOKEN` (named in the sandbox comment). Check: a token for that team is set, and the value is not written here.
- [ ] `SANDBOX_ALLOWED_USERS`. Check: the test accounts from the cold preview through the smoke tests, then empty at Launch. Unset or blank allows every account.
- [ ] `WEB_PROJECTS`. Check: empty on the section 1 deploy, `1` before the cold preview, and still `1` at Launch.
- [ ] `SITE_TEMPLATE_SNAPSHOT_ID`. Check: the id printed by the template snapshot item below.
- [ ] `SITE_PREVIEW_MAX_RUNNING`. Check: the chosen cap, or empty on purpose so it defaults to 100.
- [ ] `SITES_VERCEL_TEAM_ID`. Check: empty when sites stay on AppxPrompt's team, or the separate team's id.
- [ ] `SITES_VERCEL_TOKEN`. Check: empty when sites stay on AppxPrompt's team, or a token scoped to the separate team, and the value is not written here.
- [ ] `APPXPROMPT_VERCEL_PROJECTS`. Check: lists AppxPrompt's production project.
- [ ] `SITES_DOMAIN`. Check: production is `appxprompt.com`.
- [ ] `APPXPROMPT_RESERVED_DOMAINS`. Check: extra reserved domains, or empty on purpose.
- [ ] `SITES_HOLDING_PROJECT`. Check: the `prj_…` id the setup script printed.
- [ ] `SITE_ADMIN_USERS` (the site-admin user list Phase 6 added for suspending sites). Check: the ids that may suspend sites, or empty on purpose (empty means nobody).

`site-template/.env.example` is the generated site's file, not AppxPrompt's production env. Its only name is `SITE_URL`.

- [ ] `SITE_URL`. Check: not set on AppxPrompt's Vercel project. A published site takes its address from publishing.

## 4. Template snapshot

- [ ] Run `node --env-file=.env scripts/build-site-template.mjs` against the production team, and put the printed `SITE_TEMPLATE_SNAPSHOT_ID` in production. Check: production equals the id that command printed.
- [ ] Set `WEB_PROJECTS=1` and put only the test accounts in `SANDBOX_ALLOWED_USERS`. Redeploy. Check: a test account can open a website preview, and an account that is not listed cannot. This is the flag the cold preview and the smoke tests use. It is not Launch.
- [ ] Open one website preview from cold, as one of those accounts. Check: under 20 s. Write the measured time beside this box when it is run. If it is over 20 s, unset `WEB_PROJECTS` and stop before Launch.
- [ ] A preview request carries a client IP. Without one, the visitor form limit is skipped. If the preview has no client IP, write that down and check the limit on the live site instead. Check: the preview limited the visitor, or the note says it had no client IP and the live site limited the visitor.

## 5. Google Search Console

- [ ] Add `appxprompt.com` as a Domain property (DNS TXT verification), with email alerts on for Security & Manual Actions. Check: the property shows as verified, and those alerts are on.

## 6. Staged rollout (optional)

Optional. This watches usage for a few days. It does not turn the flag on, and skipping it does not turn the flag off. The cold preview and the smoke tests already require `WEB_PROJECTS=1` with the test accounts listed.

- [ ] Watch Vercel sandbox and deployment usage for a few days. Compare it with `sitePreviewDailyMs` and `siteBuildDailyMs` in `lib/plans.ts`, and record the numbers in the roadmap. Free's preview limits stay tight (Phase 1: 45 minutes a day per project and per user); lower them if usage says so. Check: the usage numbers are in the roadmap next to the limits in `lib/plans.ts`, and Free's preview cap is still 45 minutes a day per project and per user unless those numbers say to lower it.

## 7. Smoke test as a normal Free user and a Pro user

These accounts are in `SANDBOX_ALLOWED_USERS`, and `WEB_PROJECTS` is already `1`. If one of these checks fails, unset `WEB_PROJECTS` and stop before Launch.

- [ ] **Free:** create a website, preview, build, publish. Check: the badge shows, and Your domain is locked.
- [ ] **Pro:** connect a domain, then remove the badge. Check: the domain connects, and the badge is gone.
- [ ] **Both:** a ZIP passes `scripts/check-site-export.mjs`, and a GitHub push runs CI green. Check: `node scripts/check-site-export.mjs <dir>` exits 0 on that export, and the GitHub Actions run for that push is green.
- [ ] **Mobile:** a mobile project behaves as before. Check: create, preview, and build a mobile project the same way as before websites.

## 8. Next.js security notice (a decision, not an upgrade)

The installed Next 16.4.3 reports a known vulnerability, and `npm run build` stops on that notice every other run. The upgrade (`next upgrade --agent=security`) was not done in this phase. Launching means accepting the notice until a later decision.

- [ ] Accept that notice for this launch, and leave the upgrade undone. Check: production is still on Next 16.4.3, and `next upgrade --agent=security` was not run for this launch.

## 9. Launch

This is the last item, and only after the smoke tests pass. `WEB_PROJECTS` is already `1`. Launch empties the allow list so a preview works for every account.

- [ ] Empty `SANDBOX_ALLOWED_USERS`. Leave `WEB_PROJECTS=1`. Redeploy. Check: the home page shows the Website choice when signed out, and an account that was not in the test list can open a preview. `WEB_PROJECTS` stays as the kill switch: unsetting it hides the Website option and pauses previews, while published sites stay up.
