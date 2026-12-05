import { parse } from "@babel/parser"
import { describe, expect, it } from "vitest"

import { isSafeSitePath } from "@/lib/generated-site/files"
import { sampleSiteFiles } from "@/lib/generated-site/sample-site"

const PATHS = [
  "app/layout.tsx",
  "app/globals.css",
  "app/(marketing)/page.tsx",
  "app/(marketing)/about/page.tsx",
  "components/site-header.tsx",
  "components/site-footer.tsx",
]

function collectStrings(node: unknown, out: string[]) {
  if (Array.isArray(node)) return node.forEach((n) => collectStrings(n, out))
  if (!node || typeof node !== "object") return
  const n = node as { type?: string; value?: unknown }
  if (n.type === "StringLiteral" && typeof n.value === "string") out.push(n.value)
  for (const [key, value] of Object.entries(node)) if (key !== "loc" && key !== "extra") collectStrings(value, out)
}

function file(path: string, name = "Physio Clinic") {
  return sampleSiteFiles(name).find((f) => f.path === path)!.content
}

describe("sampleSiteFiles", () => {
  it("writes the layout, styles, two pages, header and footer at safe paths", () => {
    const files = sampleSiteFiles("Physio Clinic")
    expect(files.map((f) => f.path).sort()).toEqual([...PATHS].sort())
    expect(files.every((f) => isSafeSitePath(f.path))).toBe(true)
  })

  it("names the site on its home page", () => {
    expect(file("app/(marketing)/page.tsx")).toContain("Physio Clinic")
  })

  it("parses every .tsx file", () => {
    for (const f of sampleSiteFiles("Physio Clinic").filter((f) => f.path.endsWith(".tsx"))) {
      expect(() => parse(f.content, { sourceType: "module", plugins: ["jsx", "typescript"] }), f.path).not.toThrow()
    }
  })

  it("inserts the name as escaped JSX, so no name can break out of the code", () => {
    const name = 'Bob\'s "Best" </h1>{alert(1)}`${x}` \\ \u2028'
    for (const f of sampleSiteFiles(name).filter((f) => f.path.endsWith(".tsx"))) {
      const ast = parse(f.content, { sourceType: "module", plugins: ["jsx", "typescript"] })
      const strings: string[] = []
      collectStrings(ast, strings)
      if (f.content.includes("alert")) expect(strings, f.path).toContain(name)
    }
    expect(file("app/(marketing)/page.tsx", name)).toContain(JSON.stringify(name))
  })

  it("wraps children in the header and footer, and links home and about with next/link", () => {
    const layout = file("app/layout.tsx")
    expect(layout).toMatch(/<SiteHeader/)
    expect(layout).toMatch(/\{children\}/)
    expect(layout).toMatch(/<SiteFooter/)
    expect(layout).toContain('import "./globals.css"')
    const header = file("components/site-header.tsx")
    expect(header).toContain('from "next/link"')
    expect(header).toContain('href="/"')
    expect(header).toContain('href="/about"')
  })

  it("imports Tailwind and maps the theme variables in @theme", () => {
    const css = file("app/globals.css")
    expect(css).toContain('@import "tailwindcss"')
    expect(css).toMatch(/@theme[^{]*\{[^}]*--color-background:\s*var\(--background\)/)
  })

  it("keeps literal colours in the globals.css variables only", () => {
    for (const f of sampleSiteFiles("Physio Clinic").filter((f) => f.path !== "app/globals.css")) {
      expect(f.content, f.path).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(rgb|rgba|hsl|hsla|oklch|oklab)\(/)
      expect(f.content, f.path).not.toMatch(
        /\b(bg|text|border|ring|from|to|via|fill|stroke)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)\b/,
      )
    }
  })
})
