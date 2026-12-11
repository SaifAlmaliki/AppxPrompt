import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@openai/agents", () => ({
  Agent: class {
    constructor(public config: { instructions: string }) {}
  },
  assistant: (content: string) => ({ role: "assistant", content }),
  user: (content: string) => ({ role: "user", content }),
  run: vi.fn(),
}))
vi.mock("@/lib/agent/config", () => ({ BUILDER_MODEL: "test-builder" }))
vi.mock("@/lib/imagekit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/imagekit")>()),
  fillGeneratedImages: vi.fn(),
}))

import { run } from "@openai/agents"

import type { DataCollection } from "@/lib/agent-protocol"
import {
  SITE_COMPONENT_INSTRUCTIONS,
  SITE_FIX_INSTRUCTIONS,
  SITE_FOUNDATION_INSTRUCTIONS,
  SITE_PAGE_INSTRUCTIONS,
  SITE_REVIEW_INSTRUCTIONS,
} from "@/lib/agent/web/instructions"
import { siteFileCheck } from "@/lib/agent/web/validate-site-file"
import {
  fixSiteFile,
  generateSiteFoundation,
  MAX_STYLE_REFERENCE,
  reviewSitePage,
  SITE_IMAGE_PLACEHOLDER,
  trimStyleReference,
  type WriteInput,
  writeSiteFile,
} from "@/lib/agent/web/writers"
import { fillGeneratedImages } from "@/lib/imagekit"
import type { SitePlan } from "@/lib/site-protocol"

import { sitePlanFixture } from "./fixtures"

const runMock = vi.mocked(run)
const fillMock = vi.mocked(fillGeneratedImages)

type Item = { role: string; content: string }

/** What `run` answers: an async iterable of text deltas, as a stream, and `finalOutput` for a plain run. */
function answer(text: string, chunks: string[] = [text]) {
  return {
    finalOutput: text,
    completed: Promise.resolve(),
    async *[Symbol.asyncIterator]() {
      for (const delta of chunks) yield { type: "raw_model_stream_event", data: { type: "output_text_delta", delta } }
    },
  }
}

function answers(...texts: string[]) {
  for (const text of texts) runMock.mockResolvedValueOnce(answer(text) as never)
}

/** The input items of the nth run (0-based). */
const inputOf = (n: number) => runMock.mock.calls[n][1] as Item[] | string
const textOf = (n: number) => {
  const input = inputOf(n)
  return typeof input === "string" ? input : input.map((item) => item.content).join("\n\n")
}
const instructionsOf = (n: number) => (runMock.mock.calls[n][0] as unknown as { config: { instructions: string } }).config.instructions
const optionsOf = (n: number) => runMock.mock.calls[n][2] as { signal?: AbortSignal; stream?: boolean }

const plan: SitePlan = { ...sitePlanFixture(), components: [{ name: "ContactForm", feature: "contact", purpose: "The contact form" }] }

const OPEN_GRAPH = `openGraph: {
    title: "Harbour Physio",
    description: "Sports and spinal physiotherapy in Leith.",
    siteName: siteConfig.name,
    type: "website",
    locale: "en_US",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: siteConfig.name }],
  },`

/** The home page, with `jsx` after its hero and `imports` as more import lines. */
function homePage(jsx = "", imports = ""): string {
  return `import type { Metadata } from "next";
${imports}
import { HeroStatement } from "@/components/sections/hero-statement";
import { siteConfig } from "@/lib/site-config";

export const metadata: Metadata = {
  description: "Sports and spinal physiotherapy in Leith.",
  ${OPEN_GRAPH}
};

export default function HomePage() {
  return (
    <>
      <HeroStatement title="Physiotherapy in Leith" />
      ${jsx}
    </>
  );
}
`
}

const contactForm = `export function ContactForm() {
  return <p className="text-muted-foreground">Write to us</p>;
}
`

function input(overrides: Partial<WriteInput> = {}): WriteInput & { deltas: string[] } {
  const deltas: string[] = []
  return {
    projectId: "p1",
    prompt: "Write the home page.",
    path: "app/(marketing)/page.tsx",
    ctx: { plan, existing: [] },
    signal: new AbortController().signal,
    onDelta: (delta) => deltas.push(delta),
    onRewrite: vi.fn(),
    deltas,
    ...overrides,
  }
}

const bookings: DataCollection = {
  name: "bookings",
  typeName: "Booking",
  fields: [
    { name: "serviceId", type: "string", references: "services" },
    { name: "date", type: "string", references: null },
  ],
  items: [{ id: "booking-1", serviceId: "assessment", date: "2026-12-07" }],
  shared: false,
}
const services: DataCollection = {
  name: "services",
  typeName: "Service",
  fields: [{ name: "title", type: "string", references: null }],
  items: [{ id: "assessment", title: "First assessment" }],
  shared: true,
}

const foundation = (collections: unknown[], components: unknown[] = []) => JSON.stringify({ collections, components })

beforeEach(() => {
  runMock.mockReset()
  fillMock.mockReset()
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("generateSiteFoundation", () => {
  it("returns the collections and components of a good answer, in one run", async () => {
    answers(foundation([bookings, services], [{ name: "BookingForm", feature: "booking", purpose: "Books a visit" }]))
    const result = await generateSiteFoundation(plan, {})
    expect(result.collections).toEqual([bookings, services])
    expect(result.components).toEqual([{ name: "BookingForm", feature: "booking", purpose: "Books a visit" }])
    expect(runMock).toHaveBeenCalledTimes(1)
    expect(instructionsOf(0)).toBe(SITE_FOUNDATION_INSTRUCTIONS)
  })

  it("reads an answer in a markdown fence", async () => {
    answers(`\`\`\`json\n${foundation([services])}\n\`\`\``)
    expect((await generateSiteFoundation(plan, {})).collections).toEqual([services])
  })

  it("falls back to empty collections and components after two bad answers", async () => {
    answers("not json", "still not json")
    expect(await generateSiteFoundation(plan, {})).toEqual({ collections: [], components: [] })
    expect(runMock).toHaveBeenCalledTimes(2)
    expect(textOf(1)).toMatch(/Your last answer was refused/)
  })

  it("normalises the collections as the mobile foundation does", async () => {
    const messy = {
      name: "bookings",
      typeName: "Booking",
      fields: [
        { name: "serviceId", type: "string", references: "services" },
        { name: "clientId", type: "string", references: "clients" },
        { name: "rank", type: "number", references: "services" },
        { name: "first name", type: "string" },
      ],
      items: [{ id: 7, serviceId: "a", clientId: "c", rank: 1 }, { serviceId: "b", clientId: "c", rank: 2 }],
      shared: "yes",
    }
    answers(foundation([messy, services]))
    const [normalised] = (await generateSiteFoundation(plan, {})).collections
    expect(normalised.fields).toEqual([
      { name: "serviceId", type: "string", references: "services" },
      { name: "clientId", type: "string", references: null },
      { name: "rank", type: "number", references: null },
    ])
    expect(normalised.items.map((item) => item.id)).toEqual(["7", "bookings-2"])
    expect(normalised.shared).toBe(false)
  })

  it.each(["id", "createdAt", "updatedAt", "__proto__", "constructor", "toString", "hasOwnProperty"])(
    "refuses the field name %s and says why on the second attempt",
    async (name) => {
      const bad = { ...bookings, fields: [{ name, type: "string" }], items: [] }
      answers(foundation([bad, services]), foundation([bookings, services]))
      const result = await generateSiteFoundation(plan, {})
      expect(runMock).toHaveBeenCalledTimes(2)
      const second = textOf(1)
      expect(second).toContain(`Your last answer was refused: Collection "bookings"`)
      expect(second).toContain(`"${name}"`)
      expect(result.collections).toEqual([bookings, services])
    },
  )

  it.each(["Document", "Record", "Date", "File", "Response", "AuthUser"])("refuses the type name %s", async (typeName) => {
    const bad = foundation([{ ...bookings, typeName }, services], [{ name: "BookingForm", feature: "booking", purpose: "Books" }])
    answers(bad, bad)
    expect(await generateSiteFoundation(plan, {})).toEqual({ collections: [], components: [] })
    expect(textOf(1)).toContain(`the type name "${typeName}" is already used by the site's code`)
  })

  it("drops components with non-PascalCase names and keeps six at most", async () => {
    const good = ["A", "B", "C", "D", "E", "F", "G"].map((letter) => ({ name: `Part${letter}`, feature: "shared", purpose: `Part ${letter}` }))
    answers(
      foundation(
        [],
        [
          { name: "bookingForm", feature: "booking", purpose: "camelCase" },
          { name: "Booking Form", feature: "booking", purpose: "spaced" },
          { name: "BookingForm", feature: "Booking", purpose: "feature not kebab-case" },
          { name: "HeroSplit", feature: "shared", purpose: "a section's name" },
          { name: "Button", feature: "shared", purpose: "a kit part's name" },
          { name: "BookingWidgetProps", feature: "shared", purpose: "a template export" },
          { name: "ContactForm", purpose: "no feature is shared" },
          { name: "ContactForm", feature: "contact", purpose: "a second ContactForm" },
          ...good,
        ],
      ),
    )
    const { components } = await generateSiteFoundation(plan, {})
    expect(components).toEqual([{ name: "ContactForm", feature: "shared", purpose: "no feature is shared" }, ...good.slice(0, 5)])
    expect(runMock).toHaveBeenCalledTimes(1)
  })

  it("drops a component named after one of the answer's record types", async () => {
    answers(
      foundation(
        [bookings, services],
        [
          { name: "Booking", feature: "booking", purpose: "the record type's name" },
          { name: "NewBooking", feature: "booking", purpose: "the New type's name" },
          { name: "BookingForm", feature: "booking", purpose: "Books a visit" },
        ],
      ),
    )
    expect((await generateSiteFoundation(plan, {})).components).toEqual([{ name: "BookingForm", feature: "booking", purpose: "Books a visit" }])
  })

  it("drops a component whose file would land in the template's own folders", async () => {
    answers(
      foundation(
        [],
        [
          { name: "PriceBadge", feature: "ui", purpose: "in components/ui/" },
          { name: "PriceStrip", feature: "sections", purpose: "in components/sections/" },
          { name: "BookingForm", feature: "booking", purpose: "Books a visit" },
        ],
      ),
    )
    expect((await generateSiteFoundation(plan, {})).components).toEqual([{ name: "BookingForm", feature: "booking", purpose: "Books a visit" }])
  })

  it("stops on an abort and never starts a second attempt", async () => {
    const controller = new AbortController()
    runMock.mockImplementationOnce(async () => {
      controller.abort()
      throw new DOMException("Aborted", "AbortError")
    })
    await expect(generateSiteFoundation(plan, { signal: controller.signal })).rejects.toThrow()
    expect(runMock).toHaveBeenCalledTimes(1)
    expect(optionsOf(0).signal).toBe(controller.signal)
  })
})

describe("writeSiteFile", () => {
  it("writes a good page in one run and streams it", async () => {
    answers(homePage())
    const write = input()
    const result = await writeSiteFile("page", write)
    expect(result).toEqual({ code: homePage(), style: [] })
    expect(runMock).toHaveBeenCalledTimes(1)
    expect(instructionsOf(0)).toBe(SITE_PAGE_INSTRUCTIONS)
    expect(optionsOf(0)).toMatchObject({ stream: true, signal: write.signal })
    expect(write.deltas.join("").trim()).toBe(homePage().trim())
    expect(write.onRewrite).not.toHaveBeenCalled()
  })

  it("writes a component with the component builder", async () => {
    answers(contactForm)
    const result = await writeSiteFile("component", input({ path: "components/contact/contact-form.tsx", prompt: "Write ContactForm." }))
    expect(result).toEqual({ code: contactForm, style: [] })
    expect(instructionsOf(0)).toBe(SITE_COMPONENT_INSTRUCTIONS)
  })

  it("rewrites once when the file has problems and returns the remaining style problems", async () => {
    answers(homePage(`<p className="ml-4">Near the shore</p>`), homePage(`<p className="text-left">Near the shore</p>`))
    const write = input()
    const result = await writeSiteFile("page", write)
    expect(runMock).toHaveBeenCalledTimes(2)
    expect(write.onRewrite).toHaveBeenCalledTimes(1)
    const rewrite = inputOf(1) as Item[]
    expect(rewrite[0]).toEqual({ role: "user", content: "Write the home page." })
    expect(rewrite[1]).toEqual({ role: "assistant", content: homePage(`<p className="ml-4">Near the shore</p>`) })
    expect(rewrite[2].content).toMatch(/ml-4 names a physical side/)
    expect(rewrite[2].content).toMatch(/Rewrite the complete file/)
    expect("code" in result && result.style.join()).toMatch(/text-left names a physical side/)
  })

  it("calls onRewrite before streaming the rewrite", async () => {
    const order: string[] = []
    answers(homePage(`<p className="ml-4">Near the shore</p>`), homePage())
    const write = input({ onDelta: () => order.push("delta"), onRewrite: () => order.push("rewrite") })
    await writeSiteFile("page", write)
    const at = order.indexOf("rewrite")
    expect(at).toBeGreaterThan(0)
    expect(order.slice(at + 1)).toContain("delta")
    expect(order.filter((entry) => entry === "rewrite")).toHaveLength(1)
  })

  it("fails a page whose rewrite still imports a forbidden package", async () => {
    const bad = homePage("", `import leftPad from "left-pad";`)
    answers(bad, bad)
    const result = await writeSiteFile("page", input())
    expect(runMock).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ failed: [expect.stringMatching(/left-pad/)] })
  })

  it("keeps a first draft with only style problems when the rewrite breaks it", async () => {
    const draft = homePage(`<p className="ml-4">Near the shore</p>`)
    answers(draft, homePage("", `import leftPad from "left-pad";`))
    const result = await writeSiteFile("page", input())
    expect(runMock).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ code: draft, style: [expect.stringMatching(/ml-4 names a physical side/)] })
  })

  it("fails when both the draft and its rewrite have fatal problems, with the rewrite's", async () => {
    answers(homePage("", `import leftPad from "left-pad";`), homePage("", `import isOdd from "is-odd";`))
    expect(await writeSiteFile("page", input())).toEqual({ failed: [expect.stringMatching(/is-odd/)] })
  })

  it("takes the first fenced block of an answer with words before it", async () => {
    answers(`Here is the page:\n\n\`\`\`tsx\n${homePage()}\`\`\`\n\nIt uses HeroStatement.`)
    expect(await writeSiteFile("page", input())).toEqual({ code: homePage(), style: [] })
  })

  it("takes the fenced block of an answer with notes after it", async () => {
    answers(`\`\`\`tsx\n${homePage()}\`\`\`\n\nNotes: it uses HeroStatement.`)
    expect(await writeSiteFile("page", input())).toEqual({ code: homePage(), style: [] })
  })

  it("takes the first of several fenced blocks", async () => {
    answers(`\`\`\`tsx\n${homePage()}\`\`\`\n\nOr, shorter:\n\n\`\`\`tsx\nexport default function X() {}\n\`\`\``)
    expect(await writeSiteFile("page", input())).toEqual({ code: homePage(), style: [] })
  })

  it("streams only visible code, without the markdown fence", async () => {
    const code = homePage()
    const chunks = ["``", "`tsx\n", code.slice(0, 40), code.slice(40, 200), code.slice(200), "\n`", "``"]
    runMock.mockResolvedValueOnce(answer(chunks.join(""), chunks) as never)
    const write = input()
    const result = await writeSiteFile("page", write)
    expect(write.deltas.some((delta) => delta.includes("`"))).toBe(false)
    expect(write.deltas.join("").trim()).toBe(code.trim())
    expect(result).toEqual({ code, style: [] })
  })

  it("removes stamps the model copied from the preview VM's code", async () => {
    const stamped = homePage(`<p data-af-source="app/(marketing)/page.tsx:17:p" data-af-version="0123abcd" className="text-muted-foreground">Near the shore</p>`)
    answers(`\`\`\`tsx\n${stamped}\`\`\``)
    expect(await writeSiteFile("page", input())).toEqual({ code: homePage(`<p className="text-muted-foreground">Near the shore</p>`), style: [] })
  })

  it("removes single-quoted and expression stamps too", async () => {
    answers(homePage(`<p data-af-source='app/(marketing)/page.tsx:17:p' data-af-version={"0123abcd"}>Near the shore</p>`))
    expect(await writeSiteFile("page", input())).toEqual({ code: homePage("<p>Near the shore</p>"), style: [] })
  })

  it("rewrites a file whose stamp couldn't be removed, and fails it when the rewrite still has one", async () => {
    // A stamp whose value is an expression with braces in it is past what unstampText removes.
    const stuck = homePage(`<p data-af-source={String({ line: 17 })}>Near the shore</p>`)
    answers(stuck, homePage(`<p>Near the shore</p>`))
    expect(await writeSiteFile("page", input())).toEqual({ code: homePage("<p>Near the shore</p>"), style: [] })
    expect(textOf(1)).toMatch(/data-af-source/)

    answers(stuck, stuck)
    expect(await writeSiteFile("page", input())).toEqual({ failed: [expect.stringMatching(/data-af-source/)] })
  })

  it("throws on an abort during the first write and never rewrites", async () => {
    const controller = new AbortController()
    const chunks = [homePage(`<p className="ml-4">x</p>`).slice(0, 50)]
    runMock.mockImplementationOnce(async () => ({
      ...answer(chunks[0], chunks),
      async *[Symbol.asyncIterator]() {
        yield { type: "raw_model_stream_event", data: { type: "output_text_delta", delta: chunks[0] } }
        controller.abort()
      },
    }) as never)
    const write = input({ signal: controller.signal })
    await expect(writeSiteFile("page", write)).rejects.toThrow()
    expect(runMock).toHaveBeenCalledTimes(1)
    expect(write.onRewrite).not.toHaveBeenCalled()
  })

  describe("with ImageKit", () => {
    const ENDPOINT = "https://ik.imagekit.io/appx"
    const written = `${ENDPOINT}/ik-genimg-prompt-physiotherapist%20guiding%20a%20runner/knee-stretch.jpg`
    const finished = `${ENDPOINT}/ik-genimg-prompt-physiotherapist%20guiding%20a%20runner/appxprompt/p1/knee-stretch-1a2b3c4d.jpg?ik-s=abc`
    const image = (src: string) =>
      `<Image src="${src}" alt="A physiotherapist guiding a runner" width={1200} height={900} sizes="(min-width: 768px) 50vw, 100vw" />`

    beforeEach(() => {
      vi.stubEnv("IMAGEKIT_ENABLED", "true")
      vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "private_test")
      vi.stubEnv("IMAGEKIT_URL_ENDPOINT", ENDPOINT)
    })

    const IMAGE_IMPORT = `import Image from "next/image";`

    /** The real fillGeneratedImages, with ImageKit unreachable, so every image falls back. */
    async function failingFills() {
      const actual = await vi.importActual<typeof import("@/lib/imagekit")>("@/lib/imagekit")
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ImageKit is unreachable")))
      fillMock.mockImplementation(actual.fillGeneratedImages)
    }

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it("returns the code with its generated images filled in, and checks that code", async () => {
      fillMock.mockImplementation(async (_projectId, value) => (value as string).replaceAll(written, finished) as never)
      answers(homePage(image(written), IMAGE_IMPORT))
      const order: string[] = []
      fillMock.mockImplementationOnce(async (_projectId, value) => {
        order.push("fill")
        return (value as string).replaceAll(written, finished) as never
      })
      const timeLeftMs = () => 30_000
      const result = await writeSiteFile("page", input({ timeLeftMs, onImages: () => order.push("images") }))
      expect(fillMock).toHaveBeenCalledWith("p1", expect.stringContaining(written), 30_000, { placeholder: expect.any(Function) })
      expect(order).toEqual(["images", "fill"])
      expect(result).toEqual({ code: homePage(image(finished), IMAGE_IMPORT), style: [] })
      expect("code" in result && result.code).not.toContain("/knee-stretch.jpg")
      expect(runMock).toHaveBeenCalledTimes(1)
    })

    it("puts the site's placeholder in for an image that couldn't be made, with no rewrite for it", async () => {
      await failingFills()
      answers(homePage(image(written), IMAGE_IMPORT))
      const result = await writeSiteFile("page", input())
      expect(runMock).toHaveBeenCalledTimes(1)
      expect(result).toEqual({ code: homePage(image(SITE_IMAGE_PLACEHOLDER), IMAGE_IMPORT), style: [] })
      const code = "code" in result ? result.code : ""
      expect(code).not.toContain("picsum.photos")
      expect(code).not.toContain("ik-genimg-prompt-")
      expect(siteFileCheck({ path: "app/(marketing)/page.tsx", content: code }, { plan, existing: [] })).toEqual({ fatal: [], style: [] })
    })

    it("keeps the placeholder through a rewrite when both fills fail, and doesn't ask for another image", async () => {
      await failingFills()
      answers(homePage(`${image(written)}\n<p className="ml-4">x</p>`, IMAGE_IMPORT), homePage(image(written), IMAGE_IMPORT))
      const result = await writeSiteFile("page", input())
      expect(runMock).toHaveBeenCalledTimes(2)
      const request = (inputOf(1) as Item[])[2].content
      expect(request).toMatch(/ml-4 names a physical side/)
      expect(request).toContain("Keep every image src exactly as it is")
      expect(request).not.toMatch(/use an image from there|isn't on/)
      expect((inputOf(1) as Item[])[1].content).toContain(SITE_IMAGE_PLACEHOLDER)
      const code = "code" in result ? result.code : ""
      expect(code).toContain(SITE_IMAGE_PLACEHOLDER)
      expect(code).not.toContain("picsum.photos")
      expect(siteFileCheck({ path: "app/(marketing)/page.tsx", content: code }, { plan, existing: [] })).toEqual({ fatal: [], style: [] })
    })

    it("doesn't fill a file without generated images", async () => {
      answers(homePage())
      const onImages = vi.fn()
      await writeSiteFile("page", input({ onImages }))
      expect(fillMock).not.toHaveBeenCalled()
      expect(onImages).not.toHaveBeenCalled()
    })
  })

  describe("SITE_IMAGE_PLACEHOLDER", () => {
    it("is an SVG data: url with nothing a JSX string, the site CSP or the token check would trip on", () => {
      expect(SITE_IMAGE_PLACEHOLDER.startsWith("data:image/svg+xml,")).toBe(true)
      expect(SITE_IMAGE_PLACEHOLDER).not.toMatch(/["'`#\s<>]/)
      const svg = decodeURIComponent(SITE_IMAGE_PLACEHOLDER.slice("data:image/svg+xml,".length))
      expect(svg).toMatch(/^<svg xmlns='http:\/\/www\.w3\.org\/2000\/svg'[^>]*>.*<\/svg>$/)
      expect(svg).not.toMatch(/<script|on\w+=/i)
    })
  })
})

describe("fixSiteFile", () => {
  it("makes one attempt with the fixer, streaming it", async () => {
    answers(homePage())
    const fix = input()
    const fixed = await fixSiteFile({ ...fix, code: homePage("<Missing />"), problem: "Missing is not defined" })
    expect(fixed).toBe(homePage())
    expect(runMock).toHaveBeenCalledTimes(1)
    expect(instructionsOf(0)).toBe(SITE_FIX_INSTRUCTIONS)
    expect(optionsOf(0)).toMatchObject({ stream: true, signal: fix.signal })
    expect(textOf(0)).toContain("Missing is not defined")
    expect(textOf(0)).toContain("<Missing />")
    expect(fix.deltas.join("").trim()).toBe(homePage().trim())
  })

  it("keeps a fix with style problems", async () => {
    answers(homePage(`<p className="ml-4">x</p>`))
    expect(await fixSiteFile({ ...input(), code: homePage(), problem: "boom" })).toBe(homePage(`<p className="ml-4">x</p>`))
  })

  it("removes stamps from a fix that copied them from a quoted code frame", async () => {
    answers(homePage(`<p data-af-source="app/(marketing)/page.tsx:17:p" data-af-version="0123abcd">x</p>`))
    expect(await fixSiteFile({ ...input(), code: homePage(), problem: "boom" })).toBe(homePage("<p>x</p>"))
  })

  it("returns null for a fix that still has a stamp, so it's never stored", async () => {
    answers(homePage(`<p data-af-source={String({ line: 17 })}>x</p>`))
    expect(await fixSiteFile({ ...input(), code: homePage(), problem: "boom" })).toBeNull()
  })

  it("returns null when the fix has fatal problems", async () => {
    answers(homePage("", `import leftPad from "left-pad";`))
    expect(await fixSiteFile({ ...input(), code: homePage(), problem: "boom" })).toBeNull()
    expect(runMock).toHaveBeenCalledTimes(1)
  })
})

describe("reviewSitePage", () => {
  const review = (overrides: Partial<Parameters<typeof reviewSitePage>[0]> = {}) =>
    reviewSitePage({
      plan,
      page: plan.pages[0],
      code: homePage(),
      styleReference: null,
      problems: [],
      signal: new AbortController().signal,
      ...overrides,
    })

  it("returns no review fixes when the reviewer answers garbage", async () => {
    answers("The page looks great!")
    expect(await review()).toEqual([])
    answers(JSON.stringify({ fixes: "make it better" }))
    expect(await review()).toEqual([])
    runMock.mockRejectedValueOnce(new Error("model down"))
    expect(await review()).toEqual([])
  })

  it("keeps at most six review fixes", async () => {
    const fixes = ["  Use the numbered variant  ", "", "Use the numbered variant", 4, "Two", "Three", "Four", "Five", "Six", "Seven"]
    answers(`\`\`\`json\n${JSON.stringify({ fixes })}\n\`\`\``)
    expect(await review()).toEqual(["Use the numbered variant", "Two", "Three", "Four", "Five", "Six"])
    expect(instructionsOf(0)).toBe(SITE_REVIEW_INSTRUCTIONS)
  })

  it("returns no fixes after an abort", async () => {
    const controller = new AbortController()
    runMock.mockImplementationOnce(async () => {
      controller.abort()
      return answer(JSON.stringify({ fixes: ["One"] })) as never
    })
    expect(await review({ signal: controller.signal })).toEqual([])
    expect(optionsOf(0).signal).toBe(controller.signal)
  })

  it("trims the style reference at a line boundary", async () => {
    answers(JSON.stringify({ fixes: [] }))
    const line = `${"x".repeat(99)}\n`
    const reference = line.repeat(100) + "TAIL"
    await review({ styleReference: reference, problems: ["12: ml-4 names a physical side"] })
    const prompt = textOf(0)
    expect(prompt).toContain("12: ml-4 names a physical side")
    expect(prompt).not.toContain("TAIL")
    expect(prompt).toContain(trimStyleReference(reference)!)
  })
})

describe("trimStyleReference", () => {
  it("keeps a short reference and cuts a long one at the last whole line", () => {
    expect(trimStyleReference(null)).toBeNull()
    expect(trimStyleReference("short\ncode")).toBe("short\ncode")
    const line = `${"y".repeat(79)}\n`
    const long = line.repeat(200)
    const trimmed = trimStyleReference(long)!
    expect(trimmed.length).toBeLessThanOrEqual(MAX_STYLE_REFERENCE)
    expect(long.startsWith(trimmed)).toBe(true)
    expect(trimmed.endsWith("y")).toBe(true)
    expect(trimmed.length).toBe(Math.floor(MAX_STYLE_REFERENCE / 80) * 80 - 1)
    expect(MAX_STYLE_REFERENCE).toBe(8000)
  })
})
