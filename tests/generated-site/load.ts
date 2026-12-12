// Runs a generated site's TypeScript in a test: its own files resolve among `files`, packages only from `externals`.

import { transform } from "sucrase"

import type { SiteFile } from "@/lib/generated-site/files"

const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]

function dirname(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
}

function join(dir: string, relative: string): string {
  const segments = dir === "" ? [] : dir.split("/")
  for (const segment of relative.split("/")) {
    if (segment === "..") segments.pop()
    else if (segment !== ".") segments.push(segment)
  }
  return segments.join("/")
}

export function loadSiteModule(
  files: SiteFile[],
  path: string,
  externals: Record<string, unknown>,
  globals: Record<string, unknown> = {},
): Record<string, any> {
  const sources = new Map(files.map((file) => [file.path, file.content]))
  const cache = new Map<string, { exports: Record<string, any> }>()
  const globalNames = Object.keys(globals)

  function resolve(from: string, specifier: string): string | null {
    const base = specifier.startsWith("@/")
      ? specifier.slice(2)
      : specifier.startsWith("./") || specifier.startsWith("../")
        ? join(dirname(from), specifier)
        : null
    if (base === null) return null
    for (const extension of EXTENSIONS) if (sources.has(base + extension)) return base + extension
    throw new Error(`${from} imports ${specifier}, which isn't one of the files`)
  }

  function run(file: string): Record<string, any> {
    const cached = cache.get(file)
    if (cached) return cached.exports
    const source = sources.get(file)
    if (source === undefined) throw new Error(`No ${file}`)
    const module = { exports: {} as Record<string, any> }
    cache.set(file, module)
    const compiled = transform(source, {
      transforms: ["typescript", "imports", "jsx"],
      jsxRuntime: "automatic",
      production: true,
      filePath: file,
    }).code
    const require = (specifier: string) => {
      // An external named exactly stands in for that module, even one of the site's own `@/` paths.
      if (Object.hasOwn(externals, specifier)) return externals[specifier]
      const local = resolve(file, specifier)
      if (local !== null) return run(local)
      if (!Object.hasOwn(externals, specifier)) throw new Error(`Unexpected require ${specifier} in ${file}`)
      return externals[specifier]
    }
    new Function("require", "module", "exports", ...globalNames, compiled)(
      require,
      module,
      module.exports,
      ...globalNames.map((name) => globals[name]),
    )
    return module.exports
  }

  return run(path)
}
