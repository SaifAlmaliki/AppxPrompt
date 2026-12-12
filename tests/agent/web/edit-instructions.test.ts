import { describe, expect, it, vi } from "vitest"

// The instructions read these when their module loads, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("IMAGEKIT_ENABLED", "")
  vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
})

import { SITE_PAGE_INSTRUCTIONS, SITE_REVIEW_INSTRUCTIONS, webPlannerInstructions, type WebPlannerState } from "@/lib/agent/web/instructions"
import { EDIT_CREDITS, SCREEN_CREDITS } from "@/lib/plans"
import type { SitePlan } from "@/lib/site-protocol"

import { sitePlanFixture } from "./fixtures"

const plan: SitePlan = { ...sitePlanFixture(), components: [{ name: "BookingForm", feature: "booking", purpose: "The booking form." }] }

const BUILT_SITE_STATE: WebPlannerState = {
  status: "ready",
  plan,
  builtPages: 3,
  assetNames: [],
  account: { plan: "free", credits: 100 },
  locale: "en",
}

/** The section of the planner's instructions under `heading`, up to the next heading. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`# ${heading}\n`)
  expect(start, heading).toBeGreaterThanOrEqual(0)
  const end = text.indexOf("\n# ", start + 1)
  return text.slice(start, end === -1 ? undefined : end)
}

describe("the web planner edits a built site", () => {
  const text = webPlannerInstructions(BUILT_SITE_STATE)
  const changing = section(text, "Changing a built site")
  const selected = section(text, "A selected element")

  it("teaches update_app's fields and set_theme, and no tool that doesn't exist", () => {
    for (const word of ["update_app", "editPages", "addPages", "removePageIds", "addComponents", "editComponents", "linkFrom", "`navigation`", "`siteName`", "`contact`", "set_theme"]) {
      expect(changing).toContain(word)
    }
    expect(text).toContain("<selected-element")
    expect(text).not.toContain("shellChange")
    expect(text).not.toContain("directionChanged")
  })

  it("no longer says editing by chat is coming", () => {
    expect(text).not.toMatch(/by chat[^.\n]*coming/i)
    expect(section(text, "Current project")).not.toMatch(/coming update/)
    expect(changing).toMatch(/no longer true/)
  })

  it("puts the whole message in one call, with the complete page and an empty request for a rename or move", () => {
    expect(changing).toMatch(/one call/)
    expect(changing).toMatch(/complete updated details/)
    expect(changing).toContain('`""`')
    expect(changing).toMatch(/only its name, path, kind or access changes/)
  })

  it("makes a new page reachable and keeps the home page at /", () => {
    expect(changing).toMatch(/reachable[^\n]*`navigation`[^\n]*`linkFrom`/)
    expect(changing).toMatch(/"\/"[^\n]*can't be removed or moved/)
  })

  it("switches the direction only through set_theme, which restyles without rebuilding and is free", () => {
    const line = changing.split("\n").find((l) => l.includes("`set_theme`") && l.includes("direction"))
    expect(line).toBeDefined()
    expect(line).toMatch(/without rebuilding/)
    expect(line).toMatch(/free/)
    // update_app has no direction field.
    expect(text).not.toContain("`direction`")
  })

  it("prices a round from the code: the edit fee and the page price, free for navigation, name and contact alone", () => {
    expect(changing).toContain(`${EDIT_CREDITS} credits`)
    expect(changing).toContain(`${SCREEN_CREDITS} credits for each new page`)
    expect(changing).toMatch(/only the navigation, the site name or the contact details is free/)
    expect(changing).toMatch(/rebuilds no page/)
  })

  it("adds a signed-in page with the sign-in page it needs", () => {
    expect(changing).toMatch(/signed-in page[^\n]*"\/sign-in"/i)
    expect(text).not.toMatch(/sign-in is coming/i)
  })

  it("sets up the backend of a built site", () => {
    const backend = section(text, "The site's backend")
    expect(backend).toContain("`setup_backend`")
    expect(backend).toContain("`request_backend`")
    expect(text).not.toMatch(/Connecting a backend arrives in a coming update/)
  })

  it("after update_app, says what's starting without claiming it's done", () => {
    expect(changing).toMatch(/After `update_app`, reply with one short sentence[^\n]*don't say it's finished/)
  })

  it("after update_app, words each of its two answers: a free change done, a round of changes still to come", () => {
    const line = changing.split("\n").find((l) => l.startsWith("- After `update_app`"))!
    // As update_app answers: "no page is rebuilt" for a free change, "don't say they're finished yet" for a round.
    expect(line).toMatch(/no page is rebuilt[^.]*updated/)
    expect(line).toMatch(/Otherwise[^.]*don't say it's finished: a message follows when it is\./)
  })

  it("maps a selected element to its page, its component, or the generated shell", () => {
    expect(selected).toContain('`<selected-element file="..." line="..." label="..." screen="...">`')
    expect(selected).toMatch(/Change that element and nothing else/)
    expect(selected).toMatch(/page's file[^\n]*`editPages`/)
    expect(selected).toMatch(/components\/<feature>\/<kebab-name>\.tsx[^\n]*`editComponents`/)
    expect(selected).toMatch(/header, footer and layouts[^\n]*`navigation`, `siteName` or `contact`[^\n]*`set_theme`/)
    expect(selected).toMatch(/never mention the block, the file, or the line/)
  })

  it("may point a simple tweak to Edit mode, but still makes the change", () => {
    expect(selected).toMatch(/Edit mode/)
    expect(selected).toMatch(/text, images, spacing and colours by hand/)
    expect(selected).toMatch(/still make the change/)
  })
})

describe("teaching how to change a built site", () => {
  const state = (status: WebPlannerState["status"], builtPages: number, withPlan = true): WebPlannerState => ({
    ...BUILT_SITE_STATE,
    status,
    builtPages,
    plan: withPlan ? plan : null,
  })

  it.each([
    ["the interview", state("planning", 0, false)],
    ["a proposed plan", state("planning", 0)],
    ["the first build", state("building", 0)],
    ["a first build that failed before any page", state("failed", 0)],
  ])("leaves it out during %s", (_label, current) => {
    expect(webPlannerInstructions(current)).not.toContain("# Changing a built site")
  })

  it.each([
    ["a ready site", state("ready", 3)],
    ["a failed round with built pages", state("failed", 2)],
    ["a rebuild of a built site", state("building", 3)],
  ])("teaches it for %s", (_label, current) => {
    expect(webPlannerInstructions(current)).toContain("# Changing a built site")
  })
})

describe("copy stays click-editable", () => {
  it("tells pages to write lists inline in the prop, never in a top-level const or a spread", () => {
    expect(SITE_PAGE_INSTRUCTIONS).toMatch(/services=\{\[\{ name: /)
    expect(SITE_PAGE_INSTRUCTIONS).toContain("never in a top-level `const`")
    expect(SITE_PAGE_INSTRUCTIONS).toContain("{...hero}")
  })

  it("has the reviewer flag spreads and top-level const copy as a copy-quality problem", () => {
    const line = SITE_REVIEW_INSTRUCTIONS.split("\n").find((l) => l.startsWith("- copy quality:"))
    expect(line).toBeDefined()
    expect(line).toContain("{...hero}")
    expect(line).toContain("top-level `const`")
  })
})
