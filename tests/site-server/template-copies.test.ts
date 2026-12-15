import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { KEY_BOUNDARY, KEY_PATTERN_SOURCES } from "@/lib/services/key-patterns"
import {
  KEY_BOUNDARY as TEMPLATE_KEY_BOUNDARY,
  KEY_PATTERN_SOURCES as TEMPLATE_KEY_PATTERN_SOURCES,
} from "@/site-template/lib/appx-server/key-patterns"

// The site template can't import AppxPrompt's code, so its server runtime holds copies, kept in step here.
describe("the site template's copies", () => {
  it("keeps diagnostic.ts byte for byte", () => {
    expect(readFileSync("site-template/lib/appx-server/diagnostic.ts", "utf8")).toBe(readFileSync("lib/sandbox/diagnostic.ts", "utf8"))
  })

  it("keeps the key patterns", () => {
    expect(TEMPLATE_KEY_PATTERN_SOURCES).toEqual(KEY_PATTERN_SOURCES)
    expect(TEMPLATE_KEY_BOUNDARY).toBe(KEY_BOUNDARY)
  })
})
