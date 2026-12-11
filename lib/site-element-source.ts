// Finds an element of a website's code by the preview's source stamp, and writes the owner's edits into it: Tailwind
// classes, literal text, image src and alt, and the literal props of a section's call site. Loaded on demand with
// `await import("@/lib/site-element-source")`, as lib/element-source.ts is, so the parser stays out of the bundle
// until someone edits a page.
//
// Edits are applied to the code the preview runs, whose lines the elements are stamped with (by
// lib/generated-site/stamp.ts, with the same parser). Splicing keeps the rest of the file exactly as it was.

import { parse } from "@babel/parser"

import { parseSource } from "@/lib/element-source"
import { mergeSiteLists } from "@/lib/site-edit-state"
import {
  classGroupOf,
  copyListFieldsOf,
  copyPropsOf,
  isSiteImageSrc,
  responsiveGroupOf,
  SITE_CLASS_GROUPS,
  type SiteClassGroup,
  siteElementKind,
} from "@/lib/site-class-tokens"

// Babel's node types are large and only a few fields are read.
type Node = { type: string; start: number; end: number; loc: { start: { line: number } }; [key: string]: any }
type Splice = { start: number; end: number; text: string }

export type SiteElementEdit = {
  source: string
  classes?: Partial<Record<SiteClassGroup, string | null>>
  text?: string
  src?: string
  alt?: string
  /** A section call site's literal text props, by name. */
  props?: Record<string, string>
  /** A section call site's literal `image={{ src, alt }}`. */
  image?: { src?: string; alt?: string }
  /** The copy in a section call site's literal lists, by list prop, item index and field. */
  lists?: Record<string, Record<number, Record<string, string>>>
}

export type SiteComponentProp = { name: string; value: string; kind: "text" | "image-src" | "image-alt" }

/** A list prop of a call site, such as a Faq's `items={[{ question: "…", answer: "…" }]}`. */
export type SiteComponentList = {
  prop: string
  /** Its items' copy fields written as literals, by their place in the array. Empty when it's not editable. */
  items: { index: number; fields: { name: string; value: string }[]; chatOnly?: string[] }[]
  /** False when the array holds a spread or anything but plain objects: then only the AI can edit it. */
  editable: boolean
}

export type SiteElementInfo = {
  /** False when the element can't be found for sure: then only the AI can edit it. */
  editable: boolean
  reason?: "ambiguous" | "not-found" | "parse"
  /** The text, if it's written in the code rather than coming from data or props. */
  text: string | null
  classes: { editable: boolean; current: Partial<Record<SiteClassGroup, string>>; responsive: SiteClassGroup[] }
  src?: string
  alt?: string
  /** A component's call site, such as a page's `<HeroSplit … />`: the component's name. */
  componentName?: string
  /** Its props written as literals, after any spread: the ones the owner can edit by hand. */
  props?: SiteComponentProp[]
  /** It takes props from a spread (`{...copy.hero}`), which only the AI can edit. */
  spread?: boolean
  /** Its other props, which only the AI can edit: worked out when the site runs, written before a spread, or not copy. */
  chatOnly?: string[]
  /** Its lists written as array literals after any spread, whose copy the owner can edit by hand. */
  lists?: SiteComponentList[]
}

const CLASS_FUNCTIONS = new Set(["cn", "clsx", "cva", "tw"])
/** Setting an axis clears its sides too, which would otherwise win over it on that side. */
const SIDES: Partial<Record<SiteClassGroup, SiteClassGroup[]>> = { px: ["ps", "pe"], py: ["pt", "pb"] }

const isString = (value: unknown): value is string => typeof value === "string"

let parsed: { code: string; elements: Node[] } | null = null

function parseFile(code: string) {
  if (parsed?.code === code) return parsed
  // As lib/generated-site/stamp.ts parses, so the lines match its stamps.
  const ast = parse(code, { sourceType: "module", plugins: ["typescript", "jsx"] }) as unknown as Node
  const elements: Node[] = []
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!value || typeof value !== "object" || !("type" in value)) return
    const node = value as Node
    if (node.type === "JSXElement") elements.push(node)
    for (const key of Object.keys(node)) {
      if (key !== "loc" && key !== "extra" && key !== "comments" && key !== "errors" && key !== "tokens") visit(node[key])
    }
  }
  visit(ast.program)
  parsed = { code, elements }
  return parsed
}

/** As the stamp names it: <motion.div> after its last part. */
function tagName(element: Node) {
  const name = element.openingElement.name
  return String(name.type === "JSXMemberExpression" ? name.property.name : name.name)
}

type Located = { element: Node } | { reason: "ambiguous" | "not-found" | "parse" }

/** Only the line and tag are stamped, so two of the same tag on one line can't be told apart. */
function locate(code: string, source: string): Located {
  const location = parseSource(source)
  if (!location) return { reason: "not-found" }
  let elements: Node[]
  try {
    elements = parseFile(code).elements
  } catch {
    return { reason: "parse" }
  }
  const matches = elements.filter((element) => element.loc.start.line === location.line && tagName(element) === location.type)
  if (matches.length === 1) return { element: matches[0] }
  return { reason: matches.length === 0 ? "not-found" : "ambiguous" }
}

function attribute(element: Node, name: string): Node | undefined {
  return element.openingElement.attributes.find((attr: Node) => attr.type === "JSXAttribute" && attr.name.name === name)
}

function endOfTagName(element: Node) {
  const opening = element.openingElement
  return opening.typeArguments?.end ?? opening.typeParameters?.end ?? opening.name.end
}

const isStaticString = (node: Node | undefined) => node?.type === "StringLiteral" || (node?.type === "TemplateLiteral" && node.expressions.length === 0)

const cooked = (node: Node): string => (node.type === "StringLiteral" ? node.value : node.quasis[0].value.cooked)

/** The literal value of an attribute (`a="…"`, `a={"…"}`, ``a={`…`}``), or undefined. */
function literalValue(value: Node | null | undefined): string | undefined {
  if (!value) return undefined
  if (value.type === "StringLiteral") return value.value
  if (value.type === "JSXExpressionContainer" && isStaticString(value.expression)) return cooked(value.expression)
  return undefined
}

// ---------- Classes ----------

type ClassString = { kind: "none" } | { kind: "dynamic" } | { kind: "static"; start: number; end: number; tokens: string[] }

/** The class string written in the code, which is all that can be edited by hand. */
function classString(code: string, element: Node): ClassString {
  const attr = attribute(element, "className")
  if (!attr) return { kind: "none" }
  let node: Node | undefined
  const value = attr.value
  if (value?.type === "StringLiteral") node = value
  else if (value?.type === "JSXExpressionContainer") {
    const expression = value.expression
    if (isStaticString(expression)) node = expression
    else if (expression.type === "CallExpression" && expression.callee.type === "Identifier" && CLASS_FUNCTIONS.has(expression.callee.name)) {
      node = expression.arguments.find(isStaticString)
    }
  }
  if (!node) return { kind: "dynamic" }
  const start = node.start + 1
  const end = node.end - 1
  const raw = code.slice(start, end)
  // Escapes would need cooking and re-escaping, and classes never need them.
  if (raw.includes("\\")) return { kind: "dynamic" }
  return { kind: "static", start, end, tokens: raw.split(/\s+/).filter(Boolean) }
}

/** A section's call site takes the props its type names, which may not include className. */
function acceptsNewClassName(element: Node) {
  const tag = tagName(element)
  return !/^[A-Z]/.test(tag) || siteElementKind(tag) !== "container"
}

function classSplices(code: string, element: Node, classes: SiteElementEdit["classes"]): Splice[] {
  const entries = Object.entries(classes ?? {}).filter(
    (entry): entry is [SiteClassGroup, string | null] =>
      Object.hasOwn(SITE_CLASS_GROUPS, entry[0]) && (entry[1] === null || SITE_CLASS_GROUPS[entry[0] as SiteClassGroup].values.includes(entry[1] as string)),
  )
  if (entries.length === 0) return []
  const added = entries.flatMap(([, value]) => (value === null ? [] : [value]))
  const current = classString(code, element)
  if (current.kind === "dynamic") return []
  if (current.kind === "none") {
    if (added.length === 0 || !acceptsNewClassName(element)) return []
    const at = endOfTagName(element)
    return [{ start: at, end: at, text: ` className="${added.join(" ")}"` }]
  }
  const cleared = entries.flatMap(([group, value]) => [group, ...(value === null ? [] : (SIDES[group] ?? []))])
  const kept = current.tokens.filter((token) => !cleared.some((group) => SITE_CLASS_GROUPS[group].family.test(token)))
  const next = [...kept, ...added]
  // The same classes in another order are the same styles: leave the code as it is.
  const sorted = (tokens: string[]) => [...tokens].sort().join(" ")
  return sorted(next) === sorted(current.tokens) ? [] : [{ start: current.start, end: current.end, text: next.join(" ") }]
}

function inspectClasses(code: string, element: Node): SiteElementInfo["classes"] {
  const current = classString(code, element)
  if (current.kind === "dynamic") return { editable: false, current: {}, responsive: [] }
  if (current.kind === "none") return { editable: acceptsNewClassName(element), current: {}, responsive: [] }
  const groups: Partial<Record<SiteClassGroup, string>> = {}
  const responsive = new Set<SiteClassGroup>()
  for (const token of current.tokens) {
    const group = classGroupOf(token)
    if (group) groups[group] = token
    const variant = responsiveGroupOf(token)
    if (variant) responsive.add(variant)
  }
  const order = Object.keys(SITE_CLASS_GROUPS) as SiteClassGroup[]
  return { editable: true, current: groups, responsive: order.filter((group) => responsive.has(group)) }
}

// ---------- Text and attributes ----------

/** JSX text as React renders it: each line trimmed where it meets a line break, the lines joined with a space. */
function jsxText(value: string) {
  const lines = value.split(/\r\n|\n|\r/)
  let lastNonEmpty = 0
  lines.forEach((line, i) => {
    if (/[^ \t]/.test(line)) lastNonEmpty = i
  })
  let text = ""
  lines.forEach((line, i) => {
    let trimmed = line.replace(/\t/g, " ")
    if (i > 0) trimmed = trimmed.replace(/^[ ]+/, "")
    if (i < lines.length - 1) trimmed = trimmed.replace(/[ ]+$/, "")
    if (trimmed) text += i === lastNonEmpty ? trimmed : `${trimmed} `
  })
  return text
}

/** The text an element holds when it's written right there in the code, or null. */
function literalText(element: Node): string | null {
  const children = element.children as Node[]
  if (children.length === 0) return element.closingElement ? "" : null
  let text = ""
  for (const child of children) {
    if (child.type === "JSXText") text += jsxText(child.value)
    else if (child.type === "JSXExpressionContainer" && isStaticString(child.expression)) text += cooked(child.expression)
    else if (child.type === "JSXExpressionContainer" && child.expression.type === "JSXEmptyExpression") continue
    else return null
  }
  return text
}

/** A JS string literal. JSON leaves U+2028 and U+2029 raw, which are line breaks to the parser and most editors. */
const stringLiteral = (value: string) => JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")

/** Plain JSX text when it reads back the same and a formatter can't change it, otherwise a string. */
function formatText(text: string) {
  const plain = text !== "" && !/[{}<>&\r\n\t\u2028\u2029]/.test(text) && text === text.trim() && !text.includes("  ")
  return plain ? text : `{${stringLiteral(text)}}`
}

function formatAttribute(name: string, value: string) {
  const plain = !/["\\{}<>&\r\n\u2028\u2029]/.test(value)
  return plain ? `${name}="${value}"` : `${name}={${stringLiteral(value)}}`
}

function textSplices(element: Node, text: unknown): Splice[] {
  if (!isString(text)) return []
  const current = literalText(element)
  if (current === null || current === text) return []
  const children = element.children as Node[]
  const start = children[0]?.start ?? element.openingElement.end
  return [{ start, end: children.at(-1)?.end ?? start, text: formatText(text) }]
}

function imageSplices(element: Node, edit: SiteElementEdit): Splice[] {
  if (siteElementKind(tagName(element)) !== "image") return []
  const splices: Splice[] = []
  for (const name of ["src", "alt"] as const) {
    const value: unknown = edit[name]
    if (!isString(value) || (name === "src" && !isSiteImageSrc(value))) continue
    const existing = attribute(element, name)
    if (!existing) {
      const at = endOfTagName(element)
      splices.push({ start: at, end: at, text: ` ${formatAttribute(name, value)}` })
    } else {
      const current = literalValue(existing.value)
      if (current !== undefined && current !== value) splices.push({ start: existing.start, end: existing.end, text: formatAttribute(name, value) })
    }
  }
  return splices
}

// ---------- Component call sites ----------

const isComponentCall = (element: Node) => /^[A-Z]/.test(tagName(element)) && siteElementKind(tagName(element)) === "container"

function propertyName(property: Node) {
  if (property.type !== "ObjectProperty" || property.computed) return null
  return property.key.type === "Identifier" ? property.key.name : property.key.type === "StringLiteral" ? property.key.value : null
}

type PropSite = SiteComponentProp & { node: Node }
type ListSite = Omit<SiteComponentList, "items"> & {
  items: { index: number; fields: { name: string; value: string; node: Node }[]; chatOnly?: string[] }[]
}

/**
 * A list prop written as an array literal of plain objects, and each object's copy fields written as literals. Any
 * spread, computed key, method or other element could change what the items say or where they are, so then it's left
 * to the AI. Null when it's not an array literal at all.
 */
function listSite(prop: string, value: Node | null | undefined, fields: readonly string[]): ListSite | null {
  let array: Node | null = value?.type === "JSXExpressionContainer" ? value.expression : null
  // `[…] as const` and `[…] satisfies FaqItem[]` are the same array to the site; only the type checker reads the rest.
  while (array?.type === "TSAsExpression" || array?.type === "TSSatisfiesExpression") array = array.expression
  if (array?.type !== "ArrayExpression") return null
  const objects = array.elements as (Node | null)[]
  const plain = objects.every(
    (object) => object?.type === "ObjectExpression" && (object.properties as Node[]).every((p) => p.type === "ObjectProperty" && !p.computed),
  )
  if (!plain) return { prop, editable: false, items: [] }
  const items = (objects as Node[]).map((object, index) => {
    const found: ListSite["items"][number]["fields"] = []
    const chatOnly: string[] = []
    for (const field of fields) {
      // The last of a key is the one that counts.
      const property = (object.properties as Node[]).findLast((p) => propertyName(p) === field)
      if (!property) continue
      if (isStaticString(property.value)) found.push({ name: field, value: cooked(property.value), node: property.value })
      else chatOnly.push(field)
    }
    return chatOnly.length > 0 ? { index, fields: found, chatOnly } : { index, fields: found }
  })
  return { prop, editable: true, items }
}

/**
 * A call site's props the owner can edit by hand: literal copy after the last spread, since a spread may override
 * any prop before it. Copy is what lib/site-class-tokens.ts's copyPropsOf names, so an unknown prop fails closed,
 * and the copy in a list is the fields its copyListFieldsOf names. Every other prop is chat-only.
 */
function componentProps(element: Node): { props: PropSite[]; lists: ListSite[]; chatOnly: string[]; spread: boolean } {
  const copy = copyPropsOf(tagName(element))
  const listFields = copyListFieldsOf(tagName(element))
  const attributes = element.openingElement.attributes as Node[]
  const lastSpread = attributes.findLastIndex((attr) => attr.type === "JSXSpreadAttribute")
  const props: PropSite[] = []
  const lists = new Map<string, ListSite>()
  const chatOnly = new Set<string>()
  attributes.forEach((attr, i) => {
    if (attr.type !== "JSXAttribute") return
    const name = attr.name.type === "JSXIdentifier" ? String(attr.name.name) : `${attr.name.namespace.name}:${attr.name.name.name}`
    if (i < lastSpread || attr.name.type !== "JSXIdentifier") return chatOnly.add(name)
    if (Object.hasOwn(listFields, name)) {
      const list = listSite(name, attr.value, listFields[name])
      if (list) lists.set(name, list)
      if (!list?.editable) chatOnly.add(name)
      return
    }
    if (name === "image" && copy.image) {
      const object = attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : null
      if (object?.type !== "ObjectExpression") return chatOnly.add(name)
      for (const key of ["src", "alt"] as const) {
        const property = (object.properties as Node[]).findLast((p) => propertyName(p) === key)
        if (property && isStaticString(property.value)) props.push({ name, value: cooked(property.value), kind: `image-${key}`, node: property.value })
        else if (property) chatOnly.add(name)
      }
      // A spread in the object may override what it says.
      if ((object.properties as Node[]).some((p) => p.type !== "ObjectProperty")) chatOnly.add(name)
      return
    }
    const value = copy.text.includes(name) ? literalValue(attr.value) : undefined
    if (value === undefined) chatOnly.add(name)
    else props.push({ name, value, kind: "text", node: attr })
  })
  return { props, lists: [...lists.values()], chatOnly: [...chatOnly], spread: lastSpread >= 0 }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

/** Each field edit to a list's copy, written as a string literal in place of the one there; nothing is added or moved. */
function listSplices(lists: ListSite[], edit: SiteElementEdit["lists"]): Splice[] {
  if (!isRecord(edit)) return []
  const splices: Splice[] = []
  for (const list of lists) {
    const byIndex = Object.hasOwn(edit, list.prop) ? edit[list.prop] : undefined
    if (!list.editable || !isRecord(byIndex)) continue
    for (const [key, fields] of Object.entries(byIndex)) {
      const item = /^(?:0|[1-9]\d*)$/.test(key) ? list.items[Number(key)] : undefined
      if (!item || !isRecord(fields)) continue
      for (const [name, value] of Object.entries(fields)) {
        const field = item.fields.find((f) => f.name === name)
        if (field && isString(value) && value !== field.value) splices.push({ start: field.node.start, end: field.node.end, text: stringLiteral(value) })
      }
    }
  }
  return splices
}

function propSplices(element: Node, edit: SiteElementEdit): Splice[] {
  if (!isComponentCall(element) || (!edit.props && !edit.image && !edit.lists)) return []
  const { props, lists } = componentProps(element)
  const splices: Splice[] = []
  const texts = edit.props && typeof edit.props === "object" ? Object.entries(edit.props) : []
  for (const [name, value] of texts) {
    const prop = props.findLast((p) => p.kind === "text" && p.name === name)
    if (prop && isString(value) && value !== prop.value) splices.push({ start: prop.node.start, end: prop.node.end, text: formatAttribute(name, value) })
  }
  for (const key of ["src", "alt"] as const) {
    const value: unknown = edit.image?.[key]
    const prop = props.find((p) => p.kind === `image-${key}`)
    if (!prop || !isString(value) || value === prop.value || (key === "src" && !isSiteImageSrc(value))) continue
    splices.push({ start: prop.node.start, end: prop.node.end, text: stringLiteral(value) })
  }
  return [...splices, ...listSplices(lists, edit.lists)]
}

// ---------- Reading ----------

export function inspectSiteElement(code: string, source: string): SiteElementInfo {
  const located = locate(code, source)
  if (!("element" in located)) return { editable: false, reason: located.reason, text: null, classes: { editable: false, current: {}, responsive: [] } }
  const { element } = located
  const info: SiteElementInfo = { editable: true, text: literalText(element), classes: inspectClasses(code, element) }
  const src = literalValue(attribute(element, "src")?.value)
  const alt = literalValue(attribute(element, "alt")?.value)
  if (src !== undefined) info.src = src
  if (alt !== undefined) info.alt = alt
  if (isComponentCall(element)) {
    const { props, lists, chatOnly, spread } = componentProps(element)
    info.componentName = tagName(element)
    info.props = props.map(({ name, value, kind }) => ({ name, value, kind }))
    info.spread = spread
    info.chatOnly = chatOnly
    info.lists = lists.map(({ items, ...list }) => ({
      ...list,
      items: items.map(({ fields, ...item }) => ({ ...item, fields: fields.map(({ name, value }) => ({ name, value })) })),
    }))
  }
  return info
}

/**
 * Where the element `source` stamps is among the file's elements of its tag, in the order they're written, and how
 * many there are. Its line alone can't tell two of a kind apart once lines move: the same tag can be at that line and
 * be another one. Null when the element can't be found for sure.
 */
export function siteElementOrdinal(code: string, source: string): { index: number; count: number } | null {
  const located = locate(code, source)
  if (!("element" in located)) return null
  const tag = tagName(located.element)
  const same = parseFile(code)
    .elements.filter((element) => tagName(element) === tag)
    .sort((a, b) => a.start - b.start)
  return { index: same.indexOf(located.element), count: same.length }
}

// ---------- Writing ----------

function merge(a: SiteElementEdit, b: SiteElementEdit): SiteElementEdit {
  return {
    ...a,
    ...Object.fromEntries(Object.entries(b).filter(([, value]) => value !== undefined)),
    classes: { ...a.classes, ...b.classes },
    props: { ...a.props, ...b.props },
    image: { ...a.image, ...b.image },
    lists: mergeSiteLists(a.lists, b.lists),
  }
}

function allSplices(code: string, edits: SiteElementEdit[]): Splice[] {
  const bySource = new Map<string, SiteElementEdit>()
  for (const edit of edits) bySource.set(edit.source, bySource.has(edit.source) ? merge(bySource.get(edit.source)!, edit) : edit)
  const splices: Splice[] = []
  for (const [source, edit] of bySource) {
    const located = locate(code, source)
    if (!("element" in located)) continue
    const { element } = located
    splices.push(...classSplices(code, element, edit.classes), ...imageSplices(element, edit), ...propSplices(element, edit), ...textSplices(element, edit.text))
  }
  // Stable, so insertions at one point keep their order; an overlapping splice can't happen, but would be dropped.
  const sorted = splices.sort((a, b) => a.start - b.start)
  return sorted.filter((splice, i) => i === 0 || splice.start >= sorted[i - 1].end)
}

function applySplices(code: string, splices: Splice[]) {
  let next = ""
  let position = 0
  for (const splice of splices) {
    next += code.slice(position, splice.start) + splice.text
    position = splice.end
  }
  return next + code.slice(position)
}

/** `code` with the edit written in. Code is returned as it is when the element can't be found for sure. */
export function applySiteElementEdit(code: string, edit: SiteElementEdit): string {
  return applySiteElementEdits(code, [edit])
}

/** `code` with every edit written in, from one parse. Edits whose element can't be found are skipped. */
export function applySiteElementEdits(code: string, edits: SiteElementEdit[]): string {
  try {
    parseFile(code)
  } catch {
    return code
  }
  return applySplices(code, allSplices(code, edits))
}

/**
 * Where the element `source` stamps in `base` is once `edits` are written in, and its code then. The stamp names a
 * line of `base`, the code the preview runs, while the owner's unsaved edits change the code the agent and the code
 * view see: this is the line and snippet to show them. Edits never add line breaks today, but it doesn't rely on it.
 * `line` is the parser's, which counts U+2028 and U+2029 as line breaks as the stamps do; `offset`, where the element
 * starts in the edited code (null when it can't be found), gives a code view its own line count.
 */
export function siteElementInCurrentCode(
  base: string,
  edits: SiteElementEdit[],
  source: string,
): { line: number; offset: number | null; snippet: string } {
  const located = locate(base, source)
  if (!("element" in located)) return { line: parseSource(source)?.line ?? 1, offset: null, snippet: "" }
  const { element } = located
  const splices = allSplices(base, edits)
  const code = applySplices(base, splices)
  const shift = (offset: number, inclusive: boolean) =>
    splices.reduce((sum, splice) => {
      const before = inclusive ? splice.start <= offset : splice.start < offset
      return before ? sum + splice.text.length - (splice.end - splice.start) : sum
    }, offset)
  const start = shift(element.start, false)
  const end = shift(element.end, true)
  // Counted by the parser, as the stamps are.
  let line: number
  try {
    line = parseFile(code).elements.find((node) => node.start === start)?.loc.start.line ?? lineAt(code, start)
  } catch {
    line = lineAt(code, start)
  }
  return { line, offset: start, snippet: code.slice(start, end) }
}

const lineAt = (code: string, offset: number) => code.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/).length
