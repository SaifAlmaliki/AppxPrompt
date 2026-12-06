import { describe, expect, it } from "vitest"

import { templateDependency, templateRequire } from "./template-deps"

describe("templateDependency", () => {
  it("returns a path inside the template's installed packages", () => {
    expect(templateDependency("next/package.json")).toMatch(/site-template[\\/]node_modules[\\/]next[\\/]package\.json$/)
  })

  it("fails, never skips, when the template's packages aren't installed", () => {
    expect(() => templateDependency("no-such-package/index.js")).toThrow(
      /site-template[\\/]node_modules[\\/]no-such-package[\\/]index\.js not found: run npm ci --prefix site-template first/,
    )
  })
})

describe("templateRequire", () => {
  it("resolves a package from the template, or fails with the same instruction", () => {
    expect(templateRequire.resolve("next/package.json")).toMatch(/site-template[\\/]node_modules[\\/]next/)
    expect(() => templateRequire.resolve("no-such-package")).toThrow(
      "no-such-package not found in site-template/node_modules: run npm ci --prefix site-template first",
    )
  })

  it("never falls back to the root's packages", () => {
    // ajv-formats is a root package the template doesn't install.
    expect(() => templateRequire.resolve("ajv-formats")).toThrow(
      "ajv-formats not found in site-template/node_modules: run npm ci --prefix site-template first",
    )
  })
})
