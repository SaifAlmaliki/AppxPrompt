// Writes a generated site's shell: lib/site-config.ts, the root layout, each route group's layout and
// loading, error and not-found boundaries, and the SEO files (sitemap, robots, share image, icon).
// Plan text only reaches code through `literal` (JSON) and only reaches the icon through `xml`.

import { SITE_UI_COPY } from "@/lib/generated-site/copy"
import { DIRECTION_SHELL, normalizeSiteDesign, resolveSiteTheme, type SiteTheme } from "@/lib/generated-site/directions"
import type { SiteFile } from "@/lib/generated-site/files"
import { SITE_BACKEND_COPY, SITE_SIGN_IN_PATH } from "@/lib/generated-site/generate/backend"
import {
  type PlannedPage,
  SITE_PAGE_PATH,
  type SiteContact,
  type SiteLocale,
  type SiteNavLink,
  type SitePlan,
} from "@/lib/site-protocol"

/** The site header's and footer's layouts (site-template/components/sections). */
export const HEADER_VARIANTS = ["bar", "centered", "split"] as const
export const FOOTER_VARIANTS = ["columns", "minimal"] as const
export type HeaderVariant = (typeof HEADER_VARIANTS)[number]
export type FooterVariant = (typeof FOOTER_VARIANTS)[number]

/** The most links each header layout shows on desktop, as site-header.tsx's HEADER_NAV_LIMITS. */
export const HEADER_NAV_LIMITS: Record<HeaderVariant, number> = { bar: 7, centered: 7, split: 5 }

/** A JS literal for any JSON value. U+2028/U+2029 are escaped so older parsers read it the same. */
function literal(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`)
}

function list(values: string[]): string {
  return `[${values.map((value) => literal(value)).join(", ")}]`
}

function xml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function text(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function siteLocale(plan: SitePlan): SiteLocale {
  return plan.locale === "ar" ? "ar" : "en"
}

function navLinks(value: unknown): SiteNavLink[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((link): link is SiteNavLink => typeof link?.label === "string" && typeof link?.path === "string")
    .map((link) => ({ label: link.label, path: link.path }))
}

function oneOf<T extends string>(options: readonly T[], value: unknown, fallback: T): T {
  return options.find((option) => option === value) ?? fallback
}

function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

/** The plan's contact details that are set, or null when none are. */
function contactOf(value: unknown): SiteContact | null {
  if (typeof value !== "object" || value === null) return null
  const { address, phone, email, hours } = value as Record<string, unknown>
  const contact: SiteContact = {}
  if (filled(address)) contact.address = address
  if (filled(phone)) contact.phone = phone
  if (filled(email)) contact.email = email
  const lines = Array.isArray(hours) ? hours.filter(filled) : []
  if (lines.length > 0) contact.hours = lines
  return Object.keys(contact).length > 0 ? contact : null
}

type Shell = {
  locale: SiteLocale
  direction: SitePlan["design"]["direction"]
  header: SiteNavLink[]
  footer: SiteNavLink[]
  signIn: boolean
  headerVariant: HeaderVariant
  footerVariant: FooterVariant
  contact: SiteContact | null
  paired: boolean
  defaultMode: "light" | "dark"
  darkOnly: boolean
  /** The theme the site opens in. */
  theme: SiteTheme
  hasTagline: boolean
}

function shellOf(plan: SitePlan): Shell {
  const design = normalizeSiteDesign(plan.design)
  const { light, dark, defaultMode, paired } = resolveSiteTheme(design)
  const navigation = plan.navigation ?? { header: [], footer: [], signIn: false }
  const shell = DIRECTION_SHELL[design.direction]
  return {
    locale: siteLocale(plan),
    direction: design.direction,
    header: navLinks(navigation.header),
    footer: navLinks(navigation.footer),
    signIn: navigation.signIn === true,
    headerVariant: oneOf(HEADER_VARIANTS, navigation.headerVariant, shell.header),
    footerVariant: oneOf(FOOTER_VARIANTS, navigation.footerVariant, shell.footer),
    contact: contactOf(plan.contact),
    paired,
    defaultMode,
    darkOnly: !paired && defaultMode === "dark",
    theme: (defaultMode === "dark" ? (dark ?? light) : (light ?? dark))!,
    hasTagline: text(plan.tagline).trim() !== "",
  }
}

/** The content of lib/site-config.ts. Client-safe: it imports nothing, so client components can read it. */
export function siteConfigFile(plan: SitePlan): string {
  const shell = shellOf(plan)
  const config = {
    name: text(plan.siteName),
    tagline: text(plan.tagline),
    description: text(plan.summary),
    locale: shell.locale,
    dir: shell.locale === "ar" ? "rtl" : "ltr",
    navigation: { header: shell.header, footer: shell.footer, signIn: shell.signIn },
    header: { variant: shell.headerVariant },
    footer: { variant: shell.footerVariant },
    ...(shell.contact ? { contact: shell.contact } : {}),
    themeToggle: shell.paired,
    ui: SITE_UI_COPY[shell.locale],
  }
  return `// The site's name, navigation and interface copy, shared by the layouts and pages.

export const siteConfig = ${literal(config, 2)} as const;

export type SiteConfig = typeof siteConfig;
`
}

// An empty `as const` list is `readonly []`, whose items are `never`, so it isn't mapped.
function linksProp(links: SiteNavLink[], list: "header" | "footer"): string {
  return links.length > 0
    ? `links={siteConfig.navigation.${list}.map((link) => ({ label: link.label, href: link.path }))}`
    : "links={[]}"
}

const MAIN = `<main id="main" tabIndex={-1} className="flex-1 outline-none">
        {children}
      </main>`

function siteHeader(shell: Shell): string {
  const cta = shell.header.findIndex((link) => /^\/(?:book(?:ings?)?|contact)(?:[-/]|$)/.test(link.path))
  const props = [
    "siteName={siteConfig.name}",
    linksProp(shell.header, "header"),
    ...(cta >= 0
      ? [`cta={{ label: siteConfig.navigation.header[${cta}].label, href: siteConfig.navigation.header[${cta}].path }}`]
      : []),
    ...(shell.signIn ? [`signIn={{ label: siteConfig.ui.signIn, href: "${SITE_SIGN_IN_PATH}" }}`] : []),
    "variant={siteConfig.header.variant}",
    "themeToggle={siteConfig.themeToggle}",
    "labels={{\n          menu: siteConfig.ui.menu,\n          closeMenu: siteConfig.ui.closeMenu,\n          primaryNav: siteConfig.ui.primaryNav,\n          theme: siteConfig.ui.theme,\n        }}",
  ]
  return `<SiteHeader\n        ${props.join("\n        ")}\n      />`
}

function siteFooter(shell: Shell): string {
  const props = [
    "siteName={siteConfig.name}",
    ...(shell.hasTagline ? ["tagline={siteConfig.tagline}"] : []),
    linksProp(shell.footer, "footer"),
    // An `as const` list is readonly and the footer's `hours` isn't, so it's copied.
    ...(shell.contact
      ? [
          shell.contact.hours
            ? "contact={{ ...siteConfig.contact, hours: [...siteConfig.contact.hours] }}"
            : "contact={siteConfig.contact}",
        ]
      : []),
    "variant={siteConfig.footer.variant}",
    "labels={{ footerNav: siteConfig.ui.footerNav }}",
  ]
  return `<SiteFooter\n        ${props.join("\n        ")}\n      />`
}

const SECTION_IMPORTS = `import { SiteFooter } from "@/components/sections/site-footer";
import { SiteHeader } from "@/components/sections/site-header";`

function rootLayout(shell: Shell): string {
  const html = [
    `lang=${literal(shell.locale)}`,
    `dir=${literal(shell.locale === "ar" ? "rtl" : "ltr")}`,
    `className={${shell.darkOnly ? 'cn(fonts, "dark")' : "cn(fonts)"}}`,
    `data-direction=${literal(shell.direction)}`,
    ...(shell.paired ? ["suppressHydrationWarning"] : []),
  ]
  const content = shell.paired
    ? `<ThemeProvider attribute="class" defaultTheme=${literal(shell.defaultMode)} enableSystem={false} disableTransitionOnChange>
          {children}
        </ThemeProvider>`
    : "{children}"
  return `import "./globals.css";

import type { Metadata } from "next";
import type { ReactNode } from "react";

import { SkipLink } from "@/components/ui/skip-link";
${shell.paired ? 'import { ThemeProvider } from "@/components/ui/theme-provider";\n' : ""}import { env } from "@/lib/env";
import { fonts } from "@/lib/fonts";
import { siteConfig } from "@/lib/site-config";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  metadataBase: new URL(env.SITE_URL),
  title: { default: siteConfig.name, template: "%s | " + siteConfig.name },
  description: siteConfig.description,
  openGraph: { siteName: siteConfig.name, type: "website", locale: ${literal(shell.locale === "ar" ? "ar_AR" : "en_US")} },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html ${html.join(" ")}>
      <body className="flex min-h-dvh flex-col">
        <SkipLink href="#main">{siteConfig.ui.skipToContent}</SkipLink>
        ${content}
      </body>
    </html>
  );
}
`
}

function siteLayout(shell: Shell, name: string): string {
  return `import type { ReactNode } from "react";

${SECTION_IMPORTS}
import { siteConfig } from "@/lib/site-config";

export default function ${name}({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <>
      ${siteHeader(shell)}
      ${MAIN}
      ${siteFooter(shell)}
    </>
  );
}
`
}

function adminLayout(shell: Shell): string {
  const copy = SITE_BACKEND_COPY[shell.locale]
  return `import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { siteConfig } from "@/lib/site-config";
import { isOwnerSession } from "@/server/owner";

// This gate is presentation only: a page under app/(admin)/ still renders for whoever asks, so admin pages never
// read data themselves. Their data comes from the routes under app/api/appx/, and each of those checks
// requireOwner, which is what keeps it private.

const OWNER_ONLY_TITLE = ${literal(copy.ownerOnlyTitle)};
const OWNER_ONLY_BODY = ${literal(copy.ownerOnlyBody)};

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function AdminLayout({ children }: Readonly<{ children: ReactNode }>) {
  const owner = await isOwnerSession();
  return (
    <>
      <header className="border-border border-b bg-surface">
        <div className="container flex min-h-14 items-center justify-between gap-4">
          <Link href="/" className="inline-flex min-h-11 items-center font-display text-foreground text-lg">
            {siteConfig.name}
          </Link>
          <span className="text-muted-foreground text-sm">{siteConfig.ui.admin}</span>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="flex-1 outline-none">
        {owner ? (
          children
        ) : (
          <section className="mx-auto flex max-w-md flex-col gap-3 px-4 py-16 text-center">
            <h1 className="font-display text-foreground text-title">{OWNER_ONLY_TITLE}</h1>
            <p className="text-muted-foreground">{OWNER_ONLY_BODY}</p>
          </section>
        )}
      </main>
    </>
  );
}
`
}

const LOADING_BODY: Record<"marketing" | "app" | "admin", string> = {
  marketing: `<div className="flex flex-col gap-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-12 w-full max-w-xl" />
        <Skeleton className="h-5 w-full max-w-prose" />
        <Skeleton className="h-5 w-4/5 max-w-prose" />
      </div>
      <div className="grid gap-6 md:grid-cols-3">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>`,
  app: `<Skeleton className="h-9 w-full max-w-sm" />
      <div className="flex flex-col gap-3">
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
        <Skeleton className="h-20" />
      </div>`,
  admin: `<div className="flex items-center justify-between gap-4">
        <Skeleton className="h-9 w-full max-w-xs" />
        <Skeleton className="h-11 w-28" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>`,
}

function loadingFile(kind: PlannedPage["kind"]): string {
  return `import { Skeleton } from "@/components/ui/skeleton";
import { siteConfig } from "@/lib/site-config";

export default function Loading() {
  return (
    <div aria-busy="true" className="container flex flex-col gap-10 py-16 md:py-24">
      <span className="sr-only" role="status">{siteConfig.ui.loading}</span>
      ${LOADING_BODY[kind]}
    </div>
  );
}
`
}

const ERROR_FILE = `"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { siteConfig } from "@/lib/site-config";

export default function SegmentError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <section className="container flex flex-col items-start gap-4 py-16 md:py-24">
      <h1 className="text-title">{siteConfig.ui.errorTitle}</h1>
      <p className="max-w-prose text-muted-foreground">{siteConfig.ui.errorText}</p>
      <Button onClick={() => retry()}>{siteConfig.ui.tryAgain}</Button>
    </section>
  );
}
`

const NOT_FOUND_SECTION = `<section className="container flex flex-col items-start gap-4 py-16 md:py-24">
      <h1 className="text-title">{siteConfig.ui.notFoundTitle}</h1>
      <p className="max-w-prose text-muted-foreground">{siteConfig.ui.notFoundText}</p>
      <Link href="/" className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4">
        {siteConfig.ui.backHome}
      </Link>
    </section>`

const NOT_FOUND_FILE = `import Link from "next/link";

import { siteConfig } from "@/lib/site-config";

export default function NotFound() {
  return (
    ${NOT_FOUND_SECTION}
  );
}
`

function rootNotFound(shell: Shell): string {
  return `import Link from "next/link";

${SECTION_IMPORTS}
import { siteConfig } from "@/lib/site-config";

export default function NotFound() {
  return (
    <>
      ${siteHeader(shell)}
      <main id="main" tabIndex={-1} className="flex-1 outline-none">
        ${NOT_FOUND_SECTION.replaceAll("\n", "\n    ")}
      </main>
      ${siteFooter(shell)}
    </>
  );
}
`
}

function validPages(plan: SitePlan): PlannedPage[] {
  return (Array.isArray(plan.pages) ? plan.pages : []).filter(
    (page) => typeof page?.path === "string" && SITE_PAGE_PATH.test(page.path),
  )
}

/** Every public marketing or app page without a `[param]`: a public booking or shop page is one people search for. */
function sitemapPaths(plan: SitePlan): string[] {
  const paths = validPages(plan)
    .filter((page) => (page.kind === "marketing" || page.kind === "app") && page.access === "public" && !page.path.includes("["))
    .map((page) => page.path)
  return [...new Set(paths)]
}

/**
 * Robots rules for the non-public pages. A rule matches every URL it's a string prefix of (RFC 9309), so
 * `/members` would also hide `/membership`. Each page gets its shortest leading segments that no public URL
 * starts with; when even its full path is the start of a public URL, an end-anchored `<path>$` rule and a `<path>?`
 * rule for the page with a query string.
 */
function disallowedPaths(plan: SitePlan): string[] {
  const pages = validPages(plan)
  // A public `/blog/[slug]` is every URL starting `/blog/`.
  const publicUrls = pages
    .filter((page) => page.access === "public")
    .map((page) => {
      const param = page.path.indexOf("[")
      return param < 0 ? { fixed: page.path, open: false } : { fixed: page.path.slice(0, param), open: true }
    })
  const hidesPublicUrl = (rule: string) =>
    publicUrls.some(({ fixed, open }) => fixed.startsWith(rule) || (open && rule.startsWith(fixed)))
  const rules = new Set<string>()
  for (const page of pages) {
    if (page.access === "public" || page.path === "/") continue
    const segments = page.path.split("/").slice(1)
    let ruled = false
    let fixed = true
    for (let n = 1; n <= segments.length && !ruled; n++) {
      if (segments[n - 1].startsWith("[")) {
        // `/members/[id]` next to a public `/membership` can still be `/members/`.
        const folder = `/${segments.slice(0, n - 1).join("/")}/`
        if (n > 1 && !hidesPublicUrl(folder)) {
          rules.add(folder)
          ruled = true
        }
        fixed = false
        break
      }
      const prefix = `/${segments.slice(0, n).join("/")}`
      if (!hidesPublicUrl(prefix)) {
        rules.add(prefix)
        ruled = true
      }
    }
    if (!ruled && fixed && !publicUrls.some((url) => !url.open && url.fixed === page.path)) {
      // `$` ends the match, so the same page with a query string needs a rule of its own.
      rules.add(`${page.path}$`)
      rules.add(`${page.path}?`)
    }
  }
  // A rule inside another unanchored rule adds nothing.
  const covered = (rule: string) =>
    [...rules].some((other) => other !== rule && !other.endsWith("$") && rule.startsWith(other))
  return [...rules].filter((rule) => !covered(rule)).sort()
}

const SITE_URL_BASE = `const base = env.SITE_URL.replace(/\\/+$/, "");`

function sitemapFile(plan: SitePlan): string {
  return `import type { MetadataRoute } from "next";

import { env } from "@/lib/env";

const PATHS: readonly string[] = ${list(sitemapPaths(plan))};

export default function sitemap(): MetadataRoute.Sitemap {
  ${SITE_URL_BASE}
  return PATHS.map((path) => ({ url: base + path }));
}
`
}

function robotsFile(plan: SitePlan): string {
  const disallow = disallowedPaths(plan)
  const rules =
    disallow.length > 0 ? `{ userAgent: "*", allow: "/", disallow: ${list(disallow)} }` : `{ userAgent: "*", allow: "/" }`
  return `import type { MetadataRoute } from "next";

import { env } from "@/lib/env";

export default function robots(): MetadataRoute.Robots {
  ${SITE_URL_BASE}
  return {
    rules: ${rules},
    sitemap: base + "/sitemap.xml",
  };
}
`
}

// next/og's default font draws Latin text only: no other script, and no emoji.
const LATIN_OR_COMMON = /^[\p{Script=Latin}\p{Script=Common}]*$/u
const EMOJI = /\p{Extended_Pictographic}/u

/** Whether the share image's default font can draw `value`. */
function drawable(value: unknown): boolean {
  const normalized = text(value).normalize("NFC")
  return LATIN_OR_COMMON.test(normalized) && !EMOJI.test(normalized)
}

function openGraphImage(plan: SitePlan, shell: Shell): string {
  const c = (token: keyof SiteTheme["colors"]) => literal(shell.theme.colors[token])
  // The default share-image font has no Arabic glyphs, so an Arabic site's image is colour alone, as is one whose
  // name or tagline holds anything else the font can't draw.
  const body =
    shell.locale === "ar" || !drawable(plan.siteName) || !drawable(plan.tagline)
      ? `<div
        style={{
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          width: "100%",
          height: "100%",
          padding: 80,
          backgroundColor: ${c("background")},
        }}
      >
        <div style={{ display: "flex", width: 560, height: 360, borderRadius: 32, backgroundColor: ${c("primary")} }} />
        <div style={{ display: "flex", width: 240, height: 240, borderRadius: 9999, backgroundColor: ${c("accent")} }} />
      </div>`
      : `<div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: "100%",
          height: "100%",
          padding: 80,
          backgroundColor: ${c("background")},
          color: ${c("foreground")},
        }}
      >
        <div style={{ display: "flex", width: 96, height: 12, backgroundColor: ${c("primary")} }} />
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 88, fontWeight: 700, lineHeight: 1.05 }}>{siteConfig.name}</div>
          <div style={{ display: "flex", marginTop: 28, fontSize: 40, lineHeight: 1.3, color: ${c("muted-foreground")} }}>
            {siteConfig.tagline}
          </div>
        </div>
        <div style={{ display: "flex", width: "100%", height: 12, backgroundColor: ${c("accent")} }} />
      </div>`
  return `import { ImageResponse } from "next/og";

import { siteConfig } from "@/lib/site-config";

export const alt = siteConfig.name;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      ${body}
    ),
    { ...size },
  );
}
`
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

/** The site name's first visible character, upper-cased when that stays one character. */
function initial(name: string): string | null {
  for (const { segment } of graphemes.segment(name)) {
    if (!/^[\p{L}\p{N}\p{S}\p{P}]/u.test(segment)) continue
    const upper = segment.toUpperCase()
    return [...graphemes.segment(upper)].length === 1 ? upper : segment
  }
  return null
}

function iconSvg(plan: SitePlan, shell: Shell): string {
  const { primary, "primary-foreground": foreground } = shell.theme.colors
  const letter = initial(text(plan.siteName))
  const label = letter
    ? `<text x="32" y="34" text-anchor="middle" dominant-baseline="central" font-family="ui-sans-serif, system-ui, sans-serif" font-size="34" font-weight="700" fill="${xml(foreground)}">${xml(letter)}</text>`
    : ""
  const name = text(plan.siteName).trim()
  // Named for anything that shows the file on its own; a site with no name gets a purely decorative icon.
  const named = name ? `><title>${xml(name)}</title>` : ` aria-hidden="true">`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"${named}<rect width="64" height="64" rx="14" fill="${xml(primary)}"/>${label}</svg>\n`
}

/** The shell's files, in no particular order. Every one is the same for the same plan. */
export function siteShellFiles(plan: SitePlan): SiteFile[] {
  const shell = shellOf(plan)
  const groups = [
    { kind: "marketing", group: "(marketing)" },
    { kind: "app", group: "(app)" },
    { kind: "admin", group: "(admin)" },
  ] as const
  return [
    { path: "app/layout.tsx", content: rootLayout(shell) },
    { path: "app/not-found.tsx", content: rootNotFound(shell) },
    { path: "app/(marketing)/layout.tsx", content: siteLayout(shell, "MarketingLayout") },
    { path: "app/(app)/layout.tsx", content: siteLayout(shell, "AppLayout") },
    { path: "app/(admin)/layout.tsx", content: adminLayout(shell) },
    ...groups.flatMap(({ kind, group }) => [
      { path: `app/${group}/loading.tsx`, content: loadingFile(kind) },
      { path: `app/${group}/error.tsx`, content: ERROR_FILE },
      { path: `app/${group}/not-found.tsx`, content: NOT_FOUND_FILE },
    ]),
    { path: "app/sitemap.ts", content: sitemapFile(plan) },
    { path: "app/robots.ts", content: robotsFile(plan) },
    { path: "app/opengraph-image.tsx", content: openGraphImage(plan, shell) },
    { path: "app/icon.svg", content: iconSvg(plan, shell) },
  ]
}
