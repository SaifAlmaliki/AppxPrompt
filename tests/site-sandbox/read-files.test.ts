import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { isSafeSitePath, TEMPLATE_OWNED } from "@/lib/generated-site/files"
import { SITE_BUILD_LIMITS } from "@/lib/site-sandbox/runner"
import { READ_FILES_MAX_BYTES } from "@/site-template/appx/read-files.mjs"
import { isSafeSitePath as templateIsSafeSitePath } from "@/site-template/appx/site-path.mjs"

const APPX = path.resolve("site-template/appx")
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A site folder with the script in its appx/, and a folder outside it holding a secret. */
function site() {
  const root = mkdtempSync(path.join(tmpdir(), "appx-read-files-"))
  dirs.push(root)
  const siteDir = path.join(root, "site")
  const outside = path.join(root, "outside")
  for (const dir of ["appx", "app/about", "components", "lib"]) mkdirSync(path.join(siteDir, dir), { recursive: true })
  mkdirSync(outside)
  for (const file of ["read-files.mjs", "site-path.mjs", "package.json"]) copyFileSync(path.join(APPX, file), path.join(siteDir, "appx", file))
  writeFileSync(path.join(outside, "secret.ts"), "SECRET")
  writeFileSync(path.join(root, "secret.ts"), "SECRET")
  writeFileSync(path.join(siteDir, "app/page.tsx"), "export default function Page() {}\n")
  writeFileSync(path.join(siteDir, "app/about/page.tsx"), "عن\n")
  writeFileSync(path.join(siteDir, "appx/launcher.ts"), "TEMPLATE")
  return { siteDir, outside }
}

function readFiles(siteDir: string, paths: string[]) {
  const stdout = execFileSync(process.execPath, ["appx/read-files.mjs", ...paths], { cwd: siteDir, encoding: "utf8" })
  return { stdout, files: JSON.parse(stdout) as Record<string, string> }
}

describe("appx/read-files.mjs", () => {
  it("prints the safe paths that exist, as JSON", () => {
    const { siteDir } = site()
    expect(readFiles(siteDir, ["app/page.tsx", "app/about/page.tsx", "app/missing.tsx"]).files).toEqual({
      "app/page.tsx": "export default function Page() {}\n",
      "app/about/page.tsx": "عن\n",
    })
  })

  it("reads relative to the site, whatever the working directory", () => {
    const { siteDir } = site()
    const stdout = execFileSync(process.execPath, [path.join(siteDir, "appx/read-files.mjs"), "app/page.tsx"], {
      cwd: path.dirname(siteDir),
      encoding: "utf8",
    })
    expect(Object.keys(JSON.parse(stdout))).toEqual(["app/page.tsx"])
  })

  it("refuses .., absolute and template paths", () => {
    const { siteDir } = site()
    const refused = [
      "../secret.ts",
      "app/../../secret.ts",
      "app/../app/page.tsx",
      path.join(path.dirname(siteDir), "secret.ts"),
      "/etc/passwd",
      "appx/launcher.ts",
      "node_modules/next/index.ts",
      "app\\page.tsx",
      "./app/page.tsx",
      "",
    ]
    expect(readFiles(siteDir, refused).files).toEqual({})
  })

  it("does not follow a link out of the site", () => {
    const { siteDir, outside } = site()
    symlinkSync(outside, path.join(siteDir, "lib/linked"), "junction")
    expect(readFiles(siteDir, ["lib/linked/secret.ts"]).files).toEqual({})
    let fileLink = false
    try {
      symlinkSync(path.join(outside, "secret.ts"), path.join(siteDir, "lib/evil.ts"), "file")
      fileLink = true
    } catch {
      // Windows without the symlink privilege: the junction above covers it.
    }
    if (fileLink) expect(readFiles(siteDir, ["lib/evil.ts"]).files).toEqual({})
  })

  it("does not follow a safe-looking link to a file inside the site that isn't one of its own", () => {
    const { siteDir } = site()
    mkdirSync(path.join(siteDir, "node_modules/pkg"), { recursive: true })
    writeFileSync(path.join(siteDir, "node_modules/pkg/index.ts"), "MODULE")
    mkdirSync(path.join(siteDir, ".env-files"))
    writeFileSync(path.join(siteDir, ".env-files/keys.ts"), "SECRET")
    writeFileSync(path.join(siteDir, ".env.local"), "SECRET=1")
    writeFileSync(path.join(siteDir, "top.ts"), "TOP")
    symlinkSync(path.join(siteDir, "node_modules/pkg"), path.join(siteDir, "lib/pkg"), "junction")
    symlinkSync(path.join(siteDir, ".env-files"), path.join(siteDir, "lib/env"), "junction")
    symlinkSync(siteDir, path.join(siteDir, "lib/root"), "junction")
    symlinkSync(path.join(siteDir, "appx"), path.join(siteDir, "lib/kit"), "junction")
    // An honest link within the site's own files still reads.
    symlinkSync(path.join(siteDir, "app/about"), path.join(siteDir, "components/about"), "junction")
    expect(
      readFiles(siteDir, ["lib/pkg/index.ts", "lib/env/keys.ts", "lib/root/top.ts", "lib/kit/launcher.ts", "components/about/page.tsx"])
        .files,
    ).toEqual({ "components/about/page.tsx": "عن\n" })
    let fileLink = false
    try {
      symlinkSync(path.join(siteDir, ".env.local"), path.join(siteDir, "lib/settings.ts"), "file")
      fileLink = true
    } catch {
      // Windows without the symlink privilege: the junctions above cover it.
    }
    if (fileLink) expect(readFiles(siteDir, ["lib/settings.ts"]).files).toEqual({})
  })

  it("skips a folder that looks like a file", () => {
    const { siteDir } = site()
    mkdirSync(path.join(siteDir, "components/folder.tsx"))
    expect(readFiles(siteDir, ["components/folder.tsx"]).files).toEqual({})
  })

  it("caps what it prints so exec keeps all of it, and names what it left out on stderr", () => {
    const { siteDir } = site()
    const paths = Array.from({ length: 12 }, (_, i) => `components/big-${i}.tsx`)
    for (const file of paths) writeFileSync(path.join(siteDir, file), "x".repeat(10_000))
    expect(READ_FILES_MAX_BYTES).toBeLessThanOrEqual(SITE_BUILD_LIMITS.maxOutputBytes)
    const result = execFileSync(process.execPath, ["appx/read-files.mjs", ...paths], { cwd: siteDir, encoding: "utf8", stdio: "pipe" })
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(READ_FILES_MAX_BYTES)
    const files = JSON.parse(result) as Record<string, string>
    expect(Object.keys(files).length).toBeGreaterThan(0)
    expect(Object.keys(files).length).toBeLessThan(paths.length)
  })
})

describe("the template's copy of isSafeSitePath", () => {
  it("answers as AppxPrompt's does", () => {
    const samples = [
      "app/page.tsx",
      "app/(marketing)/services/page.tsx",
      "components/booking/booking-form.tsx",
      "lib/site-hosts.json",
      "public/logo.svg",
      "data/x.md",
      "server/http.ts",
      "page.tsx",
      "app/page.js",
      "app//page.tsx",
      "app/.hidden.tsx",
      "app/../page.tsx",
      "/app/page.tsx",
      "app\\page.tsx",
      "app/pa\u200bge.tsx",
      "app/page\u0000.tsx",
      "app/node_modules/x.ts",
      "other/page.tsx",
      `app/${"a".repeat(200)}.tsx`,
      ...TEMPLATE_OWNED.map((owned) => (owned.endsWith("/") ? `${owned}x.ts` : owned)),
      "components/ui/button.tsx",
      "components/sections/hero.tsx",
      "lib/utils.ts",
      "lib/security-headers.ts",
    ]
    for (const sample of samples) expect([sample, templateIsSafeSitePath(sample)]).toEqual([sample, isSafeSitePath(sample)])
  })
})
