import { execFileSync } from "node:child_process"

import { parse } from "@babel/parser"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { sampleSiteFiles } from "@/lib/generated-site/sample-site"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { siteTemplateBinaryFiles, siteTemplateFiles } from "@/lib/generated-site/template-files"
import {
  BADGE_PATH,
  BADGE_TEXT,
  isPublishedPath,
  PublishBundleError,
  publishFiles,
} from "@/lib/publish/site/bundle"
import type { SitePlan } from "@/lib/site-protocol"

import { SITE_PLAN, SITE_PLAN_AR } from "./fixtures"

const layout = {
  path: "app/layout.tsx",
  content:
    'import "./globals.css"\nexport default function L({ children }: { children: React.ReactNode }) {\n  return <html lang="en"><body className="x">{children}</body></html>\n}\n',
}
const template = [
  { path: "proxy.ts", content: "x" },
  { path: "instrumentation-client.ts", content: "x" },
  { path: "appx/launcher.mjs", content: "x" },
  { path: "appx/inspector.ts", content: "x" },
  { path: ".github/workflows/lint.yml", content: "x" },
  { path: ".env.example", content: "X=" },
  { path: "package.json", content: "{}" },
  { path: "app/layout.tsx", content: "template default" },
]
const tree = [layout]

function reasonOf(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    return error instanceof PublishBundleError ? error.reason : `not a PublishBundleError: ${String(error)}`
  }
  return undefined
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("publishFiles", () => {
  it("merges the project over the template, drops preview-only files and injects the badge", () => {
    const out = publishFiles(SITE_PLAN, tree, { badge: true, template })
    expect(out.map((f) => f.path)).toEqual(["app/layout.tsx", BADGE_PATH, "lib/site-hosts.json", "package.json"])
    const injected = out.find((f) => f.path === "app/layout.tsx")!.content
    expect(injected).toContain('import { AppxBadge } from "@/components/appx-badge"')
    expect(injected.indexOf("<AppxBadge />")).toBeLessThan(injected.indexOf("</body>"))
    expect(injected.indexOf("<AppxBadge />")).toBeGreaterThan(injected.indexOf("<body"))
    expect(() => parse(injected, { sourceType: "module", plugins: ["jsx", "typescript"] })).not.toThrow()
    const badge = out.find((f) => f.path === BADGE_PATH)!.content
    expect(badge).toContain("Made with AppxPrompt")
    expect(() => parse(badge, { sourceType: "module", plugins: ["jsx", "typescript"] })).not.toThrow()
  })

  it("writes the badge in the site's language, linking to AppxPrompt with no env read at runtime", () => {
    const en = publishFiles(SITE_PLAN, tree, { badge: true, template }).find((f) => f.path === BADGE_PATH)!.content
    expect(en).toContain('href="https://appxprompt.com/?ref=badge"')
    expect(en).toContain('lang="en"')
    expect(en).toContain('dir="ltr"')
    expect(en).toContain('target="_blank"')
    expect(en).toContain('rel="noopener"')
    expect(en).toContain("export function AppxBadge()")
    expect(en).not.toContain("process.env")
    expect(en).not.toContain("@/lib/env")
    expect(en).not.toMatch(/^\s*import /m)
    expect(en).toContain(`{${JSON.stringify(BADGE_TEXT.en)}}`)
    for (const style of ['position: "fixed"', "insetBlockEnd: 16", "insetInlineEnd: 16", "zIndex: 2147483000", "minHeight: 28", 'padding: "6px 12px"', "borderRadius: 999", 'background: "#111"', 'color: "#fff"', 'font: "500 12px/1.2 system-ui, sans-serif"', 'textDecoration: "none"'])
      expect(en).toContain(style)

    const ar = publishFiles(SITE_PLAN_AR, tree, { badge: true }).find((f) => f.path === BADGE_PATH)!.content
    expect(ar).toContain("صُنع باستخدام AppxPrompt")
    expect(ar).toContain('lang="ar"')
    expect(ar).toContain('dir="rtl"')

    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://staging.appxprompt.com/some/path")
    expect(publishFiles(SITE_PLAN, tree, { badge: true, template }).find((f) => f.path === BADGE_PATH)!.content).toContain(
      'href="https://staging.appxprompt.com/?ref=badge"',
    )
    vi.stubEnv("NEXT_PUBLIC_APP_URL", undefined)
    expect(publishFiles(SITE_PLAN, tree, { badge: true, template }).find((f) => f.path === BADGE_PATH)!.content).toContain(
      'href="https://appxprompt.com/?ref=badge"',
    )
  })

  it("leaves the layout alone without the badge, and never ships a badge file the project holds", () => {
    expect(publishFiles(SITE_PLAN, tree, { badge: false }).find((f) => f.path === "app/layout.tsx")!.content).toBe(layout.content)
    const withBadge = [...tree, { path: BADGE_PATH, content: "export const AppxBadge = () => null" }]
    expect(publishFiles(SITE_PLAN, withBadge, { badge: false }).some((f) => f.path === BADGE_PATH)).toBe(false)
    const out = publishFiles(SITE_PLAN, withBadge, { badge: true, template })
    expect(out.find((f) => f.path === BADGE_PATH)!.content).toContain("Made with AppxPrompt")
  })

  it("puts the import after the last import, or after the directives when there's none", () => {
    const noImports = {
      path: "app/layout.tsx",
      content: '"use strict";\nexport default function L({ children }) {\n  return (\n    <html>\n      <body>{children}</body>\n    </html>\n  );\n}\n',
    }
    const injected = publishFiles(SITE_PLAN, [noImports], { badge: true, template }).find((f) => f.path === "app/layout.tsx")!.content
    expect(injected.startsWith('"use strict";\nimport { AppxBadge } from "@/components/appx-badge"')).toBe(true)
    expect(injected).toContain("{children}<AppxBadge /></body>")
    expect(() => parse(injected, { sourceType: "module", plugins: ["jsx", "typescript"] })).not.toThrow()

    const generated = generatedSiteFiles(SITE_PLAN).find((f) => f.path === "app/layout.tsx")!
    const real = publishFiles(SITE_PLAN, [generated], { badge: true, template }).find((f) => f.path === "app/layout.tsx")!.content
    expect(real).toMatch(/import \{ cn \} from "@\/lib\/utils";\nimport \{ AppxBadge \} from "@\/components\/appx-badge";\n/)
    expect(() => parse(real, { sourceType: "module", plugins: ["jsx", "typescript"] })).not.toThrow()
  })

  it("refuses a layout without exactly one body", () => {
    expect(() => publishFiles(SITE_PLAN, [{ path: "app/layout.tsx", content: "export default () => null" }], { badge: true })).toThrow(PublishBundleError)
    expect(reasonOf(() => publishFiles(SITE_PLAN, [{ path: "app/layout.tsx", content: "export default () => null" }], { badge: true }))).toBe("no-body")
    const two = { path: "app/layout.tsx", content: "export default () => <html><body /><body>x</body></html>\n" }
    expect(reasonOf(() => publishFiles(SITE_PLAN, [two], { badge: true, template }))).toBe("no-body")
    expect(reasonOf(() => publishFiles(SITE_PLAN, [], { badge: true, template: [] }))).toBe("no-body")
  })

  it("refuses stamped code", () => {
    expect(() =>
      publishFiles(SITE_PLAN, [layout, { path: "app/page.tsx", content: '<p data-af-source="app/page.tsx:1:p" />' }], { badge: false }),
    ).toThrow(/stamp/)
    expect(reasonOf(() => publishFiles(SITE_PLAN, [layout, { path: "app/page.tsx", content: "<p data-af-version={1} />" }], { badge: false, template }))).toBe(
      "stamp",
    )
    // Mentioning the attribute isn't a stamp, and only code files are checked.
    const mention = { path: "lib/notes.ts", content: "// The preview adds `data-af-source` to its own copy.\n" }
    const doc = { path: "public/readme.md", content: 'data-af-source="x"' }
    expect(publishFiles(SITE_PLAN, [layout, mention, doc], { badge: false, template }).map((f) => f.path)).toContain("lib/notes.ts")
  })

  it("refuses imports of preview-only code", () => {
    expect(() =>
      publishFiles(SITE_PLAN, [layout, { path: "app/x.tsx", content: 'import { Inspector } from "@/appx/inspector"' }], { badge: false }),
    ).toThrow(/preview-import/)
    expect(() => publishFiles(SITE_PLAN, [layout, { path: "components/y.tsx", content: 'export * from "../appx/preview-auth"' }], { badge: false })).toThrow(
      /preview-import/,
    )
    for (const content of [
      'const m = await import("@/appx/inspector")',
      'import "@/proxy"',
      'export { config } from "../../proxy.ts"',
      'import x from "../../appx"',
    ]) {
      expect(reasonOf(() => publishFiles(SITE_PLAN, [layout, { path: "app/a/b.ts", content }], { badge: false, template })), content).toBe("preview-import")
    }
  })

  it("publishes the site's own appx folders and lets them be imported", () => {
    const files = [
      layout,
      { path: "components/appx/owner-bar.tsx", content: 'export function OwnerBar() { return null }\n' },
      { path: "app/api/appx/owner/route.ts", content: 'import { ok } from "@/server/http"\nexport const GET = () => ok(null)\n' },
      { path: "app/page.tsx", content: 'import { OwnerBar } from "@/components/appx/owner-bar"\nimport "../app/api/appx/owner/route"\nexport default function P() { return <OwnerBar /> }\n' },
      { path: "lib/proxy-config.ts", content: 'import { x } from "@/lib/appx-server/x"\nexport const y = x\n' },
    ]
    const paths = publishFiles(SITE_PLAN, files, { badge: false, template }).map((f) => f.path)
    for (const p of ["components/appx/owner-bar.tsx", "app/api/appx/owner/route.ts", "app/page.tsx", "lib/proxy-config.ts"]) expect(paths).toContain(p)
  })

  it("refuses any other file that touches the badge", () => {
    for (const content of [
      ".appx-badge { display: none }",
      'document.querySelector("a[href*=\'ref=badge\']")?.remove()',
      "export const hide = AppxBadge",
      "<p>Made with AppxPrompt</p>",
      "<p>صُنع باستخدام AppxPrompt</p>",
    ]) {
      for (const badge of [true, false]) {
        expect(reasonOf(() => publishFiles(SITE_PLAN, [layout, { path: "app/x.tsx", content }], { badge, template })), content).toBe("badge-tamper")
      }
    }
    expect(reasonOf(() => publishFiles(SITE_PLAN, tree, { badge: false, template: [...template, { path: "app/globals.css", content: "a[href*='ref=badge']{opacity:0}" }] }))).toBe(
      "badge-tamper",
    )
    // A layout that already holds the injection is someone else's badge code.
    const injected = publishFiles(SITE_PLAN, tree, { badge: true, template }).find((f) => f.path === "app/layout.tsx")!
    expect(reasonOf(() => publishFiles(SITE_PLAN, [injected], { badge: true, template }))).toBe("badge-tamper")
  })

  it("sorts its output by path", () => {
    const out = publishFiles(SITE_PLAN, [layout, { path: "app/b.ts", content: "" }, { path: "app/a.ts", content: "" }], { badge: false, template })
    const paths = out.map((f) => f.path)
    expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
  })

  it("regenerates lib/site-hosts.json from the current env, without loopback hosts", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    const stale = {
      path: "lib/site-hosts.json",
      content: '{"connect":["http://localhost:3000"],"frameAncestors":["http://localhost:3000"],"images":[]}\n',
    }
    const hosts = JSON.parse(publishFiles(SITE_PLAN, [layout, stale], { badge: false, template }).find((f) => f.path === "lib/site-hosts.json")!.content)
    expect(hosts.frameAncestors).toEqual(["https://appxprompt.com"])
    expect(JSON.stringify(hosts)).not.toMatch(/localhost|127\.0\.0\.1/)
  })

  it("refuses to publish from a local AppxPrompt", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000")
    expect(JSON.parse(siteHostsFile(null, { publish: true })).frameAncestors).toEqual([])
    expect(JSON.parse(siteHostsFile(null)).frameAncestors).toEqual(["http://localhost:3000"]) // the preview keeps Phase 2's local frame-ancestor
    expect(() => publishFiles(SITE_PLAN, tree, { badge: false, template })).toThrow(PublishBundleError)
    expect(reasonOf(() => publishFiles(SITE_PLAN, tree, { badge: false, template }))).toBe("loopback-host")
    for (const url of ["http://127.0.0.1:3000", "https://localhost:8443", "https://127.0.0.1", "http://appxprompt.com"]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url)
      expect(reasonOf(() => publishFiles(SITE_PLAN, tree, { badge: true, template })), url).toBe("loopback-host")
    }
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    const localAuth: SitePlan = { ...SITE_PLAN, backend: { ...SITE_PLAN.backend!, authUrl: "https://localhost:9000/api/auth" } }
    expect(reasonOf(() => publishFiles(localAuth, tree, { badge: false, template }))).toBe("loopback-host")
  })

  it("replaces a stale stored generated file with the freshly generated one on a built site", () => {
    const built: SitePlan = { ...SITE_PLAN, buildSteps: { foundation: true, shell: true } }
    const fresh = generatedSiteFiles(built)
    const config = fresh.find((f) => f.path === "lib/site-config.ts")!
    const stale = [...fresh.filter((f) => f.path !== "lib/site-config.ts"), { path: "lib/site-config.ts", content: 'export const apiUrl = "http://localhost:3000"\n' }]
    const out = publishFiles(built, stale, { badge: false, template })
    expect(out.find((f) => f.path === "lib/site-config.ts")!.content).toBe(config.content)
    expect(out.find((f) => f.path === "app/layout.tsx")!.content).toBe(fresh.find((f) => f.path === "app/layout.tsx")!.content)
    // Before the shell is built, the stored files are what ships.
    const unbuilt = publishFiles(SITE_PLAN, stale, { badge: false, template })
    expect(unbuilt.find((f) => f.path === "lib/site-config.ts")!.content).toContain("http://localhost:3000")
  })

  it("bundles the real template with the sample site and the generated files", () => {
    const files = publishFiles(SITE_PLAN, [...generatedSiteFiles(SITE_PLAN), ...sampleSiteFiles("Physio Clinic")], { badge: true }) // no template option: the real one
    for (const p of ["package.json", "package-lock.json", "next.config.ts", "tsconfig.json"]) expect(files.some((f) => f.path === p)).toBe(true)
    expect(files.some((f) => f.path.startsWith("appx/") || f.path === "proxy.ts" || f.path === "instrumentation-client.ts")).toBe(false)
    expect(files.some((f) => f.path === "lib/security-headers.ts")).toBe(true) // next.config.ts imports it
    expect(siteTemplateBinaryFiles().every((f) => !f.path.startsWith("node_modules/"))).toBe(true)
    for (const f of files) expect(isPublishedPath(f.path), f.path).toBe(true)
    expect(files.some((f) => /(^|\/)\.next|\.tsbuildinfo$|^next-env\.d\.ts$|^AGENTS\.md$|^CLAUDE\.md$|^\.github\//.test(f.path))).toBe(false)
  })
})

describe("isPublishedPath", () => {
  it("leaves out preview-only code, tooling and build leftovers", () => {
    for (const path of [
      "proxy.ts",
      "instrumentation-client.ts",
      "appx/launcher.mjs",
      "appx/tests/kit.test.tsx",
      "node_modules/next/package.json",
      ".next/build-manifest.json",
      ".next-build/trace",
      ".next-test/x",
      ".git/HEAD",
      ".github/workflows/lint.yml",
      ".env",
      ".env.local",
      ".env.example",
      "tsconfig.tsbuildinfo",
      "next-env.d.ts",
      "AGENTS.md",
      "CLAUDE.md",
      ".sample-files.json",
      ".vercel/project.json",
      ".superpowers/x.md",
      "coverage/index.html",
      "test-results/x.json",
    ])
      expect(isPublishedPath(path), path).toBe(false)
    for (const path of [
      "package.json",
      "lib/security-headers.ts",
      "lib/appx-server/data.ts",
      "components/appx/owner-bar.tsx",
      "app/api/appx/owner/route.ts",
      "app/coverage/page.tsx",
      ".gitignore",
    ])
      expect(isPublishedPath(path), path).toBe(true)
  })
})

describe("siteTemplateFiles", () => {
  it("reads the template once, sorted, without leftovers", () => {
    const files = siteTemplateFiles()
    expect(siteTemplateFiles()).toBe(files)
    const paths = files.map((f) => f.path)
    expect(paths).toEqual([...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
    expect(paths).toContain("package-lock.json")
    expect(paths.some((p) => p.includes("\\"))).toBe(false)
    for (const p of paths) expect(/(^|\/)(node_modules|\.git)\/|^\.next|\.tsbuildinfo$|^next-env\.d\.ts$|^AGENTS\.md$|(^|\/)\.env/.test(p), p).toBe(false)
  })

  it("holds only files git tracks in site-template", () => {
    let tracked: string[]
    try {
      tracked = execFileSync("git", ["ls-files", "site-template"], { encoding: "utf8" })
        .split("\n")
        .filter(Boolean)
        .map((p) => p.slice("site-template/".length))
    } catch {
      return
    }
    const ignored = new Set([".env.example"]) // `.env*` is never read
    const read = [...siteTemplateFiles(), ...siteTemplateBinaryFiles()].map((f) => f.path)
    for (const p of read) expect(tracked, p).toContain(p)
    for (const p of tracked) if (!ignored.has(p)) expect(read, p).toContain(p)
  })
})
