// Writes a generated site's record schemas (lib/schemas/), its lib/types.ts, and the checks they share.
// Every name in a plan is the user's text, so it only enters code through JSON.stringify.

import { COMPONENT_NAME, DATA_FIELD_TYPES, type DataCollection, type DataFieldType } from "@/lib/agent-protocol"
import type { SiteFile } from "@/lib/generated-site/files"

export class SitePlanError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SitePlanError"
  }
}

/** camelCase, like "bookings" or "blogPosts". */
export const COLLECTION_NAME = /^[a-z][A-Za-z0-9]*$/

const DOCUMENT_FIELDS = ["id", "createdAt", "updatedAt"]

// Object.prototype's members. Zod skips a declared "__proto__" key, neither checking nor keeping it, and
// TypeScript compares the others against every object's own, so `.omit()` and partial updates stop type-checking.
const OBJECT_MEMBERS = [
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
]

/** The PascalCase names lib/backend/ and lib/types.ts export, which a record type would clash with. Kept equal to them by a test. */
export const SITE_CODE_TYPE_NAMES: readonly string[] = [
  "Auth",
  "AuthUser",
  "BackendConfig",
  "BackendError",
  "BackendProvider",
  "COLLECTIONS",
  "Collection",
  "CollectionName",
  "CollectionRecords",
  "Document",
  "FileStorage",
  "KeyStorage",
  "KeyValueStore",
  "Mailer",
  "NewDocument",
  "StoredFile",
]

// Global types a page's code uses, which a record type of the same name would shadow. Event, Comment and
// Notification are left out: they're common records, and the site's code doesn't use those globals.
const GLOBAL_TYPE_NAMES = [
  "Record",
  "Partial",
  "Required",
  "Readonly",
  "Pick",
  "Omit",
  "Array",
  "Object",
  "String",
  "Number",
  "Boolean",
  "Date",
  "Error",
  "Map",
  "Set",
  "Promise",
  "File",
  "Blob",
  "Image",
  "Request",
  "Response",
  "Headers",
  "URL",
  "Node",
  "Element",
  "Text",
  "Location",
  "History",
  "Storage",
  "Metadata",
]

/** Type names a collection can't have, for its record type or its New type. */
export const RESERVED_TYPE_NAMES: readonly string[] = [...SITE_CODE_TYPE_NAMES, ...GLOBAL_TYPE_NAMES]

const ZOD_TYPES: Record<DataFieldType, string> = {
  string: "z.string()",
  number: "z.number()",
  boolean: "z.boolean()",
  "string[]": "z.array(z.string())",
}

function fail(collection: DataCollection, problem: string): never {
  throw new SitePlanError(`Collection ${JSON.stringify(collection.name)}: ${problem}`)
}

/** Throws a SitePlanError naming the first collection whose names or field types can't become code. */
export function checkSiteCollections(collections: DataCollection[]): void {
  const names = new Set<string>()
  const typeNames = new Set<string>()
  for (const collection of collections) {
    if (typeof collection.name !== "string" || !COLLECTION_NAME.test(collection.name))
      fail(collection, "the name must be camelCase letters and digits")
    if (typeof collection.typeName !== "string" || !COMPONENT_NAME.test(collection.typeName))
      fail(collection, `the type name ${JSON.stringify(collection.typeName)} must be PascalCase letters and digits`)
    if (names.has(collection.name)) fail(collection, "another collection has the same name")
    names.add(collection.name)
    // Each collection exports its type and its New type, so neither may be another's.
    for (const typeName of [collection.typeName, `New${collection.typeName}`]) {
      if (RESERVED_TYPE_NAMES.includes(typeName))
        fail(
          collection,
          `the type name ${JSON.stringify(typeName)} is already used by the site's code; call it something more specific, such as ${JSON.stringify(`Site${collection.typeName}`)}`,
        )
      if (typeNames.has(typeName)) fail(collection, `the type name ${typeName} is already used by another collection`)
      typeNames.add(typeName)
    }
    const fields = new Set<string>(DOCUMENT_FIELDS)
    for (const field of collection.fields) {
      if (typeof field.name !== "string") fail(collection, "a field has no name")
      if (DOCUMENT_FIELDS.includes(field.name))
        fail(collection, `the field ${JSON.stringify(field.name)} needs another name, because every record already has one`)
      if (OBJECT_MEMBERS.includes(field.name))
        fail(collection, `the field ${JSON.stringify(field.name)} needs another name, because every JavaScript object already has one`)
      if (fields.has(field.name)) fail(collection, `the field ${JSON.stringify(field.name)} is declared twice`)
      fields.add(field.name)
      if (!(DATA_FIELD_TYPES as readonly string[]).includes(field.type))
        fail(collection, `the field ${JSON.stringify(field.name)} has the unknown type ${JSON.stringify(field.type)}`)
    }
  }
}

function hasType(value: unknown, field: DataCollection["fields"][number]): boolean {
  switch (field.type) {
    case "string":
      return typeof value === "string" && (!field.references || value.length > 0)
    case "number":
      return typeof value === "number" && Number.isFinite(value)
    case "boolean":
      return typeof value === "boolean"
    case "string[]":
      return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    default:
      return false
  }
}

/** The seed items the collection's schema accepts, without coercing any of them. Later items reusing an id are dropped too. */
export function validSeedItems(collection: DataCollection): DataCollection["items"] {
  const ids = new Set<string>()
  return collection.items.filter((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return false
    if (!Object.hasOwn(item, "id") || typeof item.id !== "string" || ids.has(item.id)) return false
    for (const stamp of ["createdAt", "updatedAt"])
      if (Object.hasOwn(item, stamp) && item[stamp] !== undefined && typeof item[stamp] !== "string") return false
    for (const field of collection.fields) {
      // A unique field may be empty, as a cancelled booking's slot is.
      if (field.unique && (!Object.hasOwn(item, field.name) || item[field.name] === null || item[field.name] === undefined)) continue
      if (!Object.hasOwn(item, field.name) || !hasType(item[field.name], field)) return false
    }
    ids.add(item.id)
    return true
  })
}

function kebabCase(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
}

/** The name lib/schemas exports a record type's schema under, such as "bookingSchema". */
export function siteSchemaName(typeName: string): string {
  return `${typeName[0].toLowerCase()}${typeName.slice(1)}Schema`
}

// A quoted "__proto__" key would set the object's prototype; a computed one is an own property.
// checkSiteCollections already refuses that field, so this only guards against it slipping through.
function key(name: string): string {
  return name === "__proto__" ? `[${JSON.stringify(name)}]` : JSON.stringify(name)
}

function schemaFile(collection: DataCollection): string {
  const schema = siteSchemaName(collection.typeName)
  const newSchema = siteSchemaName(`New${collection.typeName}`)
  const shape = [
    `${key("id")}: z.string()`,
    `${key("createdAt")}: z.string().optional()`,
    `${key("updatedAt")}: z.string().optional()`,
    // A unique field can be cleared to null, which frees its value for another record, as a cancelled booking frees its slot.
    ...collection.fields.map(
      (field) =>
        `${key(field.name)}: ${ZOD_TYPES[field.type]}${field.references && field.type === "string" ? ".min(1)" : ""}${field.unique ? ".nullable().optional()" : ""}`,
    ),
  ]
  return [
    `import { z } from "zod";\n`,
    `export const ${schema} = z.object({\n${shape.map((entry) => `  ${entry},\n`).join("")}});`,
    `export const ${newSchema} = ${schema}.omit({ id: true, createdAt: true, updatedAt: true });\n`,
    `export type ${collection.typeName} = z.infer<typeof ${schema}>;`,
    `export type New${collection.typeName} = z.infer<typeof ${newSchema}>;\n`,
  ].join("\n")
}

/** lib/schemas/<kebab-case name>.ts for each collection, and lib/schemas/index.ts re-exporting them. */
export function siteSchemaFiles(collections: DataCollection[]): SiteFile[] {
  checkSiteCollections(collections)
  const files = collections.map((collection) => ({
    path: `lib/schemas/${kebabCase(collection.name)}.ts`,
    content: schemaFile(collection),
  }))
  const index = files.map((file) => `export * from ${JSON.stringify(`./${file.path.slice("lib/schemas/".length, -".ts".length)}`)};\n`)
  return [...files, { path: "lib/schemas/index.ts", content: index.length > 0 ? index.join("") : "export {};\n" }]
}

/** The content of lib/types.ts: the record types, and which collections there are. */
export function siteTypesFile(collections: DataCollection[]): string {
  checkSiteCollections(collections)
  const typeNames = collections.map((collection) => collection.typeName)
  const records = collections.map((collection) => `${JSON.stringify(collection.name)}: ${collection.typeName}`)
  return [
    ...(collections.length > 0
      ? [
          `import type { ${typeNames.join(", ")} } from "@/lib/schemas";\n`,
          `export type { ${typeNames.flatMap((name) => [name, `New${name}`]).join(", ")} } from "@/lib/schemas";\n`,
        ]
      : []),
    `export const COLLECTIONS = [${collections.map((collection) => JSON.stringify(collection.name)).join(", ")}] as const;`,
    "export type CollectionName = (typeof COLLECTIONS)[number];\n",
    `export type CollectionRecords = ${records.length > 0 ? `{ ${records.join("; ")} }` : "Record<never, never>"};\n`,
  ].join("\n")
}
