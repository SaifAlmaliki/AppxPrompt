import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

// Every route that changes a project's credentials: each runs afterSiteCredentialsChanged, which schedules
// after(() => onSiteCredentialsChanged(projectId)), so a website's preview restarts and its live site follows.
const CREDENTIAL_ROUTES = [
  "app/api/projects/[projectId]/services/[slug]/route.ts",
  "app/api/oauth/callback/route.ts",
  "app/api/projects/[projectId]/server-key/route.ts",
]

describe("the routes that change credentials", () => {
  it("each tell the website its credentials changed", () => {
    for (const file of CREDENTIAL_ROUTES) {
      const source = readFileSync(file, "utf8")
      expect(source, file).toContain('import { afterSiteCredentialsChanged } from "@/lib/site-server/credentials-changed"')
      expect(source, file).toMatch(/afterSiteCredentialsChanged\((?:access\.)?(?:project\.id|projectId)\)/)
    }
  })

  it("run onSiteCredentialsChanged after the response", () => {
    expect(readFileSync("lib/site-server/credentials-changed.ts", "utf8")).toContain("after(() => onSiteCredentialsChanged(projectId))")
  })
})
