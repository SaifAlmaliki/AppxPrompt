// A small scope resolver for the website's server files, so the checker can tell which name each reference in the
// code means: an import, a local binding, or nothing at all (a global). It reads @babel/parser's tree and follows
// what a TypeScript module can declare: imports, var/let/const (with patterns), functions and their params, classes,
// catch params and enums. Type positions are skipped, since types are gone when the code runs. `declare`d values
// bind nothing, because they don't exist at run time. Server only.

// Babel's node types are large and we only touch a few fields of them.
export type Node = { type: string; start: number; end: number; [key: string]: any }

export type Scope = { parent: Scope | null; kind: "program" | "function" | "block"; bindings: Map<string, Binding> }

export type Binding = {
  name: string
  kind: "import" | "var" | "let" | "const" | "param" | "function" | "class" | "catch" | "enum"
  /** The identifier that declares it. */
  node: Node
  scope: Scope
  /** The VariableDeclarator of a var, let or const. */
  declarator?: Node
  /** An import's module, and the name it takes from it ("default", "*" or the export's name). */
  source?: string
  imported?: string
  typeOnly?: boolean
}

export type Reference = { node: Node; ancestors: Node[]; scope: Scope; binding: Binding | null }

export type ScopeAnalysis = {
  programScope: Scope
  bindings: Binding[]
  references: Reference[]
  /** `export … from` and `export *`. */
  reexports: Node[]
  /** What a site's server code never uses: `import.meta`, namespaces, `import x = require()`, `export =`, tagged templates. */
  unsupported: Node[]
  referenceOf(node: Node): Reference | undefined
  /** Whether code in `scope` runs inside a function, rather than when the module loads. */
  inFunction(scope: Scope): boolean
}

const SKIPPED_KEYS: ReadonlySet<string> = new Set(["loc", "extra", "comments", "errors", "tokens", "leadingComments", "trailingComments", "innerComments"])
// The keys that hold types, which never run.
const TYPE_KEYS: ReadonlySet<string> = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeParameters",
  "superTypeArguments",
  "implements",
  "predicate",
])
const TYPE_DECLARATIONS: ReadonlySet<string> = new Set(["TSTypeAliasDeclaration", "TSInterfaceDeclaration", "TSDeclareFunction", "TSDeclareMethod", "TSIndexSignature"])
// A tagged template is a call without parentheses, which the checks that look for calls wouldn't see.
const UNSUPPORTED: ReadonlySet<string> = new Set([
  "MetaProperty",
  "TSModuleDeclaration",
  "TSImportEqualsDeclaration",
  "TSExportAssignment",
  "TSNamespaceExportDeclaration",
  "WithStatement",
  "TaggedTemplateExpression",
])
const FUNCTIONS: ReadonlySet<string> = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"])

export const isNode = (value: unknown): value is Node =>
  Boolean(value) && typeof value === "object" && typeof (value as { type?: unknown }).type === "string"

export function analyzeScopes(program: Node): ScopeAnalysis {
  const programScope: Scope = { parent: null, kind: "program", bindings: new Map() }
  const bindings: Binding[] = []
  const pending: { node: Node; ancestors: Node[]; scope: Scope }[] = []
  const reexports: Node[] = []
  const unsupported: Node[] = []

  const newScope = (parent: Scope, kind: Scope["kind"]): Scope => ({ parent, kind, bindings: new Map() })
  const functionScope = (scope: Scope): Scope => {
    let current = scope
    while (current.kind === "block" && current.parent) current = current.parent
    return current
  }
  const bind = (scope: Scope, node: Node, kind: Binding["kind"], extra: Partial<Binding> = {}) => {
    const binding: Binding = { name: node.name, kind, node, scope, ...extra }
    scope.bindings.set(node.name, binding)
    bindings.push(binding)
  }

  function declarePattern(pattern: Node | null, target: Scope, kind: Binding["kind"], scope: Scope, ancestors: Node[], declarator?: Node): void {
    if (!pattern) return
    const inner = [pattern, ...ancestors]
    switch (pattern.type) {
      case "Identifier":
        bind(target, pattern, kind, declarator ? { declarator } : {})
        return
      case "ObjectPattern":
        for (const property of pattern.properties) {
          if (property.type === "RestElement") declarePattern(property.argument, target, kind, scope, [property, ...inner], declarator)
          else {
            if (property.computed) visit(property.key, scope, [property, ...inner])
            declarePattern(property.value, target, kind, scope, [property, ...inner], declarator)
          }
        }
        return
      case "ArrayPattern":
        for (const element of pattern.elements) declarePattern(element, target, kind, scope, inner, declarator)
        return
      case "AssignmentPattern":
        declarePattern(pattern.left, target, kind, scope, inner, declarator)
        visit(pattern.right, scope, inner)
        return
      case "RestElement":
        declarePattern(pattern.argument, target, kind, scope, inner, declarator)
        return
      case "TSParameterProperty":
        declarePattern(pattern.parameter, target, kind, scope, inner, declarator)
        return
      default:
        visit(pattern, scope, ancestors)
    }
  }

  function visitFunction(node: Node, outer: Scope, ancestors: Node[]) {
    const scope = newScope(outer, "function")
    const inner = [node, ...ancestors]
    if (node.type === "FunctionExpression" && node.id) bind(scope, node.id, "function")
    for (const param of node.params) declarePattern(param, scope, "param", scope, inner)
    if (node.body?.type === "BlockStatement") visit(node.body.body, scope, [node.body, ...inner])
    else visit(node.body, scope, inner)
  }

  function visitClass(node: Node, scope: Scope, ancestors: Node[]) {
    const inner = [node, ...ancestors]
    visit(node.superClass, scope, inner)
    // Class members see `this`, so their values run as if in a function.
    const body = newScope(scope, "function")
    visit(node.body.body, body, [node.body, ...inner])
  }

  function visit(value: unknown, scope: Scope, ancestors: Node[]): void {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, scope, ancestors)
      return
    }
    if (!isNode(value)) return
    const node = value
    const inner = [node, ...ancestors]
    if (TYPE_DECLARATIONS.has(node.type)) return
    if (UNSUPPORTED.has(node.type)) {
      unsupported.push(node)
      return
    }
    switch (node.type) {
      case "Identifier":
        pending.push({ node, ancestors, scope })
        return
      case "ImportDeclaration":
        for (const specifier of node.specifiers ?? []) {
          const imported =
            specifier.type === "ImportDefaultSpecifier"
              ? "default"
              : specifier.type === "ImportNamespaceSpecifier"
                ? "*"
                : (specifier.imported?.name ?? specifier.imported?.value)
          bind(programScope, specifier.local, "import", {
            source: node.source.value,
            imported,
            typeOnly: node.importKind === "type" || specifier.importKind === "type",
          })
        }
        return
      case "ExportAllDeclaration":
        reexports.push(node)
        return
      case "ExportNamedDeclaration":
        if (node.source) {
          reexports.push(node)
          return
        }
        visit(node.declaration, scope, inner)
        if (node.exportKind !== "type") for (const specifier of node.specifiers ?? []) visit(specifier.local, scope, [specifier, ...inner])
        return
      case "VariableDeclaration": {
        if (node.declare) return
        const target = node.kind === "var" ? functionScope(scope) : scope
        const kind = node.kind === "var" ? "var" : node.kind === "let" ? "let" : "const"
        for (const declarator of node.declarations) {
          declarePattern(declarator.id, target, kind, scope, [declarator, ...inner], declarator)
          visit(declarator.init, scope, [declarator, ...inner])
        }
        return
      }
      case "FunctionDeclaration":
        if (node.declare) return
        if (node.id) bind(scope, node.id, "function")
        visitFunction(node, scope, ancestors)
        return
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        visitFunction(node, scope, ancestors)
        return
      case "ObjectMethod":
      case "ClassMethod":
      case "ClassPrivateMethod":
        if (node.computed) visit(node.key, scope, inner)
        visitFunction(node, scope, ancestors)
        return
      case "ClassDeclaration":
        if (node.declare) return
        if (node.id) bind(scope, node.id, "class")
        visitClass(node, scope, ancestors)
        return
      case "ClassExpression": {
        const own = newScope(scope, "block")
        if (node.id) bind(own, node.id, "class")
        visitClass(node, own, ancestors)
        return
      }
      case "ClassProperty":
      case "ClassPrivateProperty":
      case "ClassAccessorProperty":
        if (node.computed) visit(node.key, scope, inner)
        visit(node.value, scope, inner)
        return
      case "BlockStatement":
      case "StaticBlock":
        visit(node.body, newScope(scope, "block"), inner)
        return
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        const own = newScope(scope, "block")
        for (const key of ["init", "left", "test", "update", "right", "body"]) visit(node[key], own, inner)
        return
      }
      case "SwitchStatement":
        visit(node.discriminant, scope, inner)
        visit(node.cases, newScope(scope, "block"), inner)
        return
      case "CatchClause": {
        const own = newScope(scope, "block")
        declarePattern(node.param, own, "catch", own, inner)
        visit(node.body, own, inner)
        return
      }
      case "MemberExpression":
      case "OptionalMemberExpression":
        visit(node.object, scope, inner)
        if (node.computed) visit(node.property, scope, inner)
        return
      case "ObjectProperty":
        if (node.computed) visit(node.key, scope, inner)
        visit(node.value, scope, inner)
        return
      case "LabeledStatement":
        visit(node.body, scope, inner)
        return
      case "BreakStatement":
      case "ContinueStatement":
      case "PrivateName":
        return
      case "TSEnumDeclaration":
        if (node.declare) return
        bind(scope, node.id, "enum")
        for (const member of node.members ?? node.body?.members ?? []) visit(member.initializer, scope, [member, ...inner])
        return
    }
    for (const key of Object.keys(node)) {
      if (!SKIPPED_KEYS.has(key) && !TYPE_KEYS.has(key)) visit(node[key], scope, inner)
    }
  }

  visit(program.body, programScope, [program])

  const lookup = (scope: Scope, name: string): Binding | null => {
    for (let current: Scope | null = scope; current; current = current.parent) {
      const binding = current.bindings.get(name)
      if (binding) return binding
    }
    return null
  }
  const references: Reference[] = pending.map((entry) => ({ ...entry, binding: lookup(entry.scope, entry.node.name) }))
  const byNode = new Map(references.map((reference) => [reference.node, reference]))

  return {
    programScope,
    bindings,
    references,
    reexports,
    unsupported,
    referenceOf: (node) => byNode.get(node),
    inFunction(scope) {
      for (let current: Scope | null = scope; current; current = current.parent) if (current.kind === "function") return true
      return false
    },
  }
}

/** Whether a node is a function, whose body runs when it's called rather than where it's written. */
export const isFunctionNode = (node: Node) => FUNCTIONS.has(node.type)
