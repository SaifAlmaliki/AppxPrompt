import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

import { describe, expect, it } from "vitest"

const ROOT = path.resolve(__dirname, "../..")

// What the editor loads on demand: the class groups bring the whole section library with them.
const ON_DEMAND = ["lib/site-class-tokens.ts", "lib/site-element-source.ts", "lib/generated-site/sections.ts", "components/workspace/site/site-element-editor.tsx"]

/** The modules a file imports for their values, as the bundler follows them: no `import type`, no `import()`. */
function staticImports(file: string): string[] {
  const source = readFileSync(path.join(ROOT, file), "utf8")
  const found: string[] = []
  for (const match of source.matchAll(/^(?:import|export)\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/gm)) {
    const [, clause, specifier] = match
    if (/^type\s/.test(clause)) continue
    const named = clause.match(/^\{([\s\S]*)\}$/)
    if (named && named[1].split(",").every((part) => !part.trim() || /^type\s/.test(part.trim()))) continue
    found.push(specifier)
  }
  for (const match of source.matchAll(/^import\s+["']([^"']+)["']/gm)) found.push(match[1])
  return found
}

function resolve(from: string, specifier: string): string | null {
  let base: string
  if (specifier.startsWith("@/")) base = specifier.slice(2)
  else if (specifier.startsWith(".")) base = path.posix.join(path.posix.dirname(from), specifier)
  else return null
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (/\.(ts|tsx)$/.test(candidate) && existsSync(path.join(ROOT, candidate))) return candidate
  }
  return null
}

function reachable(entry: string): Set<string> {
  const seen = new Set<string>()
  const queue = [entry]
  while (queue.length > 0) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const specifier of staticImports(file)) {
      const next = resolve(file, specifier)
      if (next) queue.push(next)
    }
  }
  return seen
}

describe("the website workspace's bundle", () => {
  it("reaches the editor's heavy modules only through a dynamic import", () => {
    const graph = reachable("components/workspace/site/site-workspace.tsx")
    expect(graph.has("hooks/use-site-inline-editor.ts")).toBe(true)
    expect(graph.has("components/workspace/site/site-preview.tsx")).toBe(true)
    expect(ON_DEMAND.filter((file) => graph.has(file))).toEqual([])
  })

  it("loads the editor with next/dynamic, and the parser with import()", () => {
    const workspace = readFileSync(path.join(ROOT, "components/workspace/site/site-workspace.tsx"), "utf8")
    expect(workspace).toContain('dynamic(() => import("@/components/workspace/site/site-element-editor"), { ssr: false })')
    const hook = readFileSync(path.join(ROOT, "hooks/use-site-inline-editor.ts"), "utf8")
    expect(hook).toContain('await import("@/lib/site-element-source")')
    expect(hook).toContain('await import("@/lib/site-class-tokens")')
  })

  it("follows value imports and skips type-only ones", () => {
    // The editor itself does pull the class groups in, which the walk has to see.
    expect(reachable("components/workspace/site/site-element-editor.tsx").has("lib/site-class-tokens.ts")).toBe(true)
    expect(reachable("lib/site-edit-state.ts").has("lib/site-element-source.ts")).toBe(false)
  })
})

describe("the website editor's wiring", () => {
  it("keeps the preview's sandbox, and only posts to the frame from the owner's editor", () => {
    const preview = readFileSync(path.join(ROOT, "components/workspace/site/site-preview.tsx"), "utf8")
    expect(preview).toContain('sandbox="allow-scripts allow-same-origin allow-forms allow-popups"')
    expect(preview).toContain("const owner = editor && !editor.readOnly ? editor : null")
    expect(preview).toContain("useSiteInspector(frameRef, owner ? url : null")
    expect(preview).toContain("aria-pressed={editing}")
    // edit-mode only after ready, and again on each ready.
    expect(preview).toMatch(/if \(ready\) post\(\{ type: "edit-mode", enabled: editing \}\)\r?\n {2}\}, \[editing, post, ready, readyCount\]\)/)
  })

  it("hears the frame only at the preview's origin and window, and posts only to that origin", () => {
    const inspector = readFileSync(path.join(ROOT, "hooks/use-site-inspector.ts"), "utf8")
    expect(inspector).toContain("acceptFromFrame(event, { origin, window: frame.current?.contentWindow ?? null })")
    expect(inspector).toContain("target.postMessage({ ...message, channel: INSPECTOR_CHANNEL }, origin)")
    expect(inspector).not.toContain('"*"')
  })

  it("sends a path the frame claims only in a query string or a JSON body", () => {
    const hook = readFileSync(path.join(ROOT, "hooks/use-site-inline-editor.ts"), "utf8")
    expect(hook).toContain("site-files?${new URLSearchParams({ path })}")
    expect(hook).not.toMatch(/site-files\/\$\{/)
    expect(hook).toContain("JSON.stringify({ path, code: save.code, previous: save.previous })")
    expect(hook).toContain("JSON.stringify({ path })")
  })
})
