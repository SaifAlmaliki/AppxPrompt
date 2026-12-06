// The npm packages a generated site may import. They're exactly the site template's dependencies.

export const SITE_ALLOWED_PACKAGES = [
  "@t3-oss/env-nextjs",
  "class-variance-authority",
  "clsx",
  "date-fns",
  "lucide-react",
  "next",
  "next-themes",
  "radix-ui",
  "react",
  "react-day-picker",
  "react-dom",
  "server-only",
  "stripe",
  "tailwind-merge",
  "zod",
] as const

/** Packages only a site's tests may import. */
export const SITE_TEST_PACKAGES = ["vitest"] as const

/**
 * The template's dev tools: its devDependencies. None of them can be imported, apart from SITE_TEST_PACKAGES in a
 * test; `isAllowedSiteImport` already refuses them, so this only words the message.
 */
export const SITE_TOOLING_PACKAGES: readonly string[] = [
  "@biomejs/biome",
  "@tailwindcss/postcss",
  "@types/node",
  "@types/react",
  "@types/react-dom",
  "happy-dom",
  "tailwindcss",
  "tw-animate-css",
  "typescript",
  "vitest",
]

const SUBPATH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/

/**
 * Whether `specifier` names an allowed package or a subpath of one (`next/link`, `react-dom/server`, `zod/v4`).
 * Relative and `@/` imports are false: they're the site's own files, which are judged elsewhere.
 */
export function isAllowedSiteImport(specifier: string, opts?: { test?: boolean }): boolean {
  if (typeof specifier !== "string") return false
  const packages: readonly string[] = opts?.test ? [...SITE_ALLOWED_PACKAGES, ...SITE_TEST_PACKAGES] : SITE_ALLOWED_PACKAGES
  return packages.some((name) => {
    if (specifier === name) return true
    if (!specifier.startsWith(`${name}/`)) return false
    return specifier
      .slice(name.length + 1)
      .split("/")
      .every((segment) => SUBPATH_SEGMENT.test(segment))
  })
}
