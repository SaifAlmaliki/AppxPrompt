import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  SITE_PREVIEW_TOKEN_TTL_SECONDS,
  createSitePreviewToken,
  siteInternalSecret,
  sitePreviewEnterUrl,
  sitePreviewSecret,
} from "@/lib/site-sandbox/token"
import { safeReturnPath, verifyPreviewToken } from "@/site-template/appx/preview-auth"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const NOW = 1_800_000_000_000

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
})

afterEach(() => vi.unstubAllEnvs())

describe("site preview token", () => {
  it("is signed in Node and verifies in Web Crypto for its own project", async () => {
    const t = createSitePreviewToken(A, 7, NOW)
    expect(t.split(".").slice(0, 3)).toEqual([A, "7", String(NOW / 1000 + SITE_PREVIEW_TOKEN_TTL_SECONDS)])
    expect(await verifyPreviewToken(t, A, sitePreviewSecret(A), NOW / 1000)).toBe(true)
  })

  it("is refused by another project's VM", async () => {
    const t = createSitePreviewToken(A, 7, NOW)
    expect(await verifyPreviewToken(t, B, sitePreviewSecret(B), NOW / 1000)).toBe(false)
    expect(await verifyPreviewToken(t, A, sitePreviewSecret(B), NOW / 1000)).toBe(false)
  })

  it("expires after its lifetime", async () => {
    const t = createSitePreviewToken(A, 7, NOW)
    expect(await verifyPreviewToken(t, A, sitePreviewSecret(A), NOW / 1000 + 3599)).toBe(true)
    expect(await verifyPreviewToken(t, A, sitePreviewSecret(A), NOW / 1000 + 3601)).toBe(false)
  })

  it("rejects a tampered signature or payload", async () => {
    const t = createSitePreviewToken(A, 7, NOW)
    expect(await verifyPreviewToken(t.slice(0, -2) + "xx", A, sitePreviewSecret(A), NOW / 1000)).toBe(false)
    const [p, , exp, sig] = t.split(".")
    expect(await verifyPreviewToken(`${p}.8.${exp}.${sig}`, A, sitePreviewSecret(A), NOW / 1000)).toBe(false)
    expect(await verifyPreviewToken(`${p}.7.${Number(exp) + 9999}.${sig}`, A, sitePreviewSecret(A), NOW / 1000)).toBe(false)
  })

  it("never throws on malformed input", async () => {
    const secret = sitePreviewSecret(A)
    for (const bad of ["garbage", "", "a.b.c.d", `${A}.7.x.sig`, `${A}.7.9999999999.`, `${A}.7.9999999999.!!!`, `${A}..9999999999.s.extra`]) {
      expect(await verifyPreviewToken(bad, A, secret, NOW / 1000)).toBe(false)
    }
    expect(await verifyPreviewToken(undefined as unknown as string, A, secret, NOW / 1000)).toBe(false)
    expect(await verifyPreviewToken(createSitePreviewToken(A, 7, NOW), A, "", NOW / 1000)).toBe(false)
  })

  it("derives distinct preview and internal secrets per project", () => {
    expect(sitePreviewSecret(A)).not.toBe(siteInternalSecret(A))
    expect(sitePreviewSecret(A)).not.toBe(sitePreviewSecret(B))
    expect(siteInternalSecret(A)).not.toBe(siteInternalSecret(B))
  })

  it("refuses to sign without CLOUDHIKE_ENCRYPTION_KEY", () => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "")
    expect(() => sitePreviewSecret(A)).toThrow()
    expect(() => createSitePreviewToken(A, 7, NOW)).toThrow()
  })

  it("builds the enter URL", () => {
    expect(sitePreviewEnterUrl("https://sb-1.vercel.run", "tok", "/about?x=1")).toBe(
      "https://sb-1.vercel.run/appx-enter?t=tok&to=%2Fabout%3Fx%3D1",
    )
    expect(sitePreviewEnterUrl("https://sb-1.vercel.run", "tok")).toBe("https://sb-1.vercel.run/appx-enter?t=tok&to=%2F")
  })
})

describe("safeReturnPath", () => {
  it.each(["//evil.com", "https://evil.com", "/\\evil.com", "/ok\r\nx", "", null, "evil.com", "/ok\u0000x", "/ok\u007fx", "\\\\evil.com"])(
    "safeReturnPath(%j) is /",
    (to) => expect(safeReturnPath(to)).toBe("/"),
  )

  it.each(["/.//evil.com", "/a/..//evil.com", "/%2e%2e//evil.com", "/%2e//evil.com", "/%2E//evil.com", "/././/evil.com"])(
    "safeReturnPath(%j) is / because it resolves to a protocol-relative path",
    (to) => expect(safeReturnPath(to)).toBe("/"),
  )

  it("returns the resolved path", () => {
    expect(safeReturnPath("/a/../about")).toBe("/about")
    expect(safeReturnPath("/about#team")).toBe("/about#team")
  })

  it("keeps a plain path", () => {
    expect(safeReturnPath("/about?x=1")).toBe("/about?x=1")
    expect(safeReturnPath("/")).toBe("/")
  })
})
