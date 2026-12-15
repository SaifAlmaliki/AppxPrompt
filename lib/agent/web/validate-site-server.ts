// Checks a server file the website's agent writes (a route under app/api, a helper under server/, or a helper's
// test) before it's saved or run. Every problem says what to write instead.
//
// The file is read from @babel/parser's tree with its scopes resolved (server-scope.ts), so each name is known to be
// an import, a local binding or a global. Every global it uses must be on SITE_SERVER_GLOBALS, every import must take
// a name its module allows, and the kit's functions must be the kit's: that is what keeps a route's calls going
// through serverFetch and its credentials coming only from requireCredential. Prose in strings and comments never
// fails a file. Server only.

import { parse } from "@babel/parser"

import type { DataCollection } from "@/lib/agent-protocol"
import { forbiddenProblems, importSources, literalUrlProblems, scanCode } from "@/lib/agent/code-scan"
import { serverImportTarget } from "@/lib/agent/validate-server-route"
import { analyzeScopes, type Binding, isFunctionNode, isNode, type Node, type Reference, type ScopeAnalysis } from "@/lib/agent/web/server-scope"
import { packageOf } from "@/lib/agent/web/validate-site-file"
import { isAllowedSiteImport, SITE_ALLOWED_PACKAGES } from "@/lib/generated-site/packages"
import { compileServerFile } from "@/lib/sandbox/routes"
import { findKeys } from "@/lib/services/key-patterns"
import { isReservedSiteRouteId, SITE_API_ROUTE_FILE, SITE_SERVER_HELPER_FILE, SITE_SYSTEM_SERVER_FILES } from "@/lib/site-server/paths"
import type { SiteServerRoute } from "@/lib/site-protocol"

export type SiteServerFileContext = {
  credentialNames: string[]
  allowedHosts: string[]
  helperPaths: string[]
  /** The route's access, or null for a helper or a test. */
  access: SiteServerRoute["access"] | null
  /** Whether the plan marks the route as a webhook (`SiteServerRoute.webhook`). Only then do the webhook rules apply. */
  webhook: boolean
  collections: DataCollection[]
}

const SKIPPED_KEYS: ReadonlySet<string> = new Set(["loc", "extra", "comments", "errors", "tokens", "leadingComments", "trailingComments", "innerComments"])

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

const unique = <T>(values: T[]) => [...new Set(values)]

// ---- Messages ----

export const CREDENTIAL_MESSAGE = 'Read credentials with `requireCredential("NAME", "<service>")` from "@/server/http".'
export const EGRESS_MESSAGE = 'Use serverFetch from "@/server/http".'
export const MEMORY_MESSAGE = "Memory in the server doesn't last: keep it in the app's data."
export const REDIRECT_MESSAGE = "Return `ok({ url })` and send the visitor from the page."
const REDIRECT_PROBLEM = `A route never redirects the visitor, to this site or another. ${REDIRECT_MESSAGE}`
const APPX_MESSAGE = 'Use "@/server/data" instead.'
const NAME_WRITTEN_OUT =
  'Call requireCredential by that name only, with the credential\'s name written out as a string, such as requireCredential("OPENAI_API_KEY", "openai").'
const ENV_ONLY_SITE_URL = 'From "@/lib/env" read only env.SITE_URL, as `import { env } from "@/lib/env"`.'
const CONSOLE_MESSAGE = "It uses console, which server code never does: throw or return fail(...), and the site reports what went wrong."
const STRIPE_MESSAGE =
  'Use Stripe only as `new Stripe(key, { httpClient: Stripe.createFetchHttpClient(serverFetch) })`, with `import Stripe from "stripe"` and serverFetch from "@/server/http", and set no httpAgent, host, port or protocol.'
export const COMPUTED_MESSAGE =
  "Use a plain property name, `.get()` on a Map, `Object.entries()`, or `.at(i)` for an array; computed keys can't be checked. A read guarded by `Object.hasOwn(obj, key)` is fine."
const COMPUTED_WRITE_MESSAGE =
  "Computed keys can't be checked, so don't write through one: to count or group by a key, use a Map, as `counts.set(k, (counts.get(k) ?? 0) + 1)`."

const isAppxName = (name: string) => name.startsWith("APPX_") || name.startsWith("APPXPROMPT_")

// ---- Globals ----

/** The globals a site's server code may use. Anything else, such as fetch, process or globalThis, isn't available. */
export const SITE_SERVER_GLOBALS: ReadonlySet<string> = new Set([
  "JSON", "Math", "Date", "URL", "URLSearchParams", "crypto", "Promise", "Object", "Array", "Number", "String", "Boolean", "Symbol", "BigInt",
  "Error", "TypeError", "RangeError", "SyntaxError", "Map", "Set", "WeakMap", "WeakSet", "Response", "Headers", "Request", "TextEncoder",
  "TextDecoder", "Intl", "RegExp", "ArrayBuffer", "Uint8Array", "DataView", "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI",
  "isNaN", "isFinite", "parseInt", "parseFloat", "undefined", "NaN", "Infinity", "AbortController", "AbortSignal", "Blob", "FormData",
  "structuredClone", "atob", "btoa", "setTimeout", "clearTimeout",
])

/** Ways out of the server other than serverFetch. */
const NETWORK_GLOBALS: ReadonlySet<string> = new Set(["XMLHttpRequest", "WebSocket", "EventSource", "globalThis", "global", "self", "window", "navigator"])
/** Globals forbiddenProblems already words. */
const FORBIDDEN_GLOBALS: ReadonlySet<string> = new Set(["eval", "require", "Function", "Reflect"])

function globalProblem(name: string): string | null {
  if (name === "fetch") return EGRESS_MESSAGE
  if (name === "process") return CREDENTIAL_MESSAGE
  if (name === "console") return CONSOLE_MESSAGE
  if (name === "redirect" || name === "permanentRedirect") return REDIRECT_PROBLEM
  if (FORBIDDEN_GLOBALS.has(name)) return null
  if (NETWORK_GLOBALS.has(name)) return `\`${name}\` isn't available in a site's server code. ${EGRESS_MESSAGE}`
  return `\`${name}\` isn't available in a site's server code.`
}

const OBJECT_MEMBERS: ReadonlySet<string> = new Set(["keys", "values", "entries", "fromEntries", "assign", "freeze", "isFrozen", "hasOwn", "is", "create", "groupBy"])

// ---- Modules ----

/** What each of the site's server modules may be imported for. Type imports are always fine. */
export const SITE_SERVER_MODULE_EXPORTS: Readonly<Record<string, readonly string[]>> = {
  "@/server/http": [
    "route", "ok", "fail", "jsonError", "readJson", "readForm", "readText", "serverFetch", "verifyHmacSignature", "idempotencyKeyOf",
    "requireCredential", "HttpError", "BadRequest", "Conflict", "Forbidden", "RateLimited", "ServiceNotConnected", "HoneypotTripped", "SiteError",
    "FAIL_STATUS", "withErrors", "parseJson",
  ],
  "@/server/data": ["data", "BackendNotConnected", "SignInRequired", "BackendBusy", "RecordInputError", "RecordConflictError"],
  "@/server/auth": ["requireCaller", "getCaller"],
  "@/server/owner": ["requireOwner"],
  "@/lib/env": ["env"],
}

/** The kit's functions, which a file only ever takes from their own module, by their own name. */
const KIT_NAMES: Readonly<Record<string, string>> = {
  route: "@/server/http",
  serverFetch: "@/server/http",
  requireCredential: "@/server/http",
  verifyHmacSignature: "@/server/http",
  readText: "@/server/http",
  readForm: "@/server/http",
  readJson: "@/server/http",
  idempotencyKeyOf: "@/server/http",
  requireOwner: "@/server/owner",
  requireCaller: "@/server/auth",
}

// ---- What a file is ----

type FileKind = "route" | "helper" | "test"

function fileKind(path: string): FileKind | null {
  if (SITE_API_ROUTE_FILE.test(path)) return isReservedSiteRouteId(path.split("/")[2]) ? null : "route"
  if (!SITE_SERVER_HELPER_FILE.test(path) || (SITE_SYSTEM_SERVER_FILES as readonly string[]).includes(path)) return null
  return path.endsWith(".test.ts") ? "test" : "helper"
}

function parseProgram(code: string): { program: Node | null; error: string | null } {
  try {
    return { program: (parse(code, { sourceType: "module", plugins: ["typescript"] }) as unknown as Node).program, error: null }
  } catch (error) {
    return { program: null, error: error instanceof Error ? error.message : String(error) }
  }
}

// ---- Tree helpers ----

const isMemberNode = (node: Node | null | undefined): node is Node => node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression"
const isCallNode = (node: Node | null | undefined): node is Node => node?.type === "CallExpression" || node?.type === "OptionalCallExpression"

/** A member's property name when it's written out: `x.name` or `x["name"]`. */
function memberName(member: Node): string | null {
  if (!member.computed) return member.property?.type === "Identifier" ? member.property.name : null
  return member.property?.type === "StringLiteral" ? member.property.value : null
}

/** An object key's name when it's written out: `name:`, `"name":` or `["name"]:`. */
function keyName(property: Node): string | null {
  const key = property.key
  if (property.computed) return key?.type === "StringLiteral" ? key.value : null
  return key?.type === "Identifier" ? key.name : key?.type === "StringLiteral" ? key.value : key?.type === "NumericLiteral" ? String(key.value) : null
}

type Imports = { binding(node: Node | undefined): Binding | null; isImport(node: Node | undefined, name: string, source: string): boolean }

function importsOf(analysis: ScopeAnalysis): Imports {
  const binding = (node: Node | undefined) => (node?.type === "Identifier" ? (analysis.referenceOf(node)?.binding ?? null) : null)
  return {
    binding,
    isImport(node, name, source) {
      const found = binding(node)
      return found?.kind === "import" && found.source === source && found.imported === name && !found.typeOnly
    },
  }
}

/** The calls whose callee is the kit function `name` imported from `source`. */
function importCalls(program: Node, imports: Imports, name: string, source: string): Node[] {
  const calls: Node[] = []
  walk(program, (node) => {
    if (isCallNode(node) && imports.isImport(node.callee, name, source)) calls.push(node)
  })
  return calls
}

// ---- Exports ----

const HANDLER_EXPORT = /\bexport\s+(?:async\s+function\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|const\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*[=:])/
const ROUTE_CALL = /\broute\s*\(/

const ROUTE_EXPORT_MESSAGE = "A route's only export is `export const POST = route(async (request) => { ... })`, with route from \"@/server/http\"."

/** The `route(...)` call of `export const POST = route(...)`, or null when the statement isn't that. */
function postRouteCall(node: Node, imports: Imports): Node | null {
  const declaration = node.declaration
  if (node.type !== "ExportNamedDeclaration" || declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") return null
  const [declarator, ...rest] = declaration.declarations
  const init = declarator?.init
  if (rest.length > 0 || declarator.id?.type !== "Identifier" || declarator.id.name !== "POST" || init?.type !== "CallExpression") return null
  return imports.isImport(init.callee, "route", "@/server/http") ? init : null
}

const isTypeExport = (node: Node) =>
  node.exportKind === "type" ||
  node.declaration?.type === "TSTypeAliasDeclaration" ||
  node.declaration?.type === "TSInterfaceDeclaration" ||
  node.declaration?.declare === true

const EXPORT_TYPES: ReadonlySet<string> = new Set(["ExportNamedDeclaration", "ExportDefaultDeclaration", "ExportAllDeclaration", "TSExportAssignment"])

/** The handler passed to `export const POST = route(...)`, or null when the file has no such export alone. */
function routeHandler(program: Node, imports: Imports): { call: Node | null; problems: string[] } {
  const exports = (program.body as Node[]).filter((node) => EXPORT_TYPES.has(node.type) && !isTypeExport(node))
  const call = exports.length === 1 ? postRouteCall(exports[0], imports) : null
  return { call, problems: call ? [] : [ROUTE_EXPORT_MESSAGE] }
}

/** Whether the helper exports a function: `export function`, `export const x = () =>`, or `export { x }` naming one. */
function exportsFunction(program: Node): boolean {
  const body = program.body as Node[]
  const isFunction = (node: Node | null | undefined) => node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression"
  const functions = new Set<string>()
  for (const node of body) {
    const declaration = node.type === "ExportNamedDeclaration" ? node.declaration : node
    if (declaration?.type === "FunctionDeclaration" && declaration.id) functions.add(declaration.id.name)
    for (const declarator of declaration?.type === "VariableDeclaration" ? declaration.declarations : []) {
      if (declarator.id?.type === "Identifier" && isFunction(declarator.init)) functions.add(declarator.id.name)
    }
  }
  return body.some((node) => {
    if (node.type === "ExportDefaultDeclaration") return node.declaration?.type === "FunctionDeclaration" || isFunction(node.declaration)
    if (node.type !== "ExportNamedDeclaration" || isTypeExport(node)) return false
    const declaration = node.declaration
    if (declaration?.type === "FunctionDeclaration") return true
    if (declaration?.type === "VariableDeclaration") return declaration.declarations.some((declarator: Node) => isFunction(declarator.init))
    return (node.specifiers ?? []).some((specifier: Node) => !node.source && functions.has(specifier.local?.name))
  })
}

/** `export … from`, `export *`, and `export { x }` of an import: a file only exports what it declares. */
function reexportProblems(analysis: ScopeAnalysis): string[] {
  const reexportsImport = analysis.references.some(({ ancestors: [parent], binding }) => parent?.type === "ExportSpecifier" && binding?.kind === "import")
  return analysis.reexports.length > 0 || reexportsImport
    ? ["It exports what it imports (`export … from`, `export *` or `export { x }` of an import), which server code never does. Export only the functions and values the file declares."]
    : []
}

// ---- Imports ----

const ROUTE_MODULES = ["@/server/http", "@/server/data", "@/server/auth", "@/server/owner", "@/lib/env", "@/lib/schemas", "@/lib/types"]
const TEST_MODULES = ["@/lib/schemas", "@/lib/types"]
const SCHEMA_MODULE = /^@\/lib\/schemas\/[a-z][a-z0-9-]*$/
const ROUTE_PACKAGES = ["server-only", "zod", "stripe", "date-fns"].filter((name) => (SITE_ALLOWED_PACKAGES as readonly string[]).includes(name))
const TEST_PACKAGES = ["vitest", ...["zod"].filter((name) => (SITE_ALLOWED_PACKAGES as readonly string[]).includes(name))]

function importProblems(path: string, kind: FileKind, sources: string[], ctx: SiteServerFileContext): string[] {
  const helpers = ctx.helperPaths.filter((helper) => helper !== path && !helper.endsWith(".test.ts"))
  const modules = kind === "test" ? TEST_MODULES : ROUTE_MODULES
  const packages = kind === "test" ? TEST_PACKAGES : ROUTE_PACKAGES
  const allowed = (source: string) => {
    if (modules.includes(source) || SCHEMA_MODULE.test(source)) return true
    const target = serverImportTarget(path, source)
    if (target !== null) return helpers.includes(target)
    if (kind === "test" && source === "vitest") return true
    return packages.includes(packageOf(source)) && isAllowedSiteImport(source)
  }
  const unknown = unique(sources.filter((source) => !allowed(source)))
  const problems: string[] = []
  if (unknown.length > 0) {
    const list = [...modules, ...(modules.includes("@/lib/schemas") ? ["@/lib/schemas/<name>"] : []), ...helpers.map((helper) => `@/${helper.replace(/\.ts$/, "")}`), ...packages]
    problems.push(`It imports ${unknown.join(", ")}, which isn't available. ${kind === "test" ? "A test" : "Server code"} may only import: ${list.join(", ")}.`)
  }
  if (kind === "test" && !sources.includes("vitest")) problems.push('A test imports describe, it and expect from "vitest".')
  return problems
}

/** The names each import takes: only the ones its module allows, each by its own name. */
function importNameProblems(program: Node): string[] {
  const problems: string[] = []
  for (const node of program.body as Node[]) {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") continue
    const source: string = node.source.value
    const specifiers: Node[] = (node.specifiers ?? []).filter((specifier: Node) => specifier.importKind !== "type")
    const allowed = SITE_SERVER_MODULE_EXPORTS[source]
    if (allowed) {
      for (const specifier of specifiers) {
        if (specifier.type !== "ImportSpecifier") {
          problems.push(`Import names from "${source}" one by one, as \`import { … } from "${source}"\`.`)
          continue
        }
        const imported: string = specifier.imported?.name ?? specifier.imported?.value
        if (!allowed.includes(imported)) {
          problems.push(`It imports ${imported} from "${source}", which a site's server code doesn't use. From "${source}" import only: ${allowed.join(", ")}.`)
        } else if (specifier.local.name !== imported) {
          problems.push(`Import ${imported} from "${source}" by its own name, not as ${specifier.local.name}.`)
        }
      }
    } else if (source === "stripe") {
      const onlyDefault = specifiers.length === 1 && specifiers[0].type === "ImportDefaultSpecifier" && specifiers[0].local.name === "Stripe"
      if (!onlyDefault) problems.push(`Import Stripe as \`import Stripe from "stripe"\`, and nothing else from it. ${STRIPE_MESSAGE}`)
    } else if (source === "server-only" && specifiers.length > 0) {
      problems.push('Import "server-only" as `import "server-only"`, with no names.')
    }
  }
  return unique(problems)
}

/** Globals that can reach the network, the process or code from text: never a name the file declares, of any kind. */
const BANNED_BINDING_NAMES: ReadonlySet<string> = new Set([
  "fetch", "process", "require", "module", "exports", "eval", "Function", "Reflect", "Proxy", "globalThis", "global", "self", "window",
  "navigator", "XMLHttpRequest", "WebSocket", "EventSource", "__non_webpack_require__", "__webpack_require__", "importScripts", "WebAssembly",
])

const VALUE_ALIASES: ReadonlySet<string> = new Set(["Identifier", "MemberExpression", "OptionalMemberExpression"])

/**
 * Whether a binding with a kit function's name could stand in for it. In a route, any binding could. In a helper or a
 * test, only a param, a function or class, or a variable holding a function, another name or a member could; a
 * `const route = "Route 66"` can't.
 */
function standsInForKit(binding: Binding, kind: FileKind): boolean {
  if (kind === "route") return true
  if (binding.kind === "param" || binding.kind === "function" || binding.kind === "class" || binding.kind === "catch") return true
  if (binding.kind !== "const" && binding.kind !== "let" && binding.kind !== "var") return false
  const init = unwrapCast(binding.declarator?.init)
  // A destructured name takes whatever the value holds.
  if (binding.declarator?.id !== binding.node) return true
  if (!init) return binding.kind !== "const"
  return isFunctionNode(init) || VALUE_ALIASES.has(init.type)
}

/** The kit's functions are never declared, only imported from their module; and no name the file declares is a banned global's. */
function bindingNameProblems(analysis: ScopeAnalysis, kind: FileKind): string[] {
  const problems: string[] = []
  for (const binding of analysis.bindings) {
    if (BANNED_BINDING_NAMES.has(binding.name)) problems.push(`Don't reuse the name \`${binding.name}\`.`)
    const source = KIT_NAMES[binding.name]
    if (!source || (binding.kind === "import" && binding.source === source)) continue
    if (binding.kind === "import" || standsInForKit(binding, kind)) {
      problems.push(`It declares its own ${binding.name}, which only ever comes from "${source}": import it from there and don't reuse the name.`)
    }
  }
  return unique(problems)
}

// ---- Globals, escapes, constructor and computed keys ----

/** Globals used other than as their allowed forms: every name off the list, Object's reflection, and Response's redirect. */
function globalProblems(analysis: ScopeAnalysis): string[] {
  const problems: string[] = []
  for (const { node, ancestors, binding } of analysis.references) {
    if (binding) continue
    const name: string = node.name
    const [parent] = ancestors
    if (!SITE_SERVER_GLOBALS.has(name)) {
      const problem = globalProblem(name)
      if (problem) problems.push(problem)
      continue
    }
    const instance = parent?.type === "BinaryExpression" && parent.operator === "instanceof" && parent.right === node
    const member = isMemberNode(parent) && parent.object === node ? memberName(parent) : null
    if (name === "Object" && !instance && !(member && OBJECT_MEMBERS.has(member))) {
      problems.push(`It uses Object${member ? `.${member}` : " that way"}, which isn't allowed in server code. Use Object.${[...OBJECT_MEMBERS].join(", Object.")}.`)
    }
    if (name === "Response") {
      const constructed = parent?.type === "NewExpression" && parent.callee === node
      const json = (member === "json" || member === "error") && isCallNode(ancestors[1]) && ancestors[1].callee === parent
      if (!constructed && !json && !instance) problems.push(`It uses Response other than as \`new Response(...)\` or \`Response.json(...)\`. ${REDIRECT_PROBLEM}`)
    }
  }
  return unique(problems)
}

// Reflection, which reaches a value's prototype and from there Function: never read in any form.
const REFLECTIVE_NAMES: ReadonlySet<string> = new Set([
  "getPrototypeOf", "setPrototypeOf", "getOwnPropertyDescriptor", "getOwnPropertyDescriptors", "getOwnPropertyNames", "getOwnPropertySymbols",
  "defineProperty", "defineProperties", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
  "prototype", "constructor",
])

const BANNED_PROPERTY = (name: string) =>
  REFLECTIVE_NAMES.has(name) || name.startsWith("__") || name === "prepareStackTrace" || name === "captureStackTrace" || name === "stackTraceLimit"

/** Globals that aren't on SITE_SERVER_GLOBALS, which a string key may not name either. */
const BANNED_KEY_NAMES: ReadonlySet<string> = new Set([
  "fetch", "process", "require", "module", "exports", "eval", "Function", "Reflect", "Proxy", "globalThis", "global", "self", "window", "navigator",
  "XMLHttpRequest", "WebSocket", "EventSource", "__non_webpack_require__", "__webpack_require__", "__dirname", "__filename", "console", "Buffer",
  "setInterval", "setImmediate", "queueMicrotask", "performance", "WebAssembly", "Atomics", "SharedArrayBuffer", "importScripts", "Deno", "Bun",
])

/** Keys an object literal never has, as a name or a string. */
const OBJECT_KEY_NAMES: ReadonlySet<string> = new Set(["constructor", "__proto__", "prototype"])

const ARITHMETIC: ReadonlySet<string> = new Set(["+", "-", "*", "/", "%"])

const CALLS: ReadonlySet<string> = new Set(["CallExpression", "OptionalCallExpression", "NewExpression"])

/** What gives `this` a value other than the module: a non-arrow function, a method, or a class body. */
const THIS_SCOPES: ReadonlySet<string> = new Set([
  "FunctionDeclaration", "FunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod", "ClassBody", "StaticBlock",
])

/** Whether a computed member is written: assigned (itself or a property of it), updated, deleted, or a destructuring target. */
function isComputedWrite(member: Node, ancestors: Node[]): boolean {
  let current = member
  let index = 0
  while (isMemberNode(ancestors[index]) && ancestors[index].object === current) current = ancestors[index++]
  const parent = ancestors[index]
  if (parent?.type === "UpdateExpression" || (parent?.type === "UnaryExpression" && parent.operator === "delete")) return true
  while (PATTERN_PARENTS.has(ancestors[index]?.type)) {
    const above = ancestors[index]
    if ((above.type === "ObjectProperty" && above.key === current) || (above.type === "AssignmentPattern" && above.left !== current)) break
    current = ancestors[index++]
  }
  const target = ancestors[index]
  return (target?.type === "AssignmentExpression" && target.left === current) || ((target?.type === "ForOfStatement" || target?.type === "ForInStatement") && target.left === current)
}

/**
 * Whether a computed member is a plain read guarded by `Object.hasOwn(<object>, <key>)` on the same object and key:
 * in the same conditional (`?:` or `&&`), or an enclosing `if`. Neither may ever be assigned, and the value read is
 * never called or the object of a call. An own property can't reach the prototype, and object literals can't declare
 * a constructor key.
 */
function isGuardedRead(member: Node, ancestors: Node[], analysis: ScopeAnalysis): boolean {
  const [parent, grandparent] = ancestors
  const calls = (node: Node | undefined, callee: Node) => CALLS.has(node?.type ?? "") && node?.callee === callee
  if (calls(parent, member)) return false
  if (isMemberNode(parent) && parent.object === member && calls(grandparent, parent)) return false

  const unwritten = (binding: Binding) => !analysis.references.some((reference) => reference.binding === binding && isWrite(reference))
  /** The binding at the root of a plain path (`x` or `x.a.b`), when that path never changes. */
  const rootOf = (node: Node | undefined): Binding | null => {
    const inner = unwrapCast(node)
    if (inner?.type === "Identifier") {
      const binding = analysis.referenceOf(inner)?.binding ?? null
      return binding && unwritten(binding) ? binding : null
    }
    return isMemberNode(inner) && !inner.computed ? rootOf(inner.object) : null
  }
  const samePath = (a: Node | undefined, b: Node | undefined): boolean => {
    const left = unwrapCast(a)
    const right = unwrapCast(b)
    if (left?.type === "Identifier" && right?.type === "Identifier") {
      const binding = rootOf(left)
      return binding !== null && binding === analysis.referenceOf(right)?.binding
    }
    return isMemberNode(left) && isMemberNode(right) && !left.computed && !right.computed && memberName(left) === memberName(right) && samePath(left.object, right.object)
  }
  if (!rootOf(member.object) || !rootOf(member.property)) return false

  const guards = (test: Node | undefined): boolean => {
    const inner = unwrapCast(test)
    if (inner?.type === "LogicalExpression" && inner.operator === "&&") return guards(inner.left) || guards(inner.right)
    if (!isCallNode(inner) || !isMemberNode(inner.callee) || inner.callee.computed || memberName(inner.callee) !== "hasOwn") return false
    const object = inner.callee.object
    if (object?.type !== "Identifier" || object.name !== "Object" || analysis.referenceOf(object)?.binding) return false
    return samePath(inner.arguments[0], member.object) && samePath(inner.arguments[1], member.property)
  }
  let child = member
  for (const ancestor of ancestors) {
    if (ancestor.type === "ConditionalExpression" && ancestor.consequent === child && guards(ancestor.test)) return true
    if (ancestor.type === "LogicalExpression" && ancestor.operator === "&&" && ancestor.right === child && guards(ancestor.left)) return true
    if (ancestor.type === "IfStatement" && ancestor.consequent === child && guards(ancestor.test)) return true
    child = ancestor
  }
  return false
}

/**
 * The numeric loop counters: `for (let i = <number>; …; i++ | i-- | ++i | --i | i += <number> | i -= <number>)`,
 * where nothing else ever assigns `i`. Only these, never a parameter or another local, may be a computed key.
 */
function loopCounters(program: Node, analysis: ScopeAnalysis): Set<Binding> {
  const counters = new Set<Binding>()
  walk(program, (node) => {
    if (node.type !== "ForStatement" || node.init?.type !== "VariableDeclaration" || node.init.kind !== "let") return
    const [declarator, ...rest] = node.init.declarations
    if (rest.length > 0 || declarator?.id?.type !== "Identifier" || declarator.init?.type !== "NumericLiteral") return
    const name: string = declarator.id.name
    const update = node.update
    const counts =
      (update?.type === "UpdateExpression" && update.argument?.type === "Identifier" && update.argument.name === name) ||
      (update?.type === "AssignmentExpression" &&
        (update.operator === "+=" || update.operator === "-=") &&
        update.left?.type === "Identifier" &&
        update.left.name === name &&
        update.right?.type === "NumericLiteral")
    const binding = analysis.bindings.find((candidate) => candidate.node === declarator.id)
    if (!counts || !binding) return
    const counter = update.type === "UpdateExpression" ? update.argument : update.left
    const assignedElsewhere = analysis.references.some((reference) => reference.binding === binding && reference.node !== counter && isWrite(reference))
    if (!assignedElsewhere) counters.add(binding)
  })
  return counters
}

/** Unicode-escaped names, reflection and `constructor` in any form, and keys worked out at run time. */
function nameProblems(program: Node, code: string, analysis: ScopeAnalysis): string[] {
  const problems: string[] = []
  const counters = loopCounters(program, analysis)
  const property = (name: string) => {
    if (BANNED_PROPERTY(name)) problems.push(`It reaches .${name}, which isn't allowed in server code. Remove it.`)
    else if (BANNED_KEY_NAMES.has(name)) problems.push(`It reads the property ${name} by name, which isn't allowed in server code.`)
  }
  /** A number made only of numeric literals, loop counters and `<binding>.length`. */
  const isIndex = (key: Node): boolean => {
    if (key.type === "NumericLiteral") return true
    if (key.type === "Identifier") {
      const binding = analysis.referenceOf(key)?.binding
      return binding !== null && binding !== undefined && counters.has(binding)
    }
    if (isMemberNode(key) && !key.computed && memberName(key) === "length" && key.object?.type === "Identifier") {
      return Boolean(analysis.referenceOf(key.object)?.binding)
    }
    return key.type === "BinaryExpression" && ARITHMETIC.has(key.operator) && isIndex(key.left) && isIndex(key.right)
  }
  const computedKey = (key: Node, member?: Node, ancestors: Node[] = []) => {
    if (key.type === "StringLiteral") return property(key.value)
    if (isIndex(key)) return
    if (member && isComputedWrite(member, ancestors)) problems.push(COMPUTED_WRITE_MESSAGE)
    else if (!(member && isGuardedRead(member, ancestors, analysis))) problems.push(COMPUTED_MESSAGE)
  }
  walk(program, (node, ancestors) => {
    const [parent] = ancestors
    if ((node.type === "ObjectProperty" && parent?.type === "ObjectExpression") || node.type === "ObjectMethod") {
      const name = keyName(node)
      if (name !== null && OBJECT_KEY_NAMES.has(name)) problems.push(`It gives an object the key ${name}, which server code never does. Name the key something else.`)
    }
    if (node.type === "ObjectMethod" && (node.kind === "get" || node.kind === "set")) {
      problems.push("It gives an object literal a getter or setter, which server code never does. Use a plain property or a method (a class may have getters).")
    }
    if (node.type === "ThisExpression" && !ancestors.some((ancestor) => THIS_SCOPES.has(ancestor.type))) {
      problems.push("It uses `this` outside a function or class, which server code never does.")
    }
    if ((node.type === "Identifier" || node.type === "JSXIdentifier") && code.slice(node.start, node.start + node.name.length) !== node.name) {
      problems.push(`It writes the name ${node.name} with escapes (\\u…), which server code never does. Write names plainly.`)
    }
    if (isMemberNode(node)) {
      if (node.computed) computedKey(node.property, node, ancestors)
      else if (node.property?.type === "Identifier") {
        if (BANNED_PROPERTY(node.property.name)) property(node.property.name)
      } else if (node.property?.type === "PrivateName") {
        // #private is the class's own.
      }
    }
    if (node.type === "ObjectProperty" && parent?.type === "ObjectPattern") {
      if (node.computed) computedKey(node.key)
      else {
        const name = keyName(node)
        if (name !== null && (BANNED_PROPERTY(name) || BANNED_KEY_NAMES.has(name))) property(name)
      }
    }
  })
  for (const node of analysis.unsupported) {
    const what =
      node.type === "MetaProperty"
        ? `${node.meta?.name}.${node.property?.name}`
        : node.type === "TaggedTemplateExpression"
          ? "a tagged template (a function called with a template, such as String.raw`…`)"
          : "a TypeScript namespace, `import =` or `export =`"
    problems.push(`It uses ${what}, which server code never does.`)
  }
  return unique(problems)
}

// ---- Credentials ----

/** `process` never appears; credentials are read only with requireCredential("<literal>", ...), and env only for SITE_URL. */
function credentialProblems(blanked: string, analysis: ScopeAnalysis, ctx: SiteServerFileContext): string[] {
  const problems: string[] = []
  if (/\bprocess\b/.test(blanked)) problems.push(CREDENTIAL_MESSAGE)

  const names: string[] = []
  let misused = false
  let envMisused = false
  for (const { node, ancestors, binding } of analysis.references) {
    if (binding?.kind !== "import" || binding.typeOnly) continue
    const [parent] = ancestors
    if (binding.source === "@/server/http" && binding.imported === "requireCredential") {
      const first = isCallNode(parent) && parent.callee === node ? parent.arguments[0] : undefined
      if (first?.type === "StringLiteral") names.push(first.value)
      else misused = true
    }
    if (binding.source === "@/lib/env" && binding.imported === "env") {
      const property = isMemberNode(parent) && parent.object === node && !parent.computed && parent.property?.type === "Identifier" ? (parent.property.name as string) : null
      if (property === "SITE_URL") continue
      if (property === null) envMisused = true
      else if (isAppxName(property)) problems.push(APPX_MESSAGE)
      else if (ctx.credentialNames.includes(property)) problems.push(`It reads env.${property}, but credentials aren't in "@/lib/env". ${CREDENTIAL_MESSAGE}`)
      else problems.push(`It reads env.${property}, which "@/lib/env" doesn't have. ${ENV_ONLY_SITE_URL} ${CREDENTIAL_MESSAGE}`)
    }
  }

  for (const name of unique(names).filter((name) => !ctx.credentialNames.includes(name))) {
    problems.push(isAppxName(name) ? APPX_MESSAGE : `It reads ${name}, which isn't one of its credentials: ${ctx.credentialNames.join(", ") || "none"}.`)
  }
  if (misused) problems.push(NAME_WRITTEN_OUT)
  if (envMisused) problems.push(ENV_ONLY_SITE_URL)
  return unique(problems)
}

// ---- Stripe ----

const STRIPE_REFUSED_OPTIONS: ReadonlySet<string> = new Set(["httpAgent", "host", "port", "protocol"])

/** `Stripe` is the default import, used only as `new Stripe(key, { httpClient: Stripe.createFetchHttpClient(serverFetch) })`. */
function stripeProblems(program: Node, analysis: ScopeAnalysis, imports: Imports): string[] {
  const problems: string[] = []
  const isStripe = (node: Node | undefined) => imports.isImport(node, "default", "stripe")
  const approved = new Set<Node>()

  walk(program, (node) => {
    if (node.type === "NewExpression" && isStripe(node.callee)) {
      const options = node.arguments[1]
      const properties: Node[] = options?.type === "ObjectExpression" ? options.properties : []
      const clients = properties.filter((property) => property.type === "ObjectProperty" && !property.computed && keyName(property) === "httpClient")
      const plain = properties.every((property) => property.type === "ObjectProperty" && !property.computed && !STRIPE_REFUSED_OPTIONS.has(keyName(property) ?? ""))
      const client = clients[0]?.value
      const fetchClient =
        isCallNode(client) &&
        isMemberNode(client.callee) &&
        !client.callee.computed &&
        isStripe(client.callee.object) &&
        memberName(client.callee) === "createFetchHttpClient" &&
        client.arguments.length === 1 &&
        imports.isImport(client.arguments[0], "serverFetch", "@/server/http")
      if (node.arguments.length === 2 && plain && clients.length === 1 && fetchClient) {
        approved.add(node.callee)
        approved.add(client.callee.object)
      } else problems.push(STRIPE_MESSAGE)
    }
    if (isMemberNode(node) && ["createNodeHttpClient", "createDefaultHttpClient"].includes(memberName(node) ?? "")) problems.push(STRIPE_MESSAGE)
  })

  for (const { node, ancestors, binding } of analysis.references) {
    if (binding?.kind !== "import" || binding.source !== "stripe" || binding.typeOnly || approved.has(node)) continue
    // Stripe.errors.* are the SDK's error classes, for instanceof checks.
    const [parent] = ancestors
    if (isMemberNode(parent) && parent.object === node && !parent.computed && memberName(parent) === "errors") continue
    if (!(parent?.type === "NewExpression" && parent.callee === node)) problems.push(STRIPE_MESSAGE)
  }
  return unique(problems)
}

// ---- Memory ----

const MEMORY_TYPES: ReadonlySet<string> = new Set(["Map", "Set", "WeakMap", "WeakSet"])
const MUTATORS: ReadonlySet<string> = new Set(["push", "pop", "shift", "unshift", "splice", "set", "add", "delete", "clear", "sort", "reverse", "fill", "copyWithin"])
const PATTERN_PARENTS: ReadonlySet<string> = new Set(["ArrayPattern", "ObjectPattern", "RestElement", "AssignmentPattern", "ObjectProperty"])

/** Whether the reference writes to what it names: assigns it, updates it, deletes from it, or calls a mutating method on it. */
function isWrite({ node, ancestors }: Reference): boolean {
  let current = node
  let index = 0
  // `x.a.b` writes x too.
  while (isMemberNode(ancestors[index]) && ancestors[index].object === current) current = ancestors[index++]
  const parent = ancestors[index]
  if (current !== node && isMemberNode(current) && MUTATORS.has(memberName(current) ?? "") && isCallNode(parent) && parent.callee === current) return true
  if (parent?.type === "UpdateExpression") return true
  if (parent?.type === "UnaryExpression" && parent.operator === "delete") return true
  if (parent?.type === "CallExpression" && parent.arguments[0] === current && isMemberNode(parent.callee) && memberName(parent.callee) === "assign") {
    const object = parent.callee.object
    if (object?.type === "Identifier" && object.name === "Object") return true
  }
  // Through a destructuring target: `[a, b] = ...`, `({ a } = ...)`.
  while (PATTERN_PARENTS.has(ancestors[index]?.type)) {
    const above = ancestors[index]
    // A key, or a default's value, is read, not written.
    if ((above.type === "ObjectProperty" && above.key === current) || (above.type === "AssignmentPattern" && above.left !== current)) break
    current = ancestors[index++]
  }
  const target = ancestors[index]
  return (target?.type === "AssignmentExpression" && target.left === current) || ((target?.type === "ForOfStatement" || target?.type === "ForInStatement") && target.left === current)
}

const CAST_TYPES: ReadonlySet<string> = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "ParenthesizedExpression"])

function unwrapCast(node: Node | null | undefined): Node | null | undefined {
  let current = node
  while (current && CAST_TYPES.has(current.type)) current = current.expression
  return current
}

const COLLECTION_INITS: ReadonlySet<string> = new Set(["ArrayExpression", "ObjectExpression"])

/**
 * Whether a function returns something that keeps what its call made: a closure or a class, an object holding a
 * function or method, or an object (or a local) that captures a `let`, a `var` or a collection the function declares.
 * A plain object of literals and params keeps nothing.
 */
function returnsState(fn: Node, analysis: ScopeAnalysis): boolean {
  const inside = (node: Node) => node.start >= fn.start && node.end <= fn.end
  const isState = (binding: Binding | null | undefined) => {
    if (!binding || !inside(binding.node) || binding.kind === "param") return false
    if (binding.kind === "let" || binding.kind === "var") return true
    const init = unwrapCast(binding.declarator?.init)
    if (!init) return false
    if (COLLECTION_INITS.has(init.type)) return true
    return init.type === "NewExpression" && init.callee?.type === "Identifier" && MEMORY_TYPES.has(init.callee.name)
  }
  const keeps = (value: Node | null | undefined): boolean => {
    const inner = unwrapCast(value)
    if (!inner) return false
    if (inner.type === "ArrowFunctionExpression" || inner.type === "FunctionExpression" || inner.type === "ClassExpression") return true
    if (inner.type === "Identifier") return isState(analysis.referenceOf(inner)?.binding)
    if (inner.type !== "ObjectExpression") return false
    let found = false
    walk(inner, (node) => {
      if (node.type === "ObjectMethod" || isFunctionNode(node) || node.type === "ClassExpression") found = true
      if (node.type === "Identifier" && isState(analysis.referenceOf(node)?.binding)) found = true
    })
    return found
  }
  if (fn.body?.type !== "BlockStatement") return keeps(fn.body)
  let found = false
  walk(fn.body, (node, ancestors) => {
    if (node.type === "ReturnStatement" && !ancestors.some(isFunctionNode) && keeps(node.argument)) found = true
  })
  return found
}

/**
 * Memory that outlasts a request: a module-level `let` or `var`, a `new Map`/`Set`/`WeakMap` made when the module
 * loads, a module-level value a function writes to, a class's static fields, and a module-level IIFE or instance
 * of the file's own class.
 */
function keepsMemory(program: Node, analysis: ScopeAnalysis): boolean {
  // The file's own functions, by the identifier that names them, to tell a factory of closures or objects.
  const functions = new Map<Node, Node>()
  walk(program, (node) => {
    if (node.type === "FunctionDeclaration" && node.id) functions.set(node.id, node)
    if (node.type === "VariableDeclarator" && node.id?.type === "Identifier" && node.init && isFunctionNode(node.init)) functions.set(node.id, node.init)
  })
  const makesState = (callee: Node) => {
    const binding = callee.type === "Identifier" ? analysis.referenceOf(callee)?.binding : null
    const fn = binding && binding.kind !== "import" ? functions.get(binding.node) : undefined
    return fn !== undefined && returnsState(fn, analysis)
  }

  for (const statement of program.body as Node[]) {
    const node = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration" ? statement.declaration : statement
    if (node?.type === "VariableDeclaration" && (node.kind === "let" || node.kind === "var")) return true
    let found = false
    walk(node, (inner, ancestors) => {
      if (ancestors.some(isFunctionNode) || isFunctionNode(inner)) return
      if (inner.type === "NewExpression" && inner.callee?.type === "Identifier") {
        if (MEMORY_TYPES.has(inner.callee.name)) found = true
        if (analysis.referenceOf(inner.callee)?.binding?.kind === "class") found = true
      }
      if (isCallNode(inner) && (inner.callee?.type === "ArrowFunctionExpression" || inner.callee?.type === "FunctionExpression")) found = true
      // `const tick = makeCounter()`, where makeCounter is the file's own and returns a closure or an object.
      if (isCallNode(inner) && inner.callee && makesState(inner.callee)) found = true
    })
    if (found) return true
  }
  let found = false
  walk(program, (node) => {
    if ((node.type === "ClassProperty" || node.type === "ClassPrivateProperty" || node.type === "ClassAccessorProperty") && node.static) found = true
    if (node.type === "StaticBlock") found = true
  })
  if (found) return true
  return analysis.references.some((reference) => reference.binding?.scope === analysis.programScope && analysis.inFunction(reference.scope) && isWrite(reference))
}

// ---- Access, idempotency and webhooks ----

const WRITE_METHODS: ReadonlySet<string> = new Set(["insert", "insertOnce", "update", "remove"])

/** The `.insert(`, `.insertOnce(`, `.update(` and `.remove(` calls, in source order. */
function writeCalls(program: Node): Node[] {
  const calls: Node[] = []
  walk(program, (node) => {
    if (isCallNode(node) && isMemberNode(node.callee) && WRITE_METHODS.has(memberName(node.callee) ?? "")) calls.push(node)
  })
  return calls.sort((a, b) => a.start - b.start)
}

const unwrapAwait = (node: Node | undefined) => (node?.type === "AwaitExpression" ? node.argument : node)

/** Whether `call` is `<name>(<request>)` with the kit's function and the handler's own request. */
function callsWithRequest(call: Node | undefined, imports: Imports, name: string, source: string, request: Binding): boolean {
  if (!isCallNode(call) || !imports.isImport(call.callee, name, source) || call.arguments.length !== 1) return false
  return imports.binding(call.arguments[0]) === request
}

/** Whether a statement is `return x` or `throw ...`, or a block that starts with one. */
function stops(statement: Node | undefined, value?: Binding, imports?: Imports): boolean {
  const first = statement?.type === "BlockStatement" ? statement.body[0] : statement
  if (first?.type === "ThrowStatement") return value === undefined
  if (first?.type !== "ReturnStatement") return false
  return value === undefined || (imports !== undefined && imports.binding(first.argument) === value)
}

function accessProblems(handler: Node | null, analysis: ScopeAnalysis, imports: Imports, access: SiteServerFileContext["access"]): string[] {
  if (access !== "owner" && access !== "signed-in") return []
  const fn = handler?.arguments?.[0]
  const param = fn && (fn.type === "ArrowFunctionExpression" || fn.type === "FunctionExpression") ? fn.params[0] : undefined
  const request = param?.type === "Identifier" ? analysis.bindings.find((binding) => binding.node === param) : undefined
  const body: Node[] = fn?.body?.type === "BlockStatement" ? fn.body.body : []
  const [first, second] = body

  if (access === "signed-in") {
    const declared = first?.type === "VariableDeclaration" && first.kind === "const" && first.declarations.length === 1 ? first.declarations[0].init : undefined
    const awaited = first?.type === "ExpressionStatement" ? first.expression : declared
    const ok = request && awaited?.type === "AwaitExpression" && callsWithRequest(unwrapAwait(awaited), imports, "requireCaller", "@/server/auth", request)
    return ok ? [] : ['A signed-in route starts with `const caller = await requireCaller(request)` from "@/server/auth", as the first line of the function it passes to route().']
  }

  const declarator = first?.type === "VariableDeclaration" && first.kind === "const" && first.declarations.length === 1 ? first.declarations[0] : undefined
  const denied = declarator?.id?.type === "Identifier" ? analysis.bindings.find((binding) => binding.node === declarator.id) : undefined
  const checked =
    request &&
    denied &&
    declarator.init?.type === "AwaitExpression" &&
    callsWithRequest(declarator.init.argument, imports, "requireOwner", "@/server/owner", request) &&
    second?.type === "IfStatement" &&
    !second.alternate &&
    imports.binding(second.test) === denied &&
    stops(second.consequent, denied, imports)
  return checked
    ? []
    : ['An owner route starts with `const denied = await requireOwner(request); if (denied) return denied` from "@/server/owner", as the first two lines of the function it passes to route().']
}

function publicWriteProblems(program: Node, imports: Imports, ctx: SiteServerFileContext, writes: Node[]): string[] {
  if (ctx.access !== "public" || ctx.webhook || writes.length === 0) return []
  const forms = importCalls(program, imports, "readForm", "@/server/http")
  const json = importCalls(program, imports, "readJson", "@/server/http")
  return forms.length > 0 && json.length === 0
    ? []
    : [
        "A public route that saves records reads its input with `readForm(request, Schema, { bucket, limit, windowSeconds })`, which limits each visitor and checks the form's honeypot, never with readJson.",
      ]
}

function idempotencyProblems(program: Node, imports: Imports, ctx: SiteServerFileContext, writes: Node[]): string[] {
  const inserts = writes.filter((call) => memberName(call.callee) === "insertOnce")
  if (inserts.length === 0) return []
  const problems: string[] = []
  // A webhook's key is the event's own id; a page's request sends its key in the idempotency-key header.
  if (!ctx.webhook && importCalls(program, imports, "idempotencyKeyOf", "@/server/http").length === 0) {
    problems.push("insertOnce takes the request's key: `insertOnce(values, idempotencyKeyOf(request))`, which the page sends once per booking or order.")
  }
  walk(program, (node) => {
    if (!isCallNode(node) || !isMemberNode(node.callee) || memberName(node.callee) !== "collection") return
    const first = node.arguments[0]
    if (first?.type !== "StringLiteral") {
      problems.push('Write each collection\'s name out, such as data.asApp().collection("bookings"), in a file that calls insertOnce.')
      return
    }
    const name: string = first.value
    const collection = ctx.collections.find((candidate) => candidate.name === name)
    const key = collection?.fields.find((candidate) => candidate.name === "idempotencyKey")
    if (!collection) problems.push(`There's no ${name} collection in the plan, and insertOnce needs one with a unique idempotencyKey text field.`)
    else if (key?.type !== "string" || key.unique !== true) {
      problems.push(
        `The ${name} collection needs an idempotencyKey text field with unique set, so insertOnce can tell a resent request from a new one: add { name: "idempotencyKey", type: "string", unique: true } to it in the plan.`,
      )
    }
  })
  return unique(problems)
}

const SIGNATURE_PROBLEM =
  "A webhook checks the sender's signature before it saves anything: `await stripe.webhooks.constructEventAsync(payload, signature, secret)`, or `if (!(await verifyHmacSignature({ ... }))) return fail(...)`, before the first insert, insertOnce, update or remove."

/** Where each signature check of the file has taken effect: the end of the statement that refuses a bad one. */
function signatureChecks(program: Node, analysis: ScopeAnalysis, imports: Imports): number[] {
  const ends: number[] = []
  const gate = (test: Node, statement: Node) => statement.type === "IfStatement" && statement.test === test && !statement.alternate && stops(statement.consequent)
  walk(program, (node, ancestors) => {
    if (!isCallNode(node)) return
    let index = 0
    let current = node
    if (ancestors[0]?.type === "AwaitExpression") current = ancestors[index++]
    if (imports.isImport(node.callee, "verifyHmacSignature", "@/server/http")) {
      const parent = ancestors[index]
      // if (!(await verifyHmacSignature(...))) return ...
      if (parent?.type === "UnaryExpression" && parent.operator === "!" && gate(parent, ancestors[index + 1])) ends.push(ancestors[index + 1].end)
      // const valid = await verifyHmacSignature(...); if (!valid) return ...
      if (parent?.type === "VariableDeclarator" && parent.init === current && parent.id?.type === "Identifier" && ancestors[index + 1]?.kind === "const") {
        const valid = analysis.bindings.find((binding) => binding.node === parent.id)
        walk(program, (inner, [above]) => {
          if (inner.type === "UnaryExpression" && inner.operator === "!" && valid && imports.binding(inner.argument) === valid && above && gate(inner, above)) {
            ends.push(above.end)
          }
        })
      }
      return
    }
    // await <stripe>.webhooks.constructEventAsync(...), which throws on a bad signature.
    const callee = node.callee
    if (current === node || !isMemberNode(callee) || memberName(callee) !== "constructEventAsync") return
    const webhooks = callee.object
    if (!isMemberNode(webhooks) || memberName(webhooks) !== "webhooks") return
    const client = imports.binding(webhooks.object)
    const init = client?.kind === "const" ? client.declarator?.init : undefined
    if (init?.type === "NewExpression" && imports.isImport(init.callee, "default", "stripe")) ends.push(node.end)
  })
  return ends
}

function webhookProblems(program: Node, analysis: ScopeAnalysis, imports: Imports, writes: Node[]): string[] {
  const problems: string[] = []
  if (importCalls(program, imports, "readText", "@/server/http").length === 0) problems.push("A webhook reads its body with `readText(request)` from \"@/server/http\", exactly as it was signed.")
  const firstWrite = writes[0]?.start ?? Number.POSITIVE_INFINITY
  if (!signatureChecks(program, analysis, imports).some((end) => end <= firstWrite)) problems.push(SIGNATURE_PROBLEM)
  if (!writes.some((call) => memberName(call.callee) === "insertOnce")) problems.push("A webhook saves each event with `insertOnce(values, event.id)`, so an event sent twice is handled once.")
  return problems
}

// ---- Redirects ----

const isLocation = (value: unknown) => typeof value === "string" && value.toLowerCase() === "location"

/** A `location` header in any form, a 3xx status, or a redirect call: a route answers with ok({ url }) instead. */
function redirects(program: Node, analysis: ScopeAnalysis, imports: Imports): boolean {
  // What becomes headers: a `headers:` value, `new Headers(...)`'s argument, or a const used as either; as an
  // object, a list of pairs, or Object.fromEntries of a list of pairs.
  const headerValues = new Set<Node>()
  const headerBindings = new Set<Binding>()
  const asHeaders = (value: Node | undefined) => {
    const inner = unwrapCast(value)
    if (inner?.type === "ObjectExpression" || inner?.type === "ArrayExpression") headerValues.add(inner)
    if (isCallNode(inner) && isMemberNode(inner.callee) && memberName(inner.callee) === "fromEntries") asHeaders(inner.arguments[0])
    const binding = imports.binding(inner ?? undefined)
    if (binding && !headerBindings.has(binding)) {
      headerBindings.add(binding)
      asHeaders(binding.declarator?.init)
    }
  }
  const isHeadersNew = (node: Node | null | undefined) => node?.type === "NewExpression" && node.callee?.type === "Identifier" && node.callee.name === "Headers"
  walk(program, (node) => {
    if (node.type === "ObjectProperty" && keyName(node)?.toLowerCase() === "headers") asHeaders(node.value)
    if (isHeadersNew(node)) asHeaders(node.arguments[0])
  })
  /** A Headers value: `new Headers(...)`, a binding made with it, or a member chain ending in `.headers`. */
  const isHeaders = (receiver: Node | undefined): boolean => {
    const inner = unwrapCast(receiver)
    if (isHeadersNew(inner)) return true
    if (isMemberNode(inner) && memberName(inner) === "headers") return true
    return isHeadersNew(unwrapCast(imports.binding(inner ?? undefined)?.declarator?.init))
  }

  let found = false
  walk(program, (node, [parent]) => {
    if (node.type === "ObjectProperty" && parent && headerValues.has(parent) && (isLocation(keyName(node)) || (node.computed && node.key?.type !== "StringLiteral"))) found = true
    if (node.type === "SpreadElement" && parent && headerValues.has(parent)) found = true
    // A ["location", url] pair in a list that becomes headers. Anywhere else it's just a pair of strings.
    if (node.type === "ArrayExpression" && parent && headerValues.has(parent) && node.elements[0]?.type === "StringLiteral" && isLocation(node.elements[0].value)) {
      found = true
    }
    if (isCallNode(node) && isMemberNode(node.callee) && ["set", "append"].includes(memberName(node.callee) ?? "") && isHeaders(node.callee.object)) {
      if (node.arguments[0]?.type === "StringLiteral" && isLocation(node.arguments[0].value)) found = true
    }
    if (node.type === "ObjectProperty" && keyName(node) === "status" && node.value?.type === "NumericLiteral" && node.value.value >= 300 && node.value.value < 400) found = true
    if (isCallNode(node) && imports.isImport(node.callee, "ok", "@/server/http")) {
      const status = node.arguments[1]
      if (status?.type === "NumericLiteral" && status.value >= 300 && status.value < 400) found = true
    }
  })
  return found
}

// ---- The check ----

/**
 * Everything in a website's server route, helper or test that breaks the rules, as instructions for rewriting it.
 * Empty means valid.
 */
export function siteServerFileProblems(path: string, code: string, ctx: SiteServerFileContext): string[] {
  const kind = fileKind(path)
  if (!kind) return [`${path} isn't a file you can write. Write a route as app/api/<id>/route.ts, or a helper or its test in server/.`]

  const problems: string[] = []
  let compiles = true
  try {
    compileServerFile(path, code)
  } catch (error) {
    compiles = false
    problems.push(`It doesn't compile: ${error instanceof Error ? error.message : String(error)}.`)
  }
  const { program, error } = parseProgram(code)
  if (!program && /decorator/i.test(error ?? "")) problems.push("It uses a decorator (@…), which a site's server code doesn't support. Call the function directly instead.")
  else if (!program && compiles) problems.push(`It doesn't parse: ${error}.`)

  const views = scanCode(code)
  const blanked = views.blanked

  if (kind !== "route" && (ROUTE_CALL.test(blanked) || HANDLER_EXPORT.test(blanked))) {
    problems.push("Helpers can't handle requests: they have no route( call and no POST export. Move the handler into an app/api route.")
  }
  problems.push(...importProblems(path, kind, importSources(views), ctx))
  if (kind === "test" && /\bserverFetch\b/.test(blanked)) {
    problems.push("A test never calls serverFetch: it checks a pure helper's answers, with no calls out.")
  }
  if (/\bprocess\b/.test(blanked)) problems.push(CREDENTIAL_MESSAGE)

  const outside = literalUrlProblems(views.noComments, ctx.allowedHosts)
  problems.push(...outside)

  let usesNetworkGlobal = false
  if (program) {
    const analysis = analyzeScopes(program)
    const imports = importsOf(analysis)
    const handler = kind === "route" ? routeHandler(program, imports) : null
    if (handler) problems.push(...handler.problems)
    problems.push(...reexportProblems(analysis), ...importNameProblems(program), ...bindingNameProblems(analysis, kind))

    const globals = globalProblems(analysis)
    usesNetworkGlobal = globals.some((problem) => problem.includes(EGRESS_MESSAGE))
    problems.push(...globals, ...nameProblems(program, code, analysis))
    problems.push(...credentialProblems(blanked, analysis, ctx), ...stripeProblems(program, analysis, imports))
    if (keepsMemory(program, analysis)) problems.push(MEMORY_MESSAGE)

    const writes = writeCalls(program)
    if (kind === "route") {
      problems.push(...accessProblems(handler?.call ?? null, analysis, imports, ctx.access))
      problems.push(...publicWriteProblems(program, imports, ctx, writes))
      if (ctx.webhook) problems.push(...webhookProblems(program, analysis, imports, writes))
      if (redirects(program, analysis, imports)) problems.push(REDIRECT_PROBLEM)
    }
    problems.push(...idempotencyProblems(program, imports, ctx, writes))
  }

  // forbiddenProblems' advice for `globalThis[...]` names fetch, which websites never use.
  const forbidden = forbiddenProblems(views)
  problems.push(...(usesNetworkGlobal ? forbidden.filter((problem) => !problem.startsWith("It indexes globalThis")) : forbidden))
  if (findKeys(code).length > 0) problems.push(`It contains what looks like a key. ${CREDENTIAL_MESSAGE}`)

  return unique(problems)
}

const IMPURE_MODULES = ["@/server/data", "@/server/auth", "stripe"]

/** The helpers that need a `.test.ts` and lack one: those that don't reach data, sign-in, Stripe or serverFetch, and export a function. */
export function pureHelpersWithoutTests(files: { path: string; code: string }[]): string[] {
  const paths = new Set(files.map((file) => file.path))
  return files
    .filter((file) => fileKind(file.path) === "helper")
    .filter((file) => {
      const views = scanCode(file.code)
      if (importSources(views).some((source) => IMPURE_MODULES.includes(source))) return false
      if (/\bserverFetch\s*\(/.test(views.blanked)) return false
      const { program } = parseProgram(file.code)
      return program !== null && exportsFunction(program)
    })
    .filter((file) => !paths.has(file.path.replace(/\.ts$/, ".test.ts")))
    .map((file) => file.path)
}
