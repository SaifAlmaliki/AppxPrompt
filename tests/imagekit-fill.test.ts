import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { fillGeneratedImages } from "@/lib/imagekit"

const ENDPOINT = "https://ik.imagekit.io/appx"
const written = `${ENDPOINT}/ik-genimg-prompt-a%20sunny%20bakery%20counter/counter.jpg`
const code = `const image = { uri: "${written}" }\n`

describe("fillGeneratedImages when an image can't be made", () => {
  beforeEach(() => {
    vi.stubEnv("IMAGEKIT_ENABLED", "true")
    vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "private_test")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", ENDPOINT)
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ImageKit is unreachable")))
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("keeps an app's stock-photo placeholder by default", async () => {
    expect(await fillGeneratedImages("p1", code)).toBe(`const image = { uri: "https://picsum.photos/seed/a-sunny-bakery-counter/800/600" }\n`)
  })

  it("uses the placeholder it's given, with the image's prompt", async () => {
    const placeholder = vi.fn(() => "data:image/svg+xml,x")
    expect(await fillGeneratedImages("p1", code, 1_000, { placeholder })).toBe(`const image = { uri: "data:image/svg+xml,x" }\n`)
    expect(placeholder).toHaveBeenCalledWith("a sunny bakery counter")
  })
})
