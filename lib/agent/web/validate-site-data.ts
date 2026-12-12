// Checks a website file against the data rules the web agents are taught (data-rules.ts): signed-in pages wrapped in
// SignedInOnly, admin files reading only through the admin hook, the server key kept inside server/data.ts, pages
// reading only shared collections as the app, and no uploads yet. Server only.

import { parse } from "@babel/parser"

import {
  ADMIN_COMPONENT_FEATURE,
  ADMIN_HOOK_MODULE,
  SERVER_DATA_MODULE,
  SIGNED_IN_ONLY_MODULE,
  SITE_UPLOADS_LATER,
} from "@/lib/agent/web/data-rules"
import type { SiteFile } from "@/lib/generated-site/files"
import { GENERATED_SITE_PATHS } from "@/lib/generated-site/site-files"
import { SERVER_KEY_HEADER, SERVER_KEY_NAME, SERVER_MODE_HEADER } from "@/lib/services/protocol"
import { pageFilePath, ROUTE_GROUPS, type SitePlan } from "@/lib/site-protocol"

// Babel's node types are large and we only touch a few fields of them.
type Node = { type: string; [key: string]: any }

export const SIGNED_IN_ONLY_PROBLEM = `This page is for signed-in customers. Wrap its content in <SignedInOnly> from "${SIGNED_IN_ONLY_MODULE}".`
export const ADMIN_COLLECTION_PROBLEM = `Admin pages see every customer's records. Use useAdminCollection from "${ADMIN_HOOK_MODULE}" instead of useCollection.`
export const ADMIN_SERVER_DATA_PROBLEM = `Admin pages read data only through useAdminCollection from "${ADMIN_HOOK_MODULE}"; they can't import ${SERVER_DATA_MODULE}.`
export const ADMIN_HOOK_PROBLEM = "useAdminCollection is for admin pages only; other pages use useCollection."
export const SERVER_KEY_PROBLEM = `Reach the backend only through "${SERVER_DATA_MODULE}"; never use the server key directly.`
export const ADMIN_COMPONENT_PROBLEM = "Admin components show owner data; use them only on admin pages."

const ADMIN_FOLDERS = [`app/${ROUTE_GROUPS.admin}/`, `components/${ADMIN_COMPONENT_FEATURE}/`]
const ADMIN_COMPONENTS_MODULE = `@/components/${ADMIN_COMPONENT_FEATURE}/`

/** An admin page, or one of the admin's own components. */
const isAdminFile = (path: string) => ADMIN_FOLDERS.some((folder) => path.startsWith(folder))

const SKIPPED_KEYS: ReadonlySet<string> = new Set(["loc", "extra", "comments", "errors", "tokens", "leadingComments", "trailingComments", "innerComments"])

const isNode = (value: unknown): value is Node => Boolean(value) && typeof value === "object" && "type" in (value as object)

/** Every node, with its ancestors, nearest first. */
function walk(value: unknown, enter: (node: Node, ancestors: Node[]) => void, ancestors: Node[] = []): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, enter, ancestors)
    return
  }
  if (!isNode(value)) return
  enter(value, ancestors)
  const inner = [value, ...ancestors]
  for (const key of Object.keys(value)) if (!SKIPPED_KEYS.has(key)) walk(value[key], enter, inner)
}

function parseProgram(code: string): Node | null {
  try {
    return (parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] }) as unknown as Node).program
  } catch {
    return null
  }
}

/** "@/lib/backend/admin.ts" is "@/lib/backend/admin". */
const moduleName = (source: string) => source.replace(/\.tsx?$/, "")

/** The module every import, re-export, dynamic import and require of the program names. */
function importSources(program: Node): string[] {
  const sources: string[] = []
  walk(program, (node) => {
    if ((node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") && node.source) {
      sources.push(node.source.value)
    } else if (node.type === "ImportExpression" && node.source?.type === "StringLiteral") {
      sources.push(node.source.value)
    } else if (node.type === "CallExpression" && node.arguments[0]?.type === "StringLiteral") {
      const callee = node.callee
      if (callee.type === "Import" || (callee.type === "Identifier" && callee.name === "require")) sources.push(node.arguments[0].value)
    }
  })
  return sources
}

function usesName(program: Node, name: string): boolean {
  let found = false
  walk(program, (node) => {
    if ((node.type === "Identifier" || node.type === "JSXIdentifier") && node.name === name) found = true
  })
  return found
}

function hasUseServer(program: Node): boolean {
  let found = false
  walk(program, (node) => {
    if (node.type === "DirectiveLiteral" && node.value === "use server") found = true
  })
  return found
}

/** Whether the program renders `<SignedInOnly>` imported from the generated wrapper. */
function rendersSignedInOnly(program: Node): boolean {
  const locals = new Set<string>()
  walk(program, (node) => {
    if (node.type !== "ImportDeclaration" || moduleName(node.source.value) !== SIGNED_IN_ONLY_MODULE) return
    for (const specifier of node.specifiers) {
      const imported = specifier.imported
      const name = imported?.type === "StringLiteral" ? imported.value : imported?.name
      if (specifier.type === "ImportSpecifier" && name === "SignedInOnly") locals.add(specifier.local.name)
    }
  })
  let rendered = false
  walk(program, (node) => {
    if (node.type === "JSXOpeningElement" && node.name.type === "JSXIdentifier" && locals.has(node.name.name)) rendered = true
  })
  return rendered
}

function resolveSiteModule(source: string, files: Map<string, string>): string | null {
  if (!source.startsWith("@/")) return null
  const base = source.slice(2)
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((path) => files.has(path)) ?? null
}

/** The imports through which the program reaches "@/server/data" among the site's files, or null when it doesn't. */
function serverDataChain(program: Node, files: Map<string, string>, seen = new Set<string>()): string[] | null {
  for (const source of importSources(program)) {
    if (moduleName(source) === SERVER_DATA_MODULE) return [source]
    const path = resolveSiteModule(source, files)
    if (!path || seen.has(path) || GENERATED_SITE_PATHS(path)) continue
    seen.add(path)
    const inner = parseProgram(files.get(path) ?? "")
    const rest = inner && serverDataChain(inner, files, seen)
    if (rest) return [source, ...rest]
  }
  return null
}

const NAME_NOT_WRITTEN =
  "data.asApp() reads every visitor's records, so a page may only call data.asApp().collection(\"<name>\") with a shared collection's name written out, which the check can see."

/** The collection a `.collection(...)` call names, when it's written out. */
function collectionName(call: Node): string | null {
  const [first] = call.arguments
  if (first?.type === "StringLiteral") return first.value
  if (first?.type === "TemplateLiteral" && first.expressions.length === 0) return first.quasis[0].value.cooked ?? null
  return null
}

const isMember = (node: Node | undefined, name: string) =>
  (node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression") &&
  !node.computed &&
  node.property?.type === "Identifier" &&
  node.property.name === name

const isCall = (node: Node | undefined) => node?.type === "CallExpression" || node?.type === "OptionalCallExpression"

/** Skips the wrappers TypeScript and parentheses add around a value, nearest first. */
function outerOf(node: Node, ancestors: Node[]): { node: Node; ancestors: Node[] } {
  let current = node
  let rest = ancestors
  while (rest[0] && ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "ParenthesizedExpression", "AwaitExpression"].includes(rest[0].type)) {
    current = rest[0]
    rest = rest.slice(1)
  }
  return { node: current, ancestors: rest }
}

/** An identifier, string or no-expression template literal that names asApp. */
function isAsAppName(node: Node): boolean {
  if (node.type === "Identifier" || node.type === "StringLiteral") return (node.type === "Identifier" ? node.name : node.value) === "asApp"
  return node.type === "TemplateLiteral" && node.expressions.length === 0 && node.quasis[0]?.value.cooked === "asApp"
}

/** Whether this `asApp` is the property of a `<x>.asApp(...)` call's callee, the one shape the check follows. */
function isAsAppCallee(node: Node, ancestors: Node[]): boolean {
  const [member, call] = ancestors
  return node.type === "Identifier" && isMember(member, "asApp") && member.property === node && isCall(call) && call.callee === member
}

/**
 * The problems of reading collections as the app. A page or component may call `data.asApp()` only as
 * `data.asApp().collection("<shared name>")`, directly or through a const that holds `data.asApp()`.
 */
function appReadProblems(program: Node, plan: SitePlan): string[] {
  const shared = new Set((plan.collections ?? []).filter((collection) => collection.shared === true).map((collection) => collection.name))
  const problems = new Set<string>()
  const check = (call: Node) => {
    const name = collectionName(call)
    if (name === null) problems.add(NAME_NOT_WRITTEN)
    else if (!shared.has(name)) {
      problems.add(
        `data.asApp() reads every visitor's records, so a page may use it only for a shared collection such as services or prices, and "${name}" isn't shared. Show a visitor their own records with useCollection in a client component instead.`,
      )
    }
  }
  /** Checks what's done with a value holding `data.asApp()`: only `.collection(...)` can be checked. */
  const follow = (value: Node, ancestors: Node[]) => {
    const [parent, grandparent] = ancestors
    if (isMember(parent, "collection") && parent.object === value && isCall(grandparent) && grandparent.callee === parent) check(grandparent)
    else problems.add(NAME_NOT_WRITTEN)
  }

  const held = new Set<string>()
  const declarators = new Set<Node>()
  walk(program, (node, ancestors) => {
    // Any other way of naming asApp, such as `const { asApp } = data` or `data["asApp"]()`, can't be followed.
    if (isAsAppName(node) && !isAsAppCallee(node, ancestors)) {
      problems.add(NAME_NOT_WRITTEN)
      return
    }
    if (!isCall(node) || !isMember(node.callee, "asApp")) return
    const outer = outerOf(node, ancestors)
    const [parent] = outer.ancestors
    // An exported value is used by other files, out of this check's sight.
    const exported = outer.ancestors.slice(1, 3).some((ancestor) => ancestor.type === "ExportNamedDeclaration")
    if (parent?.type === "VariableDeclarator" && parent.init === outer.node && parent.id.type === "Identifier" && !exported) {
      held.add(parent.id.name)
      declarators.add(parent.id)
    } else follow(outer.node, outer.ancestors)
  })
  if (held.size > 0) {
    walk(program, (node, ancestors) => {
      if (node.type !== "Identifier" || !held.has(node.name) || declarators.has(node)) return
      const [parent] = ancestors
      // `{ app }` in an object or a property named like it isn't a use of the value.
      if (isMember(parent, node.name) && parent.property === node) return
      if (parent?.type === "ObjectProperty" && parent.key === node && !parent.shorthand) return
      follow(node, ancestors)
    })
  }
  return [...problems]
}

/** Whether the file is the planned page at `path` with signed-in access. */
function isSignedInPage(path: string, plan: SitePlan): boolean {
  return (plan.pages ?? []).some((page) => {
    if (page.access !== "signed-in") return false
    try {
      return pageFilePath(page) === path
    } catch {
      return false
    }
  })
}

/**
 * The data rules' problems with a file: `fatal` ones keep it from being saved, as they could show one customer's
 * records to another or put the server key in the browser; `style` ones get one rewrite.
 */
export function siteDataCheck(file: SiteFile, ctx: { plan: SitePlan; existing: SiteFile[] }): { fatal: string[]; style: string[] } {
  const fatal: string[] = []
  const style: string[] = []
  if (GENERATED_SITE_PATHS(file.path)) return { fatal, style }

  const code = file.content
  const lower = code.toLowerCase()
  if (code.includes(SERVER_KEY_NAME) || lower.includes(SERVER_MODE_HEADER) || lower.includes(SERVER_KEY_HEADER)) fatal.push(SERVER_KEY_PROBLEM)

  const program = parseProgram(code)
  // A file that doesn't parse is refused for that already; its other problems show once it parses.
  if (!program) return { fatal, style }

  const admin = isAdminFile(file.path)
  if (admin) {
    if (usesName(program, "useCollection")) fatal.push(ADMIN_COLLECTION_PROBLEM)
    const files = new Map(ctx.existing.map((existing) => [existing.path, existing.content]))
    const chain = serverDataChain(program, files)
    if (chain) fatal.push(chain.length > 1 ? `${ADMIN_SERVER_DATA_PROBLEM} It reaches it through ${chain.slice(0, -1).join(" → ")}.` : ADMIN_SERVER_DATA_PROBLEM)
    else if (hasUseServer(program)) fatal.push(ADMIN_SERVER_DATA_PROBLEM)
  } else {
    fatal.push(...appReadProblems(program, ctx.plan))
    const sources = importSources(program).map(moduleName)
    if (sources.includes(ADMIN_HOOK_MODULE)) style.push(ADMIN_HOOK_PROBLEM)
    if (sources.some((source) => source.startsWith(ADMIN_COMPONENTS_MODULE))) style.push(ADMIN_COMPONENT_PROBLEM)
  }
  if (usesName(program, "uploadFile")) fatal.push(SITE_UPLOADS_LATER)
  if (isSignedInPage(file.path, ctx.plan) && !rendersSignedInOnly(program)) style.push(SIGNED_IN_ONLY_PROBLEM)
  return { fatal, style }
}

/** Every data problem of a file, fatal first. */
export function siteDataProblems(file: SiteFile, ctx: { plan: SitePlan; existing: SiteFile[] }): string[] {
  const { fatal, style } = siteDataCheck(file, ctx)
  return [...fatal, ...style]
}
