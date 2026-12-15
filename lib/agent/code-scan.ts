import { parse } from "sucrase/dist/parser"
import { TokenType } from "sucrase/dist/parser/tokenizer/types"

// How generated server code is read for the rules every server file keeps, on mobile and on websites.

const IMPORT_SOURCE = /\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']/g

const URL_LITERAL = /https:\/\/[^\s"'`]+/g

// Names are checked in the code with strings blanked. The `["name"]` form needs the string, so it has its own pattern.
// [name, pattern, bracket pattern, message]. Without a message it says the name isn't allowed.
const NEVER = /(?!)/
const FORBIDDEN: [string, RegExp, RegExp?, string?][] = [
  ["eval", /\beval\b/, /\[\s*["'`]eval["'`]\s*\]/g],
  ["new Function", /\bnew\s+Function\b/],
  ["Function", /(?<!\bnew\s+)\bFunction\b/, /\[\s*["'`]Function["'`]\s*\]/g],
  ["require(", /\brequire\s*\(/],
  ["import(", /\bimport\s*\(/],
  ["process.binding", /\bprocess\s*\??\.\s*binding\b/],
  ["process.dlopen", /\bprocess\s*\??\.\s*dlopen\b/],
  ["globalThis.fetch =", /\bglobalThis\s*\.\s*fetch\s*=(?!=)/],
  [".constructor.constructor", /\.\s*constructor\s*\.\s*constructor\b/],
  [".constructor(", /\.\s*constructor\s*\(/],
  ["[constructor]", NEVER, /\[\s*["'`]constructor["'`]\s*\]/g, "It reaches .constructor through brackets, which isn't allowed in server code. Remove it."],
  ["Reflect", /\bReflect\b/, undefined, "It uses Reflect, which isn't allowed in server code. Use plain property access and Object.keys, Object.entries or Object.assign instead."],
  [
    "computed access on globalThis",
    /\b(?:globalThis|self|this)\s*(?:\?\.)?\s*\[/,
    undefined,
    "It indexes globalThis, self or this with brackets, which isn't allowed in server code. Use the global by name, such as fetch or crypto.",
  ],
]

/** Spaces for everything but line breaks, so positions and lines stay where they were. */
const blank = (text: string) => text.replace(/[^\n\r]/g, " ")

const unique = <T>(values: T[]) => [...new Set(values)]

export type CodeViews = {
  /** Comments blanked out. Strings and regular expressions are as written. */
  noComments: string
  /** Comments blanked out, and the text inside strings and templates. Quotes and `${...}` expressions stay. */
  blanked: string
}

/**
 * The file as the scanner reads it, so prose in a message or a comment is never mistaken for code,
 * and a regular expression or a template can't hide code. A file the scanner can't read is used as written.
 */
export function scanCode(code: string): CodeViews {
  let tokens: { type: number; start: number; end: number }[]
  try {
    tokens = parse(code, false, true, false).tokens
  } catch {
    return { noComments: code, blanked: code }
  }

  let noComments = ""
  let blanked = ""
  let at = 0
  for (const token of tokens) {
    const gap = blank(code.slice(at, token.start)) // only space and comments are between tokens
    const text = code.slice(token.start, token.end)
    noComments += gap + text
    if (token.type === TokenType.string) {
      blanked += gap + text.slice(0, 1) + blank(text.slice(1, -1)) + text.slice(-1)
    } else if (token.type === TokenType.template) {
      blanked += gap + blank(text)
    } else {
      blanked += gap + text
    }
    at = token.end
  }
  const rest = blank(code.slice(at))
  return { noComments: noComments + rest, blanked: blanked + rest }
}

/** Whether `pattern` (global) matches somewhere that is code: its first character isn't inside a string. */
export function hasCodeMatch(pattern: RegExp, { noComments, blanked }: CodeViews) {
  return [...noComments.matchAll(pattern)].some((match) => blanked[match.index] === noComments[match.index])
}

/** The specifiers of the file's imports, in order, as written. */
export function importSources({ noComments, blanked }: CodeViews): string[] {
  return (
    [...noComments.matchAll(IMPORT_SOURCE)]
      // The keyword has to be code, and not words inside a string.
      .filter((match) => blanked[match.index] === noComments[match.index])
      .map((match) => match[1] ?? match[2])
  )
}

/** The code that is never allowed in server code: running strings as code, reaching the runtime, and replacing fetch. */
export function forbiddenProblems(views: CodeViews): string[] {
  const forbidden = FORBIDDEN.filter(
    ([token, pattern, bracket]) =>
      (pattern.test(views.blanked) || (bracket !== undefined && hasCodeMatch(bracket, views))) &&
      !(token === "Function" && /\bnew\s+Function\b/.test(views.blanked))
  )
  return forbidden.map(([token, , , message]) => message ?? `It uses ${token}, which isn't allowed in server code.`)
}

/** `http://` anywhere, and every literal `https://` host that isn't one of `allowedHosts`. */
export function literalUrlProblems(source: string, allowedHosts: string[]): string[] {
  const problems: string[] = []
  if (/http:\/\//.test(source)) problems.push("It uses http://. Use https:// only.")
  const hosts: string[] = []
  for (const match of source.matchAll(URL_LITERAL)) {
    try {
      hosts.push(new URL(match[0]).hostname)
    } catch {
      // A host built from a variable isn't a literal one.
    }
  }
  for (const host of unique(hosts).filter((host) => !allowedHosts.includes(host))) {
    problems.push(`It calls ${host}, which isn't one of this service's hosts: ${allowedHosts.join(", ") || "none"}.`)
  }
  return problems
}
