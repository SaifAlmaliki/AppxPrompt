import { describe, expect, it, vi } from "vitest"

// Stubbed before any import, so no module ever sees the real value.
vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.test")
})

import { generatedAppFiles } from "@/lib/generated-app/project-files"
import type { PreviewFile } from "@/lib/preview-protocol"

import { MOBILE_PLAN, MOBILE_PLAN_WITH_BACKEND, MOBILE_SERVER_TARGET } from "./fixtures"

function contents(files: PreviewFile[]) {
  return Object.fromEntries(files.map((f) => [f.path, f.code]))
}

describe("generated Expo files", () => {
  it("keeps the generated Expo file tree and contents", () => {
    const files = generatedAppFiles(MOBILE_PLAN)
    expect(files.map((f) => f.path).sort()).toMatchSnapshot()
    expect(contents(files)).toMatchSnapshot()
  })

  it("keeps the files of a stack app on its CloudHike backend with server functions", () => {
    const files = generatedAppFiles(MOBILE_PLAN_WITH_BACKEND, MOBILE_SERVER_TARGET)
    expect(files.map((f) => f.path).sort()).toMatchSnapshot()
    expect(contents(files)).toMatchSnapshot()
  })
})
