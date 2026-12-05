import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { isAllowedSiteImport, SITE_ALLOWED_PACKAGES, SITE_TEST_PACKAGES } from "@/lib/generated-site/packages"

const pkg = JSON.parse(readFileSync("site-template/package.json", "utf8"))

describe("the site template's packages", () => {
  it("depends on exactly the allowed packages", () => {
    expect(Object.keys(pkg.dependencies).sort()).toEqual([...SITE_ALLOWED_PACKAGES].sort())
  })

  it("has the tools its checks run", () => {
    expect(Object.keys(pkg.devDependencies)).toEqual(
      expect.arrayContaining(["vitest", "@biomejs/biome", "typescript", "tailwindcss", "tw-animate-css"]),
    )
    for (const name of SITE_TEST_PACKAGES) expect(Object.keys(pkg.devDependencies)).toContain(name)
  })

  it("runs the site's tests and the kit's tests", () => {
    expect(pkg.scripts.test).toMatch(/^vitest run\b/)
    expect(pkg.scripts["test:kit"]).toBe("vitest run --config appx/vitest.kit.config.ts")
  })
})

describe("isAllowedSiteImport", () => {
  it.each([
    "next",
    "next/link",
    "next/font/google",
    "react-dom/server",
    "zod/v4",
    "@t3-oss/env-nextjs",
    "server-only",
    "radix-ui",
  ])("allows %s", (specifier) => expect(isAllowedSiteImport(specifier)).toBe(true))

  it.each([
    "nextjs",
    "axios",
    "vitest",
    "next-auth",
    "react-domx",
    "@t3-oss/env-core",
    "@t3-oss",
    "zod/../axios",
    "next/",
    "",
    "./button",
    "../lib/utils",
    "@/lib/utils",
    "node:fs",
    "fs",
  ])("refuses %s", (specifier) => expect(isAllowedSiteImport(specifier)).toBe(false))

  it("allows the test packages only in tests", () => {
    expect(isAllowedSiteImport("vitest")).toBe(false)
    expect(isAllowedSiteImport("vitest", { test: true })).toBe(true)
    expect(isAllowedSiteImport("vitest/config", { test: true })).toBe(true)
    expect(isAllowedSiteImport("next/link", { test: true })).toBe(true)
    expect(isAllowedSiteImport("axios", { test: true })).toBe(false)
  })
})
