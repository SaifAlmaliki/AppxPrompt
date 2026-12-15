import { describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ inserts: 0, updates: [] as { set: Record<string, unknown> }[], updatedRows: [] as unknown[] }))

vi.mock("@/db", () => ({
  siteFiles: { projectId: "projectId", path: "path", content: "content" },
  db: {
    insert: () => {
      state.inserts++
      return { values: () => ({ onConflictDoUpdate: async () => {} }) }
    },
    update: () => ({
      set: (set: Record<string, unknown>) => {
        state.updates.push({ set })
        return { where: () => ({ returning: async () => state.updatedRows }) }
      },
    }),
  },
}))

import { isSafeSitePath, siteFilesSignature, TEMPLATE_OWNED, type SiteFile } from "@/lib/generated-site/files"
import { putSiteFiles, replaceSiteFile, StampedSiteFileError, UnsafeSitePathError } from "@/lib/generated-site/store"

describe("isSafeSitePath", () => {
  it.each(["app/(marketing)/page.tsx", "components/site-header.tsx", "app/(marketing)/about/page.tsx", "public/logo.svg"])(
    "accepts %s",
    (p) => expect(isSafeSitePath(p)).toBe(true),
  )

  it.each([
    "../x.ts",
    "/etc/passwd",
    "app/../proxy.ts",
    "proxy.ts",
    "appx/launcher.mjs",
    "package.json",
    "next.config.ts",
    "instrumentation-client.ts",
    "node_modules/x/index.ts",
    ".next/x",
    "app\\page.tsx",
    "app/page.exe",
    "app/\u0000.ts",
    "./app/page.tsx",
    "secrets/x.ts",
    "lib/appx-server/runtime.ts",
    "a".repeat(201) + ".ts",
  ])("refuses %s", (p) => expect(isSafeSitePath(p)).toBe(false))

  it("refuses empty, dot and empty segments and paths over 200 characters", () => {
    for (const p of ["", "app", "app//page.tsx", "app/./page.tsx", "app/.env.ts", "app/page.tsx/", "app/\u007f.ts", "app/\n.ts"]) {
      expect(isSafeSitePath(p), p).toBe(false)
    }
    const max = "app/" + "a".repeat(200 - "app/".length - ".ts".length) + ".ts"
    expect(max.length).toBe(200)
    expect(isSafeSitePath(max)).toBe(true)
    expect(isSafeSitePath("app/a" + max.slice(4))).toBe(false)
  })

  it.each(["components/node_modules/react/index.ts", "app/node_modules/x.ts", "lib/a/node_modules/b.ts", "public/node_modules/logo.svg"])(
    "refuses %s, a node_modules folder at any depth",
    (p) => expect(isSafeSitePath(p)).toBe(false),
  )

  it.each([
    ["a C1 control", "app/\u0080.ts"],
    ["a C1 control", "app/a\u009fb.ts"],
    ["a zero-width space", "app/pa\u200bge.tsx"],
    ["a zero-width joiner", "app/pa\u200dge.tsx"],
    ["a right-to-left mark", "app/\u200fpage.tsx"],
    ["a bidi embedding", "app/\u202apage.tsx"],
    ["a bidi override", "app/gpj.\u202eexe.tsx"],
    ["a bidi isolate", "app/\u2066page.tsx"],
    ["a pop isolate", "app/page\u2069.tsx"],
    ["a line separator", "app/pa\u2028ge.tsx"],
    ["a paragraph separator", "app/pa\u2029ge.tsx"],
    ["a byte order mark", "app/\ufeffpage.tsx"],
    ["a word joiner", "app/pa\u2060ge.tsx"],
    ["an Arabic letter mark", "app/\u061cpage.tsx"],
    ["a soft hyphen", "app/pa\u00adge.tsx"],
  ])("refuses a path with %s", (_label, p) => expect(isSafeSitePath(p)).toBe(false))

  it("still accepts other non-ASCII names", () => {
    expect(isSafeSitePath("app/(marketing)/café/page.tsx")).toBe(true)
    expect(isSafeSitePath("app/من-نحن/page.tsx")).toBe(true)
  })

  it("lists the template's own files and directories", () => {
    expect(TEMPLATE_OWNED).toEqual(
      expect.arrayContaining(["proxy.ts", "next.config.ts", "instrumentation-client.ts", "package.json", "package-lock.json", "tsconfig.json", "postcss.config.mjs", "next-env.d.ts", "appx/", "node_modules/", ".next/"]),
    )
  })
})

describe("siteFilesSignature", () => {
  const a: SiteFile = { path: "app/layout.tsx", content: "export default 1" }
  const b: SiteFile = { path: "app/(marketing)/page.tsx", content: "export default 2" }

  it("doesn't depend on order, but does on content", () => {
    expect(siteFilesSignature([a, b])).toBe(siteFilesSignature([b, a]))
    expect(siteFilesSignature([a])).not.toBe(siteFilesSignature([{ ...a, content: a.content + " " }]))
  })

  it("keeps path and content apart", () => {
    expect(siteFilesSignature([{ path: "app/a.ts", content: "bc" }])).not.toBe(siteFilesSignature([{ path: "app/ab.ts", content: "c" }]))
    expect(siteFilesSignature([a])).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("putSiteFiles", () => {
  it("refuses an unsafe path before writing anything", async () => {
    const files = [
      { path: "app/layout.tsx", content: "" },
      { path: "proxy.ts", content: "" },
    ]
    await expect(putSiteFiles("p1", files)).rejects.toBeInstanceOf(UnsafeSitePathError)
    await expect(putSiteFiles("p1", files)).rejects.toThrow("proxy.ts")
    expect(state.inserts).toBe(0)
  })

  it("refuses stamped content before writing anything", async () => {
    const before = state.inserts
    await expect(
      putSiteFiles("p1", [
        { path: "app/layout.tsx", content: "" },
        { path: "app/page.tsx", content: '<a data-af-source="x:1:a" />' },
      ]),
    ).rejects.toBeInstanceOf(StampedSiteFileError)
    await expect(putSiteFiles("p1", [{ path: "app/page.tsx", content: '<a data-af-version="0123abcd" />' }])).rejects.toThrow("app/page.tsx")
    expect(state.inserts).toBe(before)
  })

  it("writes safe files", async () => {
    await putSiteFiles("p1", [{ path: "app/layout.tsx", content: "" }])
    expect(state.inserts).toBe(1)
  })
})

describe("replaceSiteFile", () => {
  it("refuses an unsafe path or stamped content before writing anything", async () => {
    state.updates = []
    await expect(replaceSiteFile("p1", "proxy.ts", "a", "b")).rejects.toBeInstanceOf(UnsafeSitePathError)
    await expect(replaceSiteFile("p1", "app/page.tsx", "a", '<a data-af-source="x:1:a" />')).rejects.toBeInstanceOf(StampedSiteFileError)
    expect(state.updates).toEqual([])
  })

  it("is true when the stored content was `previous`, and false when no row matched", async () => {
    state.updates = []
    state.updatedRows = [{ path: "app/page.tsx" }]
    expect(await replaceSiteFile("p1", "app/page.tsx", "old", "new")).toBe(true)
    expect(state.updates[0].set).toMatchObject({ content: "new" })
    state.updatedRows = []
    expect(await replaceSiteFile("p1", "app/page.tsx", "stale", "new")).toBe(false)
  })
})
