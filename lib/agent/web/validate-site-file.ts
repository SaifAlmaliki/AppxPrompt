// Checks a file the website builders write (a page, or one of the site's own components) before it's saved. A fatal
// problem means the file is never saved; a style problem gets one rewrite, then goes on to the design review. Every
// problem says what to write instead, and the rules match what lib/agent/web/instructions.ts teaches. Server only.

import { parse } from "@babel/parser"

import { BANNED_PHRASES } from "@/lib/agent/web/content-rules"
import { siteDataCheck } from "@/lib/agent/web/validate-site-data"
import { mentionsBadge } from "@/lib/generated-site/badge-marks"
import { isSafeSitePath, isTemplateOwned, type SiteFile } from "@/lib/generated-site/files"
import { isAllowedSiteImport, SITE_ALLOWED_PACKAGES, SITE_TOOLING_PACKAGES } from "@/lib/generated-site/packages"
import { SECTION_LIBRARY, SITE_SECTION_FILES, SITE_TEMPLATE_EXPORTS, SITE_UI_KIT_FILES, UI_KIT } from "@/lib/generated-site/sections"
import { GENERATED_SITE_PATHS, generatedSiteFiles } from "@/lib/generated-site/site-files"
import { isStamped } from "@/lib/generated-site/stamp-marks"
import { bannedLookProblems, literalColorProblems, MAX_FIXED_WIDTH, physicalClassProblems } from "@/lib/generated-site/token-check"
import { type PlannedPage, pageFilePath, type SiteComponent, type SitePlan, siteComponentPath } from "@/lib/site-protocol"

// Babel's node types are large and we only touch a few fields of them.
type Node = { type: string; start: number; end: number; loc: { start: { line: number } }; [key: string]: any }

export type SiteFileKind = "page" | "component"

export type SiteFileContext = { plan: SitePlan; existing: SiteFile[] }

const SKIPPED_KEYS: ReadonlySet<string> = new Set(["loc", "extra", "comments", "errors", "tokens", "leadingComments", "trailingComments", "innerComments"])

const isNode = (value: unknown): value is Node => Boolean(value) && typeof value === "object" && "type" in (value as object)

function walk(value: unknown, enter: (node: Node, parent: Node | null) => void, parent: Node | null = null): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, enter, parent)
    return
  }
  if (!isNode(value)) return
  enter(value, parent)
  for (const key of Object.keys(value)) if (!SKIPPED_KEYS.has(key)) walk(value[key], enter, value)
}

const lineOf = (node: Node) => node.loc.start.line

// ---- Paths ----

function filePathOf(page: PlannedPage): string | null {
  try {
    return pageFilePath(page)
  } catch {
    return null
  }
}

function plannedPage(path: string, plan: SitePlan): PlannedPage | undefined {
  return (plan.pages ?? []).find((page) => filePathOf(page) === path)
}

function plannedComponent(path: string, plan: SitePlan): SiteComponent | undefined {
  return (plan.components ?? []).find((component) => siteComponentPath(component) === path)
}

/** Whether the path is one of the plan's pages or components, which are the only files the agent writes. */
export function siteFileKind(path: string, plan: SitePlan): SiteFileKind | null {
  if (!isSafeSitePath(path) || GENERATED_SITE_PATHS(path)) return null
  if (plannedPage(path, plan)) return "page"
  if (plannedComponent(path, plan)) return "component"
  return null
}

/** Whether a whole-tree token scan reads the file. The generated data files hold copy and sample records, not classes. */
export function scannedForTokens(path: string): boolean {
  return !(path === "lib/site-config.ts" || path.startsWith("lib/backend/seed") || path.startsWith("lib/schemas/"))
}

/** The npm package an import names: "next/link" is "next", "@radix-ui/react-slot/x" is "@radix-ui/react-slot". */
export function packageOf(source: string): string {
  const parts = source.split("/")
  return source.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]
}

const ONLY_YOURS = "so write only the page or component you're asked for"

function pathProblem(path: string, plan: SitePlan): string | null {
  if (isTemplateOwned(path)) return `You can't edit ${path}: it's part of the site template, ${ONLY_YOURS}.`
  if (GENERATED_SITE_PATHS(path)) return `You can't edit ${path}: it's generated from the plan, ${ONLY_YOURS}.`
  if (siteFileKind(path, plan) === null) return `You can't write ${path}: it isn't one of the plan's pages or components, ${ONLY_YOURS}.`
  return null
}

// ---- Imports ----

/** One name an import takes: `default`, a named export, or the whole module (`*`). */
type ImportedName = { imported: string; local: string }

type Import = { source: string; line: number; typeOnly: boolean; names: ImportedName[] }

function importedNames(node: Node): ImportedName[] {
  if (node.type === "ExportAllDeclaration") return []
  return (node.specifiers ?? []).map((specifier: Node): ImportedName => {
    const local = specifier.local?.name ?? ""
    if (specifier.type === "ImportDefaultSpecifier") return { imported: "default", local }
    if (specifier.type === "ImportNamespaceSpecifier" || specifier.type === "ExportNamespaceSpecifier") return { imported: "*", local }
    // `import { a as b }` takes `imported`; `export { a as b } from` takes `local`.
    const taken = specifier.type === "ImportSpecifier" ? specifier.imported : specifier.local
    return { imported: taken?.type === "StringLiteral" ? taken.value : (taken?.name ?? ""), local }
  })
}

function importsOf(program: Node): Import[] {
  const found: Import[] = []
  walk(program, (node) => {
    const typeOnly = node.importKind === "type" || node.exportKind === "type"
    if ((node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") && node.source) {
      found.push({ source: node.source.value, line: lineOf(node), typeOnly, names: importedNames(node) })
    } else if (node.type === "ImportExpression" && node.source?.type === "StringLiteral") {
      found.push({ source: node.source.value, line: lineOf(node), typeOnly: false, names: [] })
    } else if (node.type === "CallExpression" && node.arguments[0]?.type === "StringLiteral") {
      const callee = node.callee
      if (callee.type === "Import" || (callee.type === "Identifier" && callee.name === "require")) {
        found.push({ source: node.arguments[0].value, line: lineOf(node), typeOnly: false, names: [] })
      }
    }
  })
  return found
}

function parseModule(code: string): Node {
  return (parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] }) as unknown as Node).program
}

/** The site's files an `@/` import can name, with their code where it's known. */
function siteModules(ctx: SiteFileContext, generated: SiteFile[]): Map<string, string | null> {
  const files = new Map<string, string | null>()
  for (const file of generated) files.set(file.path, file.content)
  for (const file of ctx.existing) files.set(file.path, file.content)
  for (const path of [...SITE_UI_KIT_FILES, ...SITE_SECTION_FILES, "lib/utils.ts"]) if (!files.has(path)) files.set(path, null)
  return files
}

function resolveAlias(source: string, files: Map<string, string | null>): string | null {
  const base = source.slice(2)
  return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((path) => files.has(path)) ?? null
}

/** The files among `files` that the code's value `@/` imports resolve to, each once. Empty when the code doesn't parse. */
export function siteImportsOf(code: string, files: Map<string, string | null>): string[] {
  let program: Node
  try {
    program = parseModule(code)
  } catch {
    return []
  }
  const found = new Set<string>()
  for (const { source, typeOnly } of importsOf(program)) {
    if (typeOnly || !source.startsWith("@/")) continue
    const resolved = resolveAlias(source, files)
    if (resolved) found.add(resolved)
  }
  return [...found]
}

function isServerOnly(source: string, resolved: string | null): boolean {
  return source === "server-only" || source.startsWith("@/server/") || resolved === "lib/env.ts" || Boolean(resolved?.startsWith("server/"))
}

/** The chain of the site's files through which `path` reaches server-only code, or null if it doesn't. */
function serverOnlyChain(path: string, files: Map<string, string | null>, seen = new Set<string>()): string[] | null {
  if (seen.has(path)) return null
  seen.add(path)
  const code = files.get(path)
  if (!code || !/\.tsx?$/.test(path)) return null
  let program: Node
  try {
    program = parseModule(code)
  } catch {
    return null
  }
  for (const { source, typeOnly } of importsOf(program)) {
    if (typeOnly) continue
    const resolved = source.startsWith("@/") ? resolveAlias(source, files) : null
    if (isServerOnly(source, resolved)) return [source]
    if (resolved) {
      const rest = serverOnlyChain(resolved, files, seen)
      if (rest) return [source, ...rest]
    }
  }
  return null
}

// The site is built with its settings and credentials present, so server code a page imports could put one in the
// page's HTML. Pages read shared records through server/data (generated, and judged by the data rules), and the
// owner check is generated too; everything else in server/, and every route, stays out of pages and components.
const PAGE_SAFE_SERVER_MODULES: readonly string[] = ["@/server/data", "@/server/owner"]
/** What a page or component may take from server/owner.ts: whether the request is the owner's, and nothing that signs. */
const OWNER_PAGE_EXPORTS: readonly string[] = ["isOwnerSession"]

const STATIC_REASON =
  'which a page or component never imports: the site is built with its credentials present, so one could end up in a page\'s HTML. Call the route from a client component with callApi from "@/lib/api" instead.'

/** A route, one of the agent's server helpers, server/http or server/auth. */
function isServerCode(source: string): boolean {
  const name = source.replace(/\.tsx?$/, "")
  if (name.startsWith("@/app/api/")) return true
  return name.startsWith("@/server/") && !PAGE_SAFE_SERVER_MODULES.includes(name)
}

/** The chain of the site's own files through which `path` reaches server code or "@/lib/env", or null if it doesn't. */
function serverCodeChain(path: string, files: Map<string, string | null>, seen = new Set<string>()): string[] | null {
  if (seen.has(path) || GENERATED_SITE_PATHS(path)) return null
  seen.add(path)
  const code = files.get(path)
  if (!code || !/\.tsx?$/.test(path)) return null
  let program: Node
  try {
    program = parseModule(code)
  } catch {
    return null
  }
  for (const { source, typeOnly } of importsOf(program)) {
    if (typeOnly || !source.startsWith("@/")) continue
    if (isServerCode(source) || source.replace(/\.tsx?$/, "") === "@/lib/env") return [source]
    const resolved = resolveAlias(source, files)
    const rest = resolved ? serverCodeChain(resolved, files, seen) : null
    if (rest) return [source, ...rest]
  }
  return null
}

/** Every name a module exports ("default" for its default export), or null when that can't be told from its code. */
function exportsOf(program: Node): string[] | null {
  const names: string[] = []
  for (const node of program.body as Node[]) {
    if (node.type === "ExportAllDeclaration" || node.type === "TSExportAssignment") return null
    if (node.type === "ExportDefaultDeclaration") names.push("default")
    if (node.type !== "ExportNamedDeclaration") continue
    const declaration = node.declaration
    if (declaration?.id?.name) names.push(declaration.id.name)
    for (const declarator of declaration?.declarations ?? []) {
      // A destructured export names what it takes apart, which isn't worth following.
      if (declarator.id?.type !== "Identifier") return null
      names.push(declarator.id.name)
    }
    for (const specifier of node.specifiers ?? []) {
      const name = exportedName(specifier)
      if (name) names.push(name)
    }
  }
  return names
}

/** What a site file exports: the template's from SITE_TEMPLATE_EXPORTS, the others' from their code. */
function moduleExports(path: string, files: Map<string, string | null>): readonly string[] | null {
  if (Object.hasOwn(SITE_TEMPLATE_EXPORTS, path)) return SITE_TEMPLATE_EXPORTS[path]
  const code = files.get(path)
  if (!code || !/\.tsx?$/.test(path)) return null
  try {
    return exportsOf(parseModule(code))
  } catch {
    return null
  }
}

/** Imports of names the file doesn't export, such as a default import of a section. */
function importNameProblems(source: string, names: ImportedName[], exported: readonly string[]): string[] {
  const problems: string[] = []
  for (const { imported, local } of names) {
    if (imported === "*" || exported.includes(imported)) continue
    const named = exported.filter((name) => name !== "default")
    if (named.length === 0) {
      problems.push(`${source} has no ${imported === "default" ? "default export" : `export ${imported}`} and no named exports either, so don't import from it.`)
    } else if (imported === "default") {
      const suggestion = named.find((name) => name === local) ?? named.find((name) => /^[A-Z]/.test(name) && !name.endsWith("Props")) ?? named[0]
      problems.push(`${source} has no default export; import { ${suggestion} } from it.`)
    } else {
      problems.push(`${source} has no export ${imported}, so import one it has: ${named.join(", ")}.`)
    }
  }
  return problems
}

function importProblems(imports: Import[], files: Map<string, string | null>, path: string, isClient: boolean): string[] {
  const problems: string[] = []
  for (const { source, typeOnly, names } of imports) {
    if (source.startsWith("node:")) {
      problems.push(`It imports ${source}, a Node.js module that the site's pages and components can't use, so remove it.`)
    } else if (source.startsWith(".")) {
      problems.push(`It imports ${source} by a relative path, so import the site's file by its "@/" path instead, such as "@/components/booking/booking-form".`)
    } else if (source.startsWith("@/")) {
      // A client component's server imports have their own message below.
      if (!isClient && !typeOnly && isServerCode(source)) {
        problems.push(`It imports ${source}, server code, ${STATIC_REASON}`)
        continue
      }
      const taken = names.filter(({ imported }) => !OWNER_PAGE_EXPORTS.includes(imported))
      if (!isClient && !typeOnly && source.replace(/\.tsx?$/, "") === "@/server/owner" && (taken.length > 0 || names.length === 0)) {
        problems.push(
          `It imports ${taken.map(({ imported }) => (imported === "*" ? "everything" : imported)).join(", ") || "all of"} from ${source}, but a page or component only takes isOwnerSession from it, as \`import { isOwnerSession } from "@/server/owner"\`.`,
        )
        continue
      }
      const resolved = resolveAlias(source, files)
      if (!resolved) {
        problems.push(
          `It imports ${source}, which doesn't exist, so import only the site's existing files: the kit, the sections, the components you're given and the generated lib files.`,
        )
        continue
      }
      const exported = moduleExports(resolved, files)
      if (exported) problems.push(...importNameProblems(source, names, exported))
      if (typeOnly) continue
      if (!isClient) {
        const chain = serverCodeChain(resolved, files)
        if (chain) {
          problems.push(`It imports ${source}, which reaches the server code ${chain.at(-1)} through ${[source, ...chain.slice(0, -1)].join(" → ")}, ${STATIC_REASON}`)
        }
        continue
      }
      if (isServerOnly(source, resolved)) {
        problems.push(`It's a client component ("use client"), so it can't import ${source}, which is server-only; pass what it needs in as props from a Server Component instead.`)
        continue
      }
      const chain = serverOnlyChain(resolved, files)
      if (chain) {
        problems.push(
          `It's a client component ("use client"), so it can't import ${source}, which reaches the server-only ${chain.at(-1)} through ${[source, ...chain.slice(0, -1)].join(" → ")}; pass what it needs in as props from a Server Component instead.`,
        )
      }
    } else if (!isAllowedSiteImport(source, { test: path.endsWith(".test.ts") })) {
      const name = packageOf(source)
      problems.push(
        SITE_TOOLING_PACKAGES.includes(name) || name.startsWith("@types/")
          ? `It imports ${source}, but ${name} is a dev tool and can't be imported, so remove it.`
          : `It imports ${source}, which isn't one of the site's packages, so import only from: ${SITE_ALLOWED_PACKAGES.join(", ")}.`,
      )
    } else if (isClient && source === "server-only") {
      problems.push(`It's a client component ("use client"), so it can't import server-only; pass what it needs in as props from a Server Component instead.`)
    }
  }
  return [...new Set(problems)]
}

// ---- process.env ----

export const ENV_READ_PROBLEM = "Pages never read credentials: call a server function instead."

/** The settings Next.js puts in the browser anyway, which a page may read. */
const isPublicSetting = (name: string) => name === "NODE_ENV" || name.startsWith("NEXT_PUBLIC_")

const isMember = (node: Node | null | undefined): node is Node => node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression"

/** A member's property name when it's written out (`.x`, `["x"]`, `` [`x`] ``), else null. */
function memberName(member: Node): string | null {
  const key = member.property
  if (!member.computed) return key.type === "Identifier" ? key.name : null
  if (key.type === "StringLiteral") return key.value
  if (key.type === "TemplateLiteral" && key.expressions.length === 0) return stringValue(key.quasis[0])
  return null
}

/**
 * Whether the code reads process.env other than as process.env.NODE_ENV or process.env.NEXT_PUBLIC_*: another name,
 * a computed one, all of it (destructured, passed on), or `process` itself passed on or taken apart. The site is
 * built with its credentials present, so any of those could put one in a page's HTML. Read from the AST, so words in
 * strings and comments don't count; `typeof process` is only a check, and process.platform and the like hold no
 * setting.
 */
function readsProcessEnv(program: Node): boolean {
  const parents = new Map<Node, Node | null>()
  walk(program, (node, parent) => parents.set(node, parent))
  for (const [node, parent] of parents) {
    if (node.type !== "Identifier" || node.name !== "process") continue
    // A property or key named process, not the global. A shorthand `{ process }`'s value is its own node.
    if (isMember(parent) && parent.property === node && !parent.computed) continue
    if (parent && ["ObjectProperty", "ObjectMethod", "ClassProperty", "ClassMethod"].includes(parent.type) && parent.key === node && !parent.computed) continue
    if (parent?.type === "UnaryExpression" && parent.operator === "typeof") continue
    if (!isMember(parent) || parent.object !== node) return true
    const property = memberName(parent)
    if (property === null) return true
    if (property !== "env") continue
    const outer = parents.get(parent)
    const name = isMember(outer) && outer.object === parent ? memberName(outer) : null
    if (name === null || !isPublicSetting(name)) return true
  }
  return false
}

const PAGE_MODULE = /^@\/app\/(?:.+\/)?page(?:\.tsx?)?$/

/** Pages are routes, not modules to share: what two files need belongs in a component. */
function pageImportProblems(imports: Import[]): string[] {
  return [
    ...new Set(
      imports
        .filter(({ source }) => PAGE_MODULE.test(source))
        .map(
          ({ source, line }) =>
            `${line}: It imports the page ${source}, but pages aren't shared, so move what both need into a component under components/<feature>/ and import that.`,
        ),
    ),
  ]
}

// ---- Exports ----

const exportedName = (specifier: Node): string | undefined =>
  specifier.exported?.type === "StringLiteral" ? specifier.exported.value : specifier.exported?.name

function exportsName(program: Node, name: string): boolean {
  return program.body.some(
    (node: Node) =>
      node.type === "ExportNamedDeclaration" &&
      (node.declaration?.id?.name === name ||
        node.declaration?.declarations?.some((declarator: Node) => declarator.id?.name === name) ||
        node.specifiers?.some((specifier: Node) => exportedName(specifier) === name)),
  )
}

function hasDefaultExport(program: Node): boolean {
  return program.body.some((node: Node) => node.type === "ExportDefaultDeclaration") || exportsName(program, "default")
}

// ---- Class and style text ----

type ClassText = { line: number; text: string }

/** Calls whose object arguments name classes by their keys: `cn({ "ms-2": active })`. cva's keys are variant names. */
const CLASS_KEY_CALLS: ReadonlySet<string> = new Set(["cn", "clsx"])

const isClassKeyCall = (node: Node) => node.callee?.type === "Identifier" && CLASS_KEY_CALLS.has(node.callee.name)

/**
 * The string parts of an expression, leaving out types and nested JSX. Object keys are left out too, except inside a
 * `cn(` or `clsx(` call (`classKeys`), where they're classes.
 */
function stringsIn(value: unknown, out: Node[] = [], classKeys = false): Node[] {
  if (Array.isArray(value)) {
    for (const item of value) stringsIn(item, out, classKeys)
    return out
  }
  if (!isNode(value)) return out
  if (value.type === "StringLiteral" || value.type === "TemplateElement") {
    out.push(value)
    return out
  }
  if (value.type === "JSXElement" || value.type === "JSXFragment") return out
  if (value.type === "CallExpression") return stringsIn(value.arguments, out, isClassKeyCall(value))
  if (value.type === "ObjectProperty" && classKeys && !value.computed && ["StringLiteral", "Identifier"].includes(value.key.type)) {
    out.push(value.key)
  }
  for (const key of Object.keys(value)) {
    if (SKIPPED_KEYS.has(key) || key === "typeAnnotation" || key === "typeParameters" || key === "typeArguments") continue
    if (value.type === "ObjectProperty" && key === "key") continue
    stringsIn(value[key], out, classKeys)
  }
  return out
}

const stringValue = (node: Node): string =>
  node.type === "TemplateElement" ? (node.value.cooked ?? node.value.raw) : node.type === "Identifier" ? node.name : node.value

/** A class split into its variants and its utility: "md:hover:-ml-2" is ["md", "hover"] and "-ml-2". */
function splitClass(token: string): { prefix: string; utility: string; variants: string[] } {
  const variants: string[] = []
  let depth = 0
  let current = ""
  for (const char of token) {
    if (char === "[" || char === "(") depth++
    else if (char === "]" || char === ")") depth--
    if (char === ":" && depth === 0) {
      variants.push(current)
      current = ""
    } else current += char
  }
  return { prefix: token.slice(0, token.length - current.length), utility: current, variants }
}

const BREAKPOINT = /^(?:sm|md|lg|xl|2xl|min-\[[^\]]+\])$/
const atBreakpoint = (token: string) => splitClass(token).variants.some((variant) => BREAKPOINT.test(variant))

/** A Phase 2 check run on one class: just the matches, since the line is the file's, not the token's. */
const matchesIn = (check: (code: string) => string[], token: string) => check(token).map((hit) => hit.slice(hit.indexOf(": ") + 2))

const LOGICAL: readonly [RegExp, string][] = [
  [/^(-?)ml-/, "$1ms-"],
  [/^(-?)mr-/, "$1me-"],
  [/^(-?)pl-/, "$1ps-"],
  [/^(-?)pr-/, "$1pe-"],
  [/^(-?)left-/, "$1start-"],
  [/^(-?)right-/, "$1end-"],
  [/^text-left$/, "text-start"],
  [/^text-right$/, "text-end"],
  [/^rounded-tl(?![a-z])/, "rounded-ss"],
  [/^rounded-tr(?![a-z])/, "rounded-se"],
  [/^rounded-bl(?![a-z])/, "rounded-es"],
  [/^rounded-br(?![a-z])/, "rounded-ee"],
  [/^rounded-l(?![a-z])/, "rounded-s"],
  [/^rounded-r(?![a-z])/, "rounded-e"],
  [/^border-l(?![a-z])/, "border-s"],
  [/^border-r(?![a-z])/, "border-e"],
  [/^float-left$/, "float-start"],
  [/^float-right$/, "float-end"],
]

function logicalFor(token: string): string {
  const { prefix, utility } = splitClass(token)
  if (utility.startsWith("space-x-")) return `${prefix}${utility.replace("space-x-", "gap-x-")} on a flex or grid parent`
  if (utility.startsWith("divide-x")) return "border-s on each item after the first"
  if (utility.startsWith("origin-")) return "origin-top, origin-center or origin-bottom"
  const rule = LOGICAL.find(([pattern]) => pattern.test(utility))
  return rule
    ? `${prefix}${utility.replace(rule[0], rule[1])}`
    : "its logical form (ms-, me-, ps-, pe-, start-, end-, text-start, rounded-s, border-s or gap-x-)"
}

const wideProblem = (line: number, token: string) =>
  `${line}: ${token} is a fixed width over ${MAX_FIXED_WIDTH} px, which a phone can't fit, so use max-w-*, a fraction or w-full, or give it an sm: or wider prefix.`

/** The colour, side, look and width problems of one class or style value. */
function tokenProblems(token: string, line: number): string[] {
  const problems: string[] = []
  for (const match of matchesIn(literalColorProblems, token)) {
    problems.push(
      match.startsWith("font-[")
        ? `${line}: ${token} sets its own font, so use font-display or font-sans instead.`
        : `${line}: ${token} is a literal colour that ignores the site's theme, so use a colour token class such as bg-primary, text-foreground or border-border instead.`,
    )
  }
  if (matchesIn(physicalClassProblems, token).length > 0) {
    problems.push(`${line}: ${token} names a physical side, which doesn't mirror on an Arabic (RTL) site, so use ${logicalFor(token)} instead.`)
  }
  for (const match of matchesIn(bannedLookProblems, token)) {
    if (match.startsWith("backdrop-blur")) {
      problems.push(`${line}: ${token} is a glass effect (glassmorphism), which the site never uses, so use a solid token background such as bg-surface instead.`)
    } else if (match === "bg-clip-text") {
      problems.push(`${line}: bg-clip-text makes gradient text, which the site never uses, so use a token text colour such as text-primary instead.`)
    } else if (match.startsWith("bg-")) {
      problems.push(`${line}: ${token} is a gradient, which the site never uses, so use one token colour such as bg-surface or bg-primary instead.`)
    } else if (!atBreakpoint(token)) {
      problems.push(wideProblem(line, token))
    }
  }
  const width = /^(?:min-)?w-(\d+(?:\.\d+)?)$/.exec(splitClass(token).utility)
  // The spacing scale is 4 px a step, so w-91 is the first over the limit.
  if (width && Number(width[1]) * 4 > MAX_FIXED_WIDTH && !atBreakpoint(token)) problems.push(wideProblem(line, token))
  return problems
}

const tokensOf = (texts: ClassText[]) => texts.flatMap(({ text }) => text.split(/\s+/).filter(Boolean))

// ---- JSX helpers ----

function attribute(opening: Node, name: string): Node | undefined {
  return opening.attributes.find((attr: Node) => attr.type === "JSXAttribute" && attr.name.name === name)
}

const hasSpread = (opening: Node) => opening.attributes.some((attr: Node) => attr.type === "JSXSpreadAttribute")

/** An attribute's literal string, or the start of a template literal; undefined when it's worked out at run time. */
function literalString(attr: Node | undefined): string | undefined {
  const value = attr?.value
  if (!value) return undefined
  if (value.type === "StringLiteral") return value.value
  const expression = value.type === "JSXExpressionContainer" ? value.expression : null
  if (expression?.type === "StringLiteral") return expression.value
  if (expression?.type === "TemplateLiteral") return stringValue(expression.quasis[0])
  return undefined
}

/** An attribute's literal number; null when it's set some other way, undefined when it's missing. */
function literalNumber(attr: Node | undefined): number | null | undefined {
  if (!attr) return undefined
  const expression = attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : null
  return expression?.type === "NumericLiteral" ? expression.value : null
}

function unwrap(node: Node | undefined | null): Node | undefined | null {
  let current = node
  while (current && ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "ParenthesizedExpression"].includes(current.type)) {
    current = current.expression
  }
  return current
}

function propertyName(property: Node): string | null {
  if (property.type !== "ObjectProperty" || property.computed) return null
  return property.key.type === "Identifier" ? property.key.name : property.key.type === "StringLiteral" ? property.key.value : null
}

const property = (object: Node, name: string): Node | undefined =>
  object.properties.find((candidate: Node) => propertyName(candidate) === name)

// ---- Headings ----

const LIBRARY_NAMES: ReadonlySet<string> = new Set([...SECTION_LIBRARY, ...UI_KIT].map((entry) => entry.name))
/** Every hero renders its title as the page's h1. */
const HERO_SECTIONS: ReadonlySet<string> = new Set(SECTION_LIBRARY.filter((entry) => entry.name.startsWith("Hero")).map((entry) => entry.name))
/** Sections whose heading is `headingLevel`, 2 unless it's given. */
const LEVELLED_SECTIONS: ReadonlySet<string> = new Set(
  SECTION_LIBRARY.filter((entry) => entry.props.includes("headingLevel?")).map((entry) => entry.name),
)
/** The kit's headings, each at its `level` prop or this default. */
const KIT_HEADINGS: Readonly<Record<string, number>> = { SectionHeading: 2, CardTitle: 3, AccordionTrigger: 3 }

type Heading = { level: number; line: number }

// ---- The check ----

const EMOJI = /\p{Extended_Pictographic}/gu
const SYMBOLS: ReadonlySet<string> = new Set(["©", "®", "™"])
const INTERNAL_HREF = /^\/(?!\/)/
const SMALL_TARGET = /^(?:h|size)-(?:(\d+(?:\.\d+)?)|\[(\d+(?:\.\d+)?)px\])$/
const TALL_ENOUGH = /^min-h-(?:(\d+(?:\.\d+)?)|\[(\d+(?:\.\d+)?)px\])$/
const MIN_TARGET_STEPS = 11

const stepsOf = (match: RegExpExecArray) => (match[1] !== undefined ? Number(match[1]) : Number(match[2]) / 4)

/** The image hosts the site's next.config.ts allows: lib/site-hosts.json's, which AppxPrompt generates. */
function imageHosts(generated: SiteFile[]): string[] {
  const file = generated.find((candidate) => candidate.path === "lib/site-hosts.json")
  try {
    const images = JSON.parse(file?.content ?? "{}").images
    return Array.isArray(images) ? images.filter((host): host is string => typeof host === "string") : []
  } catch {
    return []
  }
}

const IMAGE_KEYS: ReadonlySet<string> = new Set(["image", "images"])

/** Whether a type annotation is SectionImage, SectionImage[] or Array<SectionImage>. */
function namesSectionImage(type: Node | null | undefined): boolean {
  if (!type) return false
  if (type.type === "TSArrayType") return namesSectionImage(type.elementType)
  if (type.type !== "TSTypeReference" || type.typeName?.type !== "Identifier") return false
  if (type.typeName.name === "SectionImage") return true
  const parameters = (type.typeArguments ?? type.typeParameters)?.params
  return type.typeName.name === "Array" && namesSectionImage(parameters?.[0])
}

/**
 * The site's image hosts are the only remote ones it shows: next/image refuses others (next.config.ts's
 * remotePatterns), and the Content-Security-Policy's img-src blocks them for a plain <img> or an unoptimized Image.
 */
function remoteImageProblem(url: string, line: number, hosts: string[]): string | null {
  if (!/^https?:\/\//i.test(url)) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol === "https:" && hosts.includes(parsed.host)) return null
  return hosts.length > 0
    ? `${line}: The image ${url} isn't on ${hosts.join(" or ")}, the site's only image host, so it won't load; use an image from there instead.`
    : `${line}: The image ${url} is on another site, which the site doesn't load images from, so leave the image out and use ImagePlaceholder instead.`
}

function hasHighlightedTier(expression: Node | undefined | null, consts: Map<string, Node>): boolean {
  let tiers = unwrap(expression)
  if (tiers?.type === "Identifier") tiers = unwrap(consts.get(tiers.name))
  if (tiers?.type !== "ArrayExpression") return false
  return tiers.elements.some((tier: Node | null) => {
    const highlighted = tier?.type === "ObjectExpression" ? property(tier, "highlighted")?.value : undefined
    return highlighted?.type === "BooleanLiteral" && highlighted.value === true
  })
}

/** The style problems, with the remote image ones also put in `images`. */
function styleProblems(
  program: Node,
  kind: SiteFileKind,
  page: PlannedPage | undefined,
  hosts: string[],
  isClient: boolean,
  images: string[] = [],
): string[] {
  const problems: string[] = []
  const add = (problem: string) => {
    if (!problems.includes(problem)) problems.push(problem)
  }
  const addImage = (problem: string) => {
    add(problem)
    if (!images.includes(problem)) images.push(problem)
  }

  const imported = new Map<string, { source: string; name: string }>()
  const consts = new Map<string, Node>()
  walk(program, (node) => {
    if (node.type === "ImportDeclaration") {
      for (const specifier of node.specifiers) {
        const name =
          specifier.type === "ImportSpecifier"
            ? (specifier.imported.name ?? specifier.imported.value)
            : specifier.type === "ImportDefaultSpecifier"
              ? "default"
              : "*"
        imported.set(specifier.local.name, { source: node.source.value, name })
      }
    } else if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.init) {
      consts.set(node.id.name, node.init)
    }
  })
  const libraryName = (name: string): string | null => {
    const binding = imported.get(name)
    if (!binding) return LIBRARY_NAMES.has(name) ? name : null
    return binding.source.startsWith("@/components/sections/") || binding.source.startsWith("@/components/ui/") ? binding.name : null
  }
  const isFrom = (name: string, source: string, fallback: string) => {
    const binding = imported.get(name)
    return binding ? binding.source === source && binding.name === "default" : name === fallback
  }

  // Objects passed as an image: an `image` or `images` prop or field, or a value typed as SectionImage.
  const imageObjects = new Set<Node>()
  const addImages = (value: Node | null | undefined) => {
    let image = unwrap(value)
    if (image?.type === "Identifier") image = unwrap(consts.get(image.name))
    const candidates: (Node | null | undefined)[] = image?.type === "ArrayExpression" ? image.elements.map(unwrap) : [image]
    for (const candidate of candidates) if (candidate?.type === "ObjectExpression") imageObjects.add(candidate)
  }
  walk(program, (node) => {
    if (node.type === "ObjectProperty" && IMAGE_KEYS.has(propertyName(node) ?? "")) addImages(node.value)
    else if (node.type === "JSXAttribute" && IMAGE_KEYS.has(node.name.name) && node.value?.type === "JSXExpressionContainer") addImages(node.value.expression)
    else if (node.type === "VariableDeclarator" && namesSectionImage(node.id.typeAnnotation?.typeAnnotation)) addImages(node.init)
    else if ((node.type === "TSSatisfiesExpression" || node.type === "TSAsExpression") && namesSectionImage(node.typeAnnotation)) addImages(node.expression)
  })

  const seenStrings = new Set<number>()
  const headings: Heading[] = []

  const classTexts = (value: unknown, line: number): ClassText[] =>
    stringsIn(value)
      .filter((node) => !seenStrings.has(node.start))
      .map((node) => {
        seenStrings.add(node.start)
        return { line, text: stringValue(node) }
      })
  const checkTokens = (texts: ClassText[]) => {
    for (const { line, text } of texts) for (const token of text.split(/\s+/).filter(Boolean)) tokenProblems(token, line).forEach(add)
  }

  walk(program, (node, parent) => {
    const line = node.loc ? lineOf(node) : 0
    switch (node.type) {
      case "ImportDeclaration":
        if (/^next\/font(?:\/|$)/.test(node.source.value)) {
          add(`${line}: The site's fonts already come from lib/fonts.ts, so don't import next/font; use font-display or font-sans instead.`)
        }
        break
      case "JSXOpeningElement":
        openingElement(node, line)
        break
      case "CallExpression":
        if (node.callee.type === "Identifier" && ["cn", "clsx", "cva"].includes(node.callee.name)) checkTokens(classTexts(node, line))
        break
      case "ObjectProperty": {
        const key = propertyName(node)
        if (key === "fontFamily") add(`${line}: fontFamily sets its own font, so use the font-display or font-sans class instead.`)
        if (key === "src" && node.value.type === "StringLiteral" && parent && imageObjects.has(parent)) {
          const problem = remoteImageProblem(node.value.value, line, hosts)
          if (problem) addImage(problem)
        }
        break
      }
      case "TSAnyKeyword":
        add(`${line}: any turns off type checking, so use the real type, or unknown and a check, instead.`)
        break
      case "JSXText":
      case "StringLiteral":
      case "TemplateElement":
        if (parent && ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(parent.type)) break
        copyProblems(node.type === "JSXText" ? node.value : stringValue(node), line)
        break
    }
  })

  function copyProblems(text: string, line: number) {
    for (const [emoji] of text.matchAll(EMOJI)) {
      if (!SYMBOLS.has(emoji)) add(`${line}: ${emoji} is an emoji, so use words, or a lucide-react icon with aria-hidden, instead.`)
    }
    const lower = text.toLowerCase()
    for (const phrase of BANNED_PHRASES) {
      if (lower.includes(phrase) && !problems.some((problem) => problem.includes(`"${phrase}"`))) {
        add(`${line}: "${phrase}" is filler that makes a site look generated, so say what this business actually offers instead.`)
      }
    }
  }

  function openingElement(opening: Node, line: number) {
    const name: string | null = opening.name.type === "JSXIdentifier" ? opening.name.name : null
    if (!name) return
    const spread = hasSpread(opening)
    const isRaw = /^[a-z]/.test(name)
    const isLink = isFrom(name, "next/link", "Link")
    const isImage = isFrom(name, "next/image", "Image")
    const library = isRaw ? null : libraryName(name)

    const classAttr = attribute(opening, "className")
    const classes = classAttr ? classTexts(classAttr.value, lineOf(classAttr)) : []
    checkTokens(classes)
    const styleAttr = attribute(opening, "style")
    if (styleAttr) {
      checkTokens(classTexts(styleAttr.value, lineOf(styleAttr)))
      const object = styleAttr.value?.type === "JSXExpressionContainer" ? unwrap(styleAttr.value.expression) : null
      if (object?.type === "ObjectExpression") {
        for (const key of ["width", "minWidth"]) {
          const value = property(object, key)?.value
          const px = value?.type === "NumericLiteral" ? value.value : value?.type === "StringLiteral" ? Number(/^(\d+(?:\.\d+)?)px$/.exec(value.value)?.[1]) : NaN
          if (px > MAX_FIXED_WIDTH) {
            add(`${lineOf(styleAttr)}: The style ${key} of ${px} px is over ${MAX_FIXED_WIDTH} px, which a phone can't fit, so use maxWidth or a percentage instead.`)
          }
        }
      }
    }

    if (classAttr) {
      const tokens = tokensOf(classes)
      const classLine = lineOf(classAttr)
      if (tokens.some((token) => splitClass(token).utility === "outline-none") && !tokens.some((token) => token.includes("focus-visible:"))) {
        add(`${classLine}: outline-none hides the focus ring, so add a focus-visible: style such as focus-visible:outline-2 focus-visible:outline-primary.`)
      }
      if (name === "button" || name === "a" || isLink) {
        const small = tokens.find((token) => {
          const match = SMALL_TARGET.exec(splitClass(token).utility)
          return match ? stepsOf(match) < MIN_TARGET_STEPS : false
        })
        const tall = tokens.some((token) => {
          const match = TALL_ENOUGH.exec(splitClass(token).utility)
          return match ? stepsOf(match) >= MIN_TARGET_STEPS : false
        })
        if (small && !tall) add(`${classLine}: A <${name}> with ${small} is under 44 px tall, too small to tap, so add min-h-11.`)
      }
    }

    if (isRaw && name !== "button" && name !== "a" && attribute(opening, "onClick")) {
      add(`${line}: A <${name}> has onClick, which keyboards and screen readers can't use, so use a <button type="button"> instead (or Link to go to a page).`)
    }
    if (name === "a" && !spread) {
      const href = attribute(opening, "href")
      const target = literalString(href)
      if (!href) add(`${line}: An <a> without href isn't a link, so give it an href, or use a <button type="button"> for an action.`)
      else if (target !== undefined && INTERNAL_HREF.test(target)) {
        add(`${line}: <a href="${target}"> goes to a page of the site, so use Link from "next/link" instead.`)
      }
    }
    if ((name === "img" || isImage) && !spread && !attribute(opening, "alt")) {
      add(`${line}: An <${name}> has no alt, so add alt text that says what the picture shows, or alt="" when it's decorative.`)
    }
    if (isImage || name === "img") {
      const src = literalString(attribute(opening, "src"))
      const problem = src === undefined ? null : remoteImageProblem(src, line, hosts)
      if (problem) addImage(problem)
    }
    if (library === "Pricing" && !spread && !attribute(opening, "highlightLabel")) {
      const tiers = attribute(opening, "tiers")?.value
      if (tiers?.type === "JSXExpressionContainer" && hasHighlightedTier(tiers.expression, consts)) {
        add(`${line}: A highlighted tier needs highlightLabel, such as "Most popular", or no badge shows.`)
      }
    }

    const level = headingLevel(name, library, opening)
    if (level !== undefined) headings.push({ level: level ?? 0, line })
  }

  function headingLevel(name: string, library: string | null, opening: Node): number | null | undefined {
    const raw = /^h([1-6])$/.exec(name)
    if (raw) return Number(raw[1])
    if (!library) return undefined
    if (HERO_SECTIONS.has(library)) return 1
    if (LEVELLED_SECTIONS.has(library)) {
      const given = literalNumber(attribute(opening, "headingLevel"))
      return given === undefined ? 2 : given
    }
    if (library in KIT_HEADINGS) {
      const given = literalNumber(attribute(opening, "level"))
      return given === undefined ? KIT_HEADINGS[library] : given
    }
    return undefined
  }

  // Headings whose level is worked out at run time (0) aren't judged.
  const known = headings.filter((heading) => heading.level > 0)
  const h1s = known.filter((heading) => heading.level === 1)
  if (kind === "page") {
    if (h1s.length === 0) {
      add("It has no h1, so open the page with a hero, whose title is its one h1 (an owner page may use SectionHeading level={1} instead).")
    } else if (h1s.length > 1) {
      add(`It has ${h1s.length} h1s (lines ${h1s.map((heading) => heading.line).join(", ")}), but a page has one h1, so keep the hero's and make the others h2s.`)
    }
  } else {
    for (const heading of h1s) {
      add(`${heading.line}: A component never renders an h1, which belongs to the page's hero, so use an h2 or take a headingLevel prop instead.`)
    }
  }
  let previous: number | undefined
  for (const heading of known) {
    if (previous !== undefined && heading.level > previous + 1) {
      add(`${heading.line}: This h${heading.level} skips a level after the h${previous} before it, so make it an h${previous + 1} (a section's headingLevel sets its level).`)
    }
    previous = heading.level
  }

  if (kind === "page" && page) metadataProblems(program, page, isClient, consts).forEach(add)
  return problems
}

function metadataObject(program: Node, consts: Map<string, Node>): { metadata: Node | null; exported: boolean; generated: boolean } {
  let metadata: Node | null = null
  let exported = false
  let generated = false
  for (const node of program.body as Node[]) {
    if (node.type !== "ExportNamedDeclaration") continue
    const declaration = node.declaration
    if (declaration?.type === "FunctionDeclaration" && declaration.id?.name === "generateMetadata") generated = true
    for (const declarator of declaration?.declarations ?? []) {
      if (declarator.id?.name === "generateMetadata") generated = true
      if (declarator.id?.name === "metadata") {
        exported = true
        metadata = unwrap(declarator.init) ?? null
      }
    }
    for (const specifier of node.specifiers ?? []) {
      if (exportedName(specifier) === "generateMetadata") generated = true
      if (exportedName(specifier) === "metadata") {
        exported = true
        metadata = unwrap(consts.get(specifier.local.name)) ?? null
      }
    }
  }
  return { metadata: metadata?.type === "ObjectExpression" ? metadata : null, exported, generated }
}

function metadataProblems(program: Node, page: PlannedPage, isClient: boolean, consts: Map<string, Node>): string[] {
  const problems: string[] = []
  if (isClient) {
    problems.push(`A page is a Server Component, so it never starts with "use client"; move the interactive part into its own client component and import that.`)
  }
  const { metadata, exported, generated } = metadataObject(program, consts)
  if (page.kind === "marketing") {
    if (!exported && !generated) {
      problems.push("It has no metadata, so export `metadata` with title, description and openGraph, which search engines and link previews read.")
    } else if (metadata) {
      // The home page may leave its title to the root layout's default, the site name.
      const needed = page.path === "/" ? ["description", "openGraph"] : ["title", "description", "openGraph"]
      const missing = needed.filter((key) => !property(metadata, key))
      if (missing.length > 0) {
        problems.push(`Its metadata has no ${missing.join(" or ")}, so add ${missing.length > 1 ? "them" : "it"}: a marketing page's metadata has ${needed.join(", ")}.`)
      }
    }
  }
  if (page.access === "signed-in" && !generated) {
    const robots = metadata ? unwrap(property(metadata, "robots")?.value) : null
    const isFalse = (key: string) => {
      const value = robots?.type === "ObjectExpression" ? property(robots, key)?.value : undefined
      return value?.type === "BooleanLiteral" && value.value === false
    }
    if (!isFalse("index") || !isFalse("follow")) {
      problems.push("A signed-in page stays out of search, so add robots: { index: false, follow: false } to its metadata.")
    }
  }
  return problems
}

function isClientFile(program: Node): boolean {
  return (program.directives ?? []).some((directive: Node) => directive.value?.value === "use client")
}

export const STAMPED_PROBLEM =
  "It has data-af-source or data-af-version attributes, which only the preview adds to its own copy, so remove every one of them."

export const BADGE_PROBLEM =
  'It names the published site\'s "Made with AppxPrompt" badge (appx-badge, AppxBadge, ref=badge, its text or its z-index 2147483000), which only publishing adds, so leave the badge out of the code entirely.'

function unparsedProblem(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error)
  return `It doesn't parse (${reason}), so write the complete file as valid TypeScript and JSX.`
}

/** Why the code isn't valid TypeScript and JSX, or null when it parses. */
export function siteParseProblem(code: string): string | null {
  try {
    parseModule(code)
    return null
  } catch (error) {
    return unparsedProblem(error)
  }
}

/**
 * Everything wrong with a file the agent wrote: `fatal` keeps it from being saved, `style` asks for one rewrite.
 * The data rules' problems (siteDataCheck) are among them.
 */
export function siteFileCheck(file: SiteFile, ctx: SiteFileContext): { fatal: string[]; style: string[] } {
  const refused = pathProblem(file.path, ctx.plan)
  if (refused) return { fatal: [refused], style: [] }
  const kind = siteFileKind(file.path, ctx.plan) as SiteFileKind
  // The writers remove the stamps they can, so one left here would only make putSiteFiles throw.
  const stamped = isStamped(file.content) ? [STAMPED_PROBLEM] : []
  // Publishing refuses a file that names the badge, since it could hide or restyle it.
  const marked = [...stamped, ...(mentionsBadge(file.content) ? [BADGE_PROBLEM] : [])]

  let program: Node
  try {
    program = parseModule(file.content)
  } catch (error) {
    return { fatal: [unparsedProblem(error), ...marked], style: [] }
  }

  const isClient = isClientFile(program)
  const fatal: string[] = [...marked]
  if (kind === "page" && !hasDefaultExport(program)) {
    fatal.push("It has no default export, so export the page as `export default function <Name>Page()`.")
  }
  const component = kind === "component" ? plannedComponent(file.path, ctx.plan) : undefined
  if (component && !exportsName(program, component.name)) {
    fatal.push(`It has no named export ${component.name}, so export the component as \`export function ${component.name}(…)\`, the name pages import.`)
  }
  const generated = generatedSiteFiles(ctx.plan)
  const imports = importsOf(program)
  fatal.push(...importProblems(imports, siteModules(ctx, generated), file.path, isClient))
  if (readsProcessEnv(program)) fatal.push(ENV_READ_PROBLEM)

  const page = kind === "page" ? plannedPage(file.path, ctx.plan) : undefined
  const data = siteDataCheck(file, ctx)
  fatal.push(...data.fatal)
  return { fatal, style: [...styleProblems(program, kind, page, imageHosts(generated), isClient), ...pageImportProblems(imports), ...data.style] }
}

/**
 * The remote images a page or component shows from a host the site doesn't show images from, which are style problems
 * for the agent but stop an owner's hand edit. Empty when the file isn't one of the plan's or doesn't parse.
 */
export function siteImageHostProblems(file: SiteFile, ctx: SiteFileContext): string[] {
  const kind = siteFileKind(file.path, ctx.plan)
  if (!kind) return []
  let program: Node
  try {
    program = parseModule(file.content)
  } catch {
    return []
  }
  const images: string[] = []
  const page = kind === "page" ? plannedPage(file.path, ctx.plan) : undefined
  styleProblems(program, kind, page, imageHosts(generatedSiteFiles(ctx.plan)), isClientFile(program), images)
  return images
}

/** The contract's form: every problem, fatal first. */
export function siteFileProblems(file: SiteFile, ctx: SiteFileContext): string[] {
  const { fatal, style } = siteFileCheck(file, ctx)
  return [...fatal, ...style]
}
