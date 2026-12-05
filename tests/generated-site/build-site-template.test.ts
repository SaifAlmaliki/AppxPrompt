// scripts/build-site-template.mjs snapshots whatever is in site-template/, so it must refuse while the sample site
// (scripts/sample-site.mjs write) is still written into it. The script resolves site-template/ from its working
// folder, so these runs use a throwaway one and never touch the real template.

import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterAll, describe, expect, it } from "vitest"

const SCRIPT = resolve("scripts/build-site-template.mjs")
const dir = mkdtempSync(join(tmpdir(), "appx-build-template-"))
mkdirSync(join(dir, "site-template"))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

function runScript() {
  const env = { ...process.env }
  for (const name of ["VERCEL_TEAM_ID", "VERCEL_PROJECT_ID", "VERCEL_TOKEN"]) delete env[name]
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: dir, env, encoding: "utf8", timeout: 60_000 })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

describe("scripts/build-site-template.mjs", () => {
  it("refuses to snapshot while the sample site is written into the template", { timeout: 60_000 }, () => {
    writeFileSync(join(dir, "site-template", ".sample-files.json"), '{"files":[],"dirs":[]}\n')
    try {
      const { status, output } = runScript()
      expect(status).toBe(1)
      expect(output).toContain("node scripts/sample-site.mjs clean")
      expect(output).not.toContain("VERCEL_TOKEN")
    } finally {
      rmSync(join(dir, "site-template", ".sample-files.json"))
    }
  })

  it("gets past that check once the sample is cleaned", { timeout: 60_000 }, () => {
    const { status, output } = runScript()
    expect(status).toBe(1)
    expect(output).not.toContain("node scripts/sample-site.mjs clean")
    expect(output).toContain("VERCEL_TOKEN")
  })
})
