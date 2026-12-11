import { afterEach, describe, expect, it, vi } from "vitest"

import { DESIGN_DIRECTIONS, DIRECTION_IDS, SITE_COLOR_ALIASES, SITE_COLOR_TOKENS } from "@/lib/generated-site/directions"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { siteThemeCssVariables } from "@/lib/generated-site/generate/tokens"
import { samplePlan } from "@/lib/generated-site/sample-site"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import {
  INSPECTOR_CHANNEL,
  MAX_THEME_VARIABLES,
  acceptFromFrame,
  acceptFromParent,
  isParentOrigin,
  parentOriginFrom,
  readInspectorMessage,
  readWorkspaceMessage,
  sourceVersion,
} from "@/lib/site-inspector-protocol"

const FRAME = { name: "frame" }
const PARENT = { name: "parent" }
const OTHER = { name: "other" }

const rect = { x: 10, y: -20, width: 300, height: 40 }
const element = {
  source: "app/(marketing)/page.tsx:12:Button",
  version: "0a1b2c3d",
  tag: "button",
  rect,
  label: "Book a visit",
  instances: 1,
  hasParent: true,
}

describe("the channel", () => {
  it("is appx-inspector", () => expect(INSPECTOR_CHANNEL).toBe("appx-inspector"))
})

describe("isParentOrigin", () => {
  it.each(["https://appxprompt.com", "http://localhost:3000", "http://127.0.0.1:3000", "http://localhost"])("parent %s is allowed", (o) =>
    expect(isParentOrigin(o)).toBe(true),
  )
  it.each([
    "https://appxprompt.com/x",
    "https://appxprompt.com/",
    "http://appxprompt.com",
    "http://localhost.evil.com",
    "https://user@appxprompt.com",
    "javascript:alert(1)",
    "null",
    "",
    null,
    undefined,
    42,
  ])("parent %s is refused", (o) => expect(isParentOrigin(o)).toBe(false))
})

describe("parentOriginFrom", () => {
  it("is the first frame ancestor", () => {
    expect(parentOriginFrom({ connect: [], frameAncestors: ["https://appxprompt.com"], images: [] })).toBe("https://appxprompt.com")
    expect(parentOriginFrom({ frameAncestors: ["http://localhost:3000"] })).toBe("http://localhost:3000")
  })
  it.each([
    ["no hosts", null],
    ["not an object", "https://appxprompt.com"],
    ["an array", ["https://appxprompt.com"]],
    ["no frame ancestors", { connect: ["https://appxprompt.com"] }],
    ["frame ancestors not a list", { frameAncestors: "https://appxprompt.com" }],
    ["no frame ancestor", { frameAncestors: [] }],
    ["a path", { frameAncestors: ["https://appxprompt.com/x"] }],
    ["plain http off this machine", { frameAncestors: ["http://appxprompt.com"] }],
    ["a CSP keyword", { frameAncestors: ["'self'"] }],
    ["a wildcard", { frameAncestors: ["https://*.appxprompt.com"] }],
    ["not a string", { frameAncestors: [42] }],
  ])("is null for %s", (_, hosts) => expect(parentOriginFrom(hosts)).toBeNull())

  describe("from the site-hosts.json AppxPrompt writes", () => {
    afterEach(() => vi.unstubAllEnvs())
    it.each([
      ["https://appxprompt.com/", "https://appxprompt.com"],
      ["https://app.appxprompt.test:8443/x", "https://app.appxprompt.test:8443"],
      ["http://localhost:3000", "http://localhost:3000"],
      ["http://127.0.0.1:3000/", "http://127.0.0.1:3000"],
      ["http://appxprompt.com", null],
      [undefined, null],
    ])("NEXT_PUBLIC_APP_URL %s → %s", (url, origin) => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url)
      expect(parentOriginFrom(JSON.parse(siteHostsFile()))).toBe(origin)
    })
  })
})

describe("acceptFromFrame", () => {
  const frame = { origin: "https://abc.vercel.run", window: FRAME }
  const ok = { channel: "appx-inspector", type: "location", path: "/about" }

  it("accepts a valid message from the frame's window and origin", () => {
    expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: FRAME, data: ok }, frame)).toEqual(ok)
  })
  it("refuses a replaced VM's origin", () => {
    expect(acceptFromFrame({ origin: "https://old.vercel.run", source: FRAME, data: ok }, frame)).toBeNull()
  })
  it("refuses another window", () => {
    expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: OTHER, data: ok }, frame)).toBeNull()
    expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: null, data: ok }, { origin: frame.origin, window: null })).toBeNull()
  })
  it("refuses when no origin is expected", () => {
    expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: FRAME, data: ok }, { origin: null, window: FRAME })).toBeNull()
    expect(acceptFromFrame({ origin: "null", source: FRAME, data: ok }, { origin: "null", window: FRAME })).toBeNull()
    expect(acceptFromFrame({ origin: "", source: FRAME, data: ok }, { origin: "", window: FRAME })).toBeNull()
  })
  it("refuses another channel", () => {
    expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: FRAME, data: { ...ok, channel: "x" } }, frame)).toBeNull()
  })
  it("refuses a workspace message", () => {
    const editOn = { channel: "appx-inspector", type: "edit-mode", enabled: true }
    expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: FRAME, data: editOn }, frame)).toBeNull()
  })
})

describe("acceptFromParent", () => {
  const editOn = { channel: "appx-inspector", type: "edit-mode", enabled: true }
  const parent = { origin: "https://appxprompt.com", window: PARENT }

  it("accepts a valid message from the parent's window and origin", () => {
    expect(acceptFromParent({ origin: "https://appxprompt.com", source: PARENT, data: editOn }, parent)).toEqual(editOn)
  })
  it("refuses another origin", () => {
    expect(acceptFromParent({ origin: "https://evil.com", source: PARENT, data: editOn }, parent)).toBeNull()
  })
  it("refuses another window", () => {
    expect(acceptFromParent({ origin: "https://appxprompt.com", source: OTHER, data: editOn }, parent)).toBeNull()
    expect(acceptFromParent({ origin: "https://appxprompt.com", source: undefined, data: editOn }, { ...parent, window: undefined })).toBeNull()
  })
  it("refuses when no origin is expected", () => {
    expect(acceptFromParent({ origin: "https://appxprompt.com", source: PARENT, data: editOn }, { origin: null, window: PARENT })).toBeNull()
  })
  it("refuses an invalid message", () => {
    expect(acceptFromParent({ origin: "https://appxprompt.com", source: PARENT, data: { ...editOn, enabled: "yes" } }, parent)).toBeNull()
    expect(acceptFromParent({ origin: "https://appxprompt.com", source: PARENT, data: { ...editOn, channel: "x" } }, parent)).toBeNull()
  })
})

describe("readWorkspaceMessage", () => {
  const theme = (variables: unknown, mode: unknown = null) => ({ channel: "appx-inspector", type: "theme", variables, mode })

  it.each([
    { channel: "appx-inspector", type: "edit-mode", enabled: false },
    { channel: "appx-inspector", type: "select-parent" },
    { channel: "appx-inspector", type: "clear-selection" },
    theme({ "--primary": "#1d4ed8", "--surface-muted": "oklch(0.97 0.01 250)" }, "dark"),
    theme(null, "light"),
    theme(null, null),
  ])("reads %j", (message) => expect(readWorkspaceMessage(message)).toEqual(message))

  it("keeps only the message's own fields", () => {
    expect(readWorkspaceMessage({ channel: "appx-inspector", type: "select-parent", extra: 1 })).toEqual({
      channel: "appx-inspector",
      type: "select-parent",
    })
  })

  it("accepts every theme a site can have", () => {
    for (const id of DIRECTION_IDS) {
      for (const t of DESIGN_DIRECTIONS[id].themes) {
        const message = theme(siteThemeCssVariables(t), t.mode)
        expect(readWorkspaceMessage(message), `${id}/${t.id}`).toEqual(message)
      }
    }
  })

  it("allows every colour token and alias", () => {
    expect(SITE_COLOR_TOKENS.length + Object.keys(SITE_COLOR_ALIASES).length).toBeLessThanOrEqual(MAX_THEME_VARIABLES)
    const all = Object.fromEntries(
      Array.from({ length: MAX_THEME_VARIABLES }, (_, i) => [`--v${i}`, "red"]),
    )
    expect(readWorkspaceMessage(theme(all))).toEqual(theme(all))
  })

  it.each([
    ["not an object", "edit-mode"],
    ["null", null],
    ["an array", [INSPECTOR_CHANNEL, "edit-mode"]],
    ["no channel", { type: "select-parent" }],
    ["another channel", { channel: "x", type: "select-parent" }],
    ["an unknown type", { channel: "appx-inspector", type: "reload" }],
    ["an inspector message", { channel: "appx-inspector", type: "location", path: "/" }],
    ["edit-mode without a boolean", { channel: "appx-inspector", type: "edit-mode", enabled: 1 }],
    ["an injected value", theme({ "--primary": "red;}body{display:none" })],
    ["a value with {", theme({ "--primary": "red{" })],
    ["a value with }", theme({ "--primary": "red}" })],
    ["a value with <", theme({ "--primary": "</style>" })],
    ["a value with \\", theme({ "--primary": "\\72 ed" })],
    ["a value with a newline", theme({ "--primary": "red\nblue" })],
    ["a value with a carriage return", theme({ "--primary": "red\rblue" })],
    ["a long value", theme({ "--primary": "a".repeat(201) })],
    ["a value that isn't a string", theme({ "--primary": 1 })],
    ["a name without --", theme({ primary: "red" })],
    ["a name with capitals", theme({ "--Primary": "red" })],
    ["a name with a space", theme({ "--primary color": "red" })],
    ["a name with a colon", theme({ "--primary:x": "red" })],
    ["an empty name", theme({ "--": "red" })],
    ["too many variables", theme(Object.fromEntries(Array.from({ length: MAX_THEME_VARIABLES + 1 }, (_, i) => [`--v${i}`, "red"])))],
    ["variables as a list", theme([["--primary", "red"]])],
    ["variables as a string", theme("--primary: red")],
    ["no variables", { channel: "appx-inspector", type: "theme", mode: null }],
    ["an unknown mode", theme(null, "sepia")],
    ["no mode", { channel: "appx-inspector", type: "theme", variables: null }],
  ])("refuses %s", (_, message) => expect(readWorkspaceMessage(message)).toBeNull())
})

describe("readInspectorMessage", () => {
  const msg = (body: Record<string, unknown>) => ({ channel: "appx-inspector", ...body })
  const selected = (patch: Record<string, unknown>) => msg({ type: "element-selected", element: { ...element, ...patch } })
  const moved = (patch: Record<string, unknown>) => msg({ type: "element-moved", rect: { ...rect, ...patch } })

  it.each([
    msg({ type: "ready", path: "/" }),
    msg({ type: "location", path: "/services/physio?x=1#top" }),
    msg({ type: "hover", element: { source: element.source, tag: "div", rect } }),
    msg({ type: "hover", element: null }),
    msg({ type: "element-selected", element }),
    msg({ type: "element-selected", element: null }),
    selected({ source: "components/site/header.tsx:3:motion.div", instances: 0, hasParent: false, label: "" }),
    selected({ rect: { x: -100000, y: 100000, width: 0, height: 100000 } }),
    msg({ type: "element-moved", rect }),
    msg({ type: "edit-escape" }),
  ])("reads %j", (message) => expect(readInspectorMessage(message)).toEqual(message))

  it("keeps only the message's own fields", () => {
    expect(readInspectorMessage(msg({ type: "hover", element: { source: element.source, tag: "div", rect, label: "x" }, extra: 1 }))).toEqual(
      msg({ type: "hover", element: { source: element.source, tag: "div", rect } }),
    )
  })

  it.each([
    ["not an object", "ready"],
    ["null", null],
    ["no channel", { type: "edit-escape" }],
    ["another channel", { channel: "x", type: "edit-escape" }],
    ["an unknown type", msg({ type: "storage-write" })],
    ["a workspace message", msg({ type: "select-parent" })],
    // paths
    ["a path that isn't a string", msg({ type: "location", path: 1 })],
    ["no path", msg({ type: "ready" })],
    ["a relative path", msg({ type: "location", path: "about" })],
    ["a protocol-relative path", msg({ type: "location", path: "//evil.com" })],
    ["a full address", msg({ type: "location", path: "https://evil.com/" })],
    ["a path with \\", msg({ type: "location", path: "/\\evil.com" })],
    ["a path with a control character", msg({ type: "ready", path: "/a\u0000b" })],
    ["a path with a newline", msg({ type: "ready", path: "/a\nb" })],
    ["a path with DEL", msg({ type: "ready", path: "/a\u007fb" })],
    ["a long path", msg({ type: "location", path: `/${"a".repeat(500)}` })],
    // sources
    ["a source outside app and components", selected({ source: "lib/x.tsx:1:div" })],
    ["a source that isn't .tsx", selected({ source: "app/page.ts:1:div" })],
    ["a source without a line", selected({ source: "app/page.tsx:div" })],
    ["a source without a tag", selected({ source: "app/page.tsx:1:" })],
    ["a source with a tag that starts with a digit", selected({ source: "app/page.tsx:1:1div" })],
    ["a source with a space", selected({ source: "app/my page.tsx:1:div" })],
    ["a source with a quote", selected({ source: 'app/a".tsx:1:div' })],
    ["a source with <", selected({ source: "app/<a>.tsx:1:div" })],
    ["a source with ..", selected({ source: "app/../lib/secret.tsx:1:div" })],
    ["a source with .", selected({ source: "app/./page.tsx:1:div" })],
    ["a source with .. after a stamp-like part", selected({ source: "app/a.tsx:1:x/../b.tsx:2:div" })],
    ["a source with //", selected({ source: "app//page.tsx:1:div" })],
    ["a source with \\", selected({ source: "app\\..\\page.tsx:1:div" })],
    ["a source with trailing text", selected({ source: "app/page.tsx:1:div x" })],
    ["a long source", selected({ source: `app/${"a".repeat(500)}.tsx:1:div` })],
    ["a hover source outside app", msg({ type: "hover", element: { source: "lib/x.tsx:1:div", tag: "div", rect } })],
    ["a source that isn't a string", selected({ source: 1 })],
    // versions
    ["a short version", selected({ version: "0a1b2c3" })],
    ["a long version", selected({ version: "0a1b2c3d4" })],
    ["an uppercase version", selected({ version: "0A1B2C3D" })],
    ["a version that isn't hex", selected({ version: "0a1b2c3g" })],
    ["no version", selected({ version: undefined })],
    // rects
    ["a NaN x", moved({ x: Number.NaN })],
    ["an infinite y", moved({ y: Number.POSITIVE_INFINITY })],
    ["an x too far left", moved({ x: -100001 })],
    ["a y too far down", moved({ y: 100001 })],
    ["a negative width", moved({ width: -1 })],
    ["a negative height", moved({ height: -0.5 })],
    ["a width too wide", moved({ width: 100001 })],
    ["a string x", moved({ x: "1" })],
    ["no height", moved({ height: undefined })],
    ["no rect", msg({ type: "element-moved" })],
    ["a hover rect that isn't finite", msg({ type: "hover", element: { source: element.source, tag: "div", rect: { ...rect, x: Number.NaN } } })],
    ["a selected rect that's too big", selected({ rect: { ...rect, height: 1e9 } })],
    // the rest of an element
    ["an element that isn't an object", msg({ type: "element-selected", element: "button" })],
    ["a hover element that isn't an object", msg({ type: "hover", element: "button" })],
    ["no tag", selected({ tag: undefined })],
    ["a tag with markup", selected({ tag: "<img onerror=x>" })],
    ["a long label", selected({ label: "a".repeat(201) })],
    ["a label that isn't a string", selected({ label: 1 })],
    ["negative instances", selected({ instances: -1 })],
    ["fractional instances", selected({ instances: 1.5 })],
    ["infinite instances", selected({ instances: Number.POSITIVE_INFINITY })],
    ["instances as a string", selected({ instances: "1" })],
    ["hasParent that isn't a boolean", selected({ hasParent: 1 })],
  ])("refuses %s", (_, message) => expect(readInspectorMessage(message)).toBeNull())
})

describe("sourceVersion", () => {
  it("is 8 hex digits that differ by code", () => {
    expect(sourceVersion("a")).toMatch(/^[0-9a-f]{8}$/)
    expect(sourceVersion("a")).not.toBe(sourceVersion("b"))
  })
})

describe("instant themes", () => {
  it("globals.css defines every variable siteThemeCssVariables sets", () => {
    for (const id of DIRECTION_IDS) {
      const plan = samplePlan("Physio Clinic", { direction: id })
      const css = generatedSiteFiles(plan).find((f) => f.path === "app/globals.css")!.content
      for (const t of DESIGN_DIRECTIONS[id].themes) {
        for (const name of Object.keys(siteThemeCssVariables(t))) expect(css).toContain(`${name}:`)
      }
    }
  })
})
