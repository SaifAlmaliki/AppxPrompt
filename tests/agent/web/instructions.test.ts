import { describe, expect, it, vi } from "vitest"

// The instructions read these when their module loads, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("IMAGEKIT_ENABLED", "")
  vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
})

import { MAX_INTERVIEW_REPLIES, MIN_CONFIDENCE, MIN_INTERVIEW_REPLIES } from "@/lib/agent/first-plan-gate"
import { BANNED_LOOKS, BANNED_PHRASES, REVIEW_RUBRIC, SITE_STAND_IN_NOTE } from "@/lib/agent/web/content-rules"
import * as web from "@/lib/agent/web/instructions"
import {
  SITE_ARCHITECTURE,
  SITE_COMPONENT_INSTRUCTIONS,
  SITE_FIX_INSTRUCTIONS,
  SITE_FOUNDATION_INSTRUCTIONS,
  SITE_PAGE_INSTRUCTIONS,
  SITE_REVIEW_INSTRUCTIONS,
  siteComponentPrompt,
  siteFixPrompt,
  siteFoundationPrompt,
  sitePagePrompt,
  SITE_LINE_WIDTH,
  siteReviewPrompt,
  webPlannerInstructions,
  type WebPlannerState,
} from "@/lib/agent/web/instructions"
import { CONTACT_LIMITS, headerLinkLimit } from "@/lib/agent/web/site-plan"
import { MAX_FIXED_WIDTH } from "@/lib/generated-site/token-check"
import siteBiome from "@/site-template/biome.json"
import { DESIGN_DIRECTIONS, DIRECTION_IDS, SITE_COLOR_TOKENS } from "@/lib/generated-site/directions"
import { FOOTER_VARIANTS, HEADER_VARIANTS } from "@/lib/generated-site/generate/shell"
import { SAMPLE_COPY } from "@/lib/generated-site/sample-copy"
import { SECTION_LIBRARY, UI_KIT } from "@/lib/generated-site/sections"
import { PLANS, SCREEN_CREDITS } from "@/lib/plans"
import { siteComponentPath, type SitePlan } from "@/lib/site-protocol"

import { sitePlanFixture } from "./fixtures"

function state(overrides: Partial<WebPlannerState> = {}): WebPlannerState {
  return {
    status: "planning",
    plan: null,
    builtPages: 0,
    assetNames: [],
    account: { plan: "free", credits: 100 },
    locale: "en",
    ...overrides,
  }
}

const plan: SitePlan = sitePlanFixture()

const BUILDER_STRINGS = { SITE_COMPONENT_INSTRUCTIONS, SITE_PAGE_INSTRUCTIONS }

describe("web planner instructions", () => {
  const text = webPlannerInstructions(state({ plan: null, account: { plan: "free", credits: 100 } }))

  it("reads a picked element's block as the workspace's, as the mobile planner does, and its thread keeps it", async () => {
    const { toInputItems } = await import("@/lib/agent/planner-run")
    const { messageWithElement } = await import("@/lib/agent-protocol")
    expect(text).toContain('`<selected-element file="..." line="..." label="..." screen="...">`')
    expect(text).toContain("they didn't write it")
    const content = messageWithElement("Make this bigger", { file: "app/(marketing)/page.tsx", line: 3, label: "Heading", screen: "Home", snippet: "<h1>Hi</h1>" })
    const [item] = toInputItems([{ role: "user", content }]) as { role: string; content: unknown }[]
    expect(item.role).toBe("user")
    expect(JSON.stringify(item.content)).toContain('<selected-element file=\\"app/(marketing)/page.tsx\\" line=\\"3\\"')
  })

  it("plays a web designer and Next.js engineer, never a mobile one", () => {
    expect(text).toMatch(/senior web designer and Next\.js engineer/)
    expect(text).not.toMatch(/React Native|Expo/)
    expect(text).toContain("A question and a plan never happen in the same turn.")
  })

  it("lists every design direction with its fonts, audience and themes", () => {
    for (const id of DIRECTION_IDS) {
      const direction = DESIGN_DIRECTIONS[id]
      expect(text).toContain(direction.name)
      expect(text).toContain(direction.description)
      expect(text).toContain(direction.fonts.display.family)
      expect(text).toContain(direction.fonts.text.family)
      for (const suited of direction.suitedTo) expect(text).toContain(suited)
      for (const theme of direction.themes) expect(text).toContain(`"${theme.id}"`)
    }
  })

  it("gives Arabic sites their Arabic fonts and asks for Arabic", () => {
    const arabic = webPlannerInstructions(state({ locale: "ar" }))
    expect(arabic).toMatch(/Arabic/)
    expect(arabic).toContain("Noto Kufi Arabic")
    expect(text).not.toContain("Noto Kufi Arabic")
  })

  it("takes the page limit and cost from the plans", () => {
    expect(text).toContain("5 pages")
    expect(text).toContain(`${PLANS.free.maxScreens} pages`)
    expect(text).toContain(`${SCREEN_CREDITS} credits`)
    expect(webPlannerInstructions(state({ account: { plan: "pro", credits: 900 } }))).toContain(`${PLANS.pro.maxScreens} pages`)
  })

  it("bans the filler phrases and the banned looks", () => {
    for (const phrase of ["Unlock your potential", "Elevate your experience", "Welcome to our website"]) expect(text).toContain(phrase)
    for (const phrase of BANNED_PHRASES) expect(text.toLowerCase()).toContain(phrase)
    for (const look of BANNED_LOOKS) expect(text).toContain(look)
  })

  it("interviews first, as mobile does", () => {
    expect(text).toContain("Interviewing before the plan")
    expect(text).toContain(`at least ${MIN_INTERVIEW_REPLIES}`)
    expect(text).toContain(String(MAX_INTERVIEW_REPLIES))
    expect(text).toContain(`${MIN_CONFIDENCE}%`)
    for (const must of [
      '"1. "',
      "reply with a number",
      "exactly one question",
      "Don't call `propose_plan` or `confirm_plan` in a turn where you ask a question",
      "opening hours",
      '"1 and 3"',
      "confidence",
      "openDecisions",
    ]) {
      expect(text).toContain(must)
    }
    expect(webPlannerInstructions(state({ plan: sitePlanFixture() }))).toContain("Once a plan is on screen")
  })

  it("never invents the business's contact details", () => {
    expect(webPlannerInstructions(state({ plan: null }))).toMatch(/never invented/)
    expect(text).toContain("`contact`")
  })

  it("lists the header and footer layouts with their link limits, from the section library", () => {
    for (const variant of HEADER_VARIANTS) {
      expect(text).toContain(`"${variant}"`)
      expect(text).toContain(`at most ${headerLinkLimit(variant)} links`)
    }
    for (const variant of FOOTER_VARIANTS) expect(text).toContain(`"${variant}"`)
    expect(text).toContain("a two-tier masthead with the name in the middle (editorial and luxury)")
    expect(text).toContain("keeps it to one quiet line (portfolios, luxury, bold brands)")
    expect(text).toMatch(/null.{0,40}direction's own/)
  })

  it("plans signed-in pages with a public sign-in page, now that visitors can sign in", () => {
    expect(text).not.toMatch(/sign-in is coming/i)
    expect(text).not.toMatch(/never plan a signed-in page/i)
    expect(text).not.toContain("`signIn` false")
    expect(text).toMatch(/"app", access "signed-in"/)
    expect(text).toMatch(/"\/sign-in"/)
  })

  it("says the owner opens the admin with Open admin, and what it shows before the backend", () => {
    expect(text).not.toMatch(/Until owner sign-in arrives/)
    expect(text).toMatch(/Open admin/)
    expect(text).toMatch(/every customer's records/)
    expect(text).toMatch(/sample records and what was sent from this browser/)
  })

  it("tells the planner about the site's backend and its status", () => {
    expect(text).toContain("# The site's backend")
    expect(text).toContain("`request_backend`")
    expect(text).toContain("`setup_backend`")
    const connected = webPlannerInstructions(
      state({ backend: { available: true, accountConnected: true, state: "ready", services: [{ type: "postgres", status: "ready" }], dashboardUrl: null, error: null } }),
    )
    expect(connected).toMatch(/- Backend: CloudHike, connected and running\. Services: postgres \(ready\)\./)
    expect(text).toMatch(/- Backend: not connected/)
  })

  it("keeps contact details within what the plan keeps", () => {
    expect(text).toContain(`at most ${CONTACT_LIMITS.address} characters`)
    expect(text).toContain(`at most ${CONTACT_LIMITS.phone}`)
    expect(text).toContain(`at most ${CONTACT_LIMITS.hoursLines} lines of hours of up to ${CONTACT_LIMITS.hoursLine} characters`)
    expect(text).toContain("dropped, not cut")
  })

  it("keeps the paths the site reserves", () => {
    for (const path of ['"/api"', '"/_next"', '"/opengraph-image"', '"/appx"']) expect(text).toContain(path)
  })

  it("keeps other people's records out of shared data", () => {
    expect(text).toMatch(/never `shared`/)
  })

  it("changes a built site by chat, and says only uploads are coming", () => {
    const built = webPlannerInstructions(state({ status: "ready", plan: sitePlanFixture(), builtPages: 3 }))
    expect(built).toMatch(/Any change they ask for, make it/)
    expect(built).not.toMatch(/Connecting a backend arrives in a coming update/)
    expect(built).toMatch(/# Not available for websites yet\n- File uploads/)
    expect(built).not.toMatch(/Ask exactly one question/)
  })

  it("names the site's own components with their files, so update_app can edit them", () => {
    const withComponent = { ...sitePlanFixture(), components: [{ name: "BookingForm", feature: "booking", purpose: "The booking form." }] }
    const built = webPlannerInstructions(state({ status: "ready", plan: withComponent, builtPages: 3 }))
    expect(built).toContain("- The site's own components: BookingForm (`components/booking/booking-form.tsx`: The booking form.)")
    expect(text).not.toContain("The site's own components:")
  })

  it("names the reference files by name only", () => {
    expect(webPlannerInstructions(state({ assetNames: ["menu.pdf"] }))).toContain("menu.pdf")
  })
})

describe("site builder instructions", () => {
  it.each(Object.entries(BUILDER_STRINGS))("%s teaches current Next.js and the site's architecture", (_, s) => {
    for (const must of ['"use client"', "next/link", "next/image", "lib/site-config.ts", "lib/env.ts", "components/ui", "biome check", "focus-visible"]) {
      expect(s).toContain(must)
    }
    expect(s).toContain("`preload`")
    expect(s).toContain("`priority` is deprecated")
  })

  it("gives the component builder and the fixer the whole architecture, and pages a shorter form widget", () => {
    expect(SITE_COMPONENT_INSTRUCTIONS).toContain(SITE_ARCHITECTURE)
    expect(SITE_FIX_INSTRUCTIONS).toContain(SITE_ARCHITECTURE)
    const widget = SECTION_LIBRARY.find((entry) => entry.name === "BookingWidget")!
    expect(SITE_ARCHITECTURE).toContain(widget.purpose)
    expect(SITE_PAGE_INSTRUCTIONS).not.toContain(widget.purpose)
    expect(SITE_PAGE_INSTRUCTIONS).toContain(widget.props)
    expect(SITE_PAGE_INSTRUCTIONS).toMatch(/through the site's wrapper component \(such as BookingForm\)/)
  })

  it("tells a page how to fill the booking widget's props", () => {
    expect(SITE_PAGE_INSTRUCTIONS).toMatch(/`timeZone` is the business's IANA zone/)
    expect(SITE_PAGE_INSTRUCTIONS).toContain('`times` are "HH:mm"')
    expect(SITE_PAGE_INSTRUCTIONS).toContain("`closedWeekdays` uses 0 = Sunday")
    expect(SITE_PAGE_INSTRUCTIONS).toContain('`today` is "yyyy-MM-dd"')
  })

  it.each(Object.entries(BUILDER_STRINGS))("%s imports by @/ or package, never by a relative path", (_, s) => {
    expect(s).toMatch(/never by a relative path \("\.\/", "\.\.\/"\)/)
  })

  it("lists every section with its props, and every kit component", () => {
    for (const entry of SECTION_LIBRARY) {
      expect(SITE_ARCHITECTURE).toContain(entry.name)
      if (entry.name === "SiteHeader" || entry.name === "SiteFooter") expect(SITE_ARCHITECTURE).not.toContain(entry.props)
      else expect(SITE_ARCHITECTURE).toContain(entry.props)
    }
    expect(SITE_ARCHITECTURE).toMatch(/SiteFooter \(`components\/sections\/site-footer.tsx`\): the layouts render them; a page never does/)
    for (const entry of UI_KIT) expect(SITE_ARCHITECTURE).toContain(entry.name)
    for (const name of ["SkipLink", "ThemeProvider", "ThemeToggle", "CalendarDayButton"]) {
      expect(SITE_ARCHITECTURE).not.toContain(UI_KIT.find((entry) => entry.name === name)!.purpose)
    }
    expect(SITE_ARCHITECTURE).not.toMatch(/don't do yet/)
    for (const group of ["app/(marketing)", "app/(app)", "app/(admin)", "components/sections", "lib/utils.ts", "lib/fonts.ts", "lib/schemas", "lib/backend", "server/"]) {
      expect(SITE_ARCHITECTURE).toContain(group)
    }
  })

  it("keeps the type, width and formatting rules true to the template", () => {
    for (const s of Object.values(BUILDER_STRINGS)) {
      // text-2xl is the floor of text-title, the h2 size, and larger than it on narrower screens in some directions.
      expect(s).toContain("`text-xl` or `text-lg` for an h3")
      expect(s).not.toContain("text-2xl")
      expect(s).toContain(
        `no fixed width over ${MAX_FIXED_WIDTH} px unless the class has an \`sm:\` or wider prefix; prefer \`max-w-*\`, fractions or fluid widths`,
      )
      expect(s).toContain(`lines of at most ${siteBiome.formatter.lineWidth} characters`)
    }
    expect(SITE_LINE_WIDTH).toBe(80)
  })

  it("titles the home page without the suffix, and lets an owner page open without a hero", () => {
    expect(SITE_PAGE_INSTRUCTIONS).toMatch(/home page leaves `title` out/)
    expect(SITE_PAGE_INSTRUCTIONS).toContain("title: { absolute:")
    expect(SITE_PAGE_INSTRUCTIONS).toContain("<SectionHeading level={1}")
  })

  it("names every colour token", () => {
    for (const s of Object.values(BUILDER_STRINGS)) for (const token of SITE_COLOR_TOKENS) expect(s).toContain(token)
  })

  it("teaches the page rules", () => {
    expect(SITE_PAGE_INSTRUCTIONS).toContain("openGraph")
    for (const must of ["Testimonials", "quotes the owner supplied", "omitted", SITE_STAND_IN_NOTE, "siteConfig.contact", "index: false"]) {
      expect(SITE_PAGE_INSTRUCTIONS).toContain(must)
    }
    expect(SITE_PAGE_INSTRUCTIONS).toMatch(/never appear in a real site/)
    expect(SITE_PAGE_INSTRUCTIONS).toMatch(/keep the note while any stand-in content remains/i)
    for (const look of BANNED_LOOKS) expect(SITE_PAGE_INSTRUCTIONS).toContain(look)
  })

  it("asks the foundation for collections and at most six components as JSON", () => {
    expect(SITE_FOUNDATION_INSTRUCTIONS).toContain('"collections"')
    expect(SITE_FOUNDATION_INSTRUCTIONS).toContain('"components"')
    expect(SITE_FOUNDATION_INSTRUCTIONS).toMatch(/at most 6/)
  })

  it("asks the reviewer for JSON fixes against the rubric", () => {
    expect(SITE_REVIEW_INSTRUCTIONS).toContain('"fixes"')
    for (const item of REVIEW_RUBRIC) expect(SITE_REVIEW_INSTRUCTIONS).toContain(item)
  })

  it("asks the fixer for the whole file", () => {
    expect(SITE_FIX_INSTRUCTIONS).toMatch(/complete file/)
  })

  it("never mentions React Native or Expo in any exported string", () => {
    for (const [name, value] of Object.entries(web)) {
      if (typeof value === "string") expect(value, name).not.toMatch(/React Native|Expo/)
    }
  })
})

describe("site builder prompts", () => {
  const pagePrompt = sitePagePrompt({ plan, page: plan.pages[1], components: [], styleReference: null })

  it("gives the page its path, file and the site's pages", () => {
    expect(pagePrompt).toContain(plan.pages[1].path)
    expect(pagePrompt).toContain("app/(marketing)/services/page.tsx")
    for (const page of plan.pages) expect(pagePrompt).toContain(page.path)
  })

  it("never has a public page link to an owner page", () => {
    expect(pagePrompt).toContain('"/admin" (admin, owner) (an owner page: never link to it)')
  })

  it("carries no sample-site copy", () => {
    expect(pagePrompt).not.toMatch(/Example Lane|EX0 0EX/)
    expect(pagePrompt).not.toContain(SAMPLE_COPY.en.home.testimonials.items[0].quote)
  })

  it("says which contact details exist", () => {
    expect(pagePrompt).toMatch(/no contact details/i)
    const withContact = sitePagePrompt({
      plan: { ...plan, contact: { phone: "0131 496 0000" } },
      page: plan.pages[1],
      components: [],
      styleReference: null,
    })
    expect(withContact).toContain("siteConfig.contact.phone")
    expect(withContact).not.toContain("siteConfig.contact.address")
  })

  it("passes the components and a style reference", () => {
    const prompt = sitePagePrompt({
      plan,
      page: plan.pages[0],
      components: [{ path: "components/booking/booking-form.tsx", content: "export function BookingForm() {}" }],
      styleReference: "<HeroSplit />",
    })
    expect(prompt).toContain("components/booking/booking-form.tsx")
    expect(prompt).toContain("export function BookingForm() {}")
    expect(prompt).toContain("<HeroSplit />")
  })

  it("tells a component where it lives and what it may use", () => {
    const component = { name: "BookingForm", feature: "booking", purpose: "The booking widget, saving to bookings." }
    const prompt = siteComponentPrompt({ plan, component, earlier: [{ path: "components/shared/price-tag.tsx", content: "export function PriceTag() {}" }] })
    expect(prompt).toContain(siteComponentPath(component))
    expect(prompt).toContain(component.purpose)
    expect(prompt).toContain("export function PriceTag() {}")
    expect(prompt).toContain('"services"')
  })

  it("asks for a change to a page with its current file and the request, keeping the rest", () => {
    const code = 'export default function ServicesPage() {\n  return <main>Hand-written copy</main>\n}\n'
    const prompt = sitePagePrompt({ plan, page: plan.pages[1], components: [], styleReference: null, edit: { code, request: "Add the prices" } })
    expect(prompt).toContain("# Change this page")
    expect(prompt).not.toContain("# Build this page")
    const order = ["# The current file", code, "# Requested change", "Add the prices", "Change only what the request asks", "Write the complete file now."]
    const at = order.map((part) => prompt.indexOf(part))
    expect(at.every((index) => index >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(prompt).toMatch(/copy the owner edited by hand/)
    expect(pagePrompt).not.toContain("# Requested change")
    expect(SITE_PAGE_INSTRUCTIONS).toContain("# Changing a page")
    expect(SITE_PAGE_INSTRUCTIONS).toMatch(/Change only what the request asks; keep everything else, including copy the owner edited by hand/)
  })

  it("asks for a change to a component with its current file and the request", () => {
    const component = { name: "PriceTag", purpose: "A price." }
    const prompt = siteComponentPrompt({ plan, component, earlier: [], edit: { code: "export function PriceTag() { return 1 }", request: "Show pence" } })
    expect(prompt).toContain("# Change this component")
    for (const must of ["# The current file", "export function PriceTag() { return 1 }", "# Requested change", "Show pence", "Change only what the request asks"]) {
      expect(prompt).toContain(must)
    }
    expect(SITE_COMPONENT_INSTRUCTIONS).toContain("# Changing a component")
    const added = siteComponentPrompt({ plan, component, earlier: [], request: "Show the price with its currency" })
    expect(added).toContain("# Write this component")
    expect(added).toContain("Show the price with its currency")
  })

  it("gives the foundation the business and its pages", () => {
    const prompt = siteFoundationPrompt(plan)
    expect(prompt).toContain(plan.siteName)
    for (const page of plan.pages) expect(prompt).toContain(page.purpose)
  })

  it("gives the fixer the file and the problem", () => {
    const prompt = siteFixPrompt({ path: "app/(marketing)/page.tsx", code: "export default 1", problem: "Type error: x" })
    for (const must of ["app/(marketing)/page.tsx", "export default 1", "Type error: x"]) expect(prompt).toContain(must)
  })

  it("tells the fixer an error's line numbers are exact and its column numbers approximate", () => {
    const prompt = siteFixPrompt({ path: "app/(marketing)/page.tsx", code: "export default 1", problem: "page.tsx(3,61): error TS2741" })
    expect(prompt).toMatch(/line numbers[^\n]*exact[^\n]*column numbers[^\n]*approximate/i)
    expect(prompt.indexOf("exact")).toBeGreaterThan(prompt.indexOf("# The error"))
    expect(prompt.indexOf("exact")).toBeLessThan(prompt.indexOf("# The current file"))
  })

  it("gives the reviewer the code, the reference and the leftover problems", () => {
    const prompt = siteReviewPrompt({ plan, page: plan.pages[1], code: "<main />", styleReference: "<HeroSplit />", problems: ["3: bg-blue-500"] })
    for (const must of [plan.pages[1].path, "<main />", "<HeroSplit />", "3: bg-blue-500"]) expect(prompt).toContain(must)
  })

  it("tells the reviewer what a placeholder image is", () => {
    const prompt = siteReviewPrompt({ plan, page: plan.pages[0], code: "x", styleReference: null, problems: [] })
    expect(prompt).toContain("An `Image` whose src starts with `data:image/svg+xml` is a placeholder for an image that couldn't be made")
    expect(prompt).toContain("ImagePlaceholder")
  })

  it("keeps React Native and Expo out of every prompt", () => {
    const prompts = [
      webPlannerInstructions(state({ plan, status: "ready", builtPages: 3 })),
      pagePrompt,
      siteFoundationPrompt(plan),
      siteComponentPrompt({ plan, component: { name: "PriceTag", purpose: "A price." }, earlier: [] }),
      siteFixPrompt({ path: "a", code: "b", problem: "c" }),
      siteReviewPrompt({ plan, page: plan.pages[0], code: "x", styleReference: null, problems: [] }),
    ]
    for (const prompt of prompts) expect(prompt).not.toMatch(/React Native|Expo/)
  })
})

describe("images", () => {
  it("teaches ImageKit generation urls only when ImageKit is on", async () => {
    expect(SITE_PAGE_INSTRUCTIONS).toContain("ImagePlaceholder")
    expect(SITE_PAGE_INSTRUCTIONS).not.toContain("ik-genimg-prompt-")

    vi.stubEnv("IMAGEKIT_ENABLED", "true")
    vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "private_test")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/demo")
    vi.resetModules()
    const withImages = await import("@/lib/agent/web/instructions")
    expect(withImages.SITE_PAGE_INSTRUCTIONS).toContain("https://ik.imagekit.io/demo/ik-genimg-prompt-")
    expect(withImages.SITE_COMPONENT_INSTRUCTIONS).toContain("https://ik.imagekit.io/demo/ik-genimg-prompt-")
    vi.unstubAllEnvs()
  })
})
