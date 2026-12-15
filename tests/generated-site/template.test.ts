import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { DEFAULT_SITE_DESIGN } from "@/lib/generated-site/directions"
import { isSafeSitePath } from "@/lib/generated-site/files"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { siteGlobalsCss } from "@/lib/generated-site/generate/tokens"
import { GENERATED_SITE_FORMAT_IGNORES } from "@/lib/generated-site/site-files"
import {
  imageRemotePatterns,
  parseSiteHosts,
  securityHeaders,
  type SiteHosts,
} from "@/site-template/lib/security-headers"

const NONE: SiteHosts = { images: [], connect: [], frameAncestors: [] }

function csp(hosts: SiteHosts, isDev: boolean): string {
  return securityHeaders(hosts, isDev).find((header) => header.key === "Content-Security-Policy")!.value
}

function directives(policy: string): Map<string, string> {
  return new Map(
    policy.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/)
      return [name, values.join(" ")]
    }),
  )
}

function read(path: string): string {
  return readFileSync(join("site-template", path), "utf8")
}

function templateSourceFiles(dir = "site-template"): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === ".next") return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return templateSourceFiles(path)
    return /\.(ts|tsx|mjs|js)$/.test(entry.name) ? [path] : []
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("securityHeaders", () => {
  const hosts: SiteHosts = {
    images: ["ik.imagekit.io"],
    connect: ["https://appxprompt.com"],
    frameAncestors: ["https://appxprompt.com"],
  }

  it("lets AppxPrompt frame the site and allows its image and connect hosts", () => {
    const policy = csp(hosts, false)
    expect(policy).toContain("frame-ancestors 'self' https://appxprompt.com")
    expect(policy).toContain("img-src 'self' data: blob: https://ik.imagekit.io")
    expect(policy).toContain("connect-src 'self' https://appxprompt.com")
    expect(policy).not.toContain("unsafe-eval")
  })

  it("writes every directive of the production policy", () => {
    expect(Object.fromEntries(directives(csp(hosts, false)))).toEqual({
      "default-src": "'self'",
      "script-src": "'self' 'unsafe-inline'",
      "style-src": "'self' 'unsafe-inline'",
      "img-src": "'self' data: blob: https://ik.imagekit.io",
      "font-src": "'self'",
      "connect-src": "'self' https://appxprompt.com",
      "frame-ancestors": "'self' https://appxprompt.com",
      "base-uri": "'self'",
      "form-action": "'self'",
      "object-src": "'none'",
      "upgrade-insecure-requests": "",
    })
  })

  it("allows eval and the dev server's websocket in development, and doesn't upgrade requests", () => {
    const policy = directives(csp(NONE, true))
    expect(policy.get("script-src")).toBe("'self' 'unsafe-inline' 'unsafe-eval'")
    expect(policy.get("connect-src")).toBe("'self' ws: wss:")
    expect(policy.get("frame-ancestors")).toBe("'self'")
    expect(policy.has("upgrade-insecure-requests")).toBe(false)
  })

  it("never sends X-Frame-Options, because AppxPrompt frames the site", () => {
    for (const isDev of [false, true])
      expect(securityHeaders(hosts, isDev).some((header) => header.key.toLowerCase() === "x-frame-options")).toBe(false)
  })

  it("sends the other headers", () => {
    expect(securityHeaders(hosts, false).slice(1)).toEqual([
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ])
  })

  it("drops a host that could add a directive or a source", () => {
    const injected = securityHeaders({ images: ["x.com; script-src *"], connect: [], frameAncestors: [] }, false)
    expect(injected[0].value).not.toContain("script-src *")
    for (const bad of ["x.com; script-src *", "x.com y.com", "x.com,y.com", "'unsafe-eval'", '"x.com"', "x.com\n", ""]) {
      const policy = csp({ images: [bad], connect: [bad], frameAncestors: [bad] }, false)
      expect(policy, JSON.stringify(bad)).toBe(csp(NONE, false))
    }
  })

  it("keeps an image host's port in the policy", () => {
    expect(csp({ ...NONE, images: ["img.example.com:8443"] }, false)).toContain(
      "img-src 'self' data: blob: https://img.example.com:8443",
    )
  })

  it("agrees with the hosts AppxPrompt generates", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/appx")
    const policy = securityHeaders(JSON.parse(siteHostsFile()), false)[0].value
    expect(policy).toContain("frame-ancestors 'self' https://appxprompt.com")
    expect(policy).toContain("img-src 'self' data: blob: https://ik.imagekit.io")
  })

  it("lets a local AppxPrompt frame its previews", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000")
    expect(csp(parseSiteHosts(siteHostsFile()), true)).toContain("frame-ancestors 'self' http://localhost:3000")
  })
})

describe("parseSiteHosts", () => {
  it("reads lib/site-hosts.json", () => {
    expect(parseSiteHosts('{"connect":["https://a.com"],"frameAncestors":["https://a.com"],"images":["i.com"]}')).toEqual({
      images: ["i.com"],
      connect: ["https://a.com"],
      frameAncestors: ["https://a.com"],
    })
  })

  it.each(["", "not json", "null", "[]", '"x"', '{"images":"i.com"}', '{"images":[1]}'])("treats %j as no hosts", (text) => {
    const hosts = parseSiteHosts(text)
    expect(hosts.connect).toEqual([])
    expect(hosts.frameAncestors).toEqual([])
    expect(hosts.images).toEqual([])
  })

  it("keeps the valid lists when one is wrong", () => {
    expect(parseSiteHosts('{"images":"i.com","connect":["https://a.com"]}')).toEqual({ ...NONE, connect: ["https://a.com"] })
  })
})

describe("imageRemotePatterns", () => {
  it("allows each image host over https, without its port in the hostname", () => {
    expect(imageRemotePatterns({ ...NONE, images: ["ik.imagekit.io", "img.example.com:8443"] })).toEqual([
      { protocol: "https", hostname: "ik.imagekit.io" },
      { protocol: "https", hostname: "img.example.com", port: "8443" },
    ])
  })

  it("never allows a wildcard or a malformed host", () => {
    const images = ["**", "*.example.com", "x.com; y", "x.com/path", "user@x.com", ":80", "https://x.com"]
    expect(imageRemotePatterns({ ...NONE, images })).toEqual([])
    expect(csp({ ...NONE, images }, false)).toBe(csp(NONE, false))
  })
})

describe("next.config.ts", () => {
  const config = read("next.config.ts")

  it("sends the security headers on every path and hides the dev indicator", async () => {
    const { default: nextConfig } = await import("@/site-template/next.config")
    expect(nextConfig.poweredByHeader).toBe(false)
    expect(nextConfig.devIndicators).toBe(false)
    const rules = await nextConfig.headers!()
    expect(rules).toHaveLength(1)
    expect(rules[0].source).toBe("/:path*")
    const keys = rules[0].headers.map((header) => header.key.toLowerCase())
    expect(keys).toContain("content-security-policy")
    expect(keys).not.toContain("x-frame-options")
    expect(nextConfig.images?.remotePatterns).toEqual(expect.any(Array))
  })

  it("keeps Phase 1's dev settings and adds no cache components", () => {
    expect(config).not.toContain("cacheComponents")
    expect(config).toMatch(/devIndicators:\s*false/)
    expect(config).toMatch(/allowedDevOrigins:\s*\["127\.0\.0\.1"\]/)
    expect(config).toMatch(/mcpServer:\s*false/)
    expect(config).toMatch(/turbopack:\s*\{\s*root:/)
    expect(config).toContain('"./lib/site-hosts.json", import.meta.url')
    expect(config).not.toMatch(/["']\.\/appx\//)
  })

  it("keeps production code out of appx/", () => {
    expect(existsSync("site-template/appx/security-headers.ts")).toBe(false)
  })
})

describe("the template's own files", () => {
  it("never reformats generated files", () => {
    const biome = JSON.parse(read("biome.json"))
    expect(biome.overrides[0]).toEqual({
      includes: [...GENERATED_SITE_FORMAT_IGNORES],
      formatter: { enabled: false },
      assist: { enabled: false },
    })
    expect(biome.overrides.slice(1).map((override: { includes: string[] }) => override.includes)).toEqual([
      ["proxy.ts", "appx/**", "lib/appx-server/**"],
      ["proxy.ts"],
      ["appx/preview-auth.ts"],
      // The reduced-motion rule needs !important to win over every animation.
      ["app/globals.css"],
      // A byte-for-byte copy of AppxPrompt's lib/sandbox/diagnostic.ts, so it keeps AppxPrompt's formatting.
      ["lib/appx-server/diagnostic.ts"],
    ])
  })

  it("ships the default direction's stylesheet", () => {
    expect(read("app/globals.css")).toBe(siteGlobalsCss(DEFAULT_SITE_DESIGN, "en"))
  })

  it("drops the starter's files that generated ones replace", () => {
    for (const gone of [
      "lib/fonts.ts",
      "lib/site-config.ts",
      "env.mjs",
      "app/page.tsx",
      "app/sitemap.ts",
      "app/robots.ts",
      "public/opengraph-image.jpg",
      "public/favicon",
      "components/icons.tsx",
      "components/theme-switcher.tsx",
      "components/theme-provider.tsx",
    ])
      expect(existsSync(join("site-template", gone)), gone).toBe(false)
    expect(existsSync("site-template/components/ui/theme-provider.tsx")).toBe(true)
  })

  it("keeps a placeholder home page styled with tokens", () => {
    const page = read("app/(marketing)/page.tsx")
    expect(page).toContain("This page is being built.")
    expect(page).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:text|bg)-(?:white|black|gray|slate|zinc|neutral)\b/i)
  })

  it("documents the site's own environment", () => {
    const example = read(".env.example")
    expect(example).toMatch(/^SITE_URL=/m)
    expect(example).not.toMatch(/APP_URL|GOOGLE_SITE_VERIFICATION_ID/)
  })

  it("loads no stock Google font", () => {
    for (const file of templateSourceFiles())
      expect(readFileSync(file, "utf8"), file).not.toMatch(/next\/font\/google[\s\S]*\b(Inter|Roboto|Arial|Space_Grotesk)\b/)
  })

  it("aliases server-only for tests", () => {
    for (const path of ["vitest.config.ts", "appx/vitest.kit.config.ts"]) expect(read(path), path).toContain("server-only-stub")
    expect(read("lib/server-only-stub.ts").trim()).toBe("export {};")
  })
})

describe("template ownership", () => {
  it.each([
    "components/ui/button.tsx",
    "components/ui/theme-provider.tsx",
    "components/sections/hero-split.tsx",
    "lib/utils.ts",
    "vitest.config.ts",
    "lib/security-headers.ts",
    "lib/server-only-stub.ts",
    "biome.json",
    "components.json",
    "README.md",
    "LICENSE-next-starter.md",
    ".env.example",
  ])("keeps %s the template's", (path) => expect(isSafeSitePath(path)).toBe(false))

  it.each(["components/booking/booking-form.tsx", "lib/utilities.ts", "components/uikit/x.tsx"])(
    "leaves %s to the site",
    (path) => expect(isSafeSitePath(path)).toBe(true),
  )
})
