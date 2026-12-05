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

/** The values a file exports (`default` for a default export); type-only exports are left out. */
export function exportedNames(path: string): string[] {
  return program(readFileSync(path, "utf8")).flatMap((node) => {
    if (node.type === "ExportDefaultDeclaration") return ["default"]
    if (node.type !== "ExportNamedDeclaration" || node.exportKind === "type") return []
    if (node.declaration) return node.declaration.type.startsWith("TS") ? [] : declaredNames(node.declaration)
    return node.specifiers
      .filter((s: Node) => s.exportKind !== "type")
      .map((s: Node) => (s.exported.type === "Identifier" ? s.exported.name : s.exported.value) as string)
  })
}
