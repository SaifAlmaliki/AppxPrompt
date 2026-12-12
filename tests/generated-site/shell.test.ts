import { readFileSync } from "node:fs"
import { createElement, type ReactElement, type ReactNode } from "react"
import * as React from "react"
import * as jsxRuntime from "react/jsx-runtime"
import { renderToStaticMarkup } from "react-dom/server"
import * as zodModule from "zod"
import { describe, expect, it } from "vitest"

import { SITE_UI_COPY } from "@/lib/generated-site/copy"
import { DESIGN_DIRECTIONS, DIRECTION_SHELL } from "@/lib/generated-site/directions"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteEnvFile } from "@/lib/generated-site/generate/server"
import {
  FOOTER_VARIANTS,
  HEADER_NAV_LIMITS,
  HEADER_VARIANTS,
  siteConfigFile,
  siteShellFiles,
} from "@/lib/generated-site/generate/shell"
import type { SitePlan } from "@/lib/site-protocol"

import { loadSiteModule } from "./load"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const plan = SITE_PLAN_FIXTURE
const GROUPS = ["(marketing)", "(app)", "(admin)"] as const

// Stand-ins for the kit and sections (Tasks 8–9), recording the props the shell passes them.
const STUBS: SiteFile[] = [
  {
    path: "components/sections/site-header.tsx",
    content: `export function SiteHeader(props) { record("header", props); return <header>{props.siteName}</header>; }`,
  },
  {
    path: "components/sections/site-footer.tsx",
    content: `export function SiteFooter(props) { record("footer", props); return <footer>{props.siteName}</footer>; }`,
  },
  { path: "components/ui/skeleton.tsx", content: `export function Skeleton(props) { return <div data-skeleton="" className={props.className} />; }` },
  {
    path: "components/ui/button.tsx",
    content: `export function Button(props) { record("button", props); return <button type="button">{props.children}</button>; }`,
  },
]

function LinkStub(props: { href: string; className?: string; children?: ReactNode }) {
  return createElement("a", { href: props.href, className: props.className }, props.children)
}

const SITE_URL = "https://harbour.example"

function load(sitePlan: SitePlan, path: string, siteUrl = SITE_URL) {
  const recorded: Record<string, Record<string, unknown>> = {}
  const files = [
    ...siteShellFiles(sitePlan),
    { path: "lib/site-config.ts", content: siteConfigFile(sitePlan) },
    { path: "lib/env.ts", content: siteEnvFile() },
    ...STUBS,
  ]
  const exports = loadSiteModule(
    files,
    path,
    {
      react: React,
      "react/jsx-runtime": jsxRuntime,
      "next/link": { __esModule: true, default: LinkStub },
      "next/og": { ImageResponse: class { constructor(public element: ReactElement, public options: unknown) {} } },
      "server-only": {},
      "@t3-oss/env-nextjs": { createEnv: () => ({ SITE_URL: siteUrl }) },
      zod: zodModule,
      "@/server/owner": { isOwnerSession: async () => true },
    },
    { record: (name: string, props: Record<string, unknown>) => (recorded[name] = props) },
  )
  return { exports, recorded }
}

function render(sitePlan: SitePlan, path: string, props: Record<string, unknown> = {}) {
  const { exports, recorded } = load(sitePlan, path)
  const html = renderToStaticMarkup(createElement(exports.default, props))
  return { html, recorded, exports }
}

function file(files: SiteFile[], path: string): string {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

function config(sitePlan: SitePlan) {
  return loadSiteModule([{ path: "lib/site-config.ts", content: siteConfigFile(sitePlan) }], "lib/site-config.ts", {}).siteConfig
}

/** The paths the generated sitemap lists. */
function sitemapOf(sitePlan: SitePlan): string[] {
  return load(sitePlan, "app/sitemap.ts").exports.default().map((entry: { url: string }) => entry.url.slice(SITE_URL.length))
}

const withContact: SitePlan = { ...plan, contact: { phone: "0131 496 0000" } }

describe("siteConfigFile", () => {
  it("holds the plan's text, navigation, shell variants and interface copy", () => {
    expect(config(plan)).toEqual({
      name: "Harbour Physio",
      tagline: "Sports and spinal physiotherapy in Leith",
      description: "A physiotherapy clinic's site with its treatments and online booking.",
      locale: "en",
      dir: "ltr",
      navigation: { header: plan.navigation.header, footer: plan.navigation.footer, signIn: true },
      header: { variant: DIRECTION_SHELL["calm-clinical"].header },
      footer: { variant: DIRECTION_SHELL["calm-clinical"].footer },
      themeToggle: true,
      ui: SITE_UI_COPY.en,
    })
    expect(siteConfigFile(plan)).not.toMatch(/lib\/env|import /)
    expect(siteConfigFile(plan)).toContain("as const")
  })

  it("follows the locale and the plan's chosen header and footer", () => {
    const ar = config({ ...plan, locale: "ar" })
    expect(ar.dir).toBe("rtl")
    expect(ar.locale).toBe("ar")
    expect(ar.ui).toEqual(SITE_UI_COPY.ar)
    const chosen = config({ ...plan, navigation: { ...plan.navigation, headerVariant: "split", footerVariant: "minimal" } })
    expect(chosen.header.variant).toBe("split")
    expect(chosen.footer.variant).toBe("minimal")
    const unknown = config({ ...plan, navigation: { ...plan.navigation, headerVariant: "mega", footerVariant: "huge" } })
    expect(unknown.header.variant).toBe("bar")
    expect(unknown.footer.variant).toBe("columns")
  })

  it("holds the plan's contact details, only the ones it has", () => {
    expect(config(plan)).not.toHaveProperty("contact")
    expect(config({ ...plan, contact: { phone: "0131 496 0000" } }).contact).toEqual({ phone: "0131 496 0000" })
    const full = { address: "12 Shore St", phone: "0131 496 0000", email: "hello@harbour.example", hours: ["Mon–Fri 8–6"] }
    expect(config({ ...plan, contact: full }).contact).toEqual(full)
    expect(config({ ...plan, contact: { address: "", hours: [] } })).not.toHaveProperty("contact")
    expect(config({ ...plan, contact: { address: "</script>\u2028" } }).contact).toEqual({ address: "</script>\u2028" })
    expect(siteConfigFile({ ...plan, contact: { address: "a\u2028b" } })).toContain("a\\u2028b")
  })

  it("only offers a theme toggle for paired themes", () => {
    expect(config({ ...plan, design: { direction: "editorial", themeId: "gazette", mode: "light" } }).themeToggle).toBe(false)
  })
})

describe("app/layout.tsx", () => {
  const layout = file(siteShellFiles(plan), "app/layout.tsx")

  it("imports the stylesheet, fonts, config, env and cn", () => {
    expect(layout).toMatch(/^import "\.\/globals\.css";/)
    for (const line of [
      'import { fonts } from "@/lib/fonts";',
      'import { siteConfig } from "@/lib/site-config";',
      'import { env } from "@/lib/env";',
      'import { cn } from "@/lib/utils";',
      'import { SkipLink } from "@/components/ui/skip-link";',
      'import { ThemeProvider } from "@/components/ui/theme-provider";',
    ])
      expect(layout).toContain(line)
  })

  it("sets the site's metadata", () => {
    expect(layout).toContain("export const metadata: Metadata = {")
    expect(layout).toContain("metadataBase: new URL(env.SITE_URL),")
    expect(layout).toContain('title: { default: siteConfig.name, template: "%s | " + siteConfig.name },')
    expect(layout).toContain("description: siteConfig.description,")
    expect(layout).toContain('openGraph: { siteName: siteConfig.name, type: "website", locale: "en_US" },')
    expect(layout).toContain('twitter: { card: "summary_large_image" },')
    expect(file(siteShellFiles({ ...plan, locale: "ar" }), "app/layout.tsx")).toContain('locale: "ar_AR"')
  })

  it("renders html with lang, dir, fonts and the direction, and a theme provider for paired themes", () => {
    expect(layout).toContain(
      '<html lang="en" dir="ltr" className={cn(fonts)} data-direction="calm-clinical" suppressHydrationWarning>',
    )
    expect(layout).toMatch(/<body[^>]*>\s*<SkipLink href="#main">\{siteConfig\.ui\.skipToContent\}<\/SkipLink>\s*<ThemeProvider/)
    expect(layout).toContain(
      '<ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>',
    )
    const dark = file(siteShellFiles({ ...plan, design: { direction: "calm-clinical", themeId: "night-shift", mode: "dark" } }), "app/layout.tsx")
    expect(dark).toContain('defaultTheme="dark"')
    expect(dark).toContain("className={cn(fonts)}")
    const unpaired = file(siteShellFiles({ ...plan, design: { direction: "editorial", themeId: "gazette", mode: "light" } }), "app/layout.tsx")
    expect(unpaired).not.toContain("ThemeProvider")
    expect(unpaired).not.toContain("suppressHydrationWarning")
    expect(unpaired).toContain('data-direction="editorial"')
    expect(file(siteShellFiles({ ...plan, locale: "ar" }), "app/layout.tsx")).toContain('<html lang="ar" dir="rtl"')
  })
})

describe("route-group layouts", () => {
  it("wraps marketing and app pages in the site's header and footer", () => {
    for (const group of ["(marketing)", "(app)"]) {
      const { html, recorded } = render(plan, `app/${group}/layout.tsx`, { children: "PAGE" })
      expect(html).toBe('<header>Harbour Physio</header><main id="main" tabindex="-1" class="flex-1 outline-none">PAGE</main><footer>Harbour Physio</footer>')
      expect(recorded.header).toEqual({
        siteName: "Harbour Physio",
        links: [
          { label: "Home", href: "/" },
          { label: "Treatments", href: "/services" },
          { label: "Book a session", href: "/book" },
        ],
        cta: { label: "Book a session", href: "/book" },
        signIn: { label: "Sign in", href: "/sign-in" },
        variant: "bar",
        themeToggle: true,
        labels: { menu: "Menu", closeMenu: "Close menu", primaryNav: "Main navigation", theme: "Dark mode" },
      })
      expect(recorded.footer).toEqual({
        siteName: "Harbour Physio",
        tagline: "Sports and spinal physiotherapy in Leith",
        links: [
          { label: "Treatments", href: "/services" },
          { label: "Book a session", href: "/book" },
        ],
        variant: "columns",
        labels: { footerNav: "Footer navigation" },
      })
    }
  })

  it("picks the first booking or contact link as the call to action, and leaves sign-in out when it's off", () => {
    const contactFirst: SitePlan = {
      ...plan,
      navigation: {
        header: [
          { label: "Home", path: "/" },
          { label: "Contact us", path: "/contact" },
          { label: "Book", path: "/book" },
        ],
        footer: [],
        signIn: false,
        headerVariant: "centered",
      },
    }
    const { recorded } = render(contactFirst, "app/(marketing)/layout.tsx", { children: null })
    expect(recorded.header.cta).toEqual({ label: "Contact us", href: "/contact" })
    expect(recorded.header).not.toHaveProperty("signIn")
    expect(recorded.header.variant).toBe("centered")
    const none = render({ ...plan, navigation: { ...plan.navigation, header: [{ label: "Home", path: "/" }] } }, "app/(app)/layout.tsx")
    expect(none.recorded.header).not.toHaveProperty("cta")
  })

  const NOT_CTA = ["/books", "/bookshop", "/bookkeeping", "/contacts"]
  it.each([
    ...["/book", "/book-now", "/booking", "/bookings", "/contact", "/contact-us", "/contact/form"].map(
      (path): [string[], string | undefined] => [[...NOT_CTA, path], path],
    ),
    [NOT_CTA, undefined] as [string[], string | undefined],
  ])("chooses the call to action from %j as %s", (paths, chosen) => {
    const header = paths.map((path) => ({ label: `Go ${path}`, path }))
    const { recorded } = render({ ...plan, navigation: { ...plan.navigation, header } }, "app/(marketing)/layout.tsx")
    if (chosen) expect(recorded.header.cta).toEqual({ label: `Go ${chosen}`, href: chosen })
    else expect(recorded.header).not.toHaveProperty("cta")
  })

  it("passes the plan's contact details to the footer, only when it has some", () => {
    for (const group of ["(marketing)", "(app)"]) {
      expect(render(withContact, `app/${group}/layout.tsx`, { children: "x" }).recorded.footer.contact).toEqual({ phone: "0131 496 0000" })
      expect(render(plan, `app/${group}/layout.tsx`, { children: "x" }).recorded.footer).not.toHaveProperty("contact")
    }
    expect(render(withContact, "app/not-found.tsx").recorded.footer.contact).toEqual({ phone: "0131 496 0000" })
    expect(render(plan, "app/not-found.tsx").recorded.footer).not.toHaveProperty("contact")
    expect(file(siteShellFiles(withContact), "app/(marketing)/layout.tsx")).toContain("contact={siteConfig.contact}")
    // An `as const` list is readonly, and the footer's `hours` isn't, so it's copied.
    const hours = { ...plan, contact: { email: "hello@harbour.example", hours: ["Mon–Fri 8–6", "Sat 9–1"] } }
    expect(file(siteShellFiles(hours), "app/(marketing)/layout.tsx")).toContain(
      "contact={{ ...siteConfig.contact, hours: [...siteConfig.contact.hours] }}",
    )
    expect(render(hours, "app/(marketing)/layout.tsx").recorded.footer.contact).toEqual(hours.contact)
  })

  it("passes empty link lists as [] (an empty `as const` list can't be mapped) and leaves out an empty tagline", () => {
    const bare: SitePlan = { ...plan, tagline: " ", navigation: { header: [], footer: [], signIn: false } }
    const source = file(siteShellFiles(bare), "app/(marketing)/layout.tsx")
    expect(source.match(/links=\{\[\]\}/g)).toHaveLength(2)
    const { recorded } = render(bare, "app/(marketing)/layout.tsx")
    expect(recorded.header.links).toEqual([])
    expect(recorded.footer).not.toHaveProperty("tagline")
  })

  it("gives the admin area a slim bar and keeps it out of search engines", async () => {
    const { exports, recorded } = load(plan, "app/(admin)/layout.tsx")
    // An async server component: it checks the owner first (owner-files.test.ts covers anyone else).
    const html = renderToStaticMarkup(await exports.default({ children: "ADMIN" }))
    expect(recorded.header).toBeUndefined()
    expect(html).toContain("Harbour Physio")
    expect(html).toContain(SITE_UI_COPY.en.admin)
    expect(html).toContain('<main id="main" tabindex="-1" class="flex-1 outline-none">ADMIN</main>')
    expect(exports.metadata).toEqual({ robots: { index: false, follow: false } })
  })
})

describe("route-group boundaries", () => {
  it("shows a skeleton while a page loads", () => {
    for (const group of GROUPS) {
      const { html } = render(plan, `app/${group}/loading.tsx`)
      expect(html).toMatch(/^<div[^>]*aria-busy="true"/)
      expect(html).toContain(`<span class="sr-only" role="status">${SITE_UI_COPY.en.loading}</span>`)
      expect(html).toContain("data-skeleton")
    }
  })

  it("shows a plain error with a retry button, never the error's own text", () => {
    for (const group of GROUPS) {
      const source = file(siteShellFiles(plan), `app/${group}/error.tsx`)
      expect(source.startsWith('"use client";')).toBe(true)
      expect(source).toContain("{ error, retry }: { error: unknown; retry: () => void }")
      expect(source).toMatch(/useEffect\(\(\) => \{\s*console\.error\(error\);\s*\}, \[error\]\);/)
      expect(source).not.toMatch(/error\.message|\breset\b|digest/)
      let retried = 0
      const { html, recorded } = render(plan, `app/${group}/error.tsx`, {
        error: new Error("db password=hunter2"),
        retry: () => retried++,
      })
      expect(html).not.toContain("hunter2")
      expect(html).toContain(`<h1 class="text-title">${SITE_UI_COPY.en.errorTitle}</h1>`)
      expect(html).toContain(SITE_UI_COPY.en.errorText.replaceAll("'", "&#x27;"))
      expect(html).toContain(`<button type="button">${SITE_UI_COPY.en.tryAgain}</button>`)
      ;(recorded.button.onClick as () => void)()
      expect(retried).toBe(1)
    }
  })

  it("shows a not-found page with a link home, and the root one has the header and footer", () => {
    for (const path of GROUPS.map((group) => `app/${group}/not-found.tsx`)) {
      const { html, recorded } = render(plan, path)
      expect(html).toContain(`<h1 class="text-title">${SITE_UI_COPY.en.notFoundTitle}</h1>`)
      expect(html).toMatch(/<a href="\/"[^>]*>Back to the home page<\/a>/)
      expect(recorded.header).toBeUndefined()
    }
    const root = render(plan, "app/not-found.tsx")
    expect(root.html).toMatch(/^<header>Harbour Physio<\/header><main id="main"[^>]*>[\s\S]*<h1[\s\S]*<\/main><footer>/)
    expect(root.recorded.header.links).toHaveLength(3)
    expect(root.recorded.footer.variant).toBe("columns")
  })
})

describe("SEO files", () => {
  const pages: SitePlan["pages"] = [
    ...plan.pages,
    { id: "post", name: "Post", path: "/blog/[slug]", purpose: "", keyElements: [], kind: "marketing", access: "public" },
    { id: "members", name: "Members", path: "/members", purpose: "", keyElements: [], kind: "marketing", access: "signed-in" },
    { id: "settings", name: "Settings", path: "/account/settings", purpose: "", keyElements: [], kind: "app", access: "signed-in" },
    { id: "app-home", name: "App", path: "/dashboard", purpose: "", keyElements: [], kind: "app", access: "public" },
  ]
  const wide = { ...plan, pages }

  it("lists public marketing and app pages without parameters in the sitemap", () => {
    const sitemap = load(wide, "app/sitemap.ts").exports.default
    expect(sitemap()).toEqual([
      { url: "https://harbour.example/" },
      { url: "https://harbour.example/services" },
      { url: "https://harbour.example/book" },
      { url: "https://harbour.example/dashboard" },
    ])
    const page = plan.pages[0]
    expect(sitemapOf({ ...plan, pages: [...plan.pages, { ...page, path: "/shop", kind: "app", access: "public" }] })).toContain("/shop")
    expect(sitemapOf({ ...plan, pages: [...plan.pages, { ...page, path: "/account", kind: "app", access: "signed-in" }] })).not.toContain("/account")
    expect(sitemapOf({ ...plan, pages: [...plan.pages, { ...page, path: "/admin/x", kind: "admin", access: "owner" }] })).not.toContain("/admin/x")
    expect(sitemapOf({ ...plan, pages: [...plan.pages, { ...page, path: "/shop/[id]", kind: "app", access: "public" }] })).not.toContain(
      "/shop/[id]",
    )
    expect(load(wide, "app/sitemap.ts", "https://harbour.example/").exports.default()[1]).toEqual({ url: "https://harbour.example/services" })
    expect(file(siteShellFiles(wide), "app/sitemap.ts")).not.toContain("use cache")
    expect(file(siteShellFiles(wide), "app/sitemap.ts")).toContain("MetadataRoute.Sitemap")
  })

  it("keeps crawlers out of non-public areas", () => {
    const robots = load(wide, "app/robots.ts").exports.default
    expect(robots()).toEqual({
      rules: { userAgent: "*", allow: "/", disallow: ["/account", "/admin", "/members"] },
      sitemap: "https://harbour.example/sitemap.xml",
    })
    // A private page sharing a first segment with a public one is disallowed on its own.
    const shared = { ...plan, pages: [...plan.pages, { ...pages[5], path: "/account/help", kind: "marketing" as const, access: "public" as const }] }
    expect(load(shared, "app/robots.ts").exports.default().rules.disallow).toEqual(["/account/bookings", "/admin"])
    const open = { ...plan, pages: plan.pages.filter((p) => p.access === "public") }
    expect(load(open, "app/robots.ts").exports.default()).toEqual({
      rules: { userAgent: "*", allow: "/" },
      sitemap: "https://harbour.example/sitemap.xml",
    })
  })

  // Robots rules match by plain string prefix (RFC 9309): "/members" also matches "/membership".
  const page = (path: string, access: SitePlan["pages"][number]["access"]): SitePlan["pages"][number] => ({
    id: path.replace(/\W+/g, "-") || "home",
    name: path,
    path,
    purpose: "",
    keyElements: [],
    kind: access === "public" ? "marketing" : access === "owner" ? "admin" : "app",
    access,
  })
  const withPages = (...extra: SitePlan["pages"]): SitePlan => ({ ...plan, pages: [...plan.pages, ...extra] })
  const ROBOTS_PLANS: [string, SitePlan, string[]][] = [
    ["the fixture", plan, ["/account", "/admin"]],
    ["the wide plan", wide, ["/account", "/admin", "/members"]],
    ["a gym: private /members, public /membership", withPages(page("/members", "signed-in"), page("/membership", "public")), ["/account", "/admin", "/members$", "/members?"]],
    ["a gym's member pages", withPages(page("/members/[memberId]", "signed-in"), page("/membership", "public")), ["/account", "/admin", "/members/"]],
    [
      "an accountant: public /accounting",
      withPages(page("/accounting", "public")),
      ["/account/bookings", "/admin"],
    ],
    ["private /account, public /account/help", withPages(page("/account", "signed-in"), page("/account/help", "public")), ["/account$", "/account/bookings", "/account?", "/admin"]],
    ["private /blog/drafts under a public /blog/[slug]", withPages(page("/blog/[slug]", "public"), page("/blog/drafts", "owner")), ["/account", "/admin", "/blog/drafts$", "/blog/drafts?"]],
    ["private /administrator and /admin-tools", withPages(page("/administrator", "owner"), page("/admin-tools", "owner")), ["/account", "/admin"]],
  ]

  function blocks(rule: string, url: string): boolean {
    return rule.endsWith("$") ? url === rule.slice(0, -1) : url.startsWith(rule)
  }

  it.each(ROBOTS_PLANS)("disallows exactly what it must for %s", (_name, sitePlan, expected) => {
    expect(load(sitePlan, "app/robots.ts").exports.default().rules.disallow).toEqual(expected)
  })

  it.each(ROBOTS_PLANS)("never blocks a public URL and blocks every private one, for %s", (_name, sitePlan) => {
    const disallow: string[] = load(sitePlan, "app/robots.ts").exports.default().rules.disallow ?? []
    const listed: string[] = load(sitePlan, "app/sitemap.ts").exports.default().map((entry: { url: string }) => entry.url.slice(SITE_URL.length))
    const publicUrls = sitePlan.pages.filter((p) => p.access === "public").map((p) => p.path.replace(/\[\w+\]/g, "sample"))
    for (const url of [...listed, ...publicUrls].flatMap((url) => [url, `${url}?ref=mail`]))
      expect(disallow.filter((rule) => blocks(rule, url)), url).toEqual([])
    for (const p of sitePlan.pages.filter((p) => p.access !== "public")) {
      const url = p.path.replace(/\[\w+\]/g, "sample")
      expect(disallow.some((rule) => blocks(rule, url)), url).toBe(true)
      expect(disallow.some((rule) => blocks(rule, `${url}?tab=2`)), `${url}?tab=2`).toBe(true)
    }
  })

  it("draws a share image in the default theme's colours", () => {
    const { exports } = load(plan, "app/opengraph-image.tsx")
    expect(exports.size).toEqual({ width: 1200, height: 630 })
    expect(exports.contentType).toBe("image/png")
    expect(exports.alt).toBe("Harbour Physio")
    const image = exports.default()
    expect(image.options).toEqual({ width: 1200, height: 630 })
    const html = renderToStaticMarkup(image.element)
    expect(html).toContain("Harbour Physio")
    expect(html).toContain("Sports and spinal physiotherapy in Leith")
    const linen = DESIGN_DIRECTIONS["calm-clinical"].themes.find((t) => t.id === "linen")!
    expect(html).toContain(`background-color:${linen.colors.background}`)
    expect(html).toContain(`color:${linen.colors.foreground}`)
    const night = DESIGN_DIRECTIONS["calm-clinical"].themes.find((t) => t.id === "night-shift")!
    const dark = { ...plan, design: { direction: "calm-clinical" as const, themeId: "linen", mode: "dark" as const } }
    expect(renderToStaticMarkup(load(dark, "app/opengraph-image.tsx").exports.default().element)).toContain(
      `background-color:${night.colors.background}`,
    )
  })

  it("leaves text out of the Arabic share image, which the default font can't draw", () => {
    const ar = { ...plan, locale: "ar" as const }
    const html = renderToStaticMarkup(load(ar, "app/opengraph-image.tsx").exports.default().element)
    expect(html.replace(/<[^>]*>/g, "")).toBe("")
    expect(file(siteShellFiles(ar), "app/opengraph-image.tsx")).not.toContain("siteConfig.tagline")
  })

  it.each(["Café 🌿", "鍼灸院", "عيادة", "שלום", "Physio ✨"])("draws the share image without text for %s", (siteName) => {
    const og = file(siteShellFiles({ ...plan, siteName }), "app/opengraph-image.tsx")
    expect(og).not.toContain("{siteConfig.name}") // the colour-only layout
    expect(renderToStaticMarkup(load({ ...plan, siteName }, "app/opengraph-image.tsx").exports.default().element).replace(/<[^>]*>/g, "")).toBe("")
  })

  it("draws the share image without text when the tagline can't be drawn either", () => {
    expect(file(siteShellFiles({ ...plan, tagline: "Physio für alle 💪" }), "app/opengraph-image.tsx")).not.toContain("{siteConfig.name}")
    expect(file(siteShellFiles({ ...plan, tagline: "理学療法" }), "app/opengraph-image.tsx")).not.toContain("{siteConfig.name}")
  })

  it("keeps the text on a share image the default font can draw", () => {
    for (const siteName of ["Harbour Physio", "Café Ñandú & Co. — 24/7", "Zoë's Physio (Leith) #1"])
      expect(file(siteShellFiles({ ...plan, siteName }), "app/opengraph-image.tsx"), siteName).toContain("{siteConfig.name}")
    expect(file(siteShellFiles({ ...plan, siteName: "Harbour Physio" }), "app/opengraph-image.tsx")).toContain("{siteConfig.tagline}")
  })

  it("draws the icon from the site name's first character", () => {
    const linen = DESIGN_DIRECTIONS["calm-clinical"].themes.find((t) => t.id === "linen")!
    const icon = file(siteShellFiles(plan), "app/icon.svg")
    expect(icon).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="64" height="64" viewBox="0 0 64 64">/)
    expect(icon).toContain(`<rect width="64" height="64" rx="`)
    expect(icon).toContain(`fill="${linen.colors.primary}"`)
    expect(icon).toContain(`fill="${linen.colors["primary-foreground"]}"`)
    expect(icon).toContain(">H</text>")
    const icon2 = (siteName: string) => file(siteShellFiles({ ...plan, siteName }), "app/icon.svg")
    expect(icon2("عيادة الميناء")).toContain(">ع</text>")
    expect(icon2("👩‍⚕️ Clinic")).toContain(">👩‍⚕️</text>")
    expect(icon2("  \n harbour")).toContain(">H</text>")
    expect(icon2('"quoted"')).toContain(">&quot;</text>")
    expect(icon2("'apos")).toContain(">&apos;</text>")
    expect(icon2(">x")).toContain(">&gt;</text>")
    expect(icon2("   ")).not.toContain("<text")
  })

  it("names the icon after the site, or hides a nameless one, so Biome's SVG title rule passes", () => {
    const icon = (siteName: string) => file(siteShellFiles({ ...plan, siteName }), "app/icon.svg")
    expect(icon("Harbour Physio")).toMatch(/^<svg [^>]*><title>Harbour Physio<\/title><rect /)
    expect(icon("<b> & co")).toContain("<title>&lt;b&gt; &amp; co</title>")
    expect(icon("   ")).toMatch(/^<svg [^>]*aria-hidden="true"[^>]*><rect /)
    expect(icon("   ")).not.toContain("<title>")
  })

  it("sorts the admin header's classes as Biome does", () => {
    const layout = file(siteShellFiles(plan), "app/(admin)/layout.tsx")
    expect(layout).toContain('className="border-border border-b bg-surface"')
    expect(layout).toContain('className="inline-flex min-h-11 items-center font-display text-foreground text-lg"')
    expect(layout).toContain('className="text-muted-foreground text-sm"')
  })
})

describe("the shell", () => {
  it("mirrors the site header's and footer's layouts and the header's desktop link limits", () => {
    const header = readFileSync("site-template/components/sections/site-header.tsx", "utf8")
    const footer = readFileSync("site-template/components/sections/site-footer.tsx", "utf8")
    expect(header).toContain(`variant?: ${HEADER_VARIANTS.map((v) => `"${v}"`).join(" | ")};`)
    expect(footer).toContain(`variant?: ${FOOTER_VARIANTS.map((v) => `"${v}"`).join(" | ")};`)
    const limits = HEADER_VARIANTS.map((v) => `${v}: ${HEADER_NAV_LIMITS[v]}`).join(", ")
    expect(header).toContain(`export const HEADER_NAV_LIMITS = { ${limits} } as const;`)
  })

  it("never reads backend state, so the first client render matches the server's", () => {
    for (const f of siteShellFiles(plan)) expect(f.content, f.path).not.toContain("@/lib/backend")
  })

  it("never upper-cases or letterspaces, so Arabic stays readable", () => {
    for (const f of siteShellFiles({ ...plan, locale: "ar" })) expect(f.content, f.path).not.toMatch(/\buppercase\b|\btracking-/)
  })
})
