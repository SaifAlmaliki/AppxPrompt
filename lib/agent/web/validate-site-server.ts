// Checks a server file the website's agent writes (a route under app/api, a helper under server/, or a helper's
// test) before it's saved or run. Every problem says what to write instead. Names and calls are read from the code
// with comments and the text of strings blanked (lib/agent/code-scan.ts), so prose can't fail a file; the shapes
// that need structure (exports, module memory, credentials, redirects) are read from @babel/parser's tree. Server only.

import { parse } from "@babel/parser"

import type { DataCollection } from "@/lib/agent-protocol"
import { type CodeViews, forbiddenProblems, hasCodeMatch, importSources, literalUrlProblems, scanCode } from "@/lib/agent/code-scan"
import { serverImportTarget } from "@/lib/agent/validate-server-route"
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
  collections: DataCollection[]
}

// Babel's node types are large and we only touch a few fields of them.
type Node = { type: string; [key: string]: any }

const SKIPPED_KEYS: ReadonlySet<string> = new Set(["loc", "extra", "comments", "errors", "tokens", "leadingComments", "trailingComments", "innerComments"])

const isNode = (value: unknown): value is Node => Boolean(value) && typeof value === "object" && typeof (value as { type?: unknown }).type === "string"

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
const APPX_MESSAGE = 'Use "@/server/data" instead.'
const NAME_WRITTEN_OUT =
  'Call requireCredential by that name only, with the credential\'s name written out as a string, such as requireCredential("OPENAI_API_KEY", "openai").'
const ENV_ONLY_SITE_URL = 'From "@/lib/env" read only env.SITE_URL, as `import { env } from "@/lib/env"`.'

const isAppxName = (name: string) => name.startsWith("APPX_") || name.startsWith("APPXPROMPT_")

// ---- What a file is ----

type FileKind = "route" | "helper" | "test"

function fileKind(path: string): FileKind | null {
  const route = SITE_API_ROUTE_FILE.exec(path)
  if (route) return isReservedSiteRouteId(path.split("/")[2]) ? null : "route"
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

// ---- Exports ----

const HANDLER_EXPORT = /\bexport\s+(?:async\s+function\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|const\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*[=:])/
const ROUTE_CALL = /\broute\s*\(/

const ROUTE_EXPORT_MESSAGE = "A route's only export is `export const POST = route(async (request) => { ... })`, with route from \"@/server/http\"."

/** Whether a top-level statement is `export const POST = route(...)`. */
function isPostRoute(node: Node): boolean {
  const declaration = node.declaration
  if (node.type !== "ExportNamedDeclaration" || declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") return false
  const [declarator, ...rest] = declaration.declarations
  const init = declarator?.init
  return (
    rest.length === 0 &&
    declarator.id?.type === "Identifier" &&
    declarator.id.name === "POST" &&
    init?.type === "CallExpression" &&
    init.callee?.type === "Identifier" &&
    init.callee.name === "route"
  )
}

const isTypeExport = (node: Node) =>
  node.exportKind === "type" || node.declaration?.type === "TSTypeAliasDeclaration" || node.declaration?.type === "TSInterfaceDeclaration"

const EXPORT_TYPES: ReadonlySet<string> = new Set(["ExportNamedDeclaration", "ExportDefaultDeclaration", "ExportAllDeclaration", "TSExportAssignment"])

function routeExportProblems(program: Node): string[] {
  const exports = (program.body as Node[]).filter((node) => EXPORT_TYPES.has(node.type) && !isTypeExport(node))
  return exports.length === 1 && isPostRoute(exports[0]) ? [] : [ROUTE_EXPORT_MESSAGE]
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

// ---- Credentials ----

/** `process` never appears; credentials are read only with requireCredential("<literal>", ...), and env only for SITE_URL. */
function credentialProblems(views: CodeViews, program: Node | null, ctx: SiteServerFileContext): string[] {
  const problems: string[] = []
  if (/\bprocess\b/.test(views.blanked)) problems.push(CREDENTIAL_MESSAGE)
  if (!program) return problems

  const names: string[] = []
  let misused = false
  const envLocals = new Set<string>()
  let envMisused = false
  for (const node of program.body as Node[]) {
    if (node.type !== "ImportDeclaration") continue
    for (const specifier of node.specifiers ?? []) {
      const imported = specifier.imported?.name ?? specifier.imported?.value
      if (node.source.value === "@/lib/env") {
        if (specifier.type === "ImportSpecifier" && imported === "env" && specifier.local.name === "env") envLocals.add("env")
        else if (node.importKind !== "type" && specifier.importKind !== "type") envMisused = true
      }
      if (imported === "requireCredential" && specifier.local.name !== "requireCredential") misused = true
    }
    if (node.source.value === "@/server/http" && (node.specifiers ?? []).some((specifier: Node) => specifier.type === "ImportNamespaceSpecifier")) misused = true
  }

  walk(program, (node, [parent]) => {
    if (node.type !== "Identifier") return
    if (node.name === "requireCredential") {
      if (parent?.type === "ImportSpecifier") return
      const isCall = (parent?.type === "CallExpression" || parent?.type === "OptionalCallExpression") && parent.callee === node
      const first = isCall ? parent.arguments[0] : undefined
      if (first?.type === "StringLiteral") names.push(first.value)
      else misused = true
      return
    }
    if (!envLocals.has(node.name) || parent?.type === "ImportSpecifier") return
    // A property or a key named env isn't the import.
    if ((parent?.type === "MemberExpression" || parent?.type === "OptionalMemberExpression") && parent.property === node && !parent.computed) return
    if (parent?.type === "ObjectProperty" && parent.key === node && !parent.computed && !parent.shorthand) return
    const isMember = (parent?.type === "MemberExpression" || parent?.type === "OptionalMemberExpression") && parent.object === node
    const property = isMember && !parent.computed && parent.property?.type === "Identifier" ? (parent.property.name as string) : null
    if (property === "SITE_URL") return
    if (property === null) envMisused = true
    else if (isAppxName(property)) problems.push(APPX_MESSAGE)
    else if (ctx.credentialNames.includes(property)) {
      problems.push(`It reads env.${property}, but credentials aren't in "@/lib/env". ${CREDENTIAL_MESSAGE}`)
    } else {
      problems.push(`It reads env.${property}, which "@/lib/env" doesn't have. ${ENV_ONLY_SITE_URL} ${CREDENTIAL_MESSAGE}`)
    }
  })

  for (const name of unique(names).filter((name) => !ctx.credentialNames.includes(name))) {
    problems.push(isAppxName(name) ? APPX_MESSAGE : `It reads ${name}, which isn't one of its credentials: ${ctx.credentialNames.join(", ") || "none"}.`)
  }
  if (misused) problems.push(NAME_WRITTEN_OUT)
  if (envMisused) problems.push(ENV_ONLY_SITE_URL)
  return unique(problems)
}

// ---- Outside calls ----

// The ways out of the server other than serverFetch, as names in the code. A property (`x.self`) or an object key
// (`{ self: 1 }`) is another name, and `serverFetch` is another identifier.
const EGRESS = /(?<![\w$]|\.\s*|\?\.\s*)(?:fetch|XMLHttpRequest|WebSocket|EventSource|globalThis|self|window)(?![\w$])/g
const OBJECT_KEY_AFTER = /^\s*\??:/
// `;` separates the members of a type literal: `{ self: string; fetch: string }`.
const OBJECT_KEY_BEFORE = /[{,;]\s*$/

function usesEgress(blanked: string): boolean {
  for (const match of blanked.matchAll(EGRESS)) {
    const after = blanked.slice(match.index + match[0].length)
    const before = blanked.slice(0, match.index)
    if (OBJECT_KEY_AFTER.test(after) && OBJECT_KEY_BEFORE.test(before)) continue
    return true
  }
  return false
}

const NEW_STRIPE = /\bnew\s+Stripe\s*\(/
const STRIPE_CLIENT = /\bStripe\s*\.\s*createFetchHttpClient\s*\(\s*serverFetch\s*\)/
const STRIPE_MESSAGE = "Give Stripe the site's fetch: `new Stripe(key, { httpClient: Stripe.createFetchHttpClient(serverFetch) })`."

// forbiddenProblems' advice for `globalThis[...]` names fetch, which websites never use.
const INDEXES_GLOBAL = "It indexes globalThis"

function outsideCallProblems(views: CodeViews, ctx: SiteServerFileContext): string[] {
  const problems: string[] = []
  if (usesEgress(views.blanked)) problems.push(EGRESS_MESSAGE)
  problems.push(...literalUrlProblems(views.noComments, ctx.allowedHosts))
  if (NEW_STRIPE.test(views.blanked) && !STRIPE_CLIENT.test(views.blanked)) problems.push(STRIPE_MESSAGE)
  return problems
}

// ---- Memory ----

const MEMORY_TYPES: ReadonlySet<string> = new Set(["Map", "Set", "WeakMap", "WeakSet"])
const FUNCTION_TYPES: ReadonlySet<string> = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration", "ClassMethod", "ObjectMethod"])

/** A module-level `let` or `var`, or a `new Map`/`Set`/`WeakMap` made when the module loads. */
function keepsMemory(program: Node): boolean {
  for (const statement of program.body as Node[]) {
    const node = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration" ? statement.declaration : statement
    if (node?.type !== "VariableDeclaration") continue
    if (node.kind === "let" || node.kind === "var") return true
    let found = false
    walk(node.declarations, (inner, ancestors) => {
      if (inner.type !== "NewExpression" || inner.callee?.type !== "Identifier" || !MEMORY_TYPES.has(inner.callee.name)) return
      if (!ancestors.some((ancestor) => FUNCTION_TYPES.has(ancestor.type))) found = true
    })
    if (found) return true
  }
  return false
}

// ---- Access, idempotency and webhooks ----

const WRITES = /\.\s*(?:insert|insertOnce|update|remove)\s*\(/
const READ_FORM = /\breadForm\s*\(/
const READ_JSON = /\breadJson\s*\(/
const REQUIRE_CALLER = /\brequireCaller\s*\(\s*request\s*\)/
const OWNER_CHECK = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+requireOwner\s*\(\s*request\s*\)\s*;?\s*if\s*\(\s*\1\s*\)\s*(?:\{\s*)?return\s+\1\b/
const INSERT_ONCE = /\.\s*insertOnce\s*\(/
const KEY_OF_REQUEST = /\bidempotencyKeyOf\s*\(\s*request\s*\)/
const COLLECTION_CALL = /\.\s*collection\s*(?:<[^>()]*>)?\s*\(\s*(?:(["'])([^"'\\\n]*)\1\s*|([^)]*))\)/g

function accessProblems(views: CodeViews, access: SiteServerFileContext["access"], webhook: boolean): string[] {
  const { blanked } = views
  const problems: string[] = []
  if (access === "signed-in" && !REQUIRE_CALLER.test(blanked)) {
    problems.push('A signed-in route starts with `const caller = await requireCaller(request)` from "@/server/auth".')
  }
  if (access === "owner" && !OWNER_CHECK.test(blanked)) {
    problems.push('An owner route starts with `const denied = await requireOwner(request); if (denied) return denied` from "@/server/owner".')
  }
  // A webhook's caller is the service, which signs its body, so it reads readText and checks the signature instead.
  if (access === "public" && !webhook && WRITES.test(blanked) && (!READ_FORM.test(blanked) || READ_JSON.test(blanked))) {
    problems.push(
      "A public route that saves records reads its input with `readForm(request, Schema, { bucket, limit, windowSeconds })`, which limits each visitor and checks the form's honeypot, never with readJson.",
    )
  }
  return problems
}

function idempotencyProblems(views: CodeViews, collections: DataCollection[], webhook: boolean): string[] {
  if (!INSERT_ONCE.test(views.blanked)) return []
  const problems: string[] = []
  // A webhook's key is the event's own id; a page's request sends its key in the idempotency-key header.
  if (!webhook && !KEY_OF_REQUEST.test(views.blanked)) {
    problems.push("insertOnce takes the request's key: `insertOnce(values, idempotencyKeyOf(request))`, which the page sends once per booking or order.")
  }
  for (const match of views.noComments.matchAll(COLLECTION_CALL)) {
    if (views.blanked[match.index] !== views.noComments[match.index]) continue
    const name = match[2]
    if (name === undefined) {
      problems.push('Write each collection\'s name out, such as data.asApp().collection("bookings"), in a file that calls insertOnce.')
      continue
    }
    const collection = collections.find((candidate) => candidate.name === name)
    const key = collection?.fields.find((candidate) => candidate.name === "idempotencyKey")
    if (!collection) problems.push(`There's no ${name} collection in the plan, and insertOnce needs one with a unique idempotencyKey text field.`)
    else if (key?.type !== "string" || key.unique !== true) {
      problems.push(
        `The ${name} collection needs an idempotencyKey text field with unique set, so insertOnce can tell a resent request from a new one: add { name: "idempotencyKey", type: "string", unique: true } to it in the plan.`,
      )
    }
  }
  return unique(problems)
}

const READ_TEXT = /\breadText\s*\(/
const SIGNATURE_CHECK = /\b(?:constructEventAsync|verifyHmacSignature)\s*\(/

function webhookProblems(views: CodeViews): string[] {
  const problems: string[] = []
  if (!READ_TEXT.test(views.blanked) || !SIGNATURE_CHECK.test(views.blanked)) {
    problems.push(
      "A webhook reads its body with `readText(request)` and checks the sender's signature with `stripe.webhooks.constructEventAsync(...)` or `verifyHmacSignature(...)` before using it.",
    )
  }
  if (!INSERT_ONCE.test(views.blanked)) problems.push("A webhook saves each event with `insertOnce(values, event.id)`, so an event sent twice is handled once.")
  return problems
}

// ---- Redirects ----

const RESPONSE_REDIRECT = /\bResponse\s*(?:\?\.|\.)\s*redirect\b/
const SITE_PATH = /^\/(?![/\\])[^\\]*$/

const isLocation = (value: unknown) => typeof value === "string" && value.toLowerCase() === "location"

function keyName(property: Node): string | null {
  if (property.computed) return property.key?.type === "StringLiteral" ? property.key.value : null
  return property.key?.type === "Identifier" ? property.key.name : property.key?.type === "StringLiteral" ? property.key.value : null
}

/** A `location` header, a `redirect(` to anything but a path on this site, or Response.redirect. */
function redirectsOffSite(views: CodeViews, program: Node | null): boolean {
  if (RESPONSE_REDIRECT.test(views.blanked)) return true
  if (!program) return false
  let found = false
  walk(program, (node, [parent, grandparent]) => {
    if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
      const callee = node.callee
      const first = node.arguments[0]
      if (callee?.type === "Identifier" && (callee.name === "redirect" || callee.name === "permanentRedirect")) {
        if (first?.type !== "StringLiteral" || !SITE_PATH.test(first.value)) found = true
      }
      const method = callee?.type === "MemberExpression" && !callee.computed ? callee.property?.name : null
      if ((method === "set" || method === "append") && first?.type === "StringLiteral" && isLocation(first.value)) found = true
      return
    }
    // { location: ... } in a `headers` object or `new Headers({...})`.
    if (node.type !== "ObjectProperty" || !isLocation(keyName(node)) || parent?.type !== "ObjectExpression") return
    const inHeaders =
      (grandparent?.type === "ObjectProperty" && grandparent.value === parent && keyName(grandparent)?.toLowerCase() === "headers") ||
      (grandparent?.type === "NewExpression" && grandparent.callee?.type === "Identifier" && grandparent.callee.name === "Headers")
    if (inHeaders) found = true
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
  if (!program && compiles) problems.push(`It doesn't parse: ${error}.`)

  const views = scanCode(code)
  const blanked = views.blanked

  if (kind === "route" && program) problems.push(...routeExportProblems(program))
  if (kind !== "route" && (ROUTE_CALL.test(blanked) || HANDLER_EXPORT.test(blanked))) {
    problems.push("Helpers can't handle requests: they have no route( call and no POST export. Move the handler into an app/api route.")
  }

  problems.push(...importProblems(path, kind, importSources(views), ctx))
  if (kind === "test" && /\bserverFetch\b/.test(blanked)) {
    problems.push("A test never calls serverFetch: it checks a pure helper's answers, with no calls out.")
  }

  problems.push(...credentialProblems(views, program, ctx))
  const outside = outsideCallProblems(views, ctx)
  problems.push(...outside)

  const forbidden = forbiddenProblems(views)
  problems.push(...(outside.includes(EGRESS_MESSAGE) ? forbidden.filter((problem) => !problem.startsWith(INDEXES_GLOBAL)) : forbidden))
  if (hasCodeMatch(/\bconsole\b/g, views)) {
    problems.push("It uses console, which server code never does: throw or return fail(...), and the site reports what went wrong.")
  }
  if (findKeys(code).length > 0) problems.push(`It contains what looks like a key. ${CREDENTIAL_MESSAGE}`)

  if (program && keepsMemory(program)) problems.push(MEMORY_MESSAGE)

  const webhook = kind === "route" && path.split("/")[2].includes("webhook")
  if (kind === "route") problems.push(...accessProblems(views, ctx.access, webhook))
  problems.push(...idempotencyProblems(views, ctx.collections, webhook))
  if (webhook) problems.push(...webhookProblems(views))

  if (kind === "route" && redirectsOffSite(views, program)) {
    problems.push(`A route never sends the visitor anywhere itself, and redirect() only takes a path on this site, such as redirect("/thanks"). ${REDIRECT_MESSAGE}`)
  }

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
