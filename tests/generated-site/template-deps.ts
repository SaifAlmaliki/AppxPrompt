// Some root tests use the site template's own packages (its Next, TypeScript and Tailwind), which live in
// site-template/node_modules. They fail, never skip, when those aren't installed.

import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"

const TEMPLATE = resolve("site-template")
const INSTALL = "run npm ci --prefix site-template first"

/** The absolute path of `path` inside site-template/node_modules, which must exist. */
export function templateDependency(path: string): string {
  const full = join(TEMPLATE, "node_modules", path)
  if (!existsSync(full)) throw new Error(`${full} not found: ${INSTALL}`)
  return full
}

const fromTemplate = createRequire(join(TEMPLATE, "package.json"))
const TEMPLATE_PACKAGES = join(TEMPLATE, "node_modules")

/** Resolves a package from site-template/node_modules only (never the root's), failing with the install instruction. */
export const templateRequire = {
  resolve(specifier: string): string {
    let path: string | null = null
    try {
      path = fromTemplate.resolve(specifier)
    } catch {}
    if (path === null || !resolve(path).startsWith(TEMPLATE_PACKAGES))
      throw new Error(`${specifier} not found in site-template/node_modules: ${INSTALL}`)
    return path
  },
}
