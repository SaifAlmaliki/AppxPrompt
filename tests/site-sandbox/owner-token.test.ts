import { createHmac } from "node:crypto"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  createSiteOwnerToken,
  SITE_OWNER_TOKEN_TTL_SECONDS,
  siteInternalSecret,
  siteOwnerSecret,
  sitePreviewSecret,
} from "@/lib/site-sandbox/token"

const A = "11111111-1111-4111-8111-111111111111"
const B = "22222222-2222-4222-8222-222222222222"
const NOW = 1_800_000_000_000

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
})

afterEach(() => vi.unstubAllEnvs())

const hmac = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("base64url")

describe("site owner secrets", () => {
  it("are their own secrets, apart from the preview and internal ones", () => {
    expect(siteOwnerSecret(A, "preview")).not.toBe(sitePreviewSecret(A))
    expect(siteOwnerSecret(A, "live")).not.toBe(sitePreviewSecret(A))
    expect(siteOwnerSecret(A, "preview")).not.toBe(siteInternalSecret(A))
  })

  it("differ between the preview and the live site", () => {
    expect(siteOwnerSecret(A, "preview")).not.toBe(siteOwnerSecret(A, "live"))
  })

  it("differ between projects", () => {
    expect(siteOwnerSecret(A, "preview")).not.toBe(siteOwnerSecret(B, "preview"))
    expect(siteOwnerSecret(A, "live")).not.toBe(siteOwnerSecret(B, "live"))
  })

  it("are stable and 43-character base64url", () => {
    expect(siteOwnerSecret(A, "preview")).toBe(siteOwnerSecret(A, "preview"))
    expect(siteOwnerSecret(A, "preview")).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it("refuse a target that isn't preview or live", () => {
    expect(() => siteOwnerSecret(A, "staging" as "live")).toThrow()
  })

  it("refuse to sign without CLOUDHIKE_ENCRYPTION_KEY", () => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "")
    expect(() => siteOwnerSecret(A, "preview")).toThrow()
  })
})

describe("createSiteOwnerToken", () => {
  it("signs owner-link:payload with the target's owner secret, for five minutes", () => {
    expect(SITE_OWNER_TOKEN_TTL_SECONDS).toBe(300)
    const token = createSiteOwnerToken(A, 7, "preview", NOW)
    const exp = NOW / 1000 + 300
    const payload = `${A}.7.${exp}`
    expect(token).toBe(`${payload}.${hmac(siteOwnerSecret(A, "preview"), `owner-link:${payload}`)}`)
  })

  it("takes a lifetime", () => {
    expect(createSiteOwnerToken(A, 7, "live", NOW, 60).split(".")[2]).toBe(String(NOW / 1000 + 60))
  })

  it("never signs a preview link with the live secret", () => {
    const [p, u, exp, sig] = createSiteOwnerToken(A, 7, "preview", NOW).split(".")
    const payload = `${p}.${u}.${exp}`
    expect(sig).not.toBe(hmac(siteOwnerSecret(A, "live"), `owner-link:${payload}`))
    expect(createSiteOwnerToken(A, 7, "live", NOW)).not.toBe(createSiteOwnerToken(A, 7, "preview", NOW))
  })
})
