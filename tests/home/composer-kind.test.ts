import { readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }))
vi.mock("@/lib/auth-client", () => ({ useAuth: () => ({ user: null, isPending: false }) }))
vi.mock("@/components/home/sign-in-dialog", () => ({ useSignInDialog: () => ({ openSignIn() {} }) }))
vi.mock("@/components/billing/upgrade-dialog", () => ({ useUpgradeDialog: () => () => {} }))

import { PromptComposer } from "@/components/home/prompt-composer"
import { TemplatesSection } from "@/components/home/templates-section"
import { formats } from "@/i18n/formats"
import en from "@/messages/en.json"
import { kindForEdgeKey } from "@/components/home/kind-switch"
import {
  COMPOSER_BUSY_EVENT,
  COMPOSER_KIND_EVENT,
  composerView,
  kindOfPlatform,
  listenComposerBusy,
  listenComposerKind,
  sendComposerBusy,
  QUICK_PROMPTS,
  quickPromptsFor,
  readUsePromptDetail,
  sendComposerKind,
  TEMPLATES,
  templatesFor,
  WEB_QUICK_PROMPTS,
  WEB_TEMPLATES,
} from "@/lib/home-data"
import { MOBILE_PLATFORMS } from "@/lib/projects"

type Locale = "en" | "ar"
const LOCALES: Locale[] = ["en", "ar"]

function messagesOf(locale: Locale) {
  return JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"))
}

describe("suggestions follow the composer's type", () => {
  it("offers website chips for web and the mobile chips otherwise", () => {
    expect(quickPromptsFor("web").map((p) => p.id)).toEqual([
      "saas-landing",
      "tutoring-centre",
      "event-venue",
      "cleaning-service",
      "dental-clinic",
      "coffee-shop",
    ])
    for (const platform of MOBILE_PLATFORMS) expect(quickPromptsFor(platform)).toBe(QUICK_PROMPTS)
  })

  it("offers website templates for web and the mobile templates otherwise", () => {
    expect(templatesFor("web").map((t) => t.id)).toEqual([
      "physio-clinic",
      "tech-consultancy",
      "restaurant",
      "law-firm",
      "salon-spa",
      "fitness-studio",
      "real-estate",
      "photographer",
    ])
    for (const platform of MOBILE_PLATFORMS) expect(templatesFor(platform)).toBe(TEMPLATES)
  })

  it("keeps chips and templates apart", () => {
    expect(WEB_QUICK_PROMPTS.map((p): string => p.id).filter((id) => WEB_TEMPLATES.some((t) => t.id === id))).toEqual([])
  })
})

describe("website copy", () => {
  it.each(LOCALES)("%s has a label and prompt for every website chip", (locale) => {
    const messages = messagesOf(locale)
    for (const { id } of WEB_QUICK_PROMPTS) {
      expect(messages.quickPrompts[id]).toEqual({ label: expect.any(String), prompt: expect.any(String) })
    }
  })

  it.each(LOCALES)("%s has a complete card for every website template", (locale) => {
    const messages = messagesOf(locale)
    for (const { id } of WEB_TEMPLATES) {
      const card = messages.templates.web[id]
      expect(card).toEqual({
        name: expect.any(String),
        category: expect.any(String),
        description: expect.any(String),
        pages: expect.any(Array),
        prompt: expect.any(String),
      })
      expect(card.pages.length).toBeGreaterThanOrEqual(4)
      // Five pages at most, so every template builds on the Free plan.
      expect(card.pages.length).toBeLessThanOrEqual(5)
      expect(card.prompt.length).toBeGreaterThan(200)
    }
  })

  it.each(LOCALES)("%s template prompts name every page they list", (locale) => {
    const messages = messagesOf(locale)
    for (const { id } of WEB_TEMPLATES) {
      const card = messages.templates.web[id]
      for (const page of card.pages as string[]) expect(card.prompt, `${id}: ${page}`).toContain(page)
    }
  })

  // A page's description runs from its name to the next semicolon.
  function pageClause(prompt: string, page: string, locale: Locale) {
    const start = prompt.indexOf(page + (locale === "en" ? "," : "،"))
    expect(start, page).toBeGreaterThanOrEqual(0)
    const end = prompt.slice(start).search(locale === "en" ? /;|\. / : /؛|\. /)
    return prompt.slice(start, end < 0 ? undefined : start + end)
  }

  it.each(LOCALES)("%s listings, featured homes and timetables come from the owner", (locale) => {
    const messages = messagesOf(locale)
    const fromOwner = locale === "en" ? /I'll give you|ask me/ : /سأعطيك|تسألني/
    const realEstate = messages.templates.web["real-estate"]
    const fitness = messages.templates.web["fitness-studio"]
    const [home, listings, , about] = realEstate.pages as string[]
    for (const page of [home, listings, about]) expect(pageClause(realEstate.prompt, page, locale)).toMatch(fromOwner)
    const [fitnessHome, timetable] = fitness.pages as string[]
    for (const page of [fitnessHome, timetable]) expect(pageClause(fitness.prompt, page, locale)).toMatch(fromOwner)
  })

  it.each(LOCALES)("%s website prompts never plan visitor accounts", (locale) => {
    const messages = messagesOf(locale)
    const prompts = [
      ...WEB_TEMPLATES.map(({ id }) => messages.templates.web[id].prompt as string),
      ...WEB_QUICK_PROMPTS.map(({ id }) => messages.quickPrompts[id].prompt as string),
    ]
    const accounts =
      locale === "en"
        ? /\b(my bookings|my classes|sign[- ]in|log ?in|members?'? area|account)\b/i
        : /(حجوزاتي|حصصي|تسجيل الدخول|منطقة الأعضاء|حساب)/
    for (const prompt of prompts) expect(prompt).not.toMatch(accounts)
  })

  it("has the composer and section labels in both languages", () => {
    for (const locale of LOCALES) {
      const messages = messagesOf(locale)
      expect(messages.composer.kind).toEqual({ label: expect.any(String), app: expect.any(String), web: expect.any(String) })
      expect(messages.templates.kind).toEqual({ label: expect.any(String), app: expect.any(String), web: expect.any(String) })
      expect(messages.templates.pagesLabel).toEqual(expect.any(String))
      for (const key of ["labelWeb", "placeholderWeb", "generateWeb"]) expect(messages.composer[key]).toEqual(expect.any(String))
      for (const key of ["taglineWeb", "heroTitleWeb", "heroSubtitleWeb"]) expect(messages.home[key]).toEqual(expect.any(String))
      expect(messages.meta.home.titleWeb).toEqual(expect.any(String))
      expect(messages.meta.home.descriptionWeb).toEqual(expect.any(String))
    }
  })
})

describe("the use-prompt event", () => {
  it("reads both detail shapes", () => {
    expect(readUsePromptDetail("A recipe app")).toEqual({ prompt: "A recipe app" })
    expect(readUsePromptDetail({ prompt: "A clinic site", platform: "web" }, { webEnabled: true })).toEqual({
      prompt: "A clinic site",
      platform: "web",
    })
    expect(readUsePromptDetail({ prompt: "x", platform: "web" }, { webEnabled: false })).toEqual({ prompt: "x" })
  })

  it("keeps a website platform only when websites are said to be on", () => {
    expect(readUsePromptDetail({ prompt: "x", platform: "web" })).toEqual({ prompt: "x" })
    expect(readUsePromptDetail({ prompt: "x", platform: "android" })).toEqual({ prompt: "x", platform: "android" })
  })

  it("drops what isn't a prompt or a known platform", () => {
    expect(readUsePromptDetail({ prompt: "x", platform: "desktop" })).toEqual({ prompt: "x" })
    expect(readUsePromptDetail({ prompt: "x", platform: "ios" }, { webEnabled: false })).toEqual({ prompt: "x", platform: "ios" })
    expect(readUsePromptDetail(42)).toBeNull()
    expect(readUsePromptDetail({ platform: "web" })).toBeNull()
    expect(readUsePromptDetail(null)).toBeNull()
  })
})

describe("the composer-kind event", () => {
  it("names the event and maps platforms to kinds", () => {
    expect(COMPOSER_KIND_EVENT).toBe("appxprompt:composer-kind")
    expect(kindOfPlatform("web")).toBe("web")
    for (const platform of MOBILE_PLATFORMS) expect(kindOfPlatform(platform)).toBe("app")
  })

  it("delivers a kind to the other side only, so neither hears its own echo", () => {
    const target = new EventTarget()
    const heardByComposer: string[] = []
    const heardByTemplates: string[] = []
    const stopComposer = listenComposerKind(target, "composer", (kind) => heardByComposer.push(kind))
    const stopTemplates = listenComposerKind(target, "templates", (kind) => heardByTemplates.push(kind))

    sendComposerKind(target, "web", "composer")
    sendComposerKind(target, "app", "templates")

    expect(heardByTemplates).toEqual(["web"])
    expect(heardByComposer).toEqual(["app"])

    stopComposer()
    stopTemplates()
    sendComposerKind(target, "web", "templates")
    expect(heardByComposer).toEqual(["app"])
  })

  it("ignores events that aren't a kind", () => {
    const target = new EventTarget()
    const heard: string[] = []
    listenComposerKind(target, "templates", (kind) => heard.push(kind))
    target.dispatchEvent(new CustomEvent(COMPOSER_KIND_EVENT, { detail: "web" }))
    target.dispatchEvent(new CustomEvent(COMPOSER_KIND_EVENT, { detail: { kind: "desktop", source: "composer" } }))
    expect(heard).toEqual([])
  })
})

describe("the composer-busy event", () => {
  it("tells the section when the composer starts and stops creating a project", () => {
    const target = new EventTarget()
    const heard: boolean[] = []
    const stop = listenComposerBusy(target, (busy) => heard.push(busy))
    sendComposerBusy(target, true)
    sendComposerBusy(target, false)
    target.dispatchEvent(new CustomEvent(COMPOSER_BUSY_EVENT, { detail: { busy: "yes" } }))
    target.dispatchEvent(new CustomEvent(COMPOSER_BUSY_EVENT, { detail: null }))
    stop()
    sendComposerBusy(target, true)
    expect(heard).toEqual([true, false])
  })
})

describe("the type switch's keys", () => {
  it("jumps to the first option on Home and the last on End", () => {
    expect(kindForEdgeKey("Home")).toBe("app")
    expect(kindForEdgeKey("End")).toBe("web")
    for (const key of ["ArrowLeft", "ArrowRight", "Enter", " ", "Tab"]) expect(kindForEdgeKey(key)).toBeNull()
  })
})

describe("the composer's view", () => {
  it("is exactly today's with websites off", () => {
    for (const platform of MOBILE_PLATFORMS) {
      expect(composerView(false, platform)).toEqual({
        showKindSwitch: false,
        showPlatformMenu: true,
        platformOptions: MOBILE_PLATFORMS,
        copy: { label: "label", placeholder: "placeholder", generate: "generate" },
        quickPrompts: QUICK_PROMPTS,
      })
    }
  })

  it("adds the type switch and website copy with websites on", () => {
    expect(composerView(true, "ios-android")).toEqual({
      showKindSwitch: true,
      showPlatformMenu: true,
      platformOptions: MOBILE_PLATFORMS,
      copy: { label: "label", placeholder: "placeholder", generate: "generate" },
      quickPrompts: QUICK_PROMPTS,
    })
    expect(composerView(true, "web")).toEqual({
      showKindSwitch: true,
      showPlatformMenu: false,
      platformOptions: MOBILE_PLATFORMS,
      copy: { label: "labelWeb", placeholder: "placeholderWeb", generate: "generateWeb" },
      quickPrompts: WEB_QUICK_PROMPTS,
    })
  })
})

describe("the composer", () => {
  function render(webProjects: boolean) {
    return renderToStaticMarkup(
      createElement(NextIntlClientProvider, { locale: "en", messages: en, formats, children: createElement(PromptComposer, { webProjects }) })
    )
  }

  it("has no type switch and keeps the app copy and chips when websites are off", () => {
    const html = render(false)
    expect(html).not.toContain("radiogroup")
    expect(html).not.toContain(en.composer.kind.web)
    expect(html).toContain(en.composer.label)
    expect(html).toContain('aria-haspopup="menu"')
    for (const { id } of QUICK_PROMPTS) expect(html).toContain(en.quickPrompts[id].label)
  })

  it("puts Mobile app / Website first in the toolbar when websites are on", () => {
    const html = render(true)
    expect(html).toContain(`role="radiogroup" aria-label="${en.composer.kind.label}"`)
    expect(html.indexOf("radiogroup")).toBeLessThan(html.indexOf('type="file"'))
    expect(html).toContain(en.composer.kind.web)
    expect(html).toContain('aria-haspopup="menu"')
  })
})

describe("the templates section", () => {
  function render(webProjects: boolean) {
    return renderToStaticMarkup(
      createElement(NextIntlClientProvider, { locale: "en", messages: en, formats, children: createElement(TemplatesSection, { webProjects }) })
    )
  }

  it("renders only the mobile templates, with no switch, when websites are off", () => {
    const html = render(false)
    expect(html).not.toContain("radiogroup")
    for (const { id } of TEMPLATES) expect(html).toContain(en.templates[id].name)
    for (const { id } of WEB_TEMPLATES) expect(html).not.toContain(en.templates.web[id].name)
  })

  it("adds the Mobile apps / Websites switch when websites are on", () => {
    const html = render(true)
    expect(html).toContain('role="radiogroup"')
    expect(html).toContain(en.templates.kind.web)
  })
})
