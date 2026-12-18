import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    agentUpgrade: "security",
  },
  // Dev only: lets the app be opened through an ngrok tunnel (see JOBS_PUBLIC_URL).
  allowedDevOrigins: ["*.ngrok-free.app", "*.ngrok-free.dev"],
  // The sandbox runner reads this file at runtime, and publishing a website reads the site template
  // (lib/generated-site/template-files.ts), so the trace has to ship them with their routes.
  outputFileTracingIncludes: {
    // Keys are picomatch route globs, and `[` is a glob character, so the dynamic segments are `*` and `**`.
    "/api/apps/*/server/**": ["./sandbox-runtime/dist/server.mjs"],
    // The template's root files by type and the folders a published site is built from, named one by one: a broader
    // glob (site-template/**/*, site-template/*, or an extglob leaving node_modules out) brings in its node_modules,
    // ~30k files, and the excludes below don't match on Windows builds. tests/publish/site/tracing.test.ts fails
    // when a published template file isn't covered here.
    "/api/jobs/site-publish": [
      "./site-template/*.json",
      "./site-template/*.ts",
      "./site-template/*.mjs",
      "./site-template/*.md",
      "./site-template/.gitignore",
      "./site-template/.gitattributes",
      "./site-template/app/**/*",
      "./site-template/components/**/*",
      "./site-template/lib/**/*",
    ],
  },
  // The template's local installs, builds and tool output, which template-files.ts skips too (isTemplateLeftover).
  outputFileTracingExcludes: {
    "/api/jobs/site-publish": [
      "./site-template/node_modules/**",
      "./site-template/**/node_modules/**",
      "./site-template/.next*/**",
      "./site-template/.git/**",
      "./site-template/.vercel/**",
      "./site-template/.superpowers/**",
      "./site-template/coverage/**",
      "./site-template/test-results/**",
      "./site-template/out/**",
      "./site-template/build/**",
      "./site-template/playwright-report/**",
      "./site-template/blob-report/**",
      "./site-template/playwright/.cache/**",
      "./site-template/.pnp*",
      "./site-template/.pnp*/**",
      "./site-template/**/.idea/**",
      "./site-template/**/.DS_Store",
      "./site-template/**/.env*",
      "./site-template/**/*.pem",
      "./site-template/**/*.log",
      "./site-template/**/*.log.*",
      "./site-template/**/*.tsbuildinfo",
      "./site-template/**/robots.txt",
      "./site-template/**/sitemap.xml",
      "./site-template/**/sitemap-*.xml",
      "./site-template/next-env.d.ts",
      "./site-template/AGENTS.md",
      "./site-template/CLAUDE.md",
      "./site-template/.sample-files.json",
    ],
  },
  async headers() {
    return [
      {
        source: "/media/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      },
    ]
  },
};

export default withSentryConfig(withNextIntl(nextConfig), {
  org: "resynox",
  project: "appxprompt",
  // This org lives in the EU region.
  sentryUrl: "https://de.sentry.io",

  // Only print logs for uploading source maps in CI.
  silent: !process.env.CI,

  authToken: process.env.SENTRY_AUTH_TOKEN,
  widenClientFileUpload: true,
});
