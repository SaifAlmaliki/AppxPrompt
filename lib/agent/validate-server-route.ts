import { API_ROUTE_FILE, SERVER_HELPER_FILE, SYSTEM_SERVER_FILES } from "@/lib/agent-protocol"
import { forbiddenProblems, hasCodeMatch, importSources, literalUrlProblems, scanCode, type CodeViews } from "@/lib/agent/code-scan"
import { compileServerFile } from "@/lib/sandbox/routes"
import { findKeys } from "@/lib/services/key-patterns"

export type ServerRouteContext = {
  path: string
  credentialNames: string[]
  allowedHosts: string[]
  helperPaths: string[]
}

const HANDLER = /\bexport\s+(?:async\s+function\s+(?:GET|POST|PUT|PATCH|DELETE)\s*\(|const\s+(?:GET|POST|PUT|PATCH|DELETE)\s*[=:])/

const PROCESS = /\bprocess\b/g

// `process.env.NAME`, with whitespace, newlines and `?.` allowed between the tokens.
const ENV_DOT = /^\s*(?:\?\.|\.)\s*env\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/

// `process.env["NAME"]`
const ENV_BRACKET = /^\s*(?:\?\.|\.)\s*env\s*(?:\?\.)?\s*\[\s*(["'])([^"'\\\n]*)\1\s*\]/

// How `process` can be used other than by name: `process.x`, `process["x"]`.
const PROCESS_MEMBER = /^\s*(?:(?:\?\.|\.)\s*[A-Za-z_$]|\??\.?\s*\[)/

// What comes before `process` when it's passed around or stored: `= process`, `(process`, `{ process`.
const PROCESS_VALUE = /(?:[=(\[{,]|\.\.\.|\|\||&&|\?\?|\breturn)\s*$/

const PROCESS_KEY = /\[\s*["'`]process["'`]\s*\]/g

const ENV_MESSAGE = "Read each credential as process.env.NAME."

/**
 * The file in the project that an import points at, or null for a package or built-in.
 * `@/x` is the project root, a relative path is resolved against the importing file.
 */
export function serverImportTarget(from: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return `${specifier.slice(2)}.ts`
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null
  const parts = from.split("/").slice(0, -1)
  for (const segment of specifier.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") parts.pop()
    else parts.push(segment)
  }
  return `${parts.join("/")}.ts`
}

const unique = <T>(values: T[]) => [...new Set(values)]

function importProblems(views: CodeViews, ctx: ServerRouteContext) {
  const allowed = unique([...ctx.helperPaths, ...SYSTEM_SERVER_FILES])
  const unknown = importSources(views).filter((source) => {
    const target = serverImportTarget(ctx.path, source)
    return target === null || !allowed.includes(target)
  })
  if (unknown.length === 0) return []
  return [`It imports ${unique(unknown).join(", ")}, which isn't available. Server code may only import: ${allowed.join(", ")}.`]
}

/** `process` may only appear as `process.env.NAME` or `process.env["NAME"]`. */
function envProblems({ noComments, blanked }: CodeViews, credentialNames: string[]) {
  const names: string[] = []
  let misused = hasCodeMatch(PROCESS_KEY, { noComments, blanked })
  for (const match of blanked.matchAll(PROCESS)) {
    const after = noComments.slice(match.index + match[0].length)
    const name = ENV_DOT.exec(after)?.[1] ?? ENV_BRACKET.exec(after)?.[2]
    if (name !== undefined) names.push(name)
    else if (PROCESS_MEMBER.test(after) || PROCESS_VALUE.test(blanked.slice(0, match.index))) misused = true
  }

  const problems: string[] = []
  const ownNames = [...credentialNames, "NODE_ENV"]
  for (const name of unique(names).filter((name) => !ownNames.includes(name))) {
    problems.push(
      name.startsWith("APPXPROMPT_")
        ? `Don't read APPXPROMPT_ values. Use data from "@/server/data" instead.`
        : `It reads process.env.${name}, which isn't one of its credentials: ${credentialNames.join(", ") || "none"}.`
    )
  }
  if (misused) problems.push(ENV_MESSAGE)
  return problems
}

/**
 * Everything in a generated server route or helper that breaks the rules, as instructions for rewriting it. Empty means valid.
 * Imports, `process` and forbidden names are checked in the code with comments and the text of strings
 * blanked, so prose can't fail it and a regular expression can't hide anything. URLs are read from strings.
 */
export function validateServerRoute(code: string, ctx: ServerRouteContext): string[] {
  const isRoute = API_ROUTE_FILE.test(ctx.path)
  const isHelper = SERVER_HELPER_FILE.test(ctx.path)
  if ((!isRoute && !isHelper) || (SYSTEM_SERVER_FILES as readonly string[]).includes(ctx.path)) {
    return [`${ctx.path} isn't a file you can write.`]
  }

  const problems: string[] = []

  try {
    compileServerFile(ctx.path, code)
  } catch (error) {
    problems.push(`It doesn't compile: ${error instanceof Error ? error.message : String(error)}.`)
  }

  const views = scanCode(code)
  const source = views.noComments

  const hasHandler = HANDLER.test(views.blanked)
  if (isRoute && !hasHandler) {
    problems.push("It has no request handler. Export async function POST(request: Request): Promise<Response>.")
  }
  if (isHelper && hasHandler) {
    problems.push("Helpers can't handle requests. Move the handler into an app/api route.")
  }

  problems.push(...importProblems(views, ctx))
  problems.push(...envProblems(views, ctx.credentialNames))
  problems.push(...literalUrlProblems(source, ctx.allowedHosts))

  if (findKeys(code).length > 0) {
    problems.push("It contains what looks like a credential. Read it from process.env instead.")
  }

  problems.push(...forbiddenProblems(views))

  return problems
}
