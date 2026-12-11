import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { parse } from "@babel/parser"
import { describe, expect, it } from "vitest"

import { siteFileCheck } from "@/lib/agent/web/validate-site-file"
import { samplePlan, sampleSiteFiles } from "@/lib/generated-site/sample-site"
import { stampSource } from "@/lib/generated-site/stamp"
import {
  applySiteElementEdit,
  applySiteElementEdits,
  inspectSiteElement,
  type SiteElementEdit,
  siteElementInCurrentCode,
} from "@/lib/site-element-source"

const src = (line: number, tag: string) => `app/(marketing)/page.tsx:${line}:${tag}`

// Every result the tests make, checked at the end to parse.
const results: string[] = []
const apply = (code: string, edit: SiteElementEdit) => {
  const result = applySiteElementEdit(code, edit)
  results.push(result)
  return result
}

const stampsOf = (stamped: string) => [...stamped.matchAll(/data-af-source="([^"]+)"/g)].map((match) => match[1])

describe("applySiteElementEdit: classes", () => {
  it("replaces a group's token and adds the new one at the end", () => {
    expect(apply(`<h1 className="text-4xl text-foreground md:text-6xl">Hi</h1>`, { source: src(1, "h1"), classes: { "font-size": "text-5xl" } }))
      .toBe(`<h1 className="text-foreground md:text-6xl text-5xl">Hi</h1>`)
  })

  it("adds a className after the tag name when there's none", () => {
    expect(apply(`<p>Hi</p>`, { source: src(1, "p"), classes: { "text-color": "text-primary" } })).toBe(`<p className="text-primary">Hi</p>`)
    expect(apply(`<Button>Go</Button>`, { source: src(1, "Button"), classes: { "bg-color": "bg-accent" } })).toBe(`<Button className="bg-accent">Go</Button>`)
  })

  it("edits the first string of cn, clsx, cva or tw and leaves the rest", () => {
    expect(apply(`<p className={cn("px-4", on && "px-2", className)}>a</p>`, { source: src(1, "p"), classes: { px: "px-6" } }))
      .toBe(`<p className={cn("px-6", on && "px-2", className)}>a</p>`)
    expect(apply(`<p className={clsx(base, "px-4 py-2")}>a</p>`, { source: src(1, "p"), classes: { px: null } })).toBe(`<p className={clsx(base, "py-2")}>a</p>`)
    expect(apply(`<p className={"px-4"}>a</p>`, { source: src(1, "p"), classes: { py: "py-2" } })).toBe(`<p className={"px-4 py-2"}>a</p>`)
    expect(apply("<p className={`px-4 py-2`}>a</p>", { source: src(1, "p"), classes: { px: "px-8" } })).toBe("<p className={`py-2 px-8`}>a</p>")
  })

  it("leaves classes it can't read alone", () => {
    for (const cls of ["{`p-4 ${x}`}", "{styles.card}", "{cn(base, other)}"]) {
      const code = `<div className=${cls}>a</div>`
      expect(inspectSiteElement(code, src(1, "div")).classes.editable).toBe(false)
      expect(apply(code, { source: src(1, "div"), classes: { px: "px-6" } })).toBe(code)
    }
  })

  it("ignores a value the editor doesn't offer, and removes a group set to null", () => {
    expect(apply(`<p className="px-4">a</p>`, { source: src(1, "p"), classes: { px: "px-[999px]" } })).toBe(`<p className="px-4">a</p>`)
    expect(apply(`<p className="px-4">a</p>`, { source: src(1, "p"), classes: { "text-color": "text-white" } })).toBe(`<p className="px-4">a</p>`)
    expect(apply(`<p className="text-blue-500 text-lg">a</p>`, { source: src(1, "p"), classes: { "text-color": "text-primary" } })).toBe(`<p className="text-lg text-primary">a</p>`)
    expect(apply(`<p className="px-4 md:px-6 py-2">a</p>`, { source: src(1, "p"), classes: { px: null } })).toBe(`<p className="md:px-6 py-2">a</p>`)
    expect(apply(`<p>a</p>`, { source: src(1, "p"), classes: { px: null } })).toBe(`<p>a</p>`)
  })

  it("never lets an edit leave two clashing size classes", () => {
    expect(apply(`<h1 className="text-display text-lg/7 text-center text-primary/80">a</h1>`, { source: src(1, "h1"), classes: { "font-size": "text-xl" } }))
      .toBe(`<h1 className="text-center text-primary/80 text-xl">a</h1>`)
  })
})

describe("inspectSiteElement", () => {
  it("reads the classes, their responsive groups and literal text", () => {
    expect(inspectSiteElement(`<div className="px-4 md:px-8" />`, src(1, "div")).classes.responsive).toEqual(["px"])
    expect(inspectSiteElement(`<h1 className="text-display text-foreground lg:text-center">Hi  there</h1>`, src(1, "h1"))).toEqual({
      editable: true,
      text: "Hi  there",
      classes: { editable: true, current: { "font-size": "text-display", "text-color": "text-foreground" }, responsive: ["text-align"] },
    })
    expect(inspectSiteElement(`<h1>{title}</h1>`, src(1, "h1")).text).toBeNull()
    expect(inspectSiteElement(`<h1>\n  Book a\n  visit\n</h1>`, src(1, "h1")).text).toBe("Book a visit")
  })

  it("can't tell two of the same tag on one line apart", () => {
    // Wrapped, since two elements side by side aren't a module the parser (or the stamp) accepts.
    expect(inspectSiteElement(`<><p>a</p><p>b</p></>`, src(1, "p"))).toMatchObject({ editable: false, reason: "ambiguous" })
    expect(apply(`<><p>a</p><p>b</p></>`, { source: src(1, "p"), text: "c" })).toBe(`<><p>a</p><p>b</p></>`)
    expect(inspectSiteElement(`<p>a</p>`, src(2, "p"))).toMatchObject({ editable: false, reason: "not-found" })
    expect(inspectSiteElement(`<p>a</p>`, src(1, "h1"))).toMatchObject({ editable: false, reason: "not-found" })
    expect(inspectSiteElement(`<p>a</`, src(1, "p"))).toMatchObject({ editable: false, reason: "parse" })
    expect(inspectSiteElement(`<p>a</p>`, "nonsense")).toMatchObject({ editable: false, reason: "not-found" })
  })

  it("reads literal image attributes only", () => {
    expect(inspectSiteElement(`<Image src="https://a/x.jpg" alt="Old" />`, src(1, "Image"))).toMatchObject({ src: "https://a/x.jpg", alt: "Old" })
    const dynamic = inspectSiteElement(`<Image src={image.src} alt={"Room"} />`, src(1, "Image"))
    expect(dynamic.src).toBeUndefined()
    expect(dynamic.alt).toBe("Room")
  })

  it("finds every element stampSource stamps, on the line it stamps", () => {
    const files = [
      ...sampleSiteFiles("Clinic").filter((file) => file.path.endsWith(".tsx")),
      ...readdirSync(join(process.cwd(), "site-template/components/sections"))
        .filter((name) => name.endsWith(".tsx"))
        .map((name) => ({ path: `components/sections/${name}`, content: readFileSync(join(process.cwd(), "site-template/components/sections", name), "utf8") })),
      { path: "app/crlf/page.tsx", content: "export default function P() {\r\n  const s = \"a\u2028b\"\r\n  return (\r\n    <main>\r\n      <h1>\r\n        Hi\r\n      </h1>\r\n      <p>{s}</p>\r\n    </main>\r\n  )\r\n}\r\n" },
    ]
    let checked = 0
    for (const file of files) {
      for (const source of stampsOf(stampSource(file.path, file.content))) {
        const info = inspectSiteElement(file.content, source)
        expect([source, info.reason]).not.toEqual([source, "not-found"])
        expect([source, info.reason]).not.toEqual([source, "parse"])
        checked++
      }
    }
    expect(checked).toBeGreaterThan(200)
    // The parser counts U+2028 as a line break, as the stamps do: the <p> on the eighth line by \n is on line 9.
    expect(inspectSiteElement(files.at(-1)!.content, "app/crlf/page.tsx:9:p")).toMatchObject({ editable: true })
    expect(inspectSiteElement(files.at(-1)!.content, "app/crlf/page.tsx:6:h1")).toMatchObject({ editable: true, text: "Hi" })
  })
})

describe("applySiteElementEdit: text and images", () => {
  it("writes text as plain JSX when it's safe, and as a string otherwise", () => {
    expect(apply(`<h1>Hi</h1>`, { source: src(1, "h1"), text: "حجز {موعد} <الآن>" })).toBe(`<h1>{"حجز {موعد} <الآن>"}</h1>`)
    expect(apply(`<h1>Hi</h1>`, { source: src(1, "h1"), text: "Tom & Jerry" })).toBe(`<h1>{"Tom & Jerry"}</h1>`)
    expect(apply(`<h1>Hi</h1>`, { source: src(1, "h1"), text: `Say "hi"` })).toBe(`<h1>Say "hi"</h1>`)
    expect(apply(`<h1>Hi</h1>`, { source: src(1, "h1"), text: "احجز موعدك الآن" })).toBe(`<h1>احجز موعدك الآن</h1>`)
    expect(apply(`<h1>\n  Old\n  text\n</h1>`, { source: src(1, "h1"), text: "New" })).toBe(`<h1>New</h1>`)
  })

  it("doesn't write text into an element whose text isn't written in the code", () => {
    for (const code of [`<h1>{title}</h1>`, `<h1 />`, `<h1>a<b>b</b></h1>`]) expect(apply(code, { source: src(1, "h1"), text: "x" })).toBe(code)
  })

  it("round-trips any text the owner types", () => {
    const texts = [
      "حجز {موعد} <الآن>",
      "مرحبا بكم في العيادة",
      "\u200fنص\u200f",
      "Tom & Jerry",
      "&amp; &lt;",
      `"double" and 'single'`,
      "back\\slash",
      "line\nbreak",
      " padded ",
      "two  spaces",
      "</h1><script>alert(1)</script>",
      "{/* not a comment */}",
      "a\u2028b",
      "`tick` ${x}",
    ]
    for (const text of texts) {
      const result = apply(`<h1 className="text-lg">Hi</h1>`, { source: src(1, "h1"), text })
      expect([text, inspectSiteElement(result, src(1, "h1")).text]).toEqual([text, text])
      expect(inspectSiteElement(result, src(1, "h1")).classes.current["font-size"]).toBe("text-lg")
    }
  })

  it("writes image src and alt", () => {
    expect(apply(`<Image src="https://a/x.jpg" alt="Old" />`, { source: src(1, "Image"), src: "https://ik.imagekit.io/x/y.jpg", alt: "Treatment room" }))
      .toBe(`<Image src="https://ik.imagekit.io/x/y.jpg" alt="Treatment room" />`)
    expect(apply(`<img src="/a.jpg" />`, { source: src(1, "img"), src: "https://a/x.jpg?w=1&h=2", alt: `The "room"` }))
      .toBe(`<img alt={"The \\"room\\""} src={"https://a/x.jpg?w=1&h=2"} />`)
    expect(apply(`<Image src={image.src} alt="Old" />`, { source: src(1, "Image"), src: "https://a/x.jpg" })).toBe(`<Image src={image.src} alt="Old" />`)
  })
})

describe("section call sites", () => {
  const page = [
    "export default function HomePage() {",
    "  return (",
    "    <>",
    "      <HeroSplit {...copy.hero} />",
    `      <HeroEditorial eyebrow="Care" title={"Hello & welcome"} lede={copy.lede} image={{ src: "https://a/x.jpg", alt: "Room", width: 10, height: 10 }} />`,
    '      <FeatureGrid {...copy.steps} variant="numbered" />',
    '      <Pricing id="packages" title="Plans" {...copy.pricing} lede="From $40" />',
    "    </>",
    "  );",
    "}",
  ].join("\n")
  const at = (line: number, tag: string) => `app/(marketing)/page.tsx:${line}:${tag}`

  it("reports a section's literal props, and when they come from a spread", () => {
    expect(inspectSiteElement(page, at(4, "HeroSplit"))).toMatchObject({ editable: true, componentName: "HeroSplit", props: [], chatOnly: [], spread: true, classes: { editable: false } })
    expect(inspectSiteElement(page, at(5, "HeroEditorial"))).toMatchObject({
      componentName: "HeroEditorial",
      spread: false,
      props: [
        { name: "eyebrow", value: "Care", kind: "text" },
        { name: "title", value: "Hello & welcome", kind: "text" },
        { name: "image", value: "https://a/x.jpg", kind: "image-src" },
        { name: "image", value: "Room", kind: "image-alt" },
      ],
      chatOnly: ["lede"],
    })
    expect(inspectSiteElement(page, at(6, "FeatureGrid"))).toMatchObject({ props: [], chatOnly: ["variant"], spread: true })
    // A prop written before a spread may be overridden by it, so only the ones after it count.
    expect(inspectSiteElement(page, at(7, "Pricing"))).toMatchObject({ props: [{ name: "lede", value: "From $40", kind: "text" }], chatOnly: ["id", "title"], spread: true })
    expect(inspectSiteElement(`<h1>Hi</h1>`, src(1, "h1")).componentName).toBeUndefined()
    expect(inspectSiteElement(`<h1>Hi</h1>`, src(1, "h1")).chatOnly).toBeUndefined()
  })

  it("offers only the props typed string in the library, and a few copy names elsewhere", () => {
    const props = (code: string, tag: string) => {
      const info = inspectSiteElement(code, src(1, tag))
      return { props: info.props?.map((prop) => prop.name), chatOnly: info.chatOnly }
    }
    expect(props(`<Input name="email" placeholder="you@example.com" />`, "Input")).toEqual({ props: [], chatOnly: ["name", "placeholder"] })
    expect(props(`<Label htmlFor="email">Email</Label>`, "Label")).toEqual({ props: [], chatOnly: ["htmlFor"] })
    expect(props(`<ThemeProvider attribute="class" defaultTheme="light">x</ThemeProvider>`, "ThemeProvider")).toEqual({ props: [], chatOnly: ["attribute", "defaultTheme"] })
    expect(props(`<ImagePlaceholder ratio="4/3" label="Treatment room" />`, "ImagePlaceholder")).toEqual({ props: ["label"], chatOnly: ["ratio"] })
    expect(props(`<Checkbox id="consent" name="consent" />`, "Checkbox")).toEqual({ props: [], chatOnly: ["id", "name"] })
    expect(props(`<HeroStatement title="Hi" image={{ src: "https://a/x.jpg", alt: "x" }} />`, "HeroStatement")).toEqual({ props: ["title"], chatOnly: ["image"] })
    expect(props(`<HeroSplit title="Hi" image={{ src: photo, alt: "Room" }} />`, "HeroSplit")).toEqual({ props: ["title", "image"], chatOnly: ["image"] })
    expect(props(`<PromoCard title="A" kind="b" aria-label="c" count={3} />`, "PromoCard")).toEqual({ props: ["title", "aria-label"], chatOnly: ["kind", "count"] })
    expect(apply(`<Input name="email" />`, { source: src(1, "Input"), props: { name: "x" } })).toBe(`<Input name="email" />`)
    expect(apply(`<HeroStatement title="Hi" lede="a" variant="x" />`, { source: src(1, "HeroStatement"), props: { lede: "b", variant: "y" } }))
      .toBe(`<HeroStatement title="Hi" lede="b" variant="x" />`)
  })

  it("writes literal props and leaves the rest", () => {
    const edited = applySiteElementEdits(page, [
      { source: at(5, "HeroEditorial"), props: { eyebrow: "New", title: `مرحبا "بكم"`, lede: "ignored", nope: "x" }, image: { alt: "Treatment room" } },
      { source: at(4, "HeroSplit"), props: { title: "x" }, classes: { "bg-color": "bg-primary" } },
      { source: at(7, "Pricing"), props: { title: "ignored", lede: "From £40 & up" } },
      { source: at(6, "FeatureGrid"), props: { variant: "list" } },
    ])
    results.push(edited)
    expect(edited.split("\n").slice(3, 7)).toEqual([
      "      <HeroSplit {...copy.hero} />",
      `      <HeroEditorial eyebrow="New" title={"مرحبا \\"بكم\\""} lede={copy.lede} image={{ src: "https://a/x.jpg", alt: "Treatment room", width: 10, height: 10 }} />`,
      '      <FeatureGrid {...copy.steps} variant="numbered" />',
      '      <Pricing id="packages" title="Plans" {...copy.pricing} lede={"From £40 & up"} />',
    ])
  })
})

describe("copy in a section's lists", () => {
  const faq = `<Faq title="Questions" items={[{ question: "Q1", answer: "A1" }, { question: "Q2", answer: "A2" }]} />`
  const at = src(1, "Faq")

  it("reads each item's literal copy fields", () => {
    const info = inspectSiteElement(faq, at)
    expect(info.lists).toEqual([
      {
        prop: "items",
        editable: true,
        items: [
          { index: 0, fields: [{ name: "question", value: "Q1" }, { name: "answer", value: "A1" }] },
          { index: 1, fields: [{ name: "question", value: "Q2" }, { name: "answer", value: "A2" }] },
        ],
      },
    ])
    expect(info.chatOnly).toEqual([])
    expect(inspectSiteElement(`<h1>Hi</h1>`, src(1, "h1")).lists).toBeUndefined()
  })

  it("writes one field of one item, and reads it back", () => {
    const answer = `حجز {موعد} <الآن> & "x"`
    const edited = apply(faq, { source: at, lists: { items: { 1: { answer } } } })
    expect(edited).toBe(faq.replace(`answer: "A2"`, `answer: ${JSON.stringify(answer)}`))
    expect(inspectSiteElement(edited, at).lists![0].items[1].fields).toEqual([{ name: "question", value: "Q2" }, { name: "answer", value: answer }])
    expect(inspectSiteElement(edited, at).lists![0].items[0].fields).toEqual([{ name: "question", value: "Q1" }, { name: "answer", value: "A1" }])
  })

  it("round-trips any text the owner types", () => {
    for (const text of ["</script>", "a\u2028b\u2029c", "`tick` ${x}", "back\\slash", "line\nbreak", "{/* x */}", " padded ", ""]) {
      const edited = apply(faq, { source: at, lists: { items: { 0: { question: text } } } })
      expect([text, inspectSiteElement(edited, at).lists![0].items[0].fields[0].value]).toEqual([text, text])
      expect(edited).not.toMatch(/[\u2028\u2029]/)
    }
  })

  it("changes nothing when the value is what's there, byte for byte", () => {
    const code = `<Faq title="Q" items={[\n  { question: 'Single "quoted"', answer: \`Tick\` },\n  { "question": "Q2", answer: "A\\u00e9" },\n]} />`
    const info = inspectSiteElement(code, at)
    const lists = Object.fromEntries(info.lists!.map((list) => [list.prop, Object.fromEntries(list.items.map((item) => [item.index, Object.fromEntries(item.fields.map((f) => [f.name, f.value]))]))]))
    expect(info.lists![0].items[1].fields).toEqual([{ name: "question", value: "Q2" }, { name: "answer", value: "Aé" }])
    expect(apply(code, { source: at, lists })).toBe(code)
  })

  it("skips an index or a field that isn't there, and never adds, removes or reorders items", () => {
    const edit = { source: at, lists: { items: { 2: { question: "new" }, 0: { nope: "x", answer: "B1" } }, other: { 0: { question: "x" } } } }
    const edited = apply(faq, edit as SiteElementEdit)
    expect(edited).toBe(faq.replace(`answer: "A1"`, `answer: "B1"`))
    expect(inspectSiteElement(edited, at).lists![0].items.length).toBe(2)
  })

  it("leaves a list it can't read for sure to the AI", () => {
    const spread = `<Faq title="Q" items={[...base, { question: "Q" }]} />`
    expect(inspectSiteElement(spread, at)).toMatchObject({ lists: [{ prop: "items", editable: false, items: [] }], chatOnly: ["items"] })
    expect(apply(spread, { source: at, lists: { items: { 1: { question: "x" } } } })).toBe(spread)
    for (const items of ["faqs", "[faq, { question: \"Q\" }]", "[{ ...faq, question: \"Q\" }]", "[, { question: \"Q\" }]", "[{ question() { return \"Q\" } }]"]) {
      const code = `<Faq title="Q" items={${items}} />`
      const info = inspectSiteElement(code, at)
      expect([items, info.chatOnly]).toEqual([items, ["items"]])
      expect([items, info.lists?.some((list) => list.editable)]).toEqual([items, false])
      expect(apply(code, { source: at, lists: { items: { 0: { question: "x" }, 1: { question: "x" } } } })).toBe(code)
    }
    // Before a spread, the spread may replace it.
    const before = `<Faq items={[{ question: "Q" }]} {...copy.faq} />`
    expect(inspectSiteElement(before, at)).toMatchObject({ lists: [], chatOnly: ["items"], spread: true })
    expect(apply(before, { source: at, lists: { items: { 0: { question: "x" } } } })).toBe(before)
  })

  it("reads and writes an array that only the type checker sees as typed", () => {
    for (const wrap of ["X satisfies FaqItem[]", "X as const", "(X as const) satisfies readonly FaqItem[]", "X as FaqItem[]"]) {
      const code = `<Faq title="Q" items={${wrap.replace("X", `[{ question: "Q1", answer: "A1" }]`)}} />`
      const info = inspectSiteElement(code, at)
      expect([wrap, info.lists, info.chatOnly]).toEqual([wrap, [{ prop: "items", editable: true, items: [{ index: 0, fields: [{ name: "question", value: "Q1" }, { name: "answer", value: "A1" }] }] }], []])
      const edited = apply(code, { source: at, lists: { items: { 0: { answer: "B1" } } } })
      expect(edited).toBe(code.replace(`answer: "A1"`, `answer: "B1"`))
      expect(apply(code, { source: at, lists: { items: { 0: { question: "Q1", answer: "A1" } } } })).toBe(code)
    }
    // A cast of something that isn't an array literal is still the AI's.
    expect(inspectSiteElement(`<Faq title="Q" items={faqs as FaqItem[]} />`, at)).toMatchObject({ lists: [], chatOnly: ["items"] })
  })

  it("skips fields worked out in code, and notes them", () => {
    const code = `<Faq title="Q" items={[{ question, answer: t("a"), extra: "x" }, { question: \`Q \${n}\`, answer: "A" }]} />`
    const info = inspectSiteElement(code, at)
    expect(info.lists).toEqual([
      {
        prop: "items",
        editable: true,
        items: [
          { index: 0, fields: [], chatOnly: ["question", "answer"] },
          { index: 1, fields: [{ name: "answer", value: "A" }], chatOnly: ["question"] },
        ],
      },
    ])
    expect(apply(code, { source: at, lists: { items: { 0: { question: "x", answer: "y", extra: "z" }, 1: { question: "x" } } } })).toBe(code)
  })

  it("offers only the fields the library types string", () => {
    const pricing = `<Pricing title="Plans" highlightLabel="Popular" tiers={[{ name: "Basic", price: "£40", period: "a month", description: "One visit", features: ["A", "B"], cta: { label: "Book", href: "/book" }, highlighted: true }]} />`
    const info = inspectSiteElement(pricing, src(1, "Pricing"))
    expect(info.lists).toEqual([
      {
        prop: "tiers",
        editable: true,
        items: [{ index: 0, fields: [{ name: "name", value: "Basic" }, { name: "price", value: "£40" }, { name: "period", value: "a month" }, { name: "description", value: "One visit" }] }],
      },
    ])
    const bad = { source: src(1, "Pricing"), lists: { tiers: { 0: { highlighted: "false", features: "x", cta: "x", name: 3, price: null } } } } as unknown as SiteElementEdit
    expect(apply(pricing, bad)).toBe(pricing)
    const features = `<FeatureGrid title="Why" items={[{ title: "Calm", text: "Quiet rooms", icon: LeafIcon }]} />`
    expect(inspectSiteElement(features, src(1, "FeatureGrid")).lists![0].items[0].fields.map((f) => f.name)).toEqual(["title", "text"])
    // A component outside the library has no lists to edit.
    expect(inspectSiteElement(`<PromoList items={[{ title: "A" }]} />`, src(1, "PromoList"))).toMatchObject({ lists: [], chatOnly: ["items"] })
  })

  it("ignores lists that aren't objects of objects", () => {
    const code = `<Faq title="Q" items={[{ question: "Q" }]} />`
    for (const lists of [null, "x", { items: "x" }, { items: { 0: "x" } }, { items: { "-1": { question: "x" } } }, { items: { "0.5": { question: "x" } } }, { items: { __proto__: { question: "x" } } }]) {
      expect(apply(code, { source: at, lists } as unknown as SiteElementEdit)).toBe(code)
    }
  })

  it("merges list edits to one element field by field", () => {
    const edited = applySiteElementEdits(faq, [
      { source: at, lists: { items: { 0: { question: "X1" } } } },
      { source: at, lists: { items: { 0: { answer: "Y1" }, 1: { question: "X2" } } } },
      { source: at, props: { title: "FAQ" } },
    ])
    results.push(edited)
    expect(edited).toBe(`<Faq title="FAQ" items={[{ question: "X1", answer: "Y1" }, { question: "X2", answer: "A2" }]} />`)
  })
})

describe("edits that change nothing", () => {
  it("leave the code byte for byte as it was", () => {
    const cases: [string, string][] = [
      [`<h1>\n  Book a\n  visit\n</h1>`, "h1"],
      [`<h1>{"Hi"}</h1>`, "h1"],
      [`<h1 className={cn("text-lg   text-primary", x)}>\n\tHi  there\n</h1>`, "h1"],
      [`<p className="px-4 ps-2 md:px-8  text-center">Tom &amp; Jerry</p>`, "p"],
      [`<Image src={"https://a/x.jpg"} alt="A &quot;room&quot;" />`, "Image"],
      [`<img src="data:image/png;base64,xx" alt="Old" />`, "img"],
      [`<HeroSplit title={"Hello & welcome"} lede="Line" image={{ src: "https://a/x.jpg", alt: "Room" }} />`, "HeroSplit"],
    ]
    for (const [code, tag] of cases) {
      const info = inspectSiteElement(code, src(1, tag))
      const edit: SiteElementEdit = {
        source: src(1, tag),
        classes: info.classes.current,
        ...(info.text !== null ? { text: info.text } : {}),
        ...(info.src !== undefined ? { src: info.src } : {}),
        ...(info.alt !== undefined ? { alt: info.alt } : {}),
        props: Object.fromEntries((info.props ?? []).filter((prop) => prop.kind === "text").map((prop) => [prop.name, prop.value])),
        image: {
          src: info.props?.find((prop) => prop.kind === "image-src")?.value,
          alt: info.props?.find((prop) => prop.kind === "image-alt")?.value,
        },
      }
      expect([code, apply(code, edit)]).toEqual([code, code])
    }
  })
})

describe("what an edit refuses", () => {
  it("escapes the line separators JSON leaves raw", () => {
    expect(apply(`<h1>Hi</h1>`, { source: src(1, "h1"), text: "a\u2028b\u2029c" })).toBe(`<h1>{"a\\u2028b\\u2029c"}</h1>`)
    expect(apply(`<HeroSplit title="Hi" />`, { source: src(1, "HeroSplit"), props: { title: "a\u2028b" } })).toBe(`<HeroSplit title={"a\\u2028b"} />`)
    expect(inspectSiteElement(`<h1>{"a\\u2028b"}</h1>`, src(1, "h1")).text).toBe("a\u2028b")
  })

  it("takes only https image sources", () => {
    const code = `<Image src="https://a/x.jpg" alt="Old" />`
    for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", "data:image/svg+xml,<svg/>", "//evil.example/x.jpg", "http://a/x.jpg", "/a.jpg", "https:evil", " https://a/y.jpg", "https://a/y.jpg\n"]) {
      expect([bad, apply(code, { source: src(1, "Image"), src: bad })]).toEqual([bad, code])
    }
    expect(apply(`<HeroSplit image={{ src: "https://a/x.jpg" }} />`, { source: src(1, "HeroSplit"), image: { src: "javascript:alert(1)" } }))
      .toBe(`<HeroSplit image={{ src: "https://a/x.jpg" }} />`)
  })

  it("ignores values that aren't strings", () => {
    const code = `<HeroSplit title="Hi" image={{ src: "https://a/x.jpg", alt: "a" }} />`
    const bad = { source: src(1, "HeroSplit"), props: { title: 3 }, image: { src: null, alt: {} } } as unknown as SiteElementEdit
    expect(apply(code, bad)).toBe(code)
    const img = `<img src="https://a/x.jpg" alt="a" />`
    expect(apply(img, { source: src(1, "img"), src: 1, alt: ["x"] } as unknown as SiteElementEdit)).toBe(img)
    expect(apply(`<h1>Hi</h1>`, { source: src(1, "h1"), text: { toString: () => "x" } } as unknown as SiteElementEdit)).toBe(`<h1>Hi</h1>`)
  })

  it("clears the sides when it sets an axis, so the edit shows", () => {
    expect(apply(`<p className="ps-2 px-4 pe-3 pt-1">a</p>`, { source: src(1, "p"), classes: { px: "px-6" } })).toBe(`<p className="pt-1 px-6">a</p>`)
    expect(apply(`<p className="pt-2 pb-8 py-4 ps-1">a</p>`, { source: src(1, "p"), classes: { py: "py-6" } })).toBe(`<p className="ps-1 py-6">a</p>`)
    expect(apply(`<p className="ps-2 px-4">a</p>`, { source: src(1, "p"), classes: { px: null } })).toBe(`<p className="ps-2">a</p>`)
    expect(apply(`<p className="px-4 ps-2">a</p>`, { source: src(1, "p"), classes: { ps: "ps-4" } })).toBe(`<p className="px-4 ps-4">a</p>`)
  })
})

describe("applySiteElementEdits", () => {
  const code = `<main>\n  <h1 className="text-4xl">Hi</h1>\n  <p>Body</p>\n</main>`

  it("applies many edits in one go, skipping the ones it can't find", () => {
    const edited = applySiteElementEdits(code, [
      { source: src(3, "p"), text: "New body", classes: { "text-color": "text-muted-foreground" } },
      { source: src(9, "p"), text: "lost" },
      { source: src(2, "h1"), classes: { "font-size": "text-5xl" } },
      { source: src(2, "h1"), text: "Hello", classes: { "text-align": "text-center" } },
      { source: src(1, "main"), classes: { px: "px-4" } },
    ])
    results.push(edited)
    expect(edited).toBe(`<main className="px-4">\n  <h1 className="text-5xl text-center">Hello</h1>\n  <p className="text-muted-foreground">New body</p>\n</main>`)
  })

  it("says where an element is, and its code, once the edits are made", () => {
    const edits: SiteElementEdit[] = [{ source: src(2, "h1"), text: "Tom & Jerry" }, { source: src(3, "p"), classes: { "text-color": "text-primary" } }]
    const grown = `{"Tom & Jerry"}`.length - "Hi".length
    expect(siteElementInCurrentCode(code, edits, src(3, "p"))).toEqual({ line: 3, offset: code.indexOf("<p") + grown, snippet: `<p className="text-primary">Body</p>` })
    expect(siteElementInCurrentCode(code, edits, src(2, "h1"))).toEqual({ line: 2, offset: code.indexOf("<h1"), snippet: `<h1 className="text-4xl">{"Tom & Jerry"}</h1>` })
    expect(siteElementInCurrentCode(code, edits, src(7, "p"))).toEqual({ line: 7, offset: null, snippet: "" })
    const current = applySiteElementEdits(code, edits)
    const { offset, snippet } = siteElementInCurrentCode(code, edits, src(3, "p"))
    expect(current.slice(offset!, offset! + snippet.length)).toBe(snippet)
  })
})

describe("owner edits on the sample pages", () => {
  it("keep each page free of fatal problems", () => {
    const files = sampleSiteFiles("Clinic")
    const plan = samplePlan("Clinic")
    const block = [
      '      <section className="py-12">',
      '        <h2 className="text-title text-foreground">Why us</h2>',
      '        <p className="text-muted-foreground">We listen first.</p>',
      "      </section>",
    ].join("\n")
    const pages = files.filter((file) => file.path.startsWith("app/") && file.path.endsWith("page.tsx") && file.content.includes("    </>\n  );"))
    expect(pages.length).toBe(5)
    for (const file of pages) {
      const content = file.content.replace("    </>\n  );", `${block}\n    </>\n  );`)
      const ctx = { plan, existing: files }
      expect(siteFileCheck({ path: file.path, content }, ctx).fatal).toEqual([])
      const sources = stampsOf(stampSource(file.path, content))
      const find = (tag: string) => sources.find((source) => source.endsWith(`:${tag}`))!
      const edited = applySiteElementEdits(content, [
        { source: find("h2"), text: `لماذا نحن؟ {الآن} & "هنا"`, classes: { "font-size": "text-3xl", "text-align": "text-center" } },
        { source: find("p"), text: `Tom & Jerry's "clinic" <3`, classes: { "text-color": "text-primary" } },
        { source: find("section"), classes: { "bg-color": "bg-surface-muted", pt: "pt-16", py: null } },
        ...sources
          .filter((source) => /:[A-Z]\w*$/.test(source))
          .map((source) => ({ source, props: { title: "Ignored" }, classes: { px: "px-4" }, lists: { items: { 0: { title: "Ignored", question: "Ignored" } }, services: { 0: { name: "Ignored" } } } })),
      ])
      results.push(edited)
      expect(edited).not.toBe(content)
      expect([file.path, siteFileCheck({ path: file.path, content: edited }, ctx).fatal]).toEqual([file.path, []])
    }
  })

  it("keep a page that writes its lists in place free of fatal problems", () => {
    const files = sampleSiteFiles("Clinic")
    const ctx = { plan: samplePlan("Clinic"), existing: files }
    const services = files.find((file) => file.path.startsWith("app/") && file.content.includes("<ServiceList {...copy.services} />"))!
    const content = services.content
      .replace(
        "<ServiceList {...copy.services} />",
        `<ServiceList\n        title="Treatments"\n        services={[\n          { name: "Assessment", description: "A first visit.", price: "£60", duration: "60 min" },\n          { name: "Follow-up", description: "Treatment and exercises.", price: "£45", duration: "45 min", href: "/book" },\n        ]}\n      />`,
      )
      .replace(
        '<Pricing id="packages" {...copy.pricing} />',
        `<Pricing\n        id="packages"\n        title="Packages"\n        tiers={[\n          { name: "Single", price: "£45", description: "One session.", features: ["45 min"], cta: { label: "Book", href: "/book" } },\n          { name: "Five", price: "£200", period: "five sessions", description: "A course.", features: ["Save £25"], cta: { label: "Book", href: "/book" }, highlighted: true },\n        ]}\n        highlightLabel="Most popular"\n      />`,
      )
      .replace("<Faq {...copy.faq} />", `<Faq\n        title="Questions"\n        items={[\n          { question: "Do I need a referral?", answer: "No." },\n          { question: "What should I wear?", answer: "Something loose." },\n        ]}\n      />`)
    expect(content).not.toContain("{...copy.services}")
    expect(siteFileCheck({ path: services.path, content }, ctx).fatal).toEqual([])
    const sources = stampsOf(stampSource(services.path, content))
    const find = (tag: string) => sources.find((source) => source.endsWith(`:${tag}`))!
    const tricky = `حجز {موعد} <الآن> & "x" \\ \`y\` \${z} </script>\u2028`
    const all = (source: string) => {
      const info = inspectSiteElement(content, source)
      expect(info.lists!.every((list) => list.editable && list.items.length === 2)).toBe(true)
      return Object.fromEntries(info.lists!.map((list) => [list.prop, Object.fromEntries(list.items.map((item) => [item.index, Object.fromEntries(item.fields.map((f) => [f.name, `${tricky}${f.value}`]))]))]))
    }
    const edits = ["ServiceList", "Pricing", "Faq"].map((tag) => ({ source: find(tag), lists: all(find(tag)) }))
    const edited = applySiteElementEdits(content, edits)
    results.push(edited)
    expect(edited).not.toBe(content)
    expect(siteFileCheck({ path: services.path, content: edited }, ctx).fatal).toEqual([])
    // The edited page reads back what was typed, item by item.
    for (const edit of edits) {
      const info = inspectSiteElement(edited, edit.source)
      for (const list of info.lists!) for (const item of list.items) for (const field of item.fields) expect(field.value).toBe(edit.lists[list.prop][item.index][field.name])
    }
    expect(edited).toContain('href: "/book"')
    expect(edited).toContain("highlighted: true")
  })
})

it("always leaves code that parses", () => {
  expect(results.length).toBeGreaterThan(30)
  for (const result of results) expect(() => parse(result, { sourceType: "module", plugins: ["typescript", "jsx"] })).not.toThrow()
})
