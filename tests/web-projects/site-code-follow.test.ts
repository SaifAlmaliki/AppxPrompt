import { describe, expect, it } from "vitest"

import {
  FOLLOW_BOTTOM_PX,
  activeCodePath,
  atBottom,
  codeViewFiles,
  followTarget,
  isWriting,
  selectCodeFile,
} from "@/lib/site-code-follow"

const page = { path: "app/(marketing)/page.tsx", streamId: "home", name: "Home", kind: "page" as const, code: "" }
const building = { status: "building" as const, writing: page }
const ready = { status: "ready" as const, writing: null }

describe("following the file being written", () => {
  it("follows the file being written until the person picks another", () => {
    expect(followTarget(building, null)).toBe("app/(marketing)/page.tsx")
    expect(followTarget(building, "lib/site-config.ts")).toBe("lib/site-config.ts")
    expect(followTarget(ready, null)).toBeNull()
    // A stale writing file after the build doesn't hold the view.
    expect(followTarget({ status: "ready", writing: page }, null)).toBeNull()
  })

  it("only marks a file as writing while building", () => {
    expect(isWriting("app/(marketing)/page.tsx", building)).toBe(true)
    expect(isWriting("app/(marketing)/page.tsx", { ...building, status: "ready" })).toBe(false)
    expect(isWriting("lib/site-config.ts", building)).toBe(false)
    expect(isWriting("app/(marketing)/page.tsx", { status: "building", writing: null })).toBe(false)
  })

  it("follows again when the person picks the file being written", () => {
    expect(selectCodeFile("app/(marketing)/page.tsx", building)).toBeNull()
    expect(selectCodeFile("lib/site-config.ts", building)).toBe("lib/site-config.ts")
    expect(selectCodeFile("app/(marketing)/page.tsx", ready)).toBe("app/(marketing)/page.tsx")
  })

  it("shows the file being written as streamed so far, added if new", () => {
    expect(codeViewFiles([{ path: page.path, content: "old" }], { ...page, code: "new" })).toEqual([{ path: page.path, code: "new" }])
    expect(codeViewFiles([], { ...page, code: "x" }).map((f) => f.path)).toEqual([page.path])
    expect(codeViewFiles([{ path: "lib/a.ts", content: "a" }], null)).toEqual([{ path: "lib/a.ts", code: "a" }])
  })

  it("shows the followed file when it's there, else the first", () => {
    expect(activeCodePath([{ path: "a.tsx" }, { path: "b.tsx" }], ready, "gone.tsx")).toBe("a.tsx")
    expect(activeCodePath([{ path: "a.tsx" }, { path: "b.tsx" }], ready, "b.tsx")).toBe("b.tsx")
    expect(activeCodePath([{ path: "a.tsx" }, { path: page.path }], building, null)).toBe(page.path)
    expect(activeCodePath([], ready, null)).toBeNull()
  })

  it("counts the last few pixels as the bottom", () => {
    expect(FOLLOW_BOTTOM_PX).toBe(48)
    expect(atBottom({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 })).toBe(true) // 40 px from the end
    expect(atBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 })).toBe(false) // 100 px
    expect(atBottom({ scrollHeight: 300, scrollTop: 0, clientHeight: 400 })).toBe(true)
  })
})
