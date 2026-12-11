// Stamps a website's JSX with where each element is written, on its way into the preview VM and only there, so a
// click in the preview maps back to a source line. Server only: the site runner is its one caller.

import { parse } from "@babel/parser"

import type { SiteFile } from "@/lib/generated-site/files"
import { GENERATED_SITE_PATHS } from "@/lib/generated-site/site-files"
import { STAMP_ATTRIBUTE, VERSION_ATTRIBUTE } from "@/lib/generated-site/stamp-marks"
import { sourceVersion } from "@/lib/site-inspector-protocol"

export { isStamped, STAMP_ATTRIBUTE, VERSION_ATTRIBUTE } from "@/lib/generated-site/stamp-marks"

// Babel's node types are large and only a few fields are read.
type Node = { type: string; start: number; end: number; loc: { start: { line: number } }; [key: string]: any }

/** Components that take no props of their own, or warn on unknown ones. */
const UNSTAMPED: ReadonlySet<string> = new Set([
  "Fragment",
  "React.Fragment",
  "Suspense",
  "React.Suspense",
  "StrictMode",
  "React.StrictMode",
])

/** A path a JSX string attribute holds as it is: no quote, no HTML entity, no backslash (which unstampText relies on). */
const STAMPABLE_PATH = /^[^"&\\<>{}\n\r]+$/

function jsxName(name: Node): string | null {
  if (name.type === "JSXIdentifier") return String(name.name)
  if (name.type === "JSXMemberExpression") {
    const object = jsxName(name.object)
    return object === null ? null : `${object}.${name.property.name}`
  }
  return null
}

/** As lib/element-source.ts's tagName: <motion.div> is named after its last part. */
function tagName(name: Node): string {
  return String(name.type === "JSXMemberExpression" ? name.property.name : name.name)
}

function elementsOf(ast: Node): Node[] {
  const elements: Node[] = []
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!value || typeof value !== "object" || !("type" in value)) return
    const node = value as Node
    if (node.type === "JSXElement") elements.push(node)
    for (const key of Object.keys(node)) {
      if (key !== "loc" && key !== "extra" && key !== "comments" && key !== "errors" && key !== "tokens") visit(node[key])
    }
  }
  visit(ast.program)
  return elements
}

/**
 * `code` with ` data-af-source="<path>:<line>:<tag>" data-af-version="<sourceVersion(code)>"` right after each
 * element's tag name (and type arguments), on the same line, so no line moves. Code that doesn't parse is returned
 * as it is.
 */
export function stampSource(path: string, code: string): string {
  if (!STAMPABLE_PATH.test(path)) return code
  let ast: Node
  try {
    ast = parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] }) as unknown as Node
  } catch {
    return code
  }
  const version = sourceVersion(code)
  const inserts: { at: number; text: string }[] = []
  for (const element of elementsOf(ast)) {
    const opening = element.openingElement
    const name = jsxName(opening.name)
    if (name === null || UNSTAMPED.has(name)) continue
    const tag = tagName(opening.name)
    if (!/^\w+$/.test(tag)) continue
    const at = opening.typeArguments?.end ?? opening.typeParameters?.end ?? opening.name.end
    const line = element.loc.start.line
    inserts.push({ at, text: ` ${STAMP_ATTRIBUTE}="${path}:${line}:${tag}" ${VERSION_ATTRIBUTE}="${version}"` })
  }
  // From the end backwards, so each offset still points into the original code.
  let out = code
  for (const insert of inserts.sort((a, b) => b.at - a.at)) out = out.slice(0, insert.at) + insert.text + out.slice(insert.at)
  return out
}

/** The files as the preview VM gets them: the .tsx files that aren't generated stamped, the rest as they are. */
export function previewSiteFiles(files: SiteFile[]): SiteFile[] {
  return files.map((file) =>
    file.path.endsWith(".tsx") && !GENERATED_SITE_PATHS(file.path) ? { path: file.path, content: stampSource(file.path, file.content) } : file,
  )
}
