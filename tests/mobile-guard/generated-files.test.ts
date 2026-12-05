import { describe, expect, it, vi } from "vitest"

import { generatedAppFiles } from "@/lib/generated-app/project-files"

import { MOBILE_PLAN } from "./fixtures"

describe("generated Expo files", () => {
  it("keeps the generated Expo file tree and contents", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "")
    const files = generatedAppFiles(MOBILE_PLAN)
    expect(files.map((f) => f.path).sort()).toMatchSnapshot()
    expect(Object.fromEntries(files.map((f) => [f.path, f.code]))).toMatchSnapshot()
  })
})
