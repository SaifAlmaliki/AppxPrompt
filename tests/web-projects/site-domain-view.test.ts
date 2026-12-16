import { describe, expect, it } from "vitest"

import { domainView } from "@/hooks/use-site-domain"
import type { CustomDomainStatus, SiteDomainState } from "@/lib/site-domain-protocol"

type Shown = Exclude<SiteDomainState, { state: "none" }>

const shown = (status: CustomDomainStatus, overrides: Partial<Shown> = {}): SiteDomainState => ({
  state: status,
  domain: "physioclinic.com",
  companion: "www.physioclinic.com",
  url: "https://physioclinic.com",
  records: [],
  checkedAt: "2026-12-16T10:00:00.000Z",
  removeOnNextPublish: false,
  replaces: null,
  ...overrides,
})

describe("domainView", () => {
  it("locks a plan with no custom domain while none is connected", () => {
    expect(domainView({ plan: "free", published: true, state: { state: "none" } })).toBe("locked")
    expect(domainView({ plan: "free", published: false, state: { state: "none" } })).toBe("locked")
  })

  it("asks a Pro owner to publish before connecting", () => {
    expect(domainView({ plan: "pro", published: false, state: { state: "none" } })).toBe("publish-first")
  })

  it("offers the form once a Pro site is published and has no domain", () => {
    expect(domainView({ plan: "pro", published: true, state: { state: "none" } })).toBe("form")
  })

  it("keeps showing a domain after a downgrade", () => {
    expect(domainView({ plan: "free", published: true, state: shown("connected") })).toBe("connected")
    // The amber notice is separate: the flag does not change the screen.
    expect(domainView({ plan: "free", published: true, state: shown("connected", { removeOnNextPublish: true }) })).toBe("connected")
  })

  it("waits while the domain has not loaded", () => {
    expect(domainView({ plan: "pro", published: true, state: null })).toBe("loading")
    expect(domainView({ plan: "free", published: false, state: null })).toBe("loading")
  })

  it("uses the records screen for ownership, DNS, and Vercel, including after a downgrade", () => {
    expect(domainView({ plan: "pro", published: true, state: shown("pending") })).toBe("pending")
    expect(domainView({ plan: "pro", published: true, state: shown("verifying-ownership") })).toBe("pending")
    expect(domainView({ plan: "pro", published: true, state: shown("misconfigured") })).toBe("pending")
    expect(domainView({ plan: "free", published: true, state: shown("misconfigured", { removeOnNextPublish: true }) })).toBe("pending")
  })
})
