import { readFileSync } from "node:fs"
import { afterEach, describe, expect, it, vi } from "vitest"

const captured = vi.hoisted(() => ({ sql: [] as string[] }))

vi.mock("@/db", async () => {
  const actual = await vi.importActual<typeof import("@/db")>("@/db")
  const { is, SQL } = await import("drizzle-orm")
  const { PgDialect } = await import("drizzle-orm/pg-core")
  const dialect = new PgDialect()
  const db = {
    select: () => ({
      from: () => ({
        where: (clause: unknown) => {
          if (is(clause, SQL)) captured.sql.push(dialect.sqlToQuery(clause).sql)
          return Promise.resolve([
            { projectId: "live", liveUrl: "https://physio-clinic-x7k2.appxprompt.com", suspendedAt: null },
            { projectId: "down", liveUrl: "https://down.example", suspendedAt: new Date("2026-12-01T00:00:00Z") },
            { projectId: "draft", liveUrl: null, suspendedAt: null },
          ])
        },
      }),
    }),
  }
  return { ...actual, db }
})

import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { SUMMARY_COLUMNS, toProjectSummary } from "@/lib/project-summaries"
import { liveUrls } from "@/lib/publish/site/store"
import { DEVICE_WIDTHS, siteCardView } from "@/lib/site-card"
import ar from "@/messages/ar.json"
import en from "@/messages/en.json"

const pages = [
  { name: "Home", kind: "marketing" as const },
  { name: "Bookings", kind: "app" as const },
  { name: "Patients", kind: "app" as const },
  { name: "Desk", kind: "admin" as const },
]

const row = {
  id: "p1",
  title: "Harbor Dental",
  appName: null,
  tagline: "Gentle care by the sea",
  accentColor: "#0ea5e9",
  status: "ready" as const,
  platform: "ios-android" as const,
  isPublic: false,
  hasPreview: true,
  updatedAt: new Date("2026-12-01T10:00:00Z"),
}

afterEach(() => {
  captured.sql.length = 0
  vi.unstubAllEnvs()
})

describe("siteCardView", () => {
  it("shows a live site, otherwise the pages, otherwise nothing", () => {
    expect(siteCardView({ liveUrl: "https://physio-clinic-x7k2.appxprompt.com", pages })).toEqual({
      kind: "live",
      url: "https://physio-clinic-x7k2.appxprompt.com",
    })
    expect(siteCardView({ liveUrl: null, pages })).toEqual({ kind: "wireframes", pages })
    expect(siteCardView({ liveUrl: null, pages: [] })).toEqual({ kind: "empty" })
    expect(siteCardView(undefined)).toEqual({ kind: "empty" })
  })

  it("keeps at most four wireframes", () => {
    const extra = [...pages, { name: "Fifth", kind: "marketing" as const }]
    expect(siteCardView({ liveUrl: null, pages: extra })).toEqual({ kind: "wireframes", pages })
  })
})

describe("toProjectSummary site", () => {
  it("sets a website's live address and its first pages, and nothing on a mobile project", () => {
    expect(toProjectSummary({ ...row, platform: "web", liveUrl: null, sitePages: pages }, "owner", null).site).toEqual({ liveUrl: null, pages })
    expect(toProjectSummary({ ...row, platform: "ios" }, "owner", null).site).toBeUndefined()
  })

  it("keeps a live address and drops pages past the first four", () => {
    const extra = [...pages, { name: "Fifth", kind: "admin" as const }]
    expect(toProjectSummary({ ...row, platform: "web", liveUrl: "https://physio-clinic-x7k2.appxprompt.com", sitePages: extra }, "owner", null).site).toEqual({
      liveUrl: "https://physio-clinic-x7k2.appxprompt.com",
      pages,
    })
  })
})

describe("SUMMARY_COLUMNS site pages", () => {
  it("reads the first four plan pages on web rows only", () => {
    const sql = JSON.stringify(SUMMARY_COLUMNS.sitePages)
    expect(sql).toContain("pages")
    expect(sql).toContain("web")
    expect(sql).toContain("4")
  })
})

describe("liveUrls", () => {
  it("omits a suspended site, so its card shows wireframes", async () => {
    expect(await liveUrls([])).toEqual(new Map())
    expect(captured.sql).toEqual([])

    const urls = await liveUrls(["live", "down", "draft"])
    expect(urls).toEqual(new Map([["live", "https://physio-clinic-x7k2.appxprompt.com"]]))
    expect(captured.sql.join("\n")).toContain('"site_publishes"."suspended_at" is null')
    expect(captured.sql.join("\n")).not.toContain("status")
  })
})

describe("home website card", () => {
  const frame = readFileSync("components/home/site-card-frame.tsx", "utf8")
  const card = readFileSync("components/home/project-card.tsx", "utf8")

  it("frames the published site and never starts a VM", () => {
    expect(frame).not.toMatch(/site-preview|useSitePreview|vercel\.run/)
    expect(frame).toMatch(/sandbox=""/)
    expect(frame).toContain("tabIndex={-1}")
    expect(frame).toContain("aria-hidden")
    expect(frame).toContain("inert")
    expect(frame).toContain('loading="lazy"')
    expect(frame).toContain('referrerPolicy="no-referrer"')
    expect(frame).toContain('title={t("siteFrameTitle", { name })}')
    expect(frame).toContain("DEVICE_WIDTHS.desktop")
    expect(frame).toContain("pointer-events-none")
    expect(frame).toContain("<PageWireframe")
    expect(card).toContain("site={project.site}")
    expect(card).not.toMatch(/useSitePreview|site-preview|vercel\.run/)
    expect(card).toContain("<AppFrame")
    expect(DEVICE_WIDTHS.desktop).toBe(1280)
  })
})

describe("siteFrameTitle", () => {
  it("names the framed site in both languages", () => {
    expect(en.projects.card.siteFrameTitle).toBe("{name} website")
    expect(ar.projects.card.siteFrameTitle).toBe("موقع {name}")
  })
})

describe("siteHostsFile published frame ancestors", () => {
  it("adds every plain https extra origin and still omits localhost", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
    vi.stubEnv(
      "APP_EXTRA_ORIGINS",
      " https://www.appxprompt-app.com , http://localhost:3000, https://localhost, https://127.0.0.1, https://user:pass@secret.example, https://with.path/x, not a url, ",
    )
    const published = siteHostsFile(null, { publish: true })
    expect(JSON.parse(published).frameAncestors).toEqual(["https://www.appxprompt-app.com"])
    expect(published).not.toMatch(/localhost|127\.0\.0\.1|pass@|secret\.example|with\.path/)
    expect(JSON.parse(siteHostsFile(null)).frameAncestors).toEqual(["http://localhost:3000"])
  })

  it("lists the extra origins beside the app origin", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
    vi.stubEnv("APP_EXTRA_ORIGINS", "https://beta.appxprompt.co.uk/, https://www.appxprompt-app.com")
    expect(JSON.parse(siteHostsFile(null, { publish: true })).frameAncestors).toEqual(
      ["https://appxprompt.com", "https://beta.appxprompt.co.uk", "https://www.appxprompt-app.com"].sort(),
    )
  })
})
