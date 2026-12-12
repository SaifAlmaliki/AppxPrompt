import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/generated-site/template-files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/generated-site/template-files")>()
  const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff])
  return {
    ...actual,
    siteTemplateBinaryFiles: () =>
      ["app/favicon.ico", "appx/fixture.png", ".github/logo.png", "public/hero.png", "public/.DS_Store", "build/x.png"].map((path) => ({ path, data })),
  }
})

const { publishedBinaryFiles } = await import("@/lib/publish/site/bundle")

describe("publishedBinaryFiles", () => {
  it("ships only the template's binary files a published site holds", () => {
    expect(publishedBinaryFiles().map((f) => f.path)).toEqual(["app/favicon.ico", "public/hero.png"])
  })
})
