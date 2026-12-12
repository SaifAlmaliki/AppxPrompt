import { describe, expect, it } from "vitest"

import {
  linksToPath,
  planSiteChanges,
  rewriteSiteLinks,
  siteChangeTitle,
  siteLinkMoves,
  type SiteChangeRequest,
  type SiteChanges,
} from "@/lib/agent/web/changes"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { buildCost, buildCostParts, EDIT_CREDITS, SCREEN_CREDITS } from "@/lib/plans"
import { pageFilePath, type PlannedPage, type SitePlan } from "@/lib/site-protocol"

const home: PlannedPage = { id: "home", name: "Home", path: "/", purpose: "Introduce the clinic", keyElements: ["hero"], kind: "marketing", access: "public" }
const services: PlannedPage = { id: "services", name: "Services", path: "/services", purpose: "List the treatments", keyElements: ["prices"], kind: "marketing", access: "public" }
const about: PlannedPage = { id: "about", name: "About", path: "/about", purpose: "Meet the team", keyElements: ["story"], kind: "marketing", access: "public" }
const book: PlannedPage = { id: "book", name: "Book", path: "/book", purpose: "Book a visit", keyElements: ["booking form"], kind: "app", access: "public" }

function sitePlan(extra: Partial<SitePlan> = {}): SitePlan {
  return {
    siteName: "Harbour Physio",
    tagline: "Physiotherapy in Leith",
    summary: "A physiotherapy clinic in Leith.",
    targetUsers: "Runners",
    design: { direction: "calm-clinical", themeId: "linen", mode: "light" },
    pages: [home, services, about, book],
    navigation: {
      header: [
        { label: "Home", path: "/" },
        { label: "Services", path: "/services" },
        { label: "About", path: "/about" },
        { label: "Book", path: "/book" },
      ],
      footer: [{ label: "Services", path: "/services" }],
      signIn: false,
    },
    contact: { phone: "0131 555 0100" },
    collections: [],
    components: [{ name: "ServiceCard", feature: "shared", purpose: "One treatment with its price" }],
    serverRoutes: [],
    locale: "en",
    ...extra,
  }
}

const plan = sitePlan()

const files: SiteFile[] = [
  { path: pageFilePath(home), content: `<Link href="/services">Treatments</Link><Link href="/book">Book</Link>` },
  { path: pageFilePath(services), content: `<ServiceCard /><Link href="/book">Book</Link>` },
  { path: pageFilePath(about), content: `<Link href="/book">Book</Link>` },
  { path: pageFilePath(book), content: `<BookingForm />` },
  { path: "components/shared/service-card.tsx", content: `<Link href="/services#prices">See every treatment</Link>` },
]

const pageRows = plan.pages.map((page) => ({ slug: page.id, code: files.find((file) => file.path === pageFilePath(page))!.content }))

function req(extra: Partial<SiteChangeRequest> = {}): SiteChangeRequest {
  return {
    siteName: null,
    navigation: null,
    contact: null,
    addPages: [],
    editPages: [],
    removePageIds: [],
    addComponents: [],
    editComponents: [],
    ...extra,
  }
}

function page(id: string, path: string, extra: Partial<PlannedPage> & { linkFrom?: string[] } = {}): PlannedPage & { linkFrom: string[] } {
  return { id, name: id.toUpperCase(), path, purpose: `The ${id} page`, keyElements: ["questions"], kind: "marketing", access: "public", linkFrom: [], ...extra }
}

const changed = (request: Partial<SiteChangeRequest>, base = plan, max = 5) => planSiteChanges(base, files, req(request), max) as SiteChanges

describe("planSiteChanges", () => {
  it("moves a renamed page's file, follows it in the navigation and doesn't rebuild it", () => {
    const moved = changed({ editPages: [{ ...services, path: "/treatments", name: "Treatments", request: "" }] })
    expect(moved.moves).toEqual([
      { id: "services", fromPath: "/services", toPath: "/treatments", fromFile: "app/(marketing)/services/page.tsx", toFile: "app/(marketing)/treatments/page.tsx" },
    ])
    expect(moved.plan.navigation.header.map((l) => l.path)).toContain("/treatments")
    expect(moved.plan.navigation.header).toContainEqual({ label: "Treatments", path: "/treatments" })
    expect(moved.plan.navigation.footer).toEqual([{ label: "Treatments", path: "/treatments" }])
    expect(moved.plan.pendingChanges!.edits.services).toBeUndefined()
    expect(moved.plan.pendingChanges!.updated).toEqual(["Treatments"])
    expect(moved.removedFiles).toEqual([])
    expect(generatedSiteFiles(moved.plan).find((f) => f.path === "lib/site-config.ts")!.content).toContain('"/treatments"')
  })

  it("moves the file when only the kind changes", () => {
    const moved = changed({ editPages: [{ ...about, kind: "app", request: "" }] })
    expect(moved.moves).toEqual([{ id: "about", fromPath: "/about", toPath: "/about", fromFile: "app/(marketing)/about/page.tsx", toFile: "app/(app)/about/page.tsx" }])
  })

  it("removes a page, drops its links and asks every page and component that links to it to change", () => {
    const removed = changed({ removePageIds: ["services"] })
    expect(removed.removedPageIds).toEqual(["services"])
    expect(removed.removedFiles).toEqual(["app/(marketing)/services/page.tsx"])
    expect(removed.plan.pages.map((p) => p.id)).toEqual(["home", "about", "book"])
    expect(removed.plan.pendingChanges!.components!.ServiceCard).toEqual({
      purpose: "One treatment with its price",
      request: "The Services page (/services) no longer exists. Remove every link to it.",
    })
    expect(removed.plan.pendingChanges!.edits).toEqual({ home: "The Services page (/services) no longer exists. Remove every link to it." })
    expect(removed.plan.pendingChanges!.removed).toEqual(["Services"])
    expect(removed.plan.navigation.header.map((l) => l.path)).not.toContain("/services")
    expect(removed.plan.navigation.footer).toEqual([])
  })

  it("keeps the home page", () => {
    expect(planSiteChanges(plan, files, req({ removePageIds: ["home"] }), 5)).toMatch(/home page/i)
    expect(planSiteChanges(plan, files, req({ editPages: [{ ...home, path: "/start", request: "" }] }), 5)).toMatch(/home page stays at "\/"/)
    expect(planSiteChanges(plan, files, req({ editPages: [{ ...home, kind: "app", request: "" }] }), 5)).toBe('The home page at "/" must be a public marketing page.')
  })

  it("refuses pages and components it doesn't have", () => {
    expect(planSiteChanges(plan, files, req({ removePageIds: ["blog"] }), 5)).toBe("These pages don't exist: blog. Use the ids in the current plan.")
    expect(planSiteChanges(plan, files, req({ editComponents: [{ name: "PriceTable", request: "x" }] }), 5)).toMatch(/^These components don't exist: PriceTable\./)
  })

  it("refuses a request that changes nothing", () => {
    expect(planSiteChanges(plan, files, req(), 5)).toMatch(/changes nothing/)
  })

  it("needs a link to a new page", () => {
    expect(planSiteChanges(plan, files, req({ addPages: [page("faq", "/faq", { name: "FAQ" })] }), 5)).toMatch(/Nothing links to FAQ/)
    const footer = { ...plan.navigation, footer: [...plan.navigation.footer, { label: "FAQ", path: "/faq" }] }
    expect(changed({ addPages: [page("faq", "/faq", { name: "FAQ" })], navigation: footer }).plan.pages.map((p) => p.id)).toContain("faq")
    // An owner page is never in the navigation.
    expect(changed({ addPages: [page("admin", "/admin", { kind: "admin", access: "owner" })] }).plan.pages.at(-1)!.id).toBe("admin")
  })

  it("asks each linkFrom page for the link, and checks the ids", () => {
    const faq = changed({ addPages: [page("faq", "/faq", { name: "FAQ", linkFrom: ["about"] })] })
    expect(faq.plan.pendingChanges!.edits).toEqual({ about: "Add a link to FAQ (/faq)." })
    expect(faq.plan.pendingChanges!.added).toEqual(["FAQ"])
    expect(planSiteChanges(plan, files, req({ addPages: [page("faq", "/faq", { linkFrom: ["blog"] })] }), 5)).toMatch(/linkFrom names blog/)
  })

  it("puts the link in the purpose of a linkFrom page that has no code yet, so its build adds it", () => {
    const two = changed(
      { addPages: [page("faq", "/faq", { name: "FAQ", linkFrom: ["home"] }), page("help", "/help", { name: "Help", linkFrom: ["faq"] })] },
      plan,
      6,
    )
    expect(two.plan.pages.find((p) => p.id === "faq")!.purpose).toBe("The faq page Add a link to Help (/help).")
    expect(two.plan.pendingChanges!.edits).toEqual({ home: "Add a link to FAQ (/faq)." })

    const unbuilt = planSiteChanges(plan, files.filter((file) => file.path !== pageFilePath(about)), req({ addPages: [page("faq", "/faq", { name: "FAQ", linkFrom: ["about"] })] }), 5) as SiteChanges
    expect(unbuilt.plan.pages.find((p) => p.id === "about")!.purpose).toBe("Meet the team Add a link to FAQ (/faq).")
    expect(unbuilt.plan.pendingChanges!.edits).toEqual({})
  })

  it("doesn't call a removed page's path gone when a moved page takes it", () => {
    const taken = changed({ removePageIds: ["services"], editPages: [{ ...about, path: "/services", request: "" }] })
    expect(taken.moves).toEqual([
      { id: "about", fromPath: "/about", toPath: "/services", fromFile: "app/(marketing)/about/page.tsx", toFile: "app/(marketing)/services/page.tsx" },
    ])
    expect(taken.removedFiles).toEqual([])
    expect(taken.plan.pendingChanges!.edits).toEqual({})
    expect(taken.plan.pendingChanges!.components).toEqual({})
  })

  it("refuses a new page the site already has", () => {
    expect(planSiteChanges(plan, files, req({ addPages: [page("svc", "/services", { linkFrom: ["home"] })] }), 5)).toMatch(/already has/)
    expect(planSiteChanges(plan, files, req({ addPages: [page("about-page", "/team", { name: "About Page", linkFrom: ["home"] })] }), 5)).toMatch(/already has/)
  })

  it("makes new ids unique slugs", () => {
    const added = changed({ addPages: [page("Opening Hours", "/hours", { name: "Hours", linkFrom: ["home"] })] })
    expect(added.plan.pages.at(-1)!.id).toBe("opening-hours")
  })

  it("keeps the page count within the plan", () => {
    const two = [page("a", "/a", { linkFrom: ["home"] }), page("b", "/b", { linkFrom: ["home"] })]
    expect(planSiteChanges(plan, files, req({ addPages: two }), 5)).toMatch(/between 1 and 5/)
    // Over the limit after a downgrade: it can still change, but not grow.
    expect(typeof planSiteChanges(plan, files, req({ editPages: [{ ...about, request: "Shorter" }] }), 3)).toBe("object")
    expect(planSiteChanges(plan, files, req({ addPages: [page("a", "/a", { linkFrom: ["home"] })] }), 3)).toMatch(/That leaves 5 pages\. A site has between 1 and 3/)
    expect(typeof planSiteChanges(plan, files, req({ addPages: [page("a", "/a", { linkFrom: ["home"] })], removePageIds: ["about"] }), 3)).toBe("object")
  })

  it("holds new pages to the rules of a proposed plan", () => {
    const refused = (extra: Partial<PlannedPage>) => planSiteChanges(plan, files, req({ addPages: [page("x", "/x", { linkFrom: ["home"], ...extra })] }), 5)
    expect(refused({ path: "/account", kind: "app", access: "signed-in" })).toMatch(/needs a public app page at "\/sign-in"/)
    expect(refused({ path: "/api" })).toMatch(/keeps paths starting "\/api"/)
    expect(refused({ path: "/appx-preview" })).toMatch(/keeps paths starting/)
    expect(refused({ path: "/opengraph-image" })).toMatch(/keeps paths starting/)
    expect(refused({ path: "/(group)" })).toMatch(/lowercase kebab-case/)
    expect(refused({ path: "/Team" })).toMatch(/lowercase kebab-case/)
    expect(refused({ kind: "admin", access: "owner" })).toMatch(/must be "\/admin" or start with "\/admin\/"/)
    // An owner page is an admin page, so it lives under "/admin".
    expect(refused({ kind: "app", access: "owner" })).toBe(
      `"/x" is marked for the owner, and owner pages are admin pages at "/admin" or a path starting "/admin/". Move it there, or, if it's a customer's own page such as their bookings, give it access "signed-in".`,
    )
    expect(planSiteChanges(plan, files, req({ editPages: [{ ...book, access: "owner", request: "" }] }), 5)).toMatch(/is marked for the owner/)
    expect(planSiteChanges(plan, files, req({ editPages: [{ ...about, path: "/book", request: "" }] }), 5)).toBe(
      'Two pages have the path "/book". Give each page its own path.'
    )
  })

  it("holds the navigation to its rules", () => {
    const header = ["/", "/services", "/about", "/book"].map((path) => ({ label: path, path }))
    expect(planSiteChanges(plan, files, req({ navigation: { ...plan.navigation, header: [...header, { label: "Blog", path: "/blog" }] } }), 5)).toMatch(
      /isn't a planned page/
    )
    const owner = changed({ addPages: [page("admin", "/admin", { kind: "admin", access: "owner" })] }).plan
    expect(planSiteChanges(owner, files, req({ navigation: { ...owner.navigation, footer: [{ label: "Admin", path: "/admin" }] } }), 5)).toMatch(/an owner page/)
    const signIn = changed({ navigation: { ...plan.navigation, signIn: true } })
    expect(signIn.plan.navigation.signIn).toBe(false)
  })

  it("adds signed-in pages with the sign-in page, and turns the header's sign-in link on", () => {
    const pages = [page("account", "/account", { kind: "app", access: "signed-in" }), page("sign-in", "/sign-in", { kind: "app", linkFrom: ["home"] })]
    const added = changed({ addPages: pages, navigation: { ...plan.navigation, footer: [{ label: "Account", path: "/account" }] } }, plan, 6)
    expect(added.plan.navigation.signIn).toBe(true)
    // Dropping the signed-in page turns it off again.
    const withAccount = added.plan
    expect(changed({ removePageIds: ["account"] }, withAccount, 6).plan.navigation.signIn).toBe(false)
  })

  it("moves a page whose access makes it an owner page into the admin group", () => {
    const owner = { ...book, path: "/admin/book", access: "owner" as const, request: "" }
    const header = plan.navigation.header.filter((link) => link.path !== "/book")
    const moved = changed({ editPages: [owner], navigation: { ...plan.navigation, header } })
    expect(moved.plan.pages.find((p) => p.id === "book")).toMatchObject({ kind: "admin", access: "owner" })
    expect(moved.moves).toEqual([{ id: "book", fromPath: "/book", toPath: "/admin/book", fromFile: "app/(app)/book/page.tsx", toFile: "app/(admin)/admin/book/page.tsx" }])
  })

  it("limits the header's links to what its layout holds", () => {
    const six = sitePlan({
      pages: [home, services, about, book, page("faq", "/faq"), page("team", "/team")].map(({ linkFrom: _l, ...p }: PlannedPage & { linkFrom?: string[] }) => p),
    })
    const header = six.pages.map((p) => ({ label: p.name, path: p.path }))
    expect(typeof planSiteChanges(six, files, req({ navigation: { ...six.navigation, header } }), 6)).toBe("object")
    expect(planSiteChanges(six, files, req({ navigation: { ...six.navigation, header, headerVariant: "split" } }), 6)).toMatch(
      /The header has 6 links\. It has at most 5 with the split header/
    )
  })

  it("follows moved pages in a new navigation that still names their old paths", () => {
    const moved = changed({
      editPages: [{ ...services, path: "/treatments", name: "Treatments", request: "" }],
      navigation: { ...plan.navigation, header: [{ label: "Our treatments", path: "/services" }], footer: [{ label: "Gone", path: "/about" }] },
      removePageIds: ["about"],
    })
    expect(moved.plan.navigation.header).toEqual([{ label: "Our treatments", path: "/treatments" }])
    expect(moved.plan.navigation.footer).toEqual([])
  })

  it("queues nothing, so charges nothing, when only the navigation, site name or contact details change", () => {
    const earlier = sitePlan({ pendingChanges: { edits: { about: "Shorter" }, added: [], updated: ["About"], removed: [] } })
    for (const base of [plan, earlier]) {
      const footer = { ...base.navigation, footer: [{ label: "About", path: "/about" }] }
      for (const request of [{ navigation: footer }, { siteName: "Leith Physio" }, { contact: { email: "hello@leithphysio.co.uk" } }]) {
        const free = changed(request, base)
        expect(free.plan.pendingChanges).toBe(base.pendingChanges)
        expect(free.moves).toEqual([])
        expect(free.removedFiles).toEqual([])
      }
    }
    expect(buildCostParts(changed({ siteName: "Leith Physio" }).plan, pageRows).edit).toBe(0)
  })

  it("renames the site and tidies its contact details", () => {
    expect(changed({ siteName: "  Leith Physio " }).plan.siteName).toBe("Leith Physio")
    const contact = changed({ contact: { phone: "1".repeat(41), email: "not an email", address: " 12 Shore, Leith ", hours: ["Mon–Fri 8–6", " "] } }).plan.contact
    expect(contact).toEqual({ address: "12 Shore, Leith", hours: ["Mon–Fri 8–6"] })
    expect(changed({ contact: {} }).plan).not.toHaveProperty("contact")
    expect(changed({ siteName: "Leith Physio" }).plan.contact).toEqual({ phone: "0131 555 0100" })
  })

  it("asks a built page to change only when there's something to change", () => {
    const edits = changed({ editPages: [{ ...about, request: " Shorter copy " }, { ...book, name: "Booking", request: "" }] }).plan.pendingChanges!
    expect(edits.edits).toEqual({ about: "Shorter copy" })
    expect(edits.updated).toEqual(["About", "Booking"])
    // A page with no code yet is written from its plan, so there's nothing to edit.
    const unbuilt = planSiteChanges(plan, files.filter((file) => file.path !== pageFilePath(about)), req({ editPages: [{ ...about, request: "Shorter" }] }), 5) as SiteChanges
    expect(unbuilt.plan.pendingChanges!.edits).toEqual({})
  })

  it("adds components with a feature folder and queues them", () => {
    const next = changed({
      addComponents: [{ name: "PriceTable", feature: "pricing", purpose: " Every price in one table ", request: "Rows of treatment and price" }],
      editComponents: [{ name: "ServiceCard", request: "Show the length" }],
    })
    expect(next.plan.components).toEqual([...plan.components, { name: "PriceTable", feature: "pricing", purpose: "Every price in one table" }])
    expect(next.plan.pendingChanges!.components).toEqual({
      PriceTable: { purpose: "Every price in one table", request: "Rows of treatment and price" },
      ServiceCard: { purpose: "One treatment with its price", request: "Show the length" },
    })
    expect(next.plan.pendingChanges!.added).toEqual(["Price Table"])
    expect(next.plan.pendingChanges!.updated).toEqual(["Service Card"])
    expect(changed({ addComponents: [{ name: "Rating", purpose: "Stars", request: "x" }] }).plan.components.at(-1)).toEqual({ name: "Rating", purpose: "Stars" })
  })

  it("refuses components that can't be added", () => {
    const add = (component: Partial<SiteChangeRequest["addComponents"][number]>) =>
      planSiteChanges(plan, files, req({ addComponents: [{ name: "PriceTable", purpose: "Prices", request: "x", ...component }] }), 5)
    expect(add({ name: "ServiceCard" })).toMatch(/^Can't add ServiceCard\./)
    expect(add({ name: "price-table" })).toMatch(/^Can't add price-table\./)
    expect(add({ name: "Button" })).toMatch(/part of the site's template/)
    expect(add({ feature: "Pricing" })).toMatch(/isn't a kebab-case folder name/)
    expect(add({ feature: "ui" })).toMatch(/template's own folders/)
    // components/appx/ holds the generated SignedInOnly.
    expect(add({ feature: "appx" })).toMatch(/a folder AppxPrompt generates/)
    expect(add({ name: "SignedInOnly", feature: "auth" })).toMatch(/part of the site's template/)
    expect(add({ purpose: " " })).toMatch(/one-sentence purpose/)
    expect(add({ name: "ServiceCARD" })).toMatch(/components\/shared\/service-card\.tsx, which another component already has/)
  })

  it("comes after the work still waiting from an earlier change", () => {
    const earlier = sitePlan({
      pendingChanges: {
        edits: { about: "Add the team photo", services: "List prices" },
        components: { ServiceCard: { purpose: "One treatment with its price", request: "Round corners" } },
        failed: ["ServiceCard"],
        added: ["Gallery"],
        updated: ["About"],
        removed: [],
      },
    })
    const next = changed({ editPages: [{ ...about, request: "Shorter copy" }], editComponents: [{ name: "ServiceCard", request: "Show the length" }], removePageIds: ["services"] }, earlier)
    const pending = next.plan.pendingChanges!
    expect(pending.edits.about).toBe("Add the team photo\nShorter copy")
    expect(pending.edits).not.toHaveProperty("services")
    expect(pending.components!.ServiceCard.request).toBe(
      "Round corners\nShow the length\nThe Services page (/services) no longer exists. Remove every link to it."
    )
    expect(pending.failed).toEqual(["ServiceCard"])
    expect(pending.added).toEqual(["Gallery"])
    expect(pending.updated).toEqual(["About", "Service Card"])
    expect(pending.removed).toEqual(["Services"])
  })

  it("keeps a requeued component's last verified code, so an unchecked attempt never becomes the old code", () => {
    const rewrite = { previousCode: "export function ServiceCard() { return 1 }\n", checked: ["home"], fixRounds: 1 }
    const earlier = sitePlan({
      pendingChanges: {
        edits: {},
        components: { ServiceCard: { purpose: "One treatment with its price", request: "Round corners", rewrite, failedBuild: "b1" } },
        added: [],
        updated: ["Service Card"],
        removed: [],
      },
    })
    const next = changed({ editComponents: [{ name: "ServiceCard", request: "Show the length" }] }, earlier)
    expect(next.plan.pendingChanges!.components!.ServiceCard).toEqual({
      purpose: "One treatment with its price",
      request: "Round corners\nShow the length",
      previousCode: rewrite.previousCode,
    })
    const kept = sitePlan({
      pendingChanges: { ...earlier.pendingChanges!, components: { ServiceCard: { purpose: "One treatment with its price", request: "Round corners", previousCode: "old" } } },
    })
    expect(changed({ editComponents: [{ name: "ServiceCard", request: "x" }] }, kept).plan.pendingChanges!.components!.ServiceCard.previousCode).toBe("old")
  })

  it("costs one round of changes, plus each new page", () => {
    expect(buildCost(changed({ editPages: [{ ...about, request: "Shorter copy" }] }).plan, pageRows)).toBe(EDIT_CREDITS)
    expect(buildCost(changed({ addPages: [page("faq", "/faq", { linkFrom: ["home"] })] }).plan, pageRows)).toBe(EDIT_CREDITS + SCREEN_CREDITS)
  })
})

describe("rewriteSiteLinks", () => {
  it("points links at moved paths, and only at those", () => {
    expect(rewriteSiteLinks(`<Link href="/services">a</Link><Link href="/services/x?y=1#z" /><Link href="/servicesx" />`, new Map([["/services", "/treatments"]]))).toBe(
      `<Link href="/treatments">a</Link><Link href="/treatments/x?y=1#z" /><Link href="/servicesx" />`
    )
    expect(rewriteSiteLinks("href={'/about#team'} to={`/about/${id}`}", new Map([["/about", "/company"]]))).toBe("href={'/company#team'} to={`/company/${id}`}")
    expect(rewriteSiteLinks(`import x from "@/components/services"`, new Map([["/services", "/t"]]))).toBe(`import x from "@/components/services"`)
  })

  it("moves a path by its own entry first", () => {
    const moves = new Map([
      ["/about", "/company"],
      ["/about/team", "/about/team"],
    ])
    expect(rewriteSiteLinks(`"/about/team" "/about/story"`, moves)).toBe(`"/about/team" "/company/story"`)
  })
})

describe("siteLinkMoves", () => {
  const move = (fromPath: string, toPath: string, id = fromPath.slice(1)) => ({
    id,
    fromPath,
    toPath,
    fromFile: `app/(marketing)${fromPath}/page.tsx`,
    toFile: `app/(marketing)${toPath}/page.tsx`,
  })

  it("maps each moved path to its new one and keeps the pages nested under a moved path where they are", () => {
    const pricing = page("pricing", "/services/pricing")
    const pages = [home, { ...services, path: "/treatments" }, pricing, about]
    const links = siteLinkMoves(pages, [move("/services", "/treatments")])
    expect(links).toEqual(
      new Map([
        ["/services", "/treatments"],
        ["/services/pricing", "/services/pricing"],
      ]),
    )
    expect(rewriteSiteLinks(`"/services" "/services/pricing" "/services/x"`, links)).toBe(`"/treatments" "/services/pricing" "/treatments/x"`)
  })

  it("lets a nested page's own move win, swaps paths, and leaves out a move that only changes the kind", () => {
    const team = page("team", "/about/team")
    const pages = [home, { ...about, path: "/company" }, { ...team, path: "/team" }, { ...services, path: "/book" }, { ...book, path: "/services" }]
    const links = siteLinkMoves(pages, [
      move("/about", "/company"),
      move("/about/team", "/team", "team"),
      move("/services", "/book"),
      move("/book", "/services"),
      { ...move("/faq", "/faq"), toFile: "app/(app)/faq/page.tsx" },
    ])
    expect(links).toEqual(
      new Map([
        ["/about", "/company"],
        ["/about/team", "/team"],
        ["/services", "/book"],
        ["/book", "/services"],
      ]),
    )
  })
})

describe("free", () => {
  it("is free exactly when nothing needs a rebuild", () => {
    const earlier = sitePlan({ pendingChanges: { edits: { about: "Shorter" }, added: [], updated: ["About"], removed: [] } })
    expect(changed({ siteName: "Leith Physio" }).free).toBe(true)
    expect(changed({ siteName: "Leith Physio" }, earlier).free).toBe(true)
    expect(changed({ editPages: [{ ...about, request: "Shorter" }] }).free).toBe(false)
  })

  it("isn't free for a move after a round that failed, though the round of changes reads the same", () => {
    const failed = changed({ editPages: [{ ...services, request: "Add the prices" }] }).plan
    const moved = changed({ editPages: [{ ...failed.pages[1], path: "/care", request: "" }] }, failed)
    expect(moved.plan.pendingChanges).toEqual(failed.pendingChanges)
    expect(moved.free).toBe(false)
    expect(moved.moves.map((move) => move.toPath)).toEqual(["/care"])
  })
})

describe("linksToPath", () => {
  it("finds a link to the path itself", () => {
    expect(linksToPath(`<Link href="/services">`, "/services")).toBe(true)
    expect(linksToPath(`<Link href='/services#prices'>`, "/services")).toBe(true)
    expect(linksToPath("href={`/services?tab=1`}", "/services")).toBe(true)
    expect(linksToPath(`<Link href="/services-extra">`, "/services")).toBe(false)
    expect(linksToPath(`<Link href="/services/team">`, "/services")).toBe(false)
  })
})

describe("siteChangeTitle", () => {
  const renamed = { ...plan, siteName: "  Leith   Physio " }
  it("renames the project after the site, as a proposed plan does", () => {
    expect(siteChangeTitle({ title: "Harbour Physio", titleByOwner: false }, plan, renamed)).toBe("Leith Physio")
  })
  it("keeps a name the owner chose, or one that doesn't change", () => {
    expect(siteChangeTitle({ title: "My clinic", titleByOwner: true }, plan, renamed)).toBeNull()
    expect(siteChangeTitle({ title: "Leith Physio", titleByOwner: false }, plan, renamed)).toBeNull()
    expect(siteChangeTitle({ title: "Website", titleByOwner: false }, plan, plan)).toBeNull()
  })
})
