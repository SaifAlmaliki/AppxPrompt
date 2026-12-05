import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createSitePreviewToken, siteInternalSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { gateDecision, upstreamHeaders } from "@/site-template/appx/front-gate.mjs"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"

let env: { APPX_PROJECT_ID: string; APPX_PREVIEW_SECRET: string; APPX_INTERNAL_SECRET: string }

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  env = { APPX_PROJECT_ID: A, APPX_PREVIEW_SECRET: sitePreviewSecret(A), APPX_INTERNAL_SECRET: siteInternalSecret(A) }
})

afterEach(() => vi.unstubAllEnvs())

type Input = Parameters<typeof gateDecision>[0]
const decide = (input: Partial<Input>, overrides: Partial<typeof env> = {}) =>
  gateDecision({ method: "GET", rawUrl: "/", isUpgrade: false, ...input }, { ...env, ...overrides })
const cookie = (token: string) => `theme=dark; appx_preview=${token}; other=1`

describe("gateDecision", () => {
  it("refuses a request with no credentials, including next's dev endpoints and static files", async () => {
    for (const rawUrl of [
      "/",
      "/about",
      "/__nextjs_server_status",
      "/__nextjs_source-map?filename=x",
      "/__nextjs_launch-editor?file=app/page.tsx",
      "/__nextjs_original-stack-frames",
      "/__nextjs_restart_dev",
      "/_next/static/chunks/app.js",
      "/_next/hmr",
    ]) {
      expect(await decide({ rawUrl }), rawUrl).toBe("unauthorized")
    }
  })

  it("passes a valid preview cookie for this project", async () => {
    expect(await decide({ cookieHeader: cookie(createSitePreviewToken(A, 7)) })).toBe("pass")
    expect(await decide({ rawUrl: "/__nextjs_original-stack-frames", method: "POST", cookieHeader: cookie(createSitePreviewToken(A, 7)) })).toBe(
      "pass",
    )
  })

  it("refuses an expired, forged or other project's cookie", async () => {
    const expired = createSitePreviewToken(A, 7, Date.now() - 2 * 3600_000)
    const other = createSitePreviewToken(B, 7)
    const forged = `${createSitePreviewToken(A, 7).slice(0, -2)}xx`
    for (const token of [expired, other, forged, "", "garbage"]) {
      expect(await decide({ cookieHeader: cookie(token) }), token).toBe("unauthorized")
    }
    expect(await decide({ cookieHeader: `appx_preview_x=${createSitePreviewToken(A, 7)}` })).toBe("unauthorized")
  })

  it("passes the right internal header and refuses a wrong or empty one", async () => {
    const secret = siteInternalSecret(A)
    expect(await decide({ internalHeader: secret })).toBe("pass")
    expect(await decide({ rawUrl: "/appx-internal/health", internalHeader: secret })).toBe("pass")
    expect(await decide({ internalHeader: `${secret}x` })).toBe("unauthorized")
    expect(await decide({ internalHeader: "" })).toBe("unauthorized")
    expect(await decide({ internalHeader: "" }, { APPX_INTERNAL_SECRET: "" })).toBe("unauthorized")
  })

  it("keeps /appx-internal/ for the internal header only, even with a valid cookie", async () => {
    const valid = cookie(createSitePreviewToken(A, 7))
    expect(await decide({ rawUrl: "/appx-internal/health", cookieHeader: valid })).toBe("unauthorized")
    expect(await decide({ rawUrl: "/appx-internal/selfcheck", cookieHeader: valid })).toBe("unauthorized")
  })

  it("lets only a GET to exactly /appx-enter through without credentials", async () => {
    expect(await decide({ rawUrl: "/appx-enter" })).toBe("pass")
    expect(await decide({ rawUrl: "/appx-enter?t=x&to=%2F" })).toBe("pass")
    for (const rawUrl of ["/appx-enter/../x", "/appx-enterx", "/appx-enter/", "//appx-enter?t=x", "/APPX-ENTER?t=x", "http://h/appx-enter?t=x", "/x/../appx-enter?t=x"]) {
      expect(await decide({ rawUrl }), rawUrl).toBe("unauthorized")
    }
    expect(await decide({ rawUrl: "/appx-enter?t=x", method: "POST" })).toBe("unauthorized")
    expect(await decide({ rawUrl: "/appx-enter?t=x", method: "HEAD" })).toBe("unauthorized")
    expect(await decide({ rawUrl: "/appx-enter?t=x", isUpgrade: true })).toBe("unauthorized")
  })

  it("blocks next's MCP server and inspector even for an authenticated caller", async () => {
    const valid = cookie(createSitePreviewToken(A, 7))
    const secret = siteInternalSecret(A)
    for (const rawUrl of [
      "/_next/mcp",
      "/_next/mcp/",
      "/_next/mcp?x=1",
      "/_next/MCP",
      "/_next/%6dcp",
      "/x/../_next/mcp",
      "/_next/./mcp",
      "/__nextjs_attach-nodejs-inspector",
      "/__nextjs_attach-nodejs-inspector?x",
      "/%5F_nextjs_attach-nodejs-inspector",
    ]) {
      expect(await decide({ rawUrl, cookieHeader: valid }), rawUrl).toBe("blocked")
      expect(await decide({ rawUrl, internalHeader: secret }), rawUrl).toBe("blocked")
      expect(await decide({ rawUrl }), rawUrl).toBe("blocked")
    }
  })

  it("gates websocket upgrades the same way", async () => {
    expect(await decide({ rawUrl: "/_next/hmr", isUpgrade: true })).toBe("unauthorized")
    expect(await decide({ rawUrl: "/_next/hmr", isUpgrade: true, cookieHeader: cookie(createSitePreviewToken(B, 7)) })).toBe("unauthorized")
    expect(await decide({ rawUrl: "/_next/hmr", isUpgrade: true, cookieHeader: cookie(createSitePreviewToken(A, 7)) })).toBe("pass")
    expect(await decide({ rawUrl: "/_next/hmr", isUpgrade: true, internalHeader: siteInternalSecret(A) })).toBe("pass")
    expect(await decide({ rawUrl: "/_next/mcp", isUpgrade: true, cookieHeader: cookie(createSitePreviewToken(A, 7)) })).toBe("blocked")
  })

  it("refuses everything when the VM has no preview secret or project id", async () => {
    const valid = cookie(createSitePreviewToken(A, 7))
    expect(await decide({ cookieHeader: valid }, { APPX_PREVIEW_SECRET: "" })).toBe("unauthorized")
    expect(await decide({ cookieHeader: valid }, { APPX_PROJECT_ID: "" })).toBe("unauthorized")
  })
})

describe("upstreamHeaders", () => {
  const internalOrigin = "http://127.0.0.1:41234"
  const host = "abc-x7k2.vercel.run"

  it("rewrites a same-host Origin to the internal origin on next's dev resources", () => {
    for (const rawUrl of ["/_next/hmr", "/__nextjs_original-stack-frames", "/_next/static/chunks/a.js"]) {
      const out = upstreamHeaders({ host, origin: `https://${host}`, cookie: "a=1" }, { rawUrl, internalOrigin })
      expect(out.origin, rawUrl).toBe(internalOrigin)
      expect(out.host).toBe(host)
      expect(out.cookie).toBe("a=1")
    }
  })

  it("keeps any other Origin, so next's cross-origin check still means something", () => {
    for (const origin of ["https://evil.vercel.run", `http://${host}`, `https://${host}.evil.com`, "null"]) {
      expect(upstreamHeaders({ host, origin }, { rawUrl: "/_next/hmr", internalOrigin }).origin, origin).toBe(origin)
    }
    expect(upstreamHeaders({ host }, { rawUrl: "/_next/hmr", internalOrigin }).origin).toBeUndefined()
  })

  it("keeps the Origin on pages, where server actions compare it with the Host", () => {
    expect(upstreamHeaders({ host, origin: `https://${host}` }, { rawUrl: "/contact", internalOrigin }).origin).toBe(`https://${host}`)
  })

  it("reads only the path, so /_next in the query or fragment of a page keeps its Origin", () => {
    for (const rawUrl of ["/contact?ref=/_next", "/contact?x=/__nextjs_source-map", "/contact#/_next/hmr", "/?/_next"]) {
      expect(upstreamHeaders({ host, origin: `https://${host}` }, { rawUrl, internalOrigin }).origin, rawUrl).toBe(`https://${host}`)
    }
    for (const rawUrl of ["/_next/hmr", "/_next/hmr?id=1", "/__nextjs_source-map?filename=x"]) {
      expect(upstreamHeaders({ host, origin: `https://${host}` }, { rawUrl, internalOrigin }).origin, rawUrl).toBe(internalOrigin)
    }
  })

  it("drops hop-by-hop headers from plain requests and keeps them on upgrades", () => {
    const headers = { host, connection: "keep-alive, x-secret", "keep-alive": "timeout=5", "x-secret": "1", te: "trailers", "x-kept": "1" }
    const plain = upstreamHeaders(headers, { rawUrl: "/", internalOrigin })
    expect(plain).toEqual({ host, "x-kept": "1" })
    const upgrade = upstreamHeaders({ host, connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "k" }, { rawUrl: "/_next/hmr", internalOrigin, upgrade: true })
    expect(upgrade).toEqual({ host, connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "k" })
  })
})
