import { describe, expect, it } from "vitest"

import { RESERVED_SITE_NAMES, isValidSiteName, normalizeSiteName, randomSuffix, siteNameFor, siteNameProblem } from "@/lib/publish/site/names"

const fixed = () => "x7k2"

describe("siteNameFor", () => {
  it("slugs the site's name and adds the suffix", () => {
    expect(siteNameFor("Physio Clinic", fixed)).toBe("physio-clinic-x7k2")
    expect(siteNameFor("Café Zoë's", fixed)).toBe("cafe-zoe-s-x7k2")
  })

  it("falls back to site when nothing Latin is left", () => {
    expect(siteNameFor("عيادة العلاج", fixed)).toBe("site-x7k2")
    expect(siteNameFor("🚀🚀", fixed)).toBe("site-x7k2")
    expect(siteNameFor("", fixed)).toBe("site-x7k2")
    expect(siteNameFor("  --  ", fixed)).toBe("site-x7k2")
  })

  it("never uses the AppxPrompt name", () => {
    expect(siteNameFor("My AppxPrompt Shop", fixed)).toBe("site-x7k2")
  })

  it("cuts long names to 30 characters before the suffix", () => {
    expect(siteNameFor("a".repeat(80), fixed)).toHaveLength(35)
    expect(siteNameFor(`${"a".repeat(29)} b`, fixed)).toBe(`${"a".repeat(29)}-x7k2`)
  })

  it("makes a valid name with the real suffix", () => {
    expect(isValidSiteName(siteNameFor("Physio Clinic"))).toBe(true)
  })

  it("keeps reserved words apart from the suffix, so they are never exact", () => {
    expect(siteNameFor("www", fixed)).toBe("www-x7k2")
  })

  const tricky = [
    "",
    " ",
    "-",
    "a",
    "ab",
    "www",
    "WWW",
    "api",
    "mta-sts",
    "xn--abc",
    "a--b",
    "--a--",
    "appxprompt",
    "AppXPrompt",
    "APPXPROMPT help",
    "appx prompt",
    "my_site",
    "Straße",
    "İstanbul",
    "ﬁne ＡＢＣ",
    "Ⓐⓟⓟ",
    "Ελληνικά",
    "日本語のサイト",
    "عيادة العلاج",
    "🚀 Launch 🚀",
    "a-".repeat(40),
    `${"b".repeat(29)}-appxprompt`,
    "a".repeat(80),
    "1".repeat(31),
    "Ünïcödé — ñame!",
  ]

  it.each(tricky)("always gives a name that passes the rules, for %j", (input) => {
    for (let i = 0; i < 20; i++) {
      const name = siteNameFor(input)
      expect(siteNameProblem(name)).toBeNull()
      expect(name.length).toBeLessThanOrEqual(35)
    }
    expect(siteNameProblem(siteNameFor(input, fixed))).toBeNull()
  })
})

describe("normalizeSiteName", () => {
  it("trims and lowercases", () => {
    expect(normalizeSiteName("  Physio-Clinic ")).toBe("physio-clinic")
  })
})

describe("siteNameProblem", () => {
  it.each(["ab", "-abc", "abc-", "a--b", "xn--abc", "a".repeat(41), "my_site", "appxprompt-help", "my-appxprompt", "", "Abc", "a b c"])("%j is invalid", (n) => {
    expect(siteNameProblem(n)).toBe("invalid")
  })

  it.each(["www", "api", "auth", "admin", "preview", "status"])("%s is reserved", (n) => {
    expect(siteNameProblem(n)).toBe("reserved")
  })

  it.each(["autodiscover", "autoconfig", "mta-sts", "webmail", "cpanel", "cloudhike", "vercel"])("%s is reserved too", (n) => {
    expect(siteNameProblem(n)).toBe("reserved")
  })

  it("accepts good names, including 3 and 40 characters", () => {
    expect(siteNameProblem("abc")).toBeNull()
    expect(siteNameProblem("a".repeat(40))).toBeNull()
    expect(siteNameProblem("physio-clinic-x7k2")).toBeNull()
    expect(siteNameProblem("www-x7k2")).toBeNull()
    expect(isValidSiteName("physio-clinic")).toBe(true)
    expect(isValidSiteName("www")).toBe(false)
  })

  it("never accepts a name on the reserved list", () => {
    for (const name of RESERVED_SITE_NAMES) {
      expect(name).toBe(normalizeSiteName(name))
      expect(siteNameProblem(name)).not.toBeNull()
    }
  })
})

describe("randomSuffix", () => {
  it("is 4 unambiguous characters", () => {
    for (let i = 0; i < 50; i++) {
      const suffix = randomSuffix()
      expect(suffix).toMatch(/^[a-km-z2-9]{4}$/)
      expect(suffix).not.toMatch(/[lo01]/)
    }
  })
})
