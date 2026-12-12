import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { ORIGIN_CHECK_EXEMPT, originCheckApplies } from "@/lib/same-origin"

const ROOT = path.resolve(__dirname, "../..")
const API = path.join(ROOT, "app", "api")
const STATE_CHANGING = /export\s+(?:async\s+)?(?:function|const|let)\s+(POST|PUT|PATCH|DELETE)\b|export\s*\{[^}]*\b(POST|PUT|PATCH|DELETE)\b[^}]*\}/

function routeFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...routeFiles(full))
    else if (/^route\.(ts|tsx|js|mjs)$/.test(entry)) out.push(full)
  }
  return out
}

/** app/api/projects/[projectId]/route.ts → /api/projects/projectId, as a request to it would look. */
function urlPath(file: string) {
  const relative = path.relative(path.join(ROOT, "app"), path.dirname(file)).split(path.sep)
  const segments = relative.filter((s) => !/^\(.*\)$/.test(s)).map((s) => s.replace(/^\[+\.{0,3}(.*?)\]+$/, "$1"))
  return `/${segments.join("/")}`
}

const under = (urlPathname: string, prefix: string) =>
  prefix.endsWith("/") ? urlPathname.startsWith(prefix) : urlPathname === prefix || urlPathname.startsWith(`${prefix}/`)
const exempt = (urlPathname: string) => ORIGIN_CHECK_EXEMPT.some(({ prefix }) => under(urlPathname, prefix))

describe("origin check coverage", () => {
  const routes = routeFiles(API).map((file) => ({ file, urlPath: urlPath(file), source: readFileSync(file, "utf8") }))

  it("finds the API's route files", () => {
    expect(routes.length).toBeGreaterThan(10)
    expect(routes.map((r) => r.urlPath)).toContain("/api/projects/projectId")
  })

  it("covers every state-changing API route except the listed exemptions", () => {
    const stateChanging = routes.filter((r) => STATE_CHANGING.test(r.source))
    expect(stateChanging.length).toBeGreaterThan(10)
    const uncovered = stateChanging.filter((r) => !exempt(r.urlPath) && !originCheckApplies("POST", r.urlPath)).map((r) => r.urlPath)
    expect(uncovered).toEqual([])
    for (const r of stateChanging) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(originCheckApplies(method, r.urlPath), `${method} ${r.urlPath}`).toBe(!exempt(r.urlPath))
    }
  })

  it("exempts only the gateway, CloudHike Jobs and the Stripe webhook", () => {
    // A new exemption is a security decision: it belongs here, with its reason in ORIGIN_CHECK_EXEMPT.
    expect(ORIGIN_CHECK_EXEMPT.map((e) => e.prefix)).toEqual(["/api/apps/", "/api/jobs/", "/api/billing/webhook"])
  })

  it("lists no stale exemption", () => {
    for (const { prefix, reason } of ORIGIN_CHECK_EXEMPT) {
      expect(reason.trim(), prefix).not.toBe("")
      expect(routes.some((r) => STATE_CHANGING.test(r.source) && under(r.urlPath, prefix)), prefix).toBe(true)
    }
  })

  it("leaves no exempt route reading AppxPrompt's session", () => {
    for (const r of routes.filter((r) => exempt(r.urlPath))) {
      expect(r.source, r.urlPath).not.toMatch(/next\/headers|cookies\(|@\/lib\/session|sessionCookieName|readSessionToken|getSessionUser|requireUser/)
    }
  })
})
