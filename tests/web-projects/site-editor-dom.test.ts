// The website editor and its hook, rendered for real in happy-dom, with fetch stubbed.
import { Window } from "happy-dom"
import { IntlProvider } from "use-intl"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import type { SiteInlineEditor } from "@/hooks/use-site-inline-editor"
import type { SitePlan } from "@/lib/site-protocol"

import { sitePlanFixture } from "../agent/web/fixtures"

const account = vi.hoisted(() => ({ refresh: vi.fn(async () => {}), openUpgrade: vi.fn() }))

vi.mock("next-intl", async () => await import("use-intl"))
vi.mock("@/lib/auth-client", () => ({ useAuth: () => ({ refresh: account.refresh }) }))
vi.mock("@/components/billing/upgrade-dialog", () => ({ useUpgradeDialog: () => account.openUpgrade }))

type ReactModule = typeof import("react")
let React: ReactModule
let act: ReactModule["act"]
let createRoot: typeof import("react-dom/client").createRoot
let SiteElementEditor: typeof import("@/components/workspace/site/site-element-editor").SiteElementEditor
let useSiteInlineEditor: typeof import("@/hooks/use-site-inline-editor").useSiteInlineEditor
let sourceVersion: typeof import("@/lib/site-inspector-protocol").sourceVersion
let messages: Record<string, unknown>
let arMessages: Record<string, unknown>
let win: Window

beforeAll(async () => {
  // React DOM reads the DOM globals when it loads, so they're set before it's imported below.
  win = new Window({ url: "http://localhost/" })
  for (const key of Object.getOwnPropertyNames(win)) {
    if (key in globalThis && !["window", "document", "navigator", "location", "Event", "KeyboardEvent", "MouseEvent"].includes(key)) continue
    try {
      Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true })
    } catch {}
  }
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  React = await import("react")
  act = React.act
  createRoot = (await import("react-dom/client")).createRoot
  SiteElementEditor = (await import("@/components/workspace/site/site-element-editor")).SiteElementEditor
  useSiteInlineEditor = (await import("@/hooks/use-site-inline-editor")).useSiteInlineEditor
  sourceVersion = (await import("@/lib/site-inspector-protocol")).sourceVersion
  messages = (await import("@/messages/en.json")).default as Record<string, unknown>
  arMessages = (await import("@/messages/ar.json")).default as Record<string, unknown>
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ""
})

const h = (type: unknown, props: Record<string, unknown> | null = null, ...children: React.ReactNode[]) =>
  React.createElement(type as React.FunctionComponent, props, ...children)

function mount(locale: "en" | "ar" = "en") {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  return {
    container,
    render: (node: React.ReactNode) =>
      act(() => root.render(h(IntlProvider, { locale, messages: locale === "ar" ? arMessages : messages, timeZone: "UTC" }, node))),
  }
}

const settle = (ms = 10) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))

async function until(what: string, check: () => boolean, ms = 3000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`)
    await settle()
  }
}

function type(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const prototype = field.tagName === "INPUT" ? win.HTMLInputElement.prototype : win.HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value)
  field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event)
}

const SOURCE = "app/(marketing)/page.tsx:3:h1"
const FAQ_SOURCE = "app/(marketing)/page.tsx:3:Faq"

/** The field labelled `label` in the list item named `item`. */
function listField(container: HTMLElement, item: string, label: string) {
  const group = container.querySelector(`[role="group"][aria-label="${item}"]`)!
  const labelEl = [...group.querySelectorAll("label")].find((el) => el.textContent === label)!
  return group.querySelector(`[id="${labelEl.getAttribute("for")}"]`) as HTMLTextAreaElement | HTMLInputElement
}

function fakeEditor(overrides: Partial<SiteInlineEditor> = {}): SiteInlineEditor {
  const editor = {
    locked: false,
    readOnly: false,
    editing: true,
    attached: true,
    saving: false,
    saveError: null,
    saveFailure: null,
    waitingForSave: false,
    previewBehind: false,
    imageTools: false,
    imageHosts: ["ik.imagekit.io"],
    refusedImage: null,
    selectParentSignal: 0,
    clearSelectionSignal: 0,
    revision: 0,
    selectedEdit: undefined,
    selection: {
      source: SOURCE,
      version: "00000000",
      tag: "h1",
      rect: { x: 0, y: 0, width: 100, height: 20 },
      label: "Hello",
      instances: 1,
      hasParent: true,
      file: "app/(marketing)/page.tsx",
      line: 3,
      kind: "heading",
      saveable: true,
      unavailable: false,
      info: { editable: true, text: "Hello", classes: { editable: true, current: { "text-align": "text-start" }, responsive: [] } },
    },
    updateSelected: vi.fn(),
    setImage: vi.fn(async () => true),
    changeImage: vi.fn(async () => true),
    applyRefusedImage: vi.fn(() => true),
    discardRefusedImage: vi.fn(),
    resetSelected: vi.fn(),
    reloadFile: vi.fn(),
    retrySave: vi.fn(async () => true),
    sendMessage: vi.fn(async () => true),
    enter: vi.fn(),
    exit: vi.fn(),
    handleSelected: vi.fn(),
    handleMoved: vi.fn(),
    handleReady: vi.fn(),
    selectParent: vi.fn(),
    clearSelection: vi.fn(),
    detach: vi.fn(),
    ...overrides,
  }
  return editor as unknown as SiteInlineEditor
}

const editorOf = (editor: SiteInlineEditor, plan: SitePlan = sitePlanFixture()) =>
  h(SiteElementEditor, { editor, plan, onStartPreview: () => {}, onReloadPreview: () => {} })

describe("SiteElementEditor", () => {
  it("shows the stored text again after an undo, rather than what was typed", async () => {
    const { container, render } = mount()
    const editor = fakeEditor()
    await render(editorOf(editor))
    const field = () => container.querySelector("textarea")!
    expect(field().value).toBe("Hello")

    await act(() => type(field(), "Hello there"))
    expect(editor.updateSelected).toHaveBeenCalledWith({ text: "Hello there" })
    await render(editorOf({ ...editor, selectedEdit: { source: SOURCE, text: "Hello there" } }))
    expect(field().value).toBe("Hello there")

    // Undo: the edit is gone and the revision moved on.
    await render(editorOf({ ...editor, selectedEdit: undefined, revision: 1 }))
    expect(field().value).toBe("Hello")
  })

  it("mirrors the alignment icons by the site's direction, not the workspace's", async () => {
    const { container, render } = mount()
    const icons = () => [...container.querySelectorAll("[data-site-dir]")]
    await render(editorOf(fakeEditor({ selection: { ...fakeEditor().selection!, kind: "text", tag: "p" } }), { ...sitePlanFixture(), locale: "ar" }))
    expect(icons().length).toBe(3)
    expect(icons().every((icon) => icon.getAttribute("class")!.split(/\s+/).includes("-scale-x-100"))).toBe(true)
    await render(editorOf(fakeEditor({ selection: { ...fakeEditor().selection!, kind: "text", tag: "p" } }), { ...sitePlanFixture(), locale: "en" }))
    expect(icons().some((icon) => icon.getAttribute("class")!.includes("scale-x"))).toBe(false)
  })

  it("shows a section's lists item by item, and sends an edit to one field of one item", async () => {
    const { container, render } = mount()
    const base = fakeEditor().selection!
    const editor = fakeEditor({
      selection: {
        ...base,
        source: FAQ_SOURCE,
        tag: "Faq",
        kind: "container",
        info: {
          editable: true,
          text: null,
          classes: { editable: false, current: {}, responsive: [] },
          componentName: "Faq",
          props: [{ name: "title", value: "Questions", kind: "text" }],
          spread: false,
          chatOnly: ["headingLevel"],
          lists: [
            {
              prop: "items",
              editable: true,
              items: [
                { index: 0, fields: [{ name: "question", value: "Q1" }, { name: "answer", value: "A1" }] },
                { index: 1, fields: [{ name: "question", value: "Q2" }, { name: "answer", value: "A2" }] },
                { index: 2, fields: [], chatOnly: ["question", "answer"] },
              ],
            },
            { prop: "other", editable: false, items: [] },
          ],
        },
      },
    })
    await render(editorOf(editor))
    const groups = [...container.querySelectorAll('[role="group"]')].map((group) => group.getAttribute("aria-label"))
    expect(groups).toEqual(["Item 1", "Item 2"])
    // The third item's copy is worked out in code.
    expect(container.textContent).toContain("Ask the AI to change its other settings: Heading level, Items.")
    const item2 = listField(container, "Item 2", "Answer")
    expect(item2.value).toBe("A2")
    expect(item2.tagName).toBe("TEXTAREA")
    expect(listField(container, "Item 2", "Question").tagName).toBe("INPUT")
    await act(() => type(item2, "حجز الآن"))
    expect(editor.updateSelected).toHaveBeenCalledWith({ lists: { items: { 1: { answer: "حجز الآن" } } } })
    await render(editorOf({ ...editor, selectedEdit: { source: FAQ_SOURCE, lists: { items: { 1: { answer: "حجز الآن" } } } } }))
    expect(listField(container, "Item 2", "Answer").value).toBe("حجز الآن")
    expect(listField(container, "Item 1", "Answer").value).toBe("A1")
  })

  it("puts each list after the spacing and colours, in a disclosure that starts open for 5 items or fewer", async () => {
    const { container, render } = mount()
    const faqWith = (count: number) =>
      fakeEditor({
        selection: {
          ...fakeEditor().selection!,
          source: FAQ_SOURCE,
          tag: "Faq",
          kind: "container",
          info: {
            editable: true,
            text: null,
            classes: { editable: true, current: {}, responsive: [] },
            componentName: "Faq",
            props: [],
            spread: false,
            chatOnly: [],
            lists: [
              {
                prop: "items",
                editable: true,
                items: Array.from({ length: count }, (_, index) => ({ index, fields: [{ name: "question", value: `Q${index + 1}` }] })),
              },
            ],
          },
        },
      })
    const trigger = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Items · "))!

    await render(editorOf(faqWith(5)))
    expect(trigger().textContent).toBe("Items · 5 items")
    expect(trigger().getAttribute("aria-expanded")).toBe("true")
    // After every class control.
    const lastControl = [...container.querySelectorAll('select, [role="radiogroup"]')].at(-1)!
    const firstItem = container.querySelector('[role="group"]')!
    expect(lastControl.compareDocumentPosition(trigger()) & win.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(trigger().compareDocumentPosition(firstItem) & win.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    container.innerHTML = ""
    const { container: second, render: renderSecond } = mount()
    await renderSecond(editorOf(faqWith(6)))
    const closed = [...second.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Items · "))!
    expect(closed.textContent).toBe("Items · 6 items")
    expect(closed.getAttribute("aria-expanded")).toBe("false")
    await act(() => closed.click())
    expect(closed.getAttribute("aria-expanded")).toBe("true")
    expect(listField(second, "Item 6", "Question").value).toBe("Q6")
  })

  it("counts a list's items in words in English and Arabic, with Western digits", async () => {
    const { createTranslator } = await import("use-intl")
    const ar = (await import("@/messages/ar.json")).default
    const { formats } = await import("@/i18n/formats")
    const summary = (locale: "en" | "ar", count: number) =>
      createTranslator({ locale, messages: (locale === "ar" ? ar : messages) as never, formats: formats as never, namespace: "workspace.site.editor" as never })(
        "listSummary" as never,
        { label: "X", count } as never,
      )
    expect([1, 2, 6].map((count) => summary("en", count))).toEqual(["X · 1 item", "X · 2 items", "X · 6 items"])
    expect([1, 2, 3, 11, 100].map((count) => summary("ar", count))).toEqual(["X · عنصر واحد", "X · عنصران", "X · 3 عناصر", "X · 11 عنصرًا", "X · 100 عنصر"])
  })

  it("says what a changed page or a refused edit does to unsaved changes", async () => {
    const { container, render } = mount()
    await render(editorOf(fakeEditor({ saveError: "This page changed since you started editing. Getting the latest version drops the changes you haven't saved.", saveFailure: "changed" })))
    expect(container.textContent).toContain("drops the changes you haven't saved")
    expect(container.textContent).toContain("Get the latest version")
    await render(editorOf(fakeEditor({ saveError: "This edit can't be saved. It doesn't parse.", saveFailure: "rejected" })))
    expect(container.textContent).toContain("Your changes are still here, but they aren't saved.")
    expect(container.textContent).toContain("Discard my unsaved changes")
  })
})

const CODE = 'export default function Home() {\n  return (\n    <h1 className="text-4xl">Hello</h1>\n  )\n}\n'

type Request = { method: string; url: string; body: unknown }

const GENERATED = "https://ik.imagekit.io/appx/ik-genimg-prompt-sunlit%20room/appxprompt/p1/generated-1.jpg?ik-s=abc"
/** The hosts the site can show images from, as the server gives them. */
const IMAGE_HOSTS = ["a.example", "ik.imagekit.io"]
const REFUSED = "The spot your image was for changed while it was being made. Your image is kept: pick where it goes, or discard it."

function stubServer(
  options: { synced?: boolean; status?: number; reason?: string; rejection?: string; content?: string; image?: () => Promise<Response> } = {},
) {
  const requests: Request[] = []
  let releaseResync: () => void = () => {}
  const resyncDone = new Promise<void>((resolve) => (releaseResync = resolve))
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET"
      const body = typeof init.body === "string" ? JSON.parse(init.body) : null
      requests.push({ method, url, body })
      if (url.endsWith("/images")) return options.image ? options.image() : Response.json({ url: GENERATED })
      if (method === "GET") return Response.json({ path: "app/(marketing)/page.tsx", content: options.content ?? CODE })
      if (method === "PUT") {
        if (options.status) {
          const problem = options.rejection ? { rejection: options.rejection, problem: "It doesn't parse (Unexpected token), so write the complete file." } : {}
          return Response.json({ error: "server words", reason: options.reason, ...problem }, { status: options.status })
        }
        return Response.json({ ok: true, code: body.code, synced: options.synced ?? true })
      }
      await resyncDone
      return Response.json({ synced: true })
    })
  )
  return { requests, releaseResync, options }
}

function hookHarness({ withEditor = false, code = CODE, imageTools = false, send = async (_message: unknown) => true } = {}) {
  const seen: { saving: boolean[]; editor: SiteInlineEditor | null } = { saving: [], editor: null }
  function Harness() {
    // As the agent's state does: a site-files event puts the stored code in.
    const [files, setFiles] = React.useState([{ path: "app/(marketing)/page.tsx", content: code }])
    const apply = React.useCallback((event: { type: string; put?: { path: string; content: string }[] }) => {
      if (event.type === "site-files") setFiles((current) => current.map((file) => event.put?.find((put) => put.path === file.path) ?? file))
    }, [])
    const [plan] = React.useState(sitePlanFixture)
    const agent = { plan, busy: false, status: "ready", files, send, apply }
    const editor = useSiteInlineEditor("p1", agent as never, imageTools, false, IMAGE_HOSTS)
    seen.saving.push(editor.saving)
    seen.editor = editor
    return withEditor && editor.editing ? editorOf(editor) : null
  }
  return { seen, element: h(Harness) }
}

const CHANGED = CODE.replace(">Hello<", ">Hello from elsewhere<")
const HEADING = { source: SOURCE, tag: "h1", rect: { x: 0, y: 0, width: 10, height: 10 }, label: "Hello", instances: 1, hasParent: true }

async function selectHeading(seen: { editor: SiteInlineEditor | null }) {
  await act(() => seen.editor!.enter())
  await act(() => seen.editor!.handleSelected({ ...HEADING, version: sourceVersion(CODE) }))
  await until("the heading is read", () => seen.editor!.selection?.info !== null && seen.editor!.selection?.info !== undefined)
}

describe("useSiteInlineEditor", () => {
  it("moves the revision on an undo and on getting the file again, and drops the edit", async () => {
    stubServer()
    const { seen, element } = hookHarness()
    const { render } = mount()
    await render(element)
    await selectHeading(seen)
    const opened = seen.editor!.revision
    expect(opened).toBeGreaterThan(0)

    await act(() => seen.editor!.updateSelected({ text: "Hi" }))
    expect(seen.editor!.selectedEdit?.text).toBe("Hi")
    await act(() => seen.editor!.resetSelected())
    expect(seen.editor!.selectedEdit).toBeUndefined()
    expect(seen.editor!.revision).toBe(opened + 1)

    await act(() => seen.editor!.updateSelected({ text: "Hi again" }))
    await act(() => seen.editor!.reloadFile())
    expect(seen.editor!.revision).toBeGreaterThan(opened + 1)
    await until("the file is open again", () => seen.editor!.selection?.info !== null)
    expect(seen.editor!.selectedEdit).toBeUndefined()
  })

  it("shows the server's new text after getting the latest version of a page that changed elsewhere", async () => {
    const server = stubServer({ status: 409, reason: "fileChanged" })
    const { seen, element } = hookHarness({ withEditor: true })
    const { container, render } = mount()
    await render(element)
    await selectHeading(seen)
    const field = () => container.querySelector("textarea")
    await until("the text field", () => field()?.value === "Hello")

    await act(() => type(field()!, "Hi"))
    await act(async () => {
      await seen.editor!.retrySave()
    })
    expect(seen.editor!.saveFailure).toBe("changed")

    // Someone else changed it meanwhile.
    server.options.content = CHANGED
    await act(() => seen.editor!.reloadFile())
    // Until it's read again, there are no fields to start from old values.
    expect(field()).toBeNull()
    // The preview draws the page from the new code, as it does once it's synced.
    await act(() => seen.editor!.handleSelected({ ...HEADING, version: sourceVersion(CHANGED) }))
    await until("the new text", () => field()?.value === "Hello from elsewhere")
    expect(seen.editor!.selectedEdit).toBeUndefined()
  })

  it("reads an element again when it's picked again after the panel was closed and the save settled", async () => {
    const server = stubServer()
    const { seen, element } = hookHarness({ withEditor: true })
    const { container, render } = mount()
    await render(element)
    await selectHeading(seen)
    const field = () => container.querySelector("textarea")
    await until("the text field", () => field()?.value === "Hello")

    await act(() => type(field()!, "Hi"))
    await act(() => seen.editor!.clearSelection())
    expect(seen.editor!.selection).toBeNull()
    await until("the save settles", () => server.requests.some((r) => r.method === "PUT") && !seen.editor!.saving, 3000)
    const saved = (server.requests.find((r) => r.method === "PUT")!.body as { code: string }).code
    expect(saved).toContain(">Hi<")

    // The preview now draws it from the saved code.
    await act(() => seen.editor!.handleSelected({ ...HEADING, version: sourceVersion(saved) }))
    await until("the saved text", () => field()?.value === "Hi")
    expect(seen.editor!.selectedEdit).toBeUndefined()
  })

  it("saves an edit to one answer of a FAQ as that answer alone, and shows the stored text once it's read again", async () => {
    const faq = 'export default function Home() {\n  return (\n    <Faq title="Questions" items={[{ question: "Q1", answer: "A1" }, { question: "Q2", answer: "A2" }]} />\n  )\n}\n'
    const server = stubServer({ content: faq })
    const { seen, element } = hookHarness({ withEditor: true, code: faq })
    const { container, render } = mount()
    await render(element)
    const picked = { ...HEADING, source: FAQ_SOURCE, tag: "Faq", label: "Questions" }
    await act(() => seen.editor!.enter())
    await act(() => seen.editor!.handleSelected({ ...picked, version: sourceVersion(faq) }))
    const answer = () => (container.querySelector('[role="group"][aria-label="Item 2"]') ? listField(container, "Item 2", "Answer") : null)
    await until("the second answer", () => answer()?.value === "A2")

    const typed = `حجز {موعد} & "الآن"`
    await act(() => type(answer()!, typed))
    await until("the save", () => server.requests.some((r) => r.method === "PUT") && !seen.editor!.saving)
    const saved = (server.requests.find((r) => r.method === "PUT")!.body as { code: string }).code
    expect(saved).toBe(faq.replace('answer: "A2"', `answer: ${JSON.stringify(typed)}`))

    // Got again from the server, and drawn by the preview from the stored code.
    server.options.content = saved
    await act(() => seen.editor!.reloadFile())
    await act(() => seen.editor!.handleSelected({ ...picked, version: sourceVersion(saved) }))
    await until("the stored answer", () => answer()?.value === typed)
    expect(listField(container, "Item 1", "Answer").value).toBe("A1")
    expect(seen.editor!.selectedEdit).toBeUndefined()
  })

  it("lets the save queue move on when a resync never answers, once its 10 s run out", async () => {
    const server = stubServer({ synced: false })
    const timeouts: { ms: number; controller: AbortController }[] = []
    // Node's own timers run AbortSignal.timeout, so the test runs it out by hand.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController()
      timeouts.push({ ms, controller })
      return controller.signal
    })
    const hung = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init = {}) => {
      if (init.method !== "POST") return hung(url as string, init)
      server.requests.push({ method: "POST", url: String(url), body: null })
      // Never answers; only an abort ends it.
      return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError"))))
    })
    const { seen, element } = hookHarness()
    const { render } = mount()
    await render(element)
    await selectHeading(seen)
    await act(() => seen.editor!.updateSelected({ text: "Hi" }))
    let done = false
    await act(() => {
      void seen.editor!.retrySave().then(() => (done = true))
    })
    await until("the resync is asked for", () => server.requests.some((r) => r.method === "POST"))
    expect(timeouts.map((t) => t.ms)).toEqual([10_000])
    await settle(30)
    expect(done).toBe(false)
    await act(() => timeouts[0].controller.abort())
    await until("the queue moves on", () => done)
    vi.restoreAllMocks()
  })

  it("never says it's saving when there's nothing to save", async () => {
    stubServer()
    const { seen, element } = hookHarness()
    const { render } = mount()
    await render(element)
    await selectHeading(seen)
    seen.saving.length = 0
    let flushing!: Promise<boolean>
    // A synchronous act renders what the flush set before its first await.
    await act(() => {
      flushing = seen.editor!.retrySave()
    })
    const during = seen.editor!.saving
    await act(async () => {
      await flushing
    })
    expect(during).toBe(false)
    expect(seen.saving.some(Boolean)).toBe(false)
  })

  it("finishes a save only once the preview has been written in again after a missed sync", async () => {
    const server = stubServer({ synced: false })
    const { seen, element } = hookHarness()
    const { render } = mount()
    await render(element)
    await selectHeading(seen)
    await act(() => seen.editor!.updateSelected({ text: "Hi" }))
    let done = false
    let saving!: Promise<boolean>
    await act(() => {
      saving = seen.editor!.retrySave().then((ok) => ((done = true), ok))
    })
    await until("the resync is asked for", () => server.requests.some((r) => r.method === "POST"))
    expect(server.requests.find((r) => r.method === "POST")!.body).toEqual({ path: "app/(marketing)/page.tsx" })
    expect(seen.saving.at(-1)).toBe(true)
    await settle(30)
    expect(done).toBe(false)
    server.releaseResync()
    await act(async () => {
      await saving
    })
    expect(done).toBe(true)
  })

  it("words a busy agent for the site, and a changed page with what it drops", async () => {
    stubServer({ status: 409, reason: "agentBusyEdit" })
    const { seen, element } = hookHarness()
    const { render } = mount()
    await render(element)
    await selectHeading(seen)
    await act(() => seen.editor!.updateSelected({ text: "Hi" }))
    await act(async () => {
      await seen.editor!.retrySave()
    })
    expect(seen.editor!.saveFailure).toBe("busy")
    expect(seen.editor!.saveError).toBe("The agent is working on the site. Your edit saves once it's done.")

    stubServer({ status: 409, reason: "fileChanged" })
    await act(async () => {
      await seen.editor!.retrySave()
    })
    expect(seen.editor!.saveFailure).toBe("changed")
    expect(seen.editor!.saveError).toContain("drops the changes you haven't saved")
  })

  it.each([
    ["en", "parse", "This change would break the page's code, so it wasn't saved."],
    ["en", "fatal", "This change would stop the site from working, so it wasn't saved."],
    ["ar", "parse", "هذا التغيير سيُفسد شيفرة الصفحة، لذلك لم يُحفظ."],
    ["ar", "fatal", "هذا التغيير سيوقف الموقع عن العمل، لذلك لم يُحفظ."],
  ] as const)("words a refused edit for the site in %s (%s), never with the checker's words", async (locale, rejection, words) => {
    stubServer({ status: 422, reason: "editRejected", rejection })
    const { seen, element } = hookHarness()
    const { render } = mount(locale)
    await render(element)
    await selectHeading(seen)
    await act(() => seen.editor!.updateSelected({ text: "Hi" }))
    await act(async () => {
      await seen.editor!.retrySave()
    })
    expect(seen.editor!.saveFailure).toBe("rejected")
    expect(seen.editor!.saveError).toBe(words)
  })

  it("keeps the selection and a typed draft when the preview draws the element again with the saved version", async () => {
    const server = stubServer()
    const { seen, element } = hookHarness({ withEditor: true })
    const { container, render } = mount()
    await render(element)
    await selectHeading(seen)
    const field = () => container.querySelector("textarea")
    await until("the text field", () => field()?.value === "Hello")

    await act(() => type(field()!, "Hi"))
    const saved = await savedCode(server, seen)
    const revision = seen.editor!.revision
    // Typed on while the preview reloads the save, then the inspector posts the same element at its new version.
    await act(() => type(field()!, "Hi there"))
    await act(() => seen.editor!.handleSelected({ ...HEADING, version: sourceVersion(saved) }))
    expect(seen.editor!.selection?.source).toBe(SOURCE)
    expect(seen.editor!.selection?.version).toBe(sourceVersion(saved))
    expect(seen.editor!.revision).toBe(revision)
    expect(field()?.value).toBe("Hi there")
    await until("the draft is saved", () => server.requests.filter((r) => r.method === "PUT").length === 2 && !seen.editor!.saving)
    expect((server.requests.filter((r) => r.method === "PUT")[1].body as { code: string }).code).toContain(">Hi there<")
    expect(field()?.value).toBe("Hi there")
  })

  it("names the element to the agent in English, whatever the owner's language", async () => {
    stubServer()
    const sent: unknown[] = []
    const { seen, element } = hookHarness({ send: async (message) => (sent.push(message), true) })
    const { render } = mount("ar")
    await render(element)
    await selectHeading(seen)
    await act(async () => {
      await seen.editor!.sendMessage("Make it bigger", true)
    })
    expect(sent).toMatchObject([{ action: "message", content: "Make it bigger", element: { label: "Heading", line: 3 } }])
  })

  it("shows the owner a sent element's label in their own language, and a component's name as it was", async () => {
    const { UserMessage } = await import("@/components/workspace/chat-panel")
    const { useSiteSentElementLabel } = await import("@/hooks/use-site-inline-editor")
    const { messageWithElement } = await import("@/lib/agent-protocol")
    const element = (label: string) => messageWithElement("Bigger", { file: "app/(marketing)/page.tsx", line: 3, label, screen: "Home", snippet: "<h1>Hi</h1>" })
    function Sent({ label }: { label: string }) {
      return h(UserMessage, { content: element(label), labelElement: useSiteSentElementLabel() })
    }
    const { container, render } = mount("ar")
    await render(h(Sent, { label: "Heading" }))
    expect(container.textContent).toContain("عنوان")
    expect(container.textContent).not.toContain("Heading")
    await render(h(Sent, { label: "Hero split" }))
    expect(container.textContent).toContain("Hero split")
  })
})

const HERO =
  'export default function Home() {\n  return (\n    <HeroSplit title="Hi" lede="L" image={{ src: "data:image/svg+xml,x", alt: "A room", width: 1200, height: 900 }} />\n  )\n}\n'
const HERO_SOURCE = "app/(marketing)/page.tsx:3:HeroSplit"
const PHOTO = 'export default function Home() {\n  return (\n    <img src="https://a.example/x.jpg" alt="Old" className="w-full" />\n  )\n}\n'
const PHOTO_SOURCE = "app/(marketing)/page.tsx:3:img"
const PROMPT = "sunlit physiotherapy treatment room"

async function selectIn(seen: { editor: SiteInlineEditor | null }, code: string, source: string, tag: string) {
  await act(() => seen.editor!.enter())
  await act(() => seen.editor!.handleSelected({ ...HEADING, source, tag, version: sourceVersion(code) }))
  await until("the element is read", () => Boolean(seen.editor!.selection?.info))
}

async function savedCode(server: { requests: Request[] }, seen: { editor: SiteInlineEditor | null }) {
  await until("the save", () => server.requests.some((r) => r.method === "PUT") && !seen.editor!.saving)
  return (server.requests.find((r) => r.method === "PUT")!.body as { code: string }).code
}

describe("useSiteInlineEditor's AI images", () => {
  it("generates a section's image, then saves its url with the prompt as the alt the owner can edit", async () => {
    const server = stubServer({ content: HERO })
    account.refresh.mockClear()
    const { seen, element } = hookHarness({ code: HERO, imageTools: true })
    const { render } = mount()
    await render(element)
    await selectIn(seen, HERO, HERO_SOURCE, "HeroSplit")
    let ok: boolean | undefined
    await act(async () => {
      ok = await seen.editor!.changeImage({ action: "generate", prompt: PROMPT })
    })
    expect(ok).toBe(true)
    expect(server.requests.find((r) => r.url.endsWith("/images"))).toMatchObject({
      method: "POST",
      url: "/api/projects/p1/images",
      body: { action: "generate", prompt: PROMPT },
    })
    expect(seen.editor!.selectedEdit?.image).toEqual({ src: GENERATED, alt: PROMPT })
    expect(account.refresh).toHaveBeenCalled()
    expect(await savedCode(server, seen)).toBe(
      HERO.replace('src: "data:image/svg+xml,x", alt: "A room"', `src: ${JSON.stringify(GENERATED)}, alt: ${JSON.stringify(PROMPT)}`),
    )
  })

  it("puts a generated image's src and alt on a plain img", async () => {
    const server = stubServer({ content: PHOTO })
    const { seen, element } = hookHarness({ code: PHOTO, imageTools: true })
    const { render } = mount()
    await render(element)
    await selectIn(seen, PHOTO, PHOTO_SOURCE, "img")
    await act(async () => {
      await seen.editor!.changeImage({ action: "generate", prompt: PROMPT })
    })
    expect(seen.editor!.selectedEdit).toMatchObject({ src: GENERATED, alt: PROMPT })
    expect(await savedCode(server, seen)).toBe(PHOTO.replace('src="https://a.example/x.jpg" alt="Old"', `src="${GENERATED}" alt="${PROMPT}"`))
  })

  it("transforms the image shown now and keeps its alt, and won't transform a placeholder", async () => {
    const server = stubServer({ content: PHOTO })
    const { seen, element } = hookHarness({ code: PHOTO, imageTools: true })
    const { render } = mount()
    await render(element)
    await selectIn(seen, PHOTO, PHOTO_SOURCE, "img")
    await act(async () => {
      await seen.editor!.changeImage({ action: "transform", prompt: "warmer light" })
    })
    expect(server.requests.find((r) => r.url.endsWith("/images"))!.body).toEqual({
      action: "transform",
      prompt: "warmer light",
      sourceUrl: "https://a.example/x.jpg",
    })
    expect(seen.editor!.selectedEdit?.src).toBe(GENERATED)
    expect(seen.editor!.selectedEdit?.alt).toBeUndefined()
    expect(await savedCode(server, seen)).toBe(PHOTO.replace("https://a.example/x.jpg", GENERATED))

    const placeholder = stubServer({ content: HERO })
    const hero = hookHarness({ code: HERO, imageTools: true })
    await mount().render(hero.element)
    await selectIn(hero.seen, HERO, HERO_SOURCE, "HeroSplit")
    let ok: boolean | undefined
    await act(async () => {
      ok = await hero.seen.editor!.changeImage({ action: "transform", prompt: "warmer light" })
    })
    expect(ok).toBe(false)
    expect(placeholder.requests.some((r) => r.url.endsWith("/images"))).toBe(false)
  })

  /** Starts a generation whose answer waits for `release`, with the hero selected. */
  async function generating(code: string) {
    let release!: () => void
    const made = new Promise<void>((resolve) => (release = resolve))
    const server = stubServer({
      content: code,
      image: async () => {
        await made
        return Response.json({ url: GENERATED })
      },
    })
    const { seen, element } = hookHarness({ code, imageTools: true })
    const { render } = mount()
    await render(element)
    await selectIn(seen, code, HERO_SOURCE, "HeroSplit")
    let result!: Promise<boolean>
    await act(() => {
      result = seen.editor!.changeImage({ action: "generate", prompt: PROMPT })
    })
    await until("the image is asked for", () => server.requests.some((r) => r.url.endsWith("/images")))
    expect(seen.editor!.selectedImageJob).toBe("generate")
    const finish = async () => {
      release()
      let ok: boolean | undefined
      await act(async () => {
        ok = await result
      })
      return ok
    }
    return { server, seen, finish }
  }

  it("puts a paid image in after another of the section's props was edited and saved while it was made", async () => {
    const { server, seen, finish } = await generating(HERO)
    await act(() => seen.editor!.updateSelected({ props: { title: "Hello" } }))
    const titled = HERO.replace('title="Hi"', 'title="Hello"')
    await until("the title is saved", () => server.requests.some((r) => r.method === "PUT") && !seen.editor!.saving)
    expect((server.requests.find((r) => r.method === "PUT")!.body as { code: string }).code).toBe(titled)

    expect(await finish()).toBe(true)
    expect(seen.editor!.selectedImageError).toBeUndefined()
    expect(seen.editor!.refusedImage).toBeNull()
    await until("the image is saved", () => server.requests.filter((r) => r.method === "PUT").length === 2 && !seen.editor!.saving)
    expect((server.requests.filter((r) => r.method === "PUT")[1].body as { code: string }).code).toBe(
      titled.replace('src: "data:image/svg+xml,x", alt: "A room"', `src: ${JSON.stringify(GENERATED)}, alt: ${JSON.stringify(PROMPT)}`),
    )
  })

  it("keeps a paid image when its element moved, and puts it in the image picked next without paying again", async () => {
    const { server, seen, finish } = await generating(HERO)
    // Changed somewhere else meanwhile: a line above the hero, so its line holds something else now.
    const moved = HERO.replace("  return (\n", "  return (\n    <>\n").replace("/>\n  )", "/>\n    </>\n  )")
    server.options.content = moved
    await act(() => seen.editor!.reloadFile())
    await until("the file is got again", () => server.requests.filter((r) => r.method === "GET").length >= 2)
    await settle(20)

    expect(await finish()).toBe(false)
    expect(seen.editor!.selectedImageJob).toBeUndefined()
    expect(seen.editor!.refusedImage).toMatchObject({ message: REFUSED })
    expect(server.requests.some((r) => r.method === "PUT")).toBe(false)

    // The owner picks the hero again, on its new line.
    const source = "app/(marketing)/page.tsx:4:HeroSplit"
    await act(() => seen.editor!.handleSelected({ ...HEADING, source, tag: "HeroSplit", version: sourceVersion(moved) }))
    await until("the hero is read again", () => seen.editor!.selection?.source === source && Boolean(seen.editor!.selection?.info))
    expect(seen.editor!.refusedImage).toEqual({ message: REFUSED, canUse: true })
    await act(() => {
      expect(seen.editor!.applyRefusedImage()).toBe(true)
    })
    expect(seen.editor!.refusedImage).toBeNull()
    expect(seen.editor!.selectedEdit?.image).toEqual({ src: GENERATED, alt: PROMPT })
    await until("the image is saved", () => server.requests.some((r) => r.method === "PUT") && !seen.editor!.saving)
    expect((server.requests.find((r) => r.method === "PUT")!.body as { code: string }).code).toBe(
      moved.replace('src: "data:image/svg+xml,x", alt: "A room"', `src: ${JSON.stringify(GENERATED)}, alt: ${JSON.stringify(PROMPT)}`),
    )
    expect(server.requests.filter((r) => r.url.endsWith("/images"))).toHaveLength(1)
  })

  it.each([
    ["its image was changed", HERO.replace("data:image/svg+xml,x", "https://a.example/other.jpg")],
    ["it's gone", HERO.replace(/<HeroSplit[^\n]*\n/, "<p>Gone</p>\n")],
  ])("keeps a paid image when, meanwhile, its element's %s", async (_, changed) => {
    const { server, seen, finish } = await generating(HERO)
    server.options.content = changed
    await act(() => seen.editor!.reloadFile())
    await until("the file is got again", () => server.requests.filter((r) => r.method === "GET").length >= 2)
    await settle(20)
    expect(await finish()).toBe(false)
    expect(seen.editor!.refusedImage?.message).toBe(REFUSED)
    expect(server.requests.some((r) => r.method === "PUT")).toBe(false)
  })

  it("refuses rather than mis-apply a paid image when another section of the same kind moved onto its line", async () => {
    const twoHeroes = (lines: string[]) => `export default function Home() {\n  return (\n    <>\n${lines.map((line) => `      ${line}\n`).join("")}    </>\n  )\n}\n`
    const hero = (title: string) => `<HeroSplit title="${title}" lede="L" image={{ src: "data:image/svg+xml,x", alt: "A room", width: 1200, height: 900 }} />`
    // The first hero is on line 5, under an intro.
    const code = twoHeroes(["<p>Intro</p>", hero("First"), hero("Second")])
    const source = "app/(marketing)/page.tsx:5:HeroSplit"
    let release!: () => void
    const made = new Promise<void>((resolve) => (release = resolve))
    const server = stubServer({
      content: code,
      image: async () => {
        await made
        return Response.json({ url: GENERATED })
      },
    })
    const { seen, element } = hookHarness({ code, imageTools: true })
    await mount().render(element)
    await act(() => seen.editor!.enter())
    await act(() => seen.editor!.handleSelected({ ...HEADING, source, tag: "HeroSplit", version: sourceVersion(code) }))
    await until("the first hero is read", () => Boolean(seen.editor!.selection?.info))
    let result!: Promise<boolean>
    await act(() => {
      result = seen.editor!.changeImage({ action: "generate", prompt: PROMPT })
    })
    await until("the image is asked for", () => server.requests.some((r) => r.url.endsWith("/images")))

    // Meanwhile the intro went: the first hero moved up to line 4, and the second, same tag and image, is on line 5.
    const shifted = twoHeroes([hero("First"), hero("Second"), "<p>Intro</p>"])
    const { siteElementOrdinal } = await import("@/lib/site-element-source")
    expect(siteElementOrdinal(code, source)).toEqual({ index: 0, count: 2 })
    expect(siteElementOrdinal(shifted, source)).toEqual({ index: 1, count: 2 })
    server.options.content = shifted
    await act(() => seen.editor!.reloadFile())
    await until("the file is got again", () => server.requests.filter((r) => r.method === "GET").length >= 2)
    await settle(20)
    release()
    let ok: boolean | undefined
    await act(async () => {
      ok = await result
    })
    expect(ok).toBe(false)
    expect(seen.editor!.refusedImage?.message).toBe(REFUSED)
    expect(server.requests.some((r) => r.method === "PUT")).toBe(false)
  })

  it("asks for no paid image when the code has no image address there to replace", async () => {
    // The server's stored code writes the address as an expression, so there's no literal to put the image in.
    const server = stubServer({ content: PHOTO })
    vi.mocked(fetch).mockImplementation(
      ((stubbed) => async (url: string, init: RequestInit = {}) => {
        if (init.method === "PUT") {
          const body = JSON.parse(init.body as string)
          server.requests.push({ method: "PUT", url, body })
          return Response.json({ ok: true, code: body.code.replace('src="https://a.example/x.jpg"', "src={photo}"), synced: true })
        }
        return stubbed(url, init)
      })(vi.mocked(fetch).getMockImplementation()! as (url: string, init?: RequestInit) => Promise<Response>) as never,
    )
    const { seen, element } = hookHarness({ code: PHOTO, imageTools: true })
    await mount().render(element)
    await selectIn(seen, PHOTO, PHOTO_SOURCE, "img")
    await act(() => seen.editor!.updateSelected({ alt: "New" }))
    let ok: boolean | undefined
    await act(async () => {
      ok = await seen.editor!.changeImage({ action: "generate", prompt: PROMPT })
    })
    expect(server.requests.some((r) => r.method === "PUT")).toBe(true)
    expect(ok).toBe(false)
    expect(seen.editor!.selectedImageError).toBe("Couldn't finish this image. Please try again.")
    expect(server.requests.some((r) => r.url.endsWith("/images"))).toBe(false)
  })

  it("says a plain failure, and asks for nothing, when the file closed before the image was asked for", async () => {
    const server = stubServer({ content: PHOTO })
    const { seen, element } = hookHarness({ code: PHOTO, imageTools: true })
    await mount().render(element)
    await selectIn(seen, PHOTO, PHOTO_SOURCE, "img")
    let result!: Promise<boolean>
    await act(() => {
      result = seen.editor!.changeImage({ action: "generate", prompt: PROMPT })
      seen.editor!.reloadFile()
    })
    let ok: boolean | undefined
    await act(async () => {
      ok = await result
    })
    expect(ok).toBe(false)
    expect(seen.editor!.selectedImageError).toBe("Couldn't finish this image. Please try again.")
    expect(server.requests.some((r) => r.url.endsWith("/images"))).toBe(false)
  })

  it("takes an address only on one of the site's image hosts", async () => {
    const server = stubServer({ content: PHOTO })
    const { seen, element } = hookHarness({ code: PHOTO })
    await mount().render(element)
    await selectIn(seen, PHOTO, PHOTO_SOURCE, "img")
    for (const src of ["https://evil.example/x.jpg", "https://ik.imagekit.io:8443/x.jpg", "http://ik.imagekit.io/x.jpg"]) {
      let ok: boolean | undefined
      await act(async () => {
        ok = await seen.editor!.setImage({ src })
      })
      expect([src, ok]).toEqual([src, false])
    }
    expect(seen.editor!.selectedEdit).toBeUndefined()
    await act(async () => {
      expect(await seen.editor!.setImage({ src: "https://ik.imagekit.io/appx/room.jpg?tr=w-800" })).toBe(true)
    })
    expect(seen.editor!.selectedEdit?.src).toBe("https://ik.imagekit.io/appx/room.jpg?tr=w-800")
    expect(await savedCode(server, seen)).toBe(PHOTO.replace("https://a.example/x.jpg", "https://ik.imagekit.io/appx/room.jpg?tr=w-800"))
  })

  it("won't put in an image from a host the site can't show, even from the images route", async () => {
    stubServer({ content: PHOTO, image: async () => Response.json({ url: "https://elsewhere.example/x.jpg" }) })
    const { seen, element } = hookHarness({ code: PHOTO, imageTools: true })
    await mount().render(element)
    await selectIn(seen, PHOTO, PHOTO_SOURCE, "img")
    await act(async () => {
      expect(await seen.editor!.changeImage({ action: "generate", prompt: PROMPT })).toBe(false)
    })
    expect(seen.editor!.selectedImageError).toBe("This site can only show images from a.example, ik.imagekit.io.")
    expect(seen.editor!.selectedEdit).toBeUndefined()
  })

  it("takes only an https address from the images route, and opens the upgrade dialog when credits run out", async () => {
    const server = stubServer({ content: PHOTO, image: async () => Response.json({ url: "javascript:alert(1)" }) })
    const { seen, element } = hookHarness({ code: PHOTO, imageTools: true })
    const { render } = mount()
    await render(element)
    await selectIn(seen, PHOTO, PHOTO_SOURCE, "img")
    await act(async () => {
      expect(await seen.editor!.changeImage({ action: "generate", prompt: PROMPT })).toBe(false)
    })
    expect(seen.editor!.selectedImageError).toBe("Couldn't finish this image. Please try again.")
    expect(seen.editor!.selectedEdit).toBeUndefined()

    server.options.image = async () => Response.json({ error: "You're out of credits.", code: "credits" }, { status: 402 })
    account.openUpgrade.mockClear()
    await act(async () => {
      expect(await seen.editor!.changeImage({ action: "generate", prompt: PROMPT })).toBe(false)
    })
    expect(account.openUpgrade).toHaveBeenCalledWith("credits")
    expect(seen.editor!.selectedImageError).toBe("You're out of credits.")
  })
})

const IMAGE_SELECTION = {
  source: PHOTO_SOURCE,
  version: "00000000",
  tag: "img",
  rect: { x: 0, y: 0, width: 100, height: 20 },
  label: "",
  instances: 1,
  hasParent: true,
  file: "app/(marketing)/page.tsx",
  line: 3,
  kind: "image" as const,
  saveable: true,
  unavailable: false,
  info: { editable: true, text: null, src: "https://a.example/x.jpg", alt: "Old", classes: { editable: true, current: {}, responsive: [] } },
}

describe("SiteElementEditor's image field", () => {
  const buttonNamed = (container: HTMLElement, name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name)

  it("offers an address only, and says AI images aren't set up, without image tools", async () => {
    const { container, render } = mount()
    await render(editorOf(fakeEditor({ imageTools: false, selection: IMAGE_SELECTION })))
    expect(container.querySelector('input[type="url"]')).not.toBeNull()
    expect(container.textContent).toContain("AI images aren't set up yet")
    expect(buttonNamed(container, "Generate AI Image")).toBeUndefined()
    expect(container.querySelector('input[type="file"]')).toBeNull()
  })

  it("generates from a description with image tools, and shows the job and its problem", async () => {
    const { container, render } = mount()
    const editor = fakeEditor({ imageTools: true, selection: IMAGE_SELECTION })
    await render(editorOf(editor))
    expect(container.textContent).not.toContain("AI images aren't set up yet")
    await act(() => buttonNamed(container, "Generate AI Image")!.click())
    const prompt = container.querySelector('textarea[aria-label="Describe the image to generate"]') as HTMLTextAreaElement
    expect(prompt.getAttribute("dir")).toBe("auto")
    await act(() => type(prompt, PROMPT))
    await act(() => (prompt.form as HTMLFormElement).requestSubmit())
    expect(editor.changeImage).toHaveBeenCalledWith({ action: "generate", prompt: PROMPT })

    await render(editorOf({ ...editor, selectedImageJob: "generate", selectedImageError: "It went wrong." } as SiteInlineEditor))
    expect(container.textContent).toContain("Generating your image. This can take up to a minute…")
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("It went wrong.")
    expect((container.querySelector('input[type="url"]') as HTMLInputElement).disabled).toBe(true)
  })

  it("keeps the alt text required, in the direction it's written", async () => {
    const { container, render } = mount()
    const editor = fakeEditor({ imageTools: true, selection: IMAGE_SELECTION })
    await render(editorOf(editor))
    const alt = [...container.querySelectorAll("input")].find((input) => input.value === "Old")!
    expect(alt.getAttribute("dir")).toBe("auto")
    await act(() => type(alt, "  "))
    expect(editor.updateSelected).not.toHaveBeenCalled()
    expect(alt.getAttribute("aria-invalid")).toBe("true")
    expect(container.textContent).toContain("Describe the image for people who can't see it.")
    await act(() => type(alt, "غرفة علاج مشمسة"))
    expect(editor.updateSelected).toHaveBeenCalledWith({ alt: "غرفة علاج مشمسة" })
  })

  it("says which hosts an address must be on, and doesn't send one from elsewhere", async () => {
    const { container, render } = mount()
    const editor = fakeEditor({ selection: IMAGE_SELECTION, imageHosts: ["ik.imagekit.io"] })
    await render(editorOf(editor))
    const url = container.querySelector('input[type="url"]') as HTMLInputElement
    await act(() => type(url, "https://evil.example/x.jpg"))
    expect(url.getAttribute("aria-invalid")).toBe("true")
    expect(container.textContent).toContain("This site can only show images from ik.imagekit.io.")
    expect(editor.setImage).not.toHaveBeenCalled()
    await act(() => type(url, "https://ik.imagekit.io/appx/room.jpg"))
    expect(url.getAttribute("aria-invalid")).toBe("false")
    expect(editor.setImage).toHaveBeenCalledWith({ src: "https://ik.imagekit.io/appx/room.jpg" })

    const { container: none, render: renderNone } = mount()
    await renderNone(editorOf(fakeEditor({ selection: IMAGE_SELECTION, imageHosts: [] })))
    await act(() => type(none.querySelector('input[type="url"]') as HTMLInputElement, "https://ik.imagekit.io/x.jpg"))
    expect(none.textContent).toContain("This site can't show images from other addresses yet.")
  })

  it("offers to use an image that couldn't go where it was made", async () => {
    const { container, render } = mount()
    const editor = fakeEditor({
      imageTools: true,
      selection: IMAGE_SELECTION,
      refusedImage: { message: REFUSED, canUse: true },
    })
    await render(editorOf(editor))
    const alert = [...container.querySelectorAll('[role="alert"]')].find((el) => el.textContent?.includes(REFUSED))!
    expect(alert).toBeDefined()
    await act(() => [...alert.querySelectorAll("button")].find((b) => b.textContent === "Use this image")!.click())
    expect(editor.applyRefusedImage).toHaveBeenCalled()
    await act(() => [...alert.querySelectorAll("button")].find((b) => b.textContent === "Discard it")!.click())
    expect(editor.discardRefusedImage).toHaveBeenCalled()
  })

  it("shows a waiting paid image with nothing selected, and on an element it can't go in, with only Discard", async () => {
    const buttons = (container: HTMLElement) =>
      [...[...container.querySelectorAll('[role="alert"]')].find((el) => el.textContent?.includes(REFUSED))!.querySelectorAll("button")].map((b) => b.textContent)
    const { container, render } = mount()
    const empty = fakeEditor({ selection: null, refusedImage: { message: REFUSED, canUse: false } })
    await render(editorOf(empty))
    expect(container.textContent).toContain("Click any part of the page to edit it")
    expect(buttons(container)).toEqual(["Discard it"])
    await act(() => [...container.querySelectorAll("button")].find((b) => b.textContent === "Discard it")!.click())
    expect(empty.discardRefusedImage).toHaveBeenCalled()

    // A heading, with or without image tools.
    await render(editorOf(fakeEditor({ imageTools: true, refusedImage: { message: REFUSED, canUse: false } })))
    expect(buttons(container)).toEqual(["Discard it"])
    await render(editorOf(fakeEditor({ imageTools: false, selection: IMAGE_SELECTION, refusedImage: { message: REFUSED, canUse: true } })))
    expect(buttons(container)).toEqual(["Use this image", "Discard it"])
  })

  it("words the new image messages in Arabic, the hosts isolated", async () => {
    const ar = (await import("@/messages/ar.json")).default as { workspace: { site: { editor: Record<string, unknown> } } }
    const editorAr = ar.workspace.site.editor as { imageHostOnly: string; actions: Record<string, string> }
    expect(editorAr.imageHostOnly).toContain("\u2068{hosts}\u2069")
    const refused = (editorAr as unknown as { saveProblems: { imageRefused: string } }).saveProblems.imageRefused
    expect(refused).toBeTruthy()
    expect(REFUSED).not.toMatch(/try again/i)
    expect(editorAr.actions.useImage).toBeTruthy()
    expect(editorAr.actions.discardImage).toBeTruthy()
  })
})