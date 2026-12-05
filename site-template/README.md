# Site template

The Next.js project every AppxPrompt website starts from. A website's preview VM starts from a snapshot of this
folder with `node_modules` installed (`node scripts/build-site-template.mjs` in AppxPrompt builds it), and the
project's own files are written over it.

## Origin

Based on [Skolaczk/next-starter](https://github.com/Skolaczk/next-starter) (MIT, see `LICENSE-next-starter.md`) at
commit `4950c87771ff5dc72b8d24ffd1e4658494d25eba` (2026-11-29, "chore(package): update all of nextjs to version
16.4.6"). Dependency versions are the starter's, from its `package-lock.json`.

Adapted as the web-apps contract describes:

- `src/` is flattened to the root (`app/`, `components/`, `lib/`), and `styles/globals.css` lives at `app/globals.css`.
- Kept: Next.js 16, React 19, TypeScript, Tailwind 4, shadcn/ui (`components.json`, `lib/utils.ts`),
  `tw-animate-css`, Lucide, Zod, Biome, `@t3-oss/env-nextjs`, `next-themes` (`components/ui/theme-provider.tsx`).
  The starter's `env.mjs`, `lib/site-config.ts`, `lib/fonts.ts`, `app/sitemap.ts`, `app/robots.ts`, icons and
  favicons are gone: AppxPrompt generates a site's `lib/env.ts`, config, fonts, SEO files and icon from its plan.
- `@radix-ui/react-slot` is replaced by `radix-ui` (`npx shadcn@latest migrate radix`). Also installed:
  `react-day-picker`, `date-fns`, `server-only` and `stripe`. `lib/generated-site/packages.ts` in AppxPrompt lists
  exactly these dependencies as what a site may import.
- `next.config.ts` sends the security headers from `lib/security-headers.ts`, built from the generated
  `lib/site-hosts.json`. There's no `X-Frame-Options`: `frame-ancestors` lets AppxPrompt frame the preview.
- `biome.json` never formats the generated files. `vitest.config.ts` runs a site's own tests;
  `appx/vitest.kit.config.ts` (`npm run test:kit`) runs the UI kit's.
- Removed: next-intl (`proxy.ts`, `app/[locale]`, `i18n/`, `messages/`), next-auth and Drizzle (`lib/auth.ts`,
  `lib/schema.ts`, `drizzle/`), Stripe (`actions/`, `api/stripe/webhook`, `stripe-button`, `lib/stripe.ts`), Jest
  and Testing Library (replaced by Vitest), Playwright, husky, lint-staged, commitlint and the issue templates.
- `proxy.ts` is AppxPrompt's preview gate. `appx/` holds preview-only code, which is never published or exported:
  `launcher.mjs` starts `next dev` on 127.0.0.1 behind a front server on the public port that checks every request
  and websocket upgrade (`front-gate.mjs`), since `next dev` answers its dev endpoints before `proxy.ts` runs.
  `appx/package.json` only marks the folder as ES modules, so Node can load `preview-auth.ts` there.
- `app/layout.tsx` and `app/(marketing)/page.tsx` are minimal placeholders that a project's files replace.

## The design system

A site is drawn in one of six design directions (`lib/generated-site/directions.ts` and `palettes.ts` in
AppxPrompt): editorial, warm-organic, refined-luxury, bold-modern, calm-clinical and playful. A direction sets a
display and a text face (and an Arabic pair), a type-scale ratio, radius, shadow, motion timings and five themes.
None of it is written here: AppxPrompt generates `app/globals.css` (the tokens: colours, type scale, spacing,
radius, shadow, motion, light and dark) and `lib/fonts.ts` (`next/font/google`) from the site's plan, so a template
component only ever names tokens (`bg-surface`, `text-muted-foreground`, `font-display`, `ease-standard`,
`duration-(--default-transition-duration)`), never a colour, font or duration of its own. Every text colour is
checked at WCAG AA (4.5:1, accents 3:1) against every surface it can sit on, so components set text at full
strength: no `text-foreground/80` and the like, which falls below what was checked.

### The kit (`components/ui/`)

shadcn/ui (new-york, `radix-ui`) adapted to the tokens: accordion, badge, button, calendar (react-day-picker),
card, checkbox, dialog, field, image-placeholder, input, label, native-select, section-heading, separator, sheet,
skeleton, skip-link, textarea, theme-provider and theme-toggle (next-themes). Every control is a real `button`,
`a` or form element, at least 44 px, with the same focus ring (`ring-ring` offset on `ring-offset-background`), a
hover and a visibly different pressed state, and motion that `prefers-reduced-motion` turns off. Only logical
classes (`ms-*`, `ps-*`, `start-*`, `border-s`), so an Arabic site mirrors.

### The section library (`components/sections/`)

Headers (`site-header`: bar, centered, split, with `mobile-nav` on the kit's Sheet below the layout's breakpoint)
and footers (`site-footer`: columns, minimal); four heroes (`hero-split`, `hero-editorial`, `hero-media`,
`hero-statement`); `cta-band` (solid, split, quiet); content sections `feature-grid` (list, the default; cards;
numbered), `service-list`, `testimonials` (feature, grid), `pricing`, `faq`, `team` and `gallery`; and the two forms,
`booking-widget` and `contact-section`, which take an `onSubmit` and never save anything themselves. Each takes all
its copy and data through props, imports only the kit, `@/lib/utils` and the allowed packages, and sets its own
headings from a `headingLevel`, so a page keeps one `h1` (the hero's) and no skipped levels.
`lib/generated-site/sections.ts` in AppxPrompt is what the agent is told about each one.

### What a project's files hold

The project writes everything else, and some of that is generated from its plan rather than written by the agent:
`app/globals.css`, `app/layout.tsx`, `app/not-found.tsx`, `app/icon.svg`, `app/opengraph-image.tsx`,
`app/robots.ts`, `app/sitemap.ts`, the `layout`, `loading`, `error` and `not-found` files of the `(marketing)`,
`(app)` and `(admin)` route groups, `lib/env.ts`, `lib/fonts.ts`, `lib/site-config.ts`, `lib/site-hosts.json`,
`lib/types.ts`, `lib/schemas/`, `lib/backend/` and `server/http.ts` (`GENERATED_SITE_PATHS` in
`lib/generated-site/site-files.ts`). Agents can't edit those; the pages, the site's own components and its server
routes are theirs. The template's own files (`TEMPLATE_OWNED` in `lib/generated-site/files.ts`: the configs,
`proxy.ts`, `appx/`, `lib/utils.ts`, `lib/security-headers.ts`, the kit and the sections) are never replaced. Without
the generated files this folder doesn't build as a site: the kit and sections type-check and test on their own.

### Checking it with the sample site

`scripts/sample-site.mjs` in AppxPrompt writes the starter site (a five-page physiotherapy clinic,
`lib/generated-site/sample-site.ts`) into this folder and takes it out again:

- `node scripts/sample-site.mjs write <direction> [--theme <id>] [--mode dark] [--locale ar]` writes it, keeping
  what each file held before in `.sample-files.json`. Start `appx/launcher.mjs` on it to look at it.
- `node scripts/sample-site.mjs clean` puts every file back byte for byte and removes what it added.
- `node scripts/sample-site.mjs check` writes it in every direction and in Arabic, runs `tsc`, Biome and Vitest
  on each, then `next build` once (with `.next` set aside), and fails if any step does.

`scripts/build-site-template.mjs` refuses to snapshot while the sample is written, so clean first.
