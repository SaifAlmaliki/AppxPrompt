import { describe, expect, it, vi } from "vitest"

const returned = vi.hoisted(() => ({ rows: [] as unknown[], set: [] as unknown[], where: [] as unknown[] }))

vi.mock("@/db", async () => ({
  ...(await vi.importActual<object>("@/db/schema")),
  db: {
    update: () => ({
      set: (values: unknown) => {
        returned.set.push(values)
        return {
          where: (condition: unknown) => {
            returned.where.push(condition)
            return { returning: async () => returned.rows }
          },
        }
      },
    }),
  },
}))

import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"

import {
  headerLinkLimit,
  MAX_FOOTER_LINKS,
  MAX_HEADER_LINKS,
  mergeSitePlan,
  normalizeSitePlan,
  SITE_VISITOR_ACCOUNTS,
  siteComponentProblem,
  sitePlanSchema,
  type SitePlanInput,
  VISITOR_SIGN_IN_COMING,
} from "@/lib/agent/web/site-plan"
import { DESIGN_DIRECTIONS, DIRECTION_SHELL } from "@/lib/generated-site/directions"
import { FOOTER_VARIANTS, HEADER_NAV_LIMITS, HEADER_VARIANTS, siteShellFiles } from "@/lib/generated-site/generate/shell"
import { isReservedPageSegment, PAGE_PATH, RESERVED_PAGE_SEGMENTS, SHELL_ROUTE_SEGMENTS, type SitePlan } from "@/lib/site-protocol"
import { SITE_PLAN_FIXTURE } from "../../generated-site/site-plan-fixture"

type InputOptions = {
  extraPath?: string
  pages?: number
  twoHomes?: boolean
  headerLink?: string
  adminInHeader?: boolean
  marketingSignedIn?: boolean
  themeId?: string
  ids?: string[]
  contact?: SitePlanInput["contact"]
  header?: number
  footer?: number
  headerVariant?: SitePlanInput["navigation"]["headerVariant"]
  direction?: SitePlanInput["design"]["direction"]
}

type InputPage = SitePlanInput["pages"][number]

function inputPage(id: string, path: string, extra: Partial<InputPage> = {}): InputPage {
  return { id, name: id, path, purpose: `The ${id} page`, keyElements: ["hero"], kind: "marketing", access: "public", ...extra }
}

function input(o: InputOptions = {}): SitePlanInput {
  let pages = [inputPage("home", "/"), inputPage("services", "/services"), inputPage("book", "/book")]
  if (o.pages !== undefined) pages = [pages[0], ...Array.from({ length: o.pages - 1 }, (_, i) => inputPage(`page-${i}`, `/page-${i}`))]
  if (o.extraPath !== undefined) pages.push(inputPage("extra", o.extraPath))
  if (o.twoHomes) pages[1] = { ...pages[1], path: "/" }
  if (o.marketingSignedIn) pages[1] = { ...pages[1], access: "signed-in" }
  if (o.ids) o.ids.forEach((id, i) => (pages[i] = { ...pages[i], id }))
  let header = [
    { label: "Home", path: "/" },
    { label: "Treatments", path: "/services" },
    { label: "Book", path: "/book" },
  ]
  let footer = [{ label: "Treatments", path: "/services" }]
  if (o.pages !== undefined) {
    header = header.slice(0, 1)
    footer = []
  }
  // Distinct links, each to a page of its own.
  const linked = (n: number, prefix: string) => {
    const links = Array.from({ length: n }, (_, i) => ({ label: `Link ${i}`, path: `/${prefix}-${i}` }))
    pages.push(...links.map((link) => inputPage(link.path.slice(1), link.path)))
    return links
  }
  if (o.header !== undefined) header = linked(o.header, "header")
  if (o.footer !== undefined) footer = linked(o.footer, "footer")
  if (o.headerLink) header.push({ label: "Missing", path: o.headerLink })
  if (o.adminInHeader) {
    pages.push(inputPage("admin", "/admin", { kind: "admin", access: "owner" }))
    header.push({ label: "Admin", path: "/admin" })
  }
  return {
    siteName: "Harbour Physio",
    tagline: "Sports physiotherapy in Leith",
    summary: "A clinic's site.",
    targetUsers: "Runners",
    design: { direction: o.direction ?? "calm-clinical", themeId: o.themeId ?? DESIGN_DIRECTIONS["calm-clinical"].themes[0].id },
    pages,
    navigation: {
      header,
      footer,
      signIn: true,
      headerVariant: o.headerVariant ?? null,
      footerVariant: null,
    },
    contact: o.contact ?? { address: null, phone: null, email: null, hours: [] },
    confidence: 90,
    openDecisions: [],
  }
}

const opts = { maxPages: 5, locale: "en" as const }

describe("sitePlanSchema", () => {
  it("parses a plan, with the header and footer layouts from the shell's lists", () => {
    expect(sitePlanSchema.parse(input())).toEqual(input())
    expect(sitePlanSchema.shape.navigation.shape.headerVariant.unwrap().options).toEqual([...HEADER_VARIANTS])
    expect(sitePlanSchema.shape.navigation.shape.footerVariant.unwrap().options).toEqual([...FOOTER_VARIANTS])
    expect(sitePlanSchema.safeParse({ ...input(), navigation: { ...input().navigation, headerVariant: "mega" } }).success).toBe(false)
  })

  it("describes the header limits from the layouts' own, and sign-in as following the signed-in pages", () => {
    const { header, signIn } = sitePlanSchema.shape.navigation.shape
    expect(header.description).toContain(`at most ${MAX_HEADER_LINKS} (${headerLinkLimit("split")} with the split header)`)
    expect(header.description).not.toMatch(/with the (bar|centered) header/)
    expect(signIn.description).not.toMatch(/always saved as false/)
    expect(signIn.description).toMatch(/signed-in page/)
    expect(signIn.description).toContain('"/sign-in"')
  })

  it("has no min, max or regex constraints, which strict tool schemas may refuse", () => {
    const json = JSON.stringify(sitePlanSchema.toJSONSchema())
    expect(json).not.toMatch(/"(minLength|maxLength|minItems|maxItems|pattern|minimum|maximum)"/)
  })
})

describe("normalizeSitePlan", () => {
  it("saves a valid plan without the planner's confidence, and with empty collections, components and routes", () => {
    const ok = normalizeSitePlan(input(), { maxPages: 5, locale: "en" }) as SitePlan
    expect(ok.pages.map((p) => p.path)).toEqual(["/", "/services", "/book"])
    expect(ok.design.mode).toBe(DESIGN_DIRECTIONS["calm-clinical"].themes[0].mode)
    expect(ok).not.toHaveProperty("confidence")
    expect(ok).not.toHaveProperty("openDecisions")
    expect(ok.serverRoutes).toEqual([])
    expect(ok.collections).toEqual([])
    expect(ok.components).toEqual([])
    expect(ok.locale).toBe("en")
    expect((normalizeSitePlan(input(), { maxPages: 5, locale: "ar" }) as SitePlan).locale).toBe("ar")
  })

  it.each(["/api/x", "/appx-enter", "//x", "/Services", "/a/b/c/d", "/blog/[slug]", "services", "/a_b"])("refuses path %s", (path) => {
    expect(typeof normalizeSitePlan(input({ extraPath: path }), { maxPages: 5, locale: "en" })).toBe("string")
  })

  it.each([...RESERVED_PAGE_SEGMENTS.map((s) => `/${s}`), "/api", "/appx/x", "/appx-internal/health"])(
    "refuses the reserved first segment of %s",
    (path) => {
      expect(typeof normalizeSitePlan(input({ extraPath: path }), opts)).toBe("string")
    },
  )

  it.each(["/(group)", "/@slot", "/_private", "/[...slug]", "/[[...slug]]", "/[id]", "/a-", "/-a", "/a--b", "/a/", "/a b", "/ä"])(
    "refuses %s: Next's special segments, params and loose kebab-case",
    (path) => {
      expect(PAGE_PATH.test(path)).toBe(false)
      expect(typeof normalizeSitePlan(input({ extraPath: path }), opts)).toBe("string")
    },
  )

  it.each(["/", "/about", "/about-us", "/about/team", "/a/b/c", "/2026-prices"])("accepts %s", (path) => {
    expect(PAGE_PATH.test(path)).toBe(true)
  })

  it("allows a reserved word deeper in the path", () => {
    expect(typeof normalizeSitePlan(input({ extraPath: "/help/api" }), opts)).toBe("object")
  })

  // The front gate turns away anything starting "/appx-internal", and appx-* is kept for the preview's routes.
  it.each(["/appx-internals", "/appx-tools", "/appx/x", "/opengraph-image", "/opengraph-image/x"])(
    "refuses %s, which the site or its shell keeps for itself",
    (path) => {
      expect(normalizeSitePlan(input({ extraPath: path }), opts)).toMatch(/keeps paths starting/)
    },
  )

  it.each(["/apps", "/appxtra", "/happx", "/opengraph", "/images/opengraph-image"])("allows %s", (path) => {
    expect(typeof normalizeSitePlan(input({ extraPath: path }), opts)).toBe("object")
  })

  it("can't express the shell's files with extensions as page paths", () => {
    for (const path of ["/sitemap.xml", "/robots.txt", "/icon.svg", "/favicon.ico"]) expect(PAGE_PATH.test(path), path).toBe(false)
  })

  it("reserves every extensionless route the shell writes at the root", () => {
    const roots = siteShellFiles(SITE_PLAN_FIXTURE)
      .map((f) => /^app\/([^/(]+)\.(?:tsx?|jsx?)$/.exec(f.path)?.[1])
      .filter((name): name is string => !!name && !["layout", "not-found", "page", "loading", "error", "global-error"].includes(name))
    expect(roots).toContain("opengraph-image")
    // sitemap.ts and robots.ts are served as /sitemap.xml and /robots.txt, which PAGE_PATH can't express.
    for (const name of roots.filter((n) => n !== "sitemap" && n !== "robots")) expect(isReservedPageSegment(name), name).toBe(true)
    expect(SHELL_ROUTE_SEGMENTS).toEqual(["opengraph-image"])
  })

  it("keeps the page count within the plan's limit", () => {
    expect(normalizeSitePlan(input({ pages: 6 }), { maxPages: 5, locale: "en" })).toMatch(/between 1 and 5/)
    expect(normalizeSitePlan({ ...input(), pages: [] }, opts)).toMatch(/between 1 and 5/)
    expect(typeof normalizeSitePlan(input({ pages: 5 }), opts)).toBe("object")
  })

  it("needs exactly one home page, a public marketing page", () => {
    expect(normalizeSitePlan(input({ twoHomes: true }), opts)).toMatch(/one page at "\/"/)
    const noHome = { ...input(), pages: input().pages.slice(1), navigation: { ...input().navigation, header: [] } }
    expect(normalizeSitePlan(noHome, opts)).toMatch(/one page at "\/"/)
    const appHome = input()
    appHome.pages[0] = { ...appHome.pages[0], kind: "app" }
    expect(normalizeSitePlan(appHome, opts)).toMatch(/marketing/)
  })

  it("refuses duplicate paths", () => {
    expect(normalizeSitePlan(input({ extraPath: "/services" }), opts)).toMatch(/"\/services"/)
  })

  it("checks each kind's access", () => {
    expect(normalizeSitePlan(input({ marketingSignedIn: true }), opts)).toMatch(/public/)
    // An admin page is always the owner's, and an owner page always an admin page.
    const adminPublic = input()
    adminPublic.pages.push(inputPage("admin", "/admin", { kind: "admin", access: "public" }))
    expect((normalizeSitePlan(adminPublic, opts) as SitePlan).pages.at(-1)).toMatchObject({ kind: "admin", access: "owner" })
    const ownerApp = input()
    ownerApp.pages.push(inputPage("admin", "/admin", { kind: "app", access: "owner" }))
    expect((normalizeSitePlan(ownerApp, opts) as SitePlan).pages.at(-1)).toMatchObject({ kind: "admin", access: "owner" })
    const adminElsewhere = input()
    adminElsewhere.pages.push(inputPage("admin", "/dashboard", { kind: "admin", access: "owner" }))
    expect(normalizeSitePlan(adminElsewhere, opts)).toMatch(/\/admin/)
    const administrator = input()
    administrator.pages.push(inputPage("admin", "/administrator", { kind: "admin", access: "owner" }))
    expect(normalizeSitePlan(administrator, opts)).toMatch(/\/admin/)
    const appOwner = input()
    appOwner.pages.push(inputPage("account", "/account", { kind: "app", access: "owner" }))
    expect(normalizeSitePlan(appOwner, opts)).toBe(
      `"/account" is marked for the owner, and owner pages are admin pages at "/admin" or a path starting "/admin/". Move it there, or, if it's a customer's own page such as their bookings, give it access "signed-in".`,
    )
    // A page planned as an admin page gets the path rule itself.
    const adminAccount = input()
    adminAccount.pages.push(inputPage("account", "/account", { kind: "admin", access: "owner" }))
    expect(normalizeSitePlan(adminAccount, opts)).toBe(`"/account" is an admin page, so its path must be "/admin" or start with "/admin/".`)
    const ok = input()
    ok.pages.push(inputPage("booking", "/booking", { kind: "app", access: "public" }))
    ok.pages.push(inputPage("bookings", "/admin/bookings", { kind: "admin", access: "owner" }))
    expect(typeof normalizeSitePlan(ok, opts)).toBe("object")
  })

  it("plans signed-in pages now that sites have visitor accounts, with a public sign-in page", () => {
    expect(SITE_VISITOR_ACCOUNTS).toBe(true)
    expect(VISITOR_SIGN_IN_COMING).toMatch(/make this page public or leave it out/)
    const account = input()
    account.pages.push(inputPage("account", "/account", { kind: "app", access: "signed-in" }))
    expect(normalizeSitePlan(account, opts)).toBe(
      'The plan has signed-in pages, so it needs a public app page at "/sign-in" where visitors sign in or create an account: the header\'s sign-in link and every signed-in page lead there. Add it.',
    )
    const wrongKind = input()
    wrongKind.pages.push(inputPage("account", "/account", { kind: "app", access: "signed-in" }), inputPage("sign-in", "/sign-in"))
    expect(normalizeSitePlan(wrongKind, opts)).toBe('"/sign-in" is where visitors sign in, so it\'s an app page with public access.')

    const ok = input()
    ok.pages.push(inputPage("account", "/account", { kind: "app", access: "signed-in" }), inputPage("sign-in", "/sign-in", { kind: "app" }))
    const plan = normalizeSitePlan(ok, opts) as SitePlan
    expect(plan.navigation.signIn).toBe(true)
    expect(plan.pages.find((p) => p.id === "account")?.access).toBe("signed-in")
    const { kind, access } = sitePlanSchema.shape.pages.element.shape
    expect(kind.description).toMatch(/account/)
    expect(access.description).toMatch(/public or signed-in/)
  })

  it("keeps navigation to planned, non-owner pages", () => {
    expect(normalizeSitePlan(input({ headerLink: "/missing" }), opts)).toMatch(/\/missing/)
    expect(normalizeSitePlan(input({ adminInHeader: true }), opts)).toMatch(/owner/)
    const footerAdmin = input()
    footerAdmin.pages.push(inputPage("admin", "/admin", { kind: "admin", access: "owner" }))
    footerAdmin.navigation.footer.push({ label: "Admin", path: "/admin" })
    expect(normalizeSitePlan(footerAdmin, opts)).toMatch(/owner/)
  })

  it("caps the header at the chosen layout's desktop limit and the footer at MAX_FOOTER_LINKS", () => {
    expect(MAX_HEADER_LINKS).toBe(6)
    expect(MAX_FOOTER_LINKS).toBe(12)
    expect(headerLinkLimit("bar")).toBe(Math.min(MAX_HEADER_LINKS, HEADER_NAV_LIMITS.bar))
    expect(headerLinkLimit("split")).toBe(5)
    const roomy = { maxPages: 20, locale: "en" as const }
    expect(typeof normalizeSitePlan(input({ header: 6 }), roomy)).toBe("object")
    expect(normalizeSitePlan(input({ header: 7 }), roomy)).toMatch(/at most 6/)
    expect(typeof normalizeSitePlan(input({ header: 5, headerVariant: "split" }), roomy)).toBe("object")
    expect(normalizeSitePlan(input({ header: 6, headerVariant: "split" }), roomy)).toMatch(/at most 5 with the split header/)
    // No layout chosen: the direction's own (playful's is split).
    expect(DIRECTION_SHELL.playful.header).toBe("split")
    const playful = { ...input({ header: 6 }), design: { direction: "playful" as const, themeId: "" } }
    expect(normalizeSitePlan(playful, roomy)).toMatch(/at most 5/)
    expect(typeof normalizeSitePlan(input({ footer: 12 }), roomy)).toBe("object")
    expect(normalizeSitePlan(input({ footer: 13 }), roomy)).toMatch(/at most 12/)
  })

  it("drops repeated links and names unlabelled ones after their page", () => {
    const repeated = input()
    repeated.navigation.header = [
      { label: "Home", path: "/" },
      { label: "Again", path: "/" },
      { label: " ", path: "/services" },
    ]
    expect((normalizeSitePlan(repeated, opts) as SitePlan).navigation.header).toEqual([
      { label: "Home", path: "/" },
      { label: "services", path: "/services" },
    ])
  })

  it("keeps a chosen header and footer layout, and leaves them out when null", () => {
    const chosen = input({ headerVariant: "centered" })
    chosen.navigation.footerVariant = "minimal"
    const plan = normalizeSitePlan(chosen, opts) as SitePlan
    expect(plan.navigation.headerVariant).toBe("centered")
    expect(plan.navigation.footerVariant).toBe("minimal")
    const defaults = normalizeSitePlan(input(), opts) as SitePlan
    expect(defaults.navigation).not.toHaveProperty("headerVariant")
    expect(defaults.navigation).not.toHaveProperty("footerVariant")
  })

  it("turns sign-in off without a signed-in page, whatever the proposal says", () => {
    const plan = normalizeSitePlan(input(), opts) as SitePlan
    expect(plan.navigation.signIn).toBe(false)
    const signInOnly = input()
    signInOnly.pages.push(inputPage("sign-in", "/sign-in", { kind: "app" }))
    expect((normalizeSitePlan(signInOnly, opts) as SitePlan).navigation.signIn).toBe(false)
  })

  it("falls back to the direction's first theme, and takes the mode from the theme", () => {
    expect((normalizeSitePlan(input({ themeId: "nope" }), opts) as SitePlan).design.themeId).toBe(DESIGN_DIRECTIONS["calm-clinical"].themes[0].id)
    const dark = DESIGN_DIRECTIONS["calm-clinical"].themes.find((t) => t.mode === "dark")!
    expect((normalizeSitePlan(input({ themeId: dark.id }), opts) as SitePlan).design).toEqual({
      direction: "calm-clinical",
      themeId: dark.id,
      mode: "dark",
    })
  })

  it("slugifies page ids and keeps them unique", () => {
    expect((normalizeSitePlan(input({ ids: ["Home", "home"] }), opts) as SitePlan).pages.map((p) => p.id)).toEqual(["home", "home-2", "book"])
    expect((normalizeSitePlan(input({ ids: ["", "Our Treatments"] }), opts) as SitePlan).pages.map((p) => p.id)).toEqual([
      "home",
      "our-treatments",
      "book",
    ])
  })

  it("keeps only the contact details that were given", () => {
    expect(
      (normalizeSitePlan(input({ contact: { address: " 12 Shore St ", phone: "", email: "not-an-email", hours: ["Mon–Fri 8–6"] } }), opts) as SitePlan)
        .contact,
    ).toEqual({ address: "12 Shore St", hours: ["Mon–Fri 8–6"] })
    expect(normalizeSitePlan(input({ contact: { address: null, phone: null, email: null, hours: [] } }), opts)).not.toHaveProperty("contact")
    expect(
      (normalizeSitePlan(input({ contact: { address: "  ", phone: " 0131 496 0000 ", email: " hello@harbour.example ", hours: [" ", ""] } }), opts) as SitePlan)
        .contact,
    ).toEqual({ phone: "0131 496 0000", email: "hello@harbour.example" })
  })

  it("drops contact details past their limits, and email addresses that aren't one", () => {
    const contact = (c: Partial<SitePlanInput["contact"]>) =>
      (normalizeSitePlan(input({ contact: { address: null, phone: null, email: null, hours: [], ...c } }), opts) as SitePlan).contact
    expect(contact({ address: "a".repeat(200) })).toEqual({ address: "a".repeat(200) })
    expect(contact({ address: "a".repeat(201) })).toBeUndefined()
    expect(contact({ phone: "1".repeat(40) })).toEqual({ phone: "1".repeat(40) })
    expect(contact({ phone: "1".repeat(41) })).toBeUndefined()
    const email = `${"a".repeat(242)}@example.com`
    expect(email).toHaveLength(254)
    expect(contact({ email })).toEqual({ email })
    expect(contact({ email: `a${email}` })).toBeUndefined()
    for (const bad of ["a@b", "a@@b.com", "a@b@c.com", "@b.com", "a@.", "a b@c.com", "hello.example"]) expect(contact({ email: bad }), bad).toBeUndefined()
    const hours = Array.from({ length: 9 }, (_, i) => `Day ${i}`)
    expect(contact({ hours })?.hours).toEqual(hours.slice(0, 7))
    expect(contact({ hours: ["x".repeat(81), "Sat 9–1"] })?.hours).toEqual(["Sat 9–1"])
  })
})

describe("mergeSitePlan", () => {
  it("merges the changes into the saved plan and returns the website's plan", async () => {
    const saved = normalizeSitePlan(input(), opts) as SitePlan
    returned.rows = [{ platform: "web", plan: { ...saved, siteName: "Shore Physio" } }]
    await expect(mergeSitePlan("p1", { siteName: "Shore Physio" })).resolves.toEqual({ ...saved, siteName: "Shore Physio" })
    expect(returned.set).toHaveLength(1)
  })

  it("only ever updates a website's row", async () => {
    returned.where.length = 0
    returned.rows = [{ platform: "web", plan: normalizeSitePlan(input(), opts) }]
    await mergeSitePlan("p1", { siteName: "Shore Physio" })
    const query = new PgDialect().sqlToQuery(returned.where[0] as SQL)
    expect(query.sql).toMatch(/"projects"\."id" = \$1 and "projects"\."platform" = \$2/)
    expect(query.params).toEqual(["p1", "web"])
  })

  it("throws when the project isn't a website", async () => {
    returned.rows = [{ platform: "ios-android", plan: { screens: [] } }]
    await expect(mergeSitePlan("p1", { siteName: "x" })).rejects.toThrow()
  })
})

describe("siteComponentProblem", () => {
  it("keeps every component out of the folders AppxPrompt generates", () => {
    expect(siteComponentProblem({ name: "AccountMenu", feature: "appx" }, [])).toMatch(/a folder AppxPrompt generates/)
    expect(siteComponentProblem({ name: "SignedInOnly", feature: "account" }, [])).toMatch(/already the name/)
    expect(siteComponentProblem({ name: "AccountMenu", feature: "account" }, [])).toBeNull()
  })
})
