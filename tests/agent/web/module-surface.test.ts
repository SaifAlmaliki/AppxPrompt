import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import * as planner from "@/lib/agent/web/planner"
import * as toolOutput from "@/lib/agent/web/tool-output"
import * as runner from "@/lib/site-sandbox/runner"

describe("the website modules' surface", () => {
  it("exports nothing only the module itself uses", () => {
    expect(runner).not.toHaveProperty("isSiteRequestPath")
    expect(planner).not.toHaveProperty("WEB_NOT_YET")
    expect(toolOutput).not.toHaveProperty("REDACTED")
  })

  it("checks a site file against the one template-owned rule", () => {
    const source = readFileSync("lib/agent/web/validate-site-file.ts", "utf8")
    expect(source).not.toMatch(/function isTemplateOwned/)
    expect(source).toMatch(/import \{[^}]*\bisTemplateOwned\b[^}]*\} from "@\/lib\/generated-site\/files"/)
  })
})
