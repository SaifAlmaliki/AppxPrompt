// The preview's dev-only inspector: wired in by the template's instrumentation-client.ts, loaded only by next dev,
// and trusting only the parent origin it reads from the generated lib/site-hosts.json. Its behaviour is tested inside
// the template by site-template/appx/tests/inspector*.test.ts.

import { readFileSync } from "node:fs"

import { describe, expect, it, vi } from "vitest"

import { isSafeSitePath, isTemplateOwned } from "@/lib/generated-site/files"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { isSafeSitePath as templateIsSafeSitePath } from "@/site-template/appx/site-path.mjs"

const read = (path: string) => readFileSync(`site-template/${path}`, "utf8")

describe("instrumentation-client.ts", () => {
  const wiring = read("instrumentation-client.ts")

  it("loads the inspector only in development, and never statically", () => {
    expect(wiring).toContain('process.env.NODE_ENV === "development"')
    expect(wiring).toMatch(/import\(\s*["']\.\/appx\/inspector["']\s*\)/)
    expect(wiring).not.toMatch(/^import .*appx\/inspector/m)
    expect(wiring).toMatch(/\.startInspector\(\)/)
  })

  it("reports router transitions through the inspector once it has started", () => {
    expect(wiring).toMatch(/export function onRouterTransitionStart\(/)
    expect(wiring).toMatch(/inspector\?\.reportLocation\(/)
  })

  it("is the template's", () => {
    expect(isTemplateOwned("instrumentation-client.ts")).toBe(true)
    expect(isSafeSitePath("instrumentation-client.ts")).toBe(false)
    expect(templateIsSafeSitePath("instrumentation-client.ts")).toBe(false)
  })
})

describe("appx/inspector.ts", () => {
  const inspector = read("appx/inspector.ts")

  it("posts only to the parent origin and hears only the parent", () => {
    expect(inspector).not.toContain('"*"')
    expect(inspector).not.toContain("'*'")
    expect(inspector).toContain("acceptFromParent(")
    expect(inspector).toMatch(/window\.parent\.postMessage\([^)]*, parentOrigin\)/)
    expect(inspector).not.toMatch(/\.postMessage\((?![^)]*parentOrigin\))/)
  })

  it("takes the parent origin from lib/site-hosts.json, with no cookie", () => {
    expect(inspector).toMatch(/^import hosts from "\.\.\/lib\/site-hosts\.json"/m)
    expect(inspector).toContain("parentOriginFrom(hosts)")
    expect(inspector).not.toMatch(/cookie/i)
  })

  it("imports nothing but the protocol and the hosts", () => {
    const imports = [...inspector.matchAll(/^import [\s\S]*? from "([^"]+)"/gm)].map((match) => match[1])
    expect(imports.sort()).toEqual(["../lib/site-hosts.json", "./inspector-protocol"])
  })
})

describe("the template's lib/site-hosts.json placeholder", () => {
  it("has the shape AppxPrompt writes, with no host", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
    try {
      expect(read("lib/site-hosts.json")).toBe(siteHostsFile())
      expect(JSON.parse(read("lib/site-hosts.json"))).toEqual({ connect: [], frameAncestors: [], images: [] })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it("stays a site's generated file, which every preview start overwrites", () => {
    expect(isTemplateOwned("lib/site-hosts.json")).toBe(false)
    expect(isSafeSitePath("lib/site-hosts.json")).toBe(true)
    expect(templateIsSafeSitePath("lib/site-hosts.json")).toBe(true)
  })
})
