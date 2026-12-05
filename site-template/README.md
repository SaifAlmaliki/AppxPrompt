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
