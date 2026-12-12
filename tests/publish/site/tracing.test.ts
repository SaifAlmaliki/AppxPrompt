import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { isTemplateLeftover } from "@/lib/generated-site/template-files"
import { isPublishedPath } from "@/lib/publish/site/bundle"

function git(args: string[]): string[] | null {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter(Boolean)
  } catch {
    return null
  }
}

/** The globs next.config.ts ships with the site publish route. */
function publishIncludes(): string[] {
  const config = readFileSync("next.config.ts", "utf8")
  const includes = config.slice(config.indexOf("outputFileTracingIncludes"), config.indexOf("outputFileTracingExcludes"))
  const entry = includes.slice(includes.indexOf('"/api/jobs/site-publish"'))
  const list = entry.slice(entry.indexOf("["), entry.indexOf("]") + 1)
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1])
}

const tracked = git(["ls-files", "site-template"])

describe("the site publish route's file trace", () => {
  it("never globs the whole template or its root, which would ship its node_modules", () => {
    const globs = publishIncludes()
    expect(globs.length).toBeGreaterThan(0)
    for (const glob of globs) {
      expect(glob).not.toMatch(/^\.\/site-template\/(\*\*\/)?\*$/)
      expect(glob).not.toMatch(/[!@+]\(/)
    }
  })

  it.skipIf(!tracked)("covers every template file a published site is built from", () => {
    const globs = publishIncludes().map((glob) => glob.replace(/^\.\//, ""))
    const matches = (file: string) => globs.some((glob) => path.posix.matchesGlob(file, glob))
    const missed = tracked!
      .map((file) => file.slice("site-template/".length))
      .filter((file) => isPublishedPath(file) && !isTemplateLeftover(file) && !matches(`site-template/${file}`))
    expect(missed).toEqual([])
  })
})
