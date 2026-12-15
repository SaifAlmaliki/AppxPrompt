import { describe, expect, it } from "vitest"

import {
  readSiteReport,
  scrubReport,
  SITE_REPORT_MAX_BYTES,
  SITE_REPORTS_PER_MINUTE,
  takeReportSlot,
  type SiteReport,
} from "@/lib/site-server/report"

const ROUTES = ["/api/book-slot", "/api/contact"]
const SECRET = "hunter2-very-secret-value"

function body(overrides: Record<string, unknown> = {}) {
  return {
    path: "/api/book-slot",
    method: "POST",
    status: 500,
    errorCode: "unavailable",
    service: null,
    durationMs: 42,
    diagnostic: { ms: 40, fetches: [{ host: "api.example.com", status: 502, ms: 30 }], thrown: { name: "TypeError", message: "boom" } },
    source: "preview",
    ...overrides,
  }
}

describe("site report limits", () => {
  it("are the ones the brief names", () => {
    expect(SITE_REPORT_MAX_BYTES).toBe(16_384)
    expect(SITE_REPORTS_PER_MINUTE).toBe(60)
  })
})

describe("readSiteReport", () => {
  it("keeps exactly the known fields", () => {
    const report = readSiteReport({ ...body(), headers: { cookie: "x" }, body: "{}", ip: "203.0.113.7" }, ROUTES)
    expect(report).toEqual(body())
    expect(Object.keys(report ?? {}).sort()).toEqual(["diagnostic", "durationMs", "errorCode", "method", "path", "service", "source", "status"])
  })

  it("drops a report for a path that isn't one of the site's functions", () => {
    for (const path of ["/api/../admin", "/x", "/api/book-slot?x=1", "/api/book-slot/", "", 7]) {
      expect(readSiteReport(body({ path }), ROUTES)).toBeNull()
    }
    expect(readSiteReport(body(), [])).toBeNull()
  })

  it("drops a status outside 100–599, a bad source or a body that isn't an object", () => {
    for (const status of [99, 600, 200.5, "500", null]) expect(readSiteReport(body({ status }), ROUTES)).toBeNull()
    for (const source of ["prod", null, undefined]) expect(readSiteReport(body({ source }), ROUTES)).toBeNull()
    for (const value of [null, "x", [body()], 5]) expect(readSiteReport(value, ROUTES)).toBeNull()
  })

  it("drops wrongly typed method, code, service or duration", () => {
    expect(readSiteReport(body({ method: 5 }), ROUTES)).toBeNull()
    expect(readSiteReport(body({ method: "PO ST" }), ROUTES)).toBeNull()
    expect(readSiteReport(body({ errorCode: 5 }), ROUTES)).toBeNull()
    expect(readSiteReport(body({ service: {} }), ROUTES)).toBeNull()
    expect(readSiteReport(body({ durationMs: -1 }), ROUTES)).toBeNull()
    expect(readSiteReport(body({ durationMs: "5" }), ROUTES)).toBeNull()
  })

  it("forgets an unknown error code or a service that isn't a slug", () => {
    expect(readSiteReport(body({ errorCode: "<script>", service: "not a slug!" }), ROUTES)).toMatchObject({ errorCode: null, service: null })
    expect(readSiteReport(body({ errorCode: "conflict", service: "stripe" }), ROUTES)).toMatchObject({ errorCode: "conflict", service: "stripe" })
  })

  it("passes the diagnostic through sanitizeDiagnostic", () => {
    const report = readSiteReport(
      body({ diagnostic: { ms: 1, fetches: [{ host: "a.com", status: 200, ms: 1, url: "https://a.com/?t=1" }], extra: "x" } }),
      ROUTES,
    )
    expect(report?.diagnostic).toEqual({ ms: 1, fetches: [{ host: "a.com", status: 200, ms: 1 }] })
    expect(readSiteReport(body({ diagnostic: { ms: 1, fetches: "x" } }), ROUTES)?.diagnostic).toBeNull()
    expect(readSiteReport(body({ diagnostic: undefined }), ROUTES)?.diagnostic).toBeNull()
  })
})

describe("scrubReport", () => {
  const report = () => readSiteReport(body(), ROUTES) as SiteReport

  it("hides a project secret and a key-shaped value in the thrown name and message", () => {
    const dirty = {
      ...report(),
      diagnostic: { ms: 1, fetches: [], thrown: { name: `Err${SECRET}`, message: `said ${SECRET} and sk-live-SENTINEL1234567890abcd` } },
    }
    const clean = scrubReport(dirty, [SECRET])
    const text = JSON.stringify(clean)
    expect(text).not.toContain("hunter2")
    expect(text).not.toContain("SENTINEL")
    expect(clean.diagnostic?.thrown?.message).toContain("[hidden]")
    expect(clean.diagnostic?.thrown?.message).toContain("said")
  })

  it("never keeps a live report's message, but keeps its name, hosts and statuses", () => {
    const live = { ...report(), source: "live" as const }
    const clean = scrubReport(live, [])
    expect(clean.diagnostic).toEqual({ ms: 40, fetches: [{ host: "api.example.com", status: 502, ms: 30 }], thrown: { name: "TypeError", message: "" } })
  })

  it("hides a host that carries a secret", () => {
    const dirty = { ...report(), diagnostic: { ms: 1, fetches: [{ host: `${SECRET}.example.com`, status: 200, ms: 1 }] } }
    expect(scrubReport(dirty, [SECRET]).diagnostic?.fetches[0].host).toBe("redacted")
  })

  it("keeps the thrown text within the stored limits", () => {
    const dirty = { ...report(), diagnostic: { ms: 1, fetches: [], thrown: { name: "E", message: `${"x".repeat(150)} sk-proj-${"a".repeat(40)}` } } }
    expect(scrubReport(dirty, []).diagnostic?.thrown?.message.length).toBeLessThanOrEqual(200)
  })

  it("leaves a report without a diagnostic as it is", () => {
    const plain = { ...report(), diagnostic: null }
    expect(scrubReport(plain, [SECRET])).toEqual(plain)
  })
})

describe("takeReportSlot", () => {
  it("allows 60 reports in a rolling minute per project", () => {
    const project = "slot-project-a"
    const start = 1_000_000
    for (let i = 0; i < SITE_REPORTS_PER_MINUTE; i++) expect(takeReportSlot(project, start + i)).toBe(true)
    expect(takeReportSlot(project, start + 100)).toBe(false)
    expect(takeReportSlot("slot-project-b", start + 100)).toBe(true)
    // The first report has left the window, so exactly one more fits.
    expect(takeReportSlot(project, start + 60_000)).toBe(true)
    expect(takeReportSlot(project, start + 60_000)).toBe(false)
  })
})
