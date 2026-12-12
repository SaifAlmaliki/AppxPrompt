// The files a published website is built from: the site template with the project's files on top, minus everything
// only the preview uses, with fresh hosts and, on Free, the "Made with AppxPrompt" badge. Server only.

import path from "node:path"

import { parse } from "@babel/parser"

import { BADGE_PATH, BADGE_TEXT, mentionsBadge } from "@/lib/generated-site/badge-marks"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteAppOrigin, siteHostsFile } from "@/lib/generated-site/generate/server"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import { isStamped } from "@/lib/generated-site/stamp-marks"
import { isTemplateLeftover, siteTemplateFiles } from "@/lib/generated-site/template-files"
import type { SitePlan } from "@/lib/site-protocol"

export { BADGE_PATH, BADGE_TEXT }

/** Stand-ins for preview-only modules that production code imports. None: production code lives outside appx/. */
export const PUBLISH_STUBS: Record<string, string> = {}

const LAYOUT_PATH = "app/layout.tsx"
const HOSTS_PATH = "lib/site-hosts.json"
const BADGE_ORIGIN = "https://appxprompt.com"
const BADGE_IMPORT = 'import { AppxBadge } from "@/components/appx-badge";\n'

/** The preview gate and the inspector's dev-only loader. */
const PREVIEW_FILES: ReadonlySet<string> = new Set(["proxy.ts", "instrumentation-client.ts"])

/** Top-level folders a published site never holds: the preview's code, and the template's own CI (an export adds its own). */
const PREVIEW_FOLDERS = ["appx/", ".github/"]

export type PublishBundleReason = "preview-import" | "stamp" | "no-body" | "loopback-host" | "badge-tamper"

export class PublishBundleError extends Error {
  reason: PublishBundleReason
  path: string

  constructor(reason: PublishBundleReason, path: string, detail: string) {
    super(`Can't publish ${path} (${reason}): ${detail}`)
    this.name = "PublishBundleError"
    this.reason = reason
    this.path = path
  }
}

/** Whether a template or project file ships with a published site. */
export function isPublishedPath(file: string): boolean {
  if (PREVIEW_FILES.has(file) || PREVIEW_FOLDERS.some((folder) => file.startsWith(folder))) return false
  return !isTemplateLeftover(file)
}

const CODE = /\.(?:ts|tsx|js|jsx|mjs)$/

// Babel's node types are large and we only touch a few fields of them.
type Node = { type: string; start: number; end: number; [key: string]: any }

const SKIPPED_KEYS: ReadonlySet<string> = new Set(["loc", "extra", "comments", "errors", "tokens", "leadingComments", "trailingComments", "innerComments"])

function walk(value: unknown, enter: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, enter)
    return
  }
  if (!value || typeof value !== "object" || typeof (value as Node).type !== "string") return
  enter(value as Node)
  for (const key of Object.keys(value)) if (!SKIPPED_KEYS.has(key)) walk((value as Node)[key], enter)
}

/** The file's program, or null when it doesn't parse. `recover` reads past the errors it can. */
function parseCode(file: string, code: string, recover = false): Node | null {
  try {
    const plugins: ("jsx" | "typescript")[] = file.endsWith(".ts") ? ["typescript"] : ["jsx", "typescript"]
    return parse(code, { sourceType: "module", plugins, errorRecovery: recover }).program as unknown as Node
  } catch {
    return null
  }
}

const stringValue = (node: Node | undefined) => (node?.type === "StringLiteral" ? (node.value as string) : undefined)

// A file babel can't read still has its specifiers found, by their look.
const SPECIFIER_PATTERNS = [
  /\b(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g,
]

/** Every module `code` imports or re-exports, statically or not. */
function specifiers(file: string, code: string): string[] {
  const program = parseCode(file, code, true)
  if (!program) return SPECIFIER_PATTERNS.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1]))
  const found: string[] = []
  const add = (value: string | undefined) => {
    if (value !== undefined) found.push(value)
  }
  walk(program, (node) => {
    switch (node.type) {
      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "ExportNamedDeclaration":
        add(stringValue(node.source))
        break
      case "ImportExpression":
        add(stringValue(node.source))
        break
      case "CallExpression":
        if (node.callee?.type === "Import" || (node.callee?.type === "Identifier" && node.callee.name === "require")) add(stringValue(node.arguments?.[0]))
        break
      case "TSImportType":
        add(stringValue(node.argument?.type === "TSLiteralType" ? node.argument.literal : node.argument))
        break
      case "TSExternalModuleReference":
        add(stringValue(node.expression))
        break
    }
  })
  return found
}

/** The site path a specifier names (`@/a/b` is `a/b`), or null for a package or anything outside the site. */
function resolveSpecifier(file: string, specifier: string): string | null {
  let resolved: string
  if (specifier.startsWith("@/")) resolved = path.posix.normalize(specifier.slice(2))
  else if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..")
    resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))
  else return null
  resolved = resolved.replace(/\/+$/, "")
  return resolved === ".." || resolved.startsWith("../") ? null : resolved
}

const isPreviewModule = (resolved: string) =>
  resolved === "appx" || resolved.startsWith("appx/") || resolved === "proxy" || resolved === "proxy.ts"

function badgeFile(plan: SitePlan, origin: string): SiteFile {
  const locale = plan.locale === "ar" ? "ar" : "en"
  const href = JSON.stringify(`${origin}/?ref=badge`)
  const content = `export function AppxBadge() {
  return (
    <a
      href=${href}
      target="_blank"
      rel="noopener"
      lang=${JSON.stringify(locale)}
      dir=${JSON.stringify(locale === "ar" ? "rtl" : "ltr")}
      style={{
        position: "fixed",
        insetBlockEnd: 16,
        insetInlineEnd: 16,
        zIndex: 2147483000,
        minHeight: 28,
        padding: "6px 12px",
        borderRadius: 999,
        background: "#111",
        color: "#fff",
        font: "500 12px/1.2 system-ui, sans-serif",
        textDecoration: "none",
      }}
    >
      {${JSON.stringify(BADGE_TEXT[locale])}}
    </a>
  );
}
`
  return { path: BADGE_PATH, content }
}

/** Where a line inserted after `end` starts: the next line, or a new one at the end of the file. */
function lineAfter(code: string, end: number): { at: number; prefix: string } {
  const newline = code.indexOf("\n", end)
  return newline === -1 ? { at: code.length, prefix: "\n" } : { at: newline + 1, prefix: "" }
}

/** The layout with the badge rendered last in its one `<body>`, and imported after its imports. */
function injectBadge(layout: string): string {
  const program = parseCode(LAYOUT_PATH, layout)
  if (!program) throw new PublishBundleError("no-body", LAYOUT_PATH, "the layout doesn't parse")
  const bodies: Node[] = []
  walk(program, (node) => {
    if (node.type === "JSXElement" && node.openingElement?.name?.type === "JSXIdentifier" && node.openingElement.name.name === "body") bodies.push(node)
  })
  if (bodies.length !== 1 || !bodies[0].closingElement)
    throw new PublishBundleError("no-body", LAYOUT_PATH, `the layout needs exactly one <body>…</body>, and has ${bodies.length}`)
  const imports = (program.body as Node[]).filter((node) => node.type === "ImportDeclaration")
  const directives = (program.directives as Node[] | undefined) ?? []
  const after = imports.at(-1) ?? directives.at(-1)
  const line = after ? lineAfter(layout, after.end) : { at: 0, prefix: "" }
  const splices = [
    { at: bodies[0].closingElement.start as number, text: "<AppxBadge />" },
    { at: line.at, text: line.prefix + BADGE_IMPORT },
  ].sort((a, b) => b.at - a.at)
  return splices.reduce((code, splice) => code.slice(0, splice.at) + splice.text + code.slice(splice.at), layout)
}

const LOOPBACK_HOST = /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1?\]|0\.0\.0\.0)$/i

/** Whether a hosts entry (an origin, or an image host) is plain http or names this machine. */
function isLoopback(entry: string): boolean {
  let url: URL
  try {
    url = new URL(entry.includes("://") ? entry : `https://${entry}`)
  } catch {
    return true
  }
  return url.protocol !== "https:" || LOOPBACK_HOST.test(url.hostname)
}

/** lib/site-hosts.json from the current env, refusing anything a local AppxPrompt would have written. */
function publishedHosts(plan: SitePlan): SiteFile {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (configured && (!siteAppOrigin() || isLoopback(siteAppOrigin()!)))
    throw new PublishBundleError("loopback-host", HOSTS_PATH, "NEXT_PUBLIC_APP_URL has to be AppxPrompt's public https address to publish")
  const content = siteHostsFile(plan.backend, { publish: true })
  const hosts = JSON.parse(content) as Record<string, string[]>
  for (const list of ["frameAncestors", "connect", "images"]) {
    const local = hosts[list]?.find(isLoopback)
    if (local) throw new PublishBundleError("loopback-host", HOSTS_PATH, `${local} in ${list} is this machine or plain http`)
  }
  return { path: HOSTS_PATH, content }
}

const byPath = (a: SiteFile, b: SiteFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/**
 * The files to deploy for a website, sorted by path: `files` (the project's own) over the template, with a built
 * site's generated files rewritten from its plan, nothing preview-only, fresh hosts and, when `badge`, the badge.
 * Throws a PublishBundleError rather than ship preview code, stamps, loopback hosts or code that touches the badge.
 * `template` is for tests.
 */
export function publishFiles(plan: SitePlan, files: SiteFile[], opts: { badge: boolean; template?: SiteFile[] }): SiteFile[] {
  const merged = new Map<string, string>()
  for (const file of opts.template ?? siteTemplateFiles()) merged.set(file.path, file.content)
  for (const file of files) merged.set(file.path, file.content)
  // A stored generated file may come from an older plan or env, such as a local AppxPrompt's address.
  if (plan.buildSteps?.shell) for (const file of generatedSiteFiles(plan)) merged.set(file.path, file.content)

  for (const file of [...merged.keys()]) if (!isPublishedPath(file) || file === BADGE_PATH) merged.delete(file)
  for (const [file, content] of Object.entries(PUBLISH_STUBS)) merged.set(file, content)

  for (const [file, content] of merged) {
    if (mentionsBadge(content)) throw new PublishBundleError("badge-tamper", file, "only publishing may add or style the AppxPrompt badge")
  }
  for (const [file, content] of merged) {
    if (CODE.test(file) && isStamped(content)) throw new PublishBundleError("stamp", file, "it has the preview's data-af-* source stamps")
  }
  for (const [file, content] of merged) {
    if (!CODE.test(file)) continue
    for (const specifier of specifiers(file, content)) {
      const resolved = resolveSpecifier(file, specifier)
      if (resolved && isPreviewModule(resolved)) throw new PublishBundleError("preview-import", file, `it imports ${specifier}, which only the preview has`)
    }
  }

  if (opts.badge) {
    const layout = merged.get(LAYOUT_PATH)
    if (layout === undefined) throw new PublishBundleError("no-body", LAYOUT_PATH, "the site has no root layout")
    merged.set(LAYOUT_PATH, injectBadge(layout))
    const badge = badgeFile(plan, siteAppOrigin() ?? BADGE_ORIGIN)
    merged.set(badge.path, badge.content)
  }
  const hosts = publishedHosts(plan)
  merged.set(hosts.path, hosts.content)

  return [...merged].map(([file, content]) => ({ path: file, content })).sort(byPath)
}
