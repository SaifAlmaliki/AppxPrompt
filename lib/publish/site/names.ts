// The address a published website lives at: `<name>.<sites domain>`.

import { randomInt } from "node:crypto"

export const RESERVED_SITE_NAMES: ReadonlySet<string> = new Set([
  // The spec's list
  "www", "app", "api", "auth", "admin", "mail", "docs", "status", "support", "billing", "cdn", "assets", "preview",
  // AppxPrompt pages
  "blog", "help", "dashboard", "account", "accounts", "login", "signin", "signup", "sso", "oauth", "id",
  // Assets and services
  "static", "media", "files", "img", "images", "ws", "webhooks", "jobs", "sandbox", "sites", "site",
  // Environments
  "dev", "staging", "test", "beta",
  // Mail and DNS
  "smtp", "imap", "pop", "ftp", "ns1", "ns2", "mx", "email", "autodiscover", "autoconfig", "mta-sts", "webmail", "cpanel",
  // Policy and company pages
  "security", "abuse", "legal", "privacy", "terms", "about", "pricing", "store", "shop", "pay", "payments", "checkout",
  "careers", "news", "community", "forum",
  // Developer and system
  "developer", "developers", "console", "portal", "my", "me", "root", "system", "internal", "git", "github",
  // Companies we run on
  "cloudhike", "vercel",
])

/** 3 to 40 lowercase letters, digits and hyphens, starting and ending with a letter or digit. */
export const SITE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/

const SUFFIX_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"
const SLUG_MAX = 30

export function normalizeSiteName(raw: string): string {
  return raw.trim().toLowerCase()
}

/** Why `name` can't be a site's address, or null when it can. `--` also rules out punycode (`xn--`). */
export function siteNameProblem(name: string): "invalid" | "reserved" | null {
  if (!SITE_NAME_PATTERN.test(name) || name.includes("--") || name.includes("appxprompt")) return "invalid"
  if (RESERVED_SITE_NAMES.has(name)) return "reserved"
  return null
}

export function isValidSiteName(name: string): boolean {
  return siteNameProblem(name) === null
}

/** 4 characters with no look-alikes (no l, o, 0 or 1). */
export function randomSuffix(): string {
  let suffix = ""
  for (let i = 0; i < 4; i++) suffix += SUFFIX_ALPHABET[randomInt(SUFFIX_ALPHABET.length)]
  return suffix
}

/**
 * A first address for a site called `siteName`: its Latin letters and digits, then a random suffix. The suffix makes
 * it never exactly a reserved name, and the slug is at most 30 characters with no hyphen at either end.
 */
export function siteNameFor(siteName: string, random: () => string = randomSuffix): string {
  const slug = siteName
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/^-+|-+$/g, "")
  return `${!slug || slug.includes("appxprompt") ? "site" : slug}-${random()}`
}
