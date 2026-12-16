// Writes the Task 5 sample export when SITE_EXPORT_DIR is set. A normal `npm test` leaves it unset and skips this.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"

import { describe, expect, it } from "vitest"

import { exportedSiteFiles } from "@/lib/generated-site/export"

import { EXPORT_FILES, EXPORT_PLAN } from "./export-fixtures"

describe("sample export", () => {
  it.skipIf(!process.env.SITE_EXPORT_DIR)("writes the sample export", () => {
    const raw = process.env.SITE_EXPORT_DIR
    if (!raw) throw new Error("SITE_EXPORT_DIR is unset")
    const dir = resolve(raw)
    const root = resolve(".")
    if (dir === root || dir.startsWith(root + sep) || root.startsWith(dir + sep)) {
      throw new Error(`SITE_EXPORT_DIR must be outside the repository: ${dir}`)
    }
    const files = exportedSiteFiles(EXPORT_PLAN, EXPORT_FILES)
    expect(files.map((file) => file.path)).toContain("package.json")
    expect(files.map((file) => file.path)).toContain(".env.example")
    rmSync(dir, { recursive: true, force: true })
    for (const file of files) {
      const path = join(dir, file.path)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, file.content)
    }
    expect(existsSync(join(dir, "package.json"))).toBe(true)
    expect(existsSync(join(dir, ".env.example"))).toBe(true)
  })
})
