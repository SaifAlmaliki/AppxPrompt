// Small source helpers for checks over the site template's TypeScript.

import { readFileSync } from "node:fs"

import { parse } from "@babel/parser"

type Node = { type: string; [key: string]: any }

function program(code: string): Node[] {
  return parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] }).program.body as Node[]
}

/** Every module specifier the code imports or re-exports, type-only ones included. */
export function importSpecifiers(code: string): string[] {
  return program(code).flatMap((node) =>
    (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
    node.source
      ? [node.source.value as string]
      : [],
  )
}

function declaredNames(declaration: Node): string[] {
  if (declaration.type === "VariableDeclaration")
    return declaration.declarations.flatMap((d: Node) => (d.id.type === "Identifier" ? [d.id.name as string] : []))
  return declaration.id?.name ? [declaration.id.name as string] : []
}

/** The values a file exports (`default` for a default export); type-only exports are left out unless `types` is set. */
export function exportedNames(path: string, opts?: { types?: boolean }): string[] {
  const types = opts?.types === true
  return program(readFileSync(path, "utf8")).flatMap((node) => {
    if (node.type === "ExportDefaultDeclaration") return ["default"]
    if (node.type !== "ExportNamedDeclaration" || (node.exportKind === "type" && !types)) {
      return []
    }
    if (node.declaration) return node.declaration.type.startsWith("TS") && !types ? [] : declaredNames(node.declaration)
    return node.specifiers
      .filter((s: Node) => types || s.exportKind !== "type")
      .map((s: Node) => (s.exported.type === "Identifier" ? s.exported.name : s.exported.value) as string)
  })
}

/**
 * The source text of the type alias `name`'s right-hand side, with whitespace collapsed to single spaces and the
 * separator before each closing brace dropped, so a formatted `{ a: string; b: number; }` reads `{ a: string; b: number }`.
 */
export function typeSourceText(path: string, name: string): string | undefined {
  const code = readFileSync(path, "utf8")
  for (const node of program(code)) {
    const declaration = node.type === "ExportNamedDeclaration" ? node.declaration : node
    if (declaration?.type !== "TSTypeAliasDeclaration" || declaration.id.name !== name) continue
    const { start, end } = declaration.typeAnnotation as { start: number; end: number }
    return code
      .slice(start, end)
      .replace(/\s+/g, " ")
      .replace(/[;,]\s*\}/g, " }")
  }
  return undefined
}

function visit(node: unknown, onNode: (node: Node) => void) {
  if (Array.isArray(node)) {
    for (const child of node) visit(child, onNode)
    return
  }
  if (typeof node !== "object" || node === null) return
  const current = node as Node
  if (typeof current.type === "string") onNode(current)
  for (const [key, value] of Object.entries(current)) {
    if (key === "loc" || key === "leadingComments" || key === "trailingComments" || key === "innerComments") continue
    visit(value, onNode)
  }
}

function jsxName(name: Node): string {
  if (name.type === "JSXIdentifier") return name.name
  if (name.type === "JSXMemberExpression") return `${jsxName(name.object)}.${name.property.name}`
  return `${name.namespace.name}:${name.name.name}`
}

/** Each JSX element named one of `names`, with the names of the attributes written on it (spreads as `...`). */
export function jsxElements(path: string, names: string[]): { name: string; attributes: string[]; line: number }[] {
  const found: { name: string; attributes: string[]; line: number }[] = []
  visit(program(readFileSync(path, "utf8")), (node) => {
    if (node.type !== "JSXOpeningElement") return
    const name = jsxName(node.name)
    if (!names.includes(name)) return
    found.push({
      name,
      line: node.loc.start.line,
      attributes: node.attributes.map((a: Node) => (a.type === "JSXSpreadAttribute" ? "..." : jsxName(a.name))),
    })
  })
  return found
}

/**
 * The classes written on each JSX element's `className`: every string in it, through `cn(...)`, conditions and
 * ternaries, as one list per element. Classes held in a constant elsewhere aren't followed.
 */
export function jsxClassLists(code: string): { line: number; classes: string[] }[] {
  const found: { line: number; classes: string[] }[] = []
  visit(program(code), (node) => {
    if (node.type !== "JSXAttribute" || node.name.type !== "JSXIdentifier" || node.name.name !== "className") return
    const classes: string[] = []
    visit(node.value, (part) => {
      if (part.type === "StringLiteral") classes.push(...String(part.value).split(/\s+/))
      if (part.type === "TemplateElement") classes.push(...String(part.value.cooked ?? "").split(/\s+/))
    })
    found.push({ line: node.loc.start.line, classes: classes.filter(Boolean) })
  })
  return found
}

const TEXT_ATTRIBUTES = new Set(["placeholder", "title", "aria-label", "aria-description", "alt", "label"])

/** Words written into JSX (text between tags, or a text attribute's string), which should come in through props. */
export function jsxTextLiterals(code: string): string[] {
  const found: string[] = []
  visit(program(code), (node) => {
    if (node.type === "JSXText" && /\p{L}/u.test(node.value)) found.push(`${node.loc.start.line}: ${node.value.trim()}`)
    if (node.type === "JSXElement" || node.type === "JSXFragment") {
      for (const child of node.children as Node[])
        if (child.type === "JSXExpressionContainer" && child.expression.type === "StringLiteral" && /\p{L}/u.test(child.expression.value))
          found.push(`${child.loc.start.line}: ${child.expression.value}`)
    }
    if (node.type === "JSXAttribute" && node.name.type === "JSXIdentifier" && TEXT_ATTRIBUTES.has(node.name.name)) {
      const value = node.value?.type === "JSXExpressionContainer" ? node.value.expression : node.value
      if (value?.type === "StringLiteral" && /\p{L}/u.test(value.value)) found.push(`${node.loc.start.line}: ${node.name.name}=${value.value}`)
    }
  })
  return found
}
