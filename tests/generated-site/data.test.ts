import { parse } from "@babel/parser"
import * as zodModule from "zod"
import { describe, expect, it } from "vitest"

import { COMPONENT_NAME, type DataCollection } from "@/lib/agent-protocol"
import { siteBackendFiles } from "@/lib/generated-site/generate/backend"
import {
  checkSiteCollections,
  COLLECTION_NAME,
  RESERVED_TYPE_NAMES,
  SITE_CODE_TYPE_NAMES,
  SitePlanError,
  siteSchemaFiles,
  siteTypesFile,
  validSeedItems,
} from "@/lib/generated-site/generate/data"

import { loadSiteModule } from "./load"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const bookings: DataCollection = {
  name: "bookings",
  typeName: "Booking",
  fields: [
    { name: "service", type: "string" },
    { name: "first name", type: "string" },
    { name: "2nd visit", type: "number" },
    { name: "class", type: "boolean" },
    { name: "tags", type: "string[]" },
    { name: "clientId", type: "string", references: "clients" },
    { name: "Bo's note", type: "string" },
  ],
  items: [
    { id: "b1", service: "Massage", "first name": "Ana", "2nd visit": 1, class: true, tags: ["x"], clientId: "c1", "Bo's note": "hi" },
    // wrong type → dropped
    { id: "b2", service: "Massage", "first name": "Bo", "2nd visit": "1", class: true, tags: [], clientId: "c1", "Bo's note": "" },
  ],
}

const clients: DataCollection = {
  name: "blogPosts",
  typeName: "BlogPost",
  fields: [{ name: "title", type: "string" }],
  items: [{ id: "p1", title: "Hello" }],
}

function parses(code: string) {
  return () => parse(code, { sourceType: "module", plugins: ["typescript"] })
}

function loadSchemas(collections: DataCollection[]) {
  return loadSiteModule(siteSchemaFiles(collections), "lib/schemas/index.ts", { zod: zodModule })
}

describe("validSeedItems", () => {
  it("keeps only items whose declared fields are all present and of their type", () => {
    expect(validSeedItems(bookings).map((i) => i.id)).toEqual(["b1"])
  })

  it("drops items without a string id, with a missing field, or with a coercible value", () => {
    const item = bookings.items[0]
    const { service: _service, ...withoutService } = item
    const collection: DataCollection = {
      ...bookings,
      items: [
        { ...item, id: 1 as unknown as string },
        withoutService as DataCollection["items"][number],
        { ...item, id: "n", class: "true" },
        { ...item, id: "t", tags: ["x", 1] },
        { ...item, id: "s", tags: "x" },
        { ...item, id: "r", clientId: "" },
        { ...item, id: "f", "2nd visit": Number.NaN },
        { ...item, id: "c", createdAt: 5 },
        { ...item, id: "ok" },
        { ...item, id: "ok" },
      ],
    }
    expect(validSeedItems(collection).map((i) => i.id)).toEqual(["ok"])
  })

  it("doesn't count an inherited property as a present field", () => {
    const collection: DataCollection = { name: "notes", typeName: "Note", fields: [{ name: "toString", type: "string" }], items: [{ id: "n1" }] }
    expect(validSeedItems(collection)).toEqual([])
  })
})

describe("siteSchemaFiles", () => {
  it("writes one parseable schema file per collection and an index", () => {
    const files = siteSchemaFiles([bookings, clients])
    expect(files.map((f) => f.path)).toEqual(["lib/schemas/bookings.ts", "lib/schemas/blog-posts.ts", "lib/schemas/index.ts"])
    for (const f of files) expect(parses(f.content), f.path).not.toThrow()
    expect(files[2].content).toBe('export * from "./bookings";\nexport * from "./blog-posts";\n')
    expect(siteSchemaFiles([bookings, clients])).toEqual(files)
  })

  it("writes every key with JSON.stringify and the declared shapes", () => {
    const [file] = siteSchemaFiles([bookings])
    expect(file.content).toContain('import { z } from "zod";')
    expect(file.content).toContain('"first name": z.string()')
    expect(file.content).toContain('"2nd visit": z.number()')
    expect(file.content).toContain('"class": z.boolean()')
    expect(file.content).toContain('"tags": z.array(z.string())')
    expect(file.content).toContain('"clientId": z.string().min(1)')
    expect(file.content).toContain('"Bo\'s note": z.string()')
    expect(file.content).toContain('  "id": z.string(),\n  "createdAt": z.string().optional(),\n  "updatedAt": z.string().optional(),\n')
    expect(file.content).toContain("export const newBookingSchema = bookingSchema.omit({ id: true, createdAt: true, updatedAt: true });")
    expect(file.content).toContain("export type Booking = z.infer<typeof bookingSchema>;")
    expect(file.content).toContain("export type NewBooking = z.infer<typeof newBookingSchema>;")
  })

  it("only makes a references field non-empty when it's a string", () => {
    const collection: DataCollection = {
      name: "notes",
      typeName: "Note",
      fields: [
        { name: "pinned", type: "boolean", references: "clients" },
        { name: "rank", type: "number", references: "clients" },
        { name: "tagIds", type: "string[]", references: "clients" },
      ],
      items: [{ id: "n1", pinned: false, rank: 0, tagIds: [] }],
    }
    const [file] = siteSchemaFiles([collection])
    expect(file.content).not.toContain(".min(1)")
    const mod = loadSchemas([collection])
    expect(mod.noteSchema.safeParse(collection.items[0]).success).toBe(true)
    expect(validSeedItems(collection).map((i) => i.id)).toEqual(["n1"])
  })

  it("keeps a hostile field name literal", () => {
    const name = "q\"\n`${x}` </script> \u2028\\"
    const collection: DataCollection = { name: "notes", typeName: "Note", fields: [{ name, type: "string" }], items: [] }
    const files = siteSchemaFiles([collection])
    for (const f of files) expect(parses(f.content), f.path).not.toThrow()
    const mod = loadSiteModule(files, "lib/schemas/index.ts", { zod: zodModule })
    expect(Object.keys(mod.noteSchema.shape)).toContain(name)
    expect(mod.noteSchema.parse({ id: "n", [name]: "v" })[name]).toBe("v")
  })

  it("validates records with the generated zod schemas", () => {
    const mod = loadSchemas([bookings])
    expect(mod.bookingSchema.safeParse(bookings.items[0]).success).toBe(true)
    expect(mod.bookingSchema.safeParse(bookings.items[1]).success).toBe(false)
    expect(mod.newBookingSchema.safeParse({ service: "x" }).success).toBe(false)
    expect(mod.newBookingSchema.safeParse({ ...bookings.items[0], id: undefined }).success).toBe(true)
    expect(mod.bookingSchema.safeParse({ ...bookings.items[0], clientId: "" }).success).toBe(false)
  })

  it("keeps a field whose name isn't an identifier", () => {
    const mod = loadSchemas([bookings])
    expect(mod.bookingSchema.parse(bookings.items[0])["2nd visit"]).toBe(1)
    const { "2nd visit": _visit, ...missing } = bookings.items[0]
    expect(mod.bookingSchema.safeParse(missing).success).toBe(false)
  })

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"])(
    "rejects a field named %s, which every object already has",
    (name) => {
      const collection: DataCollection = { ...bookings, fields: [...bookings.fields, { name, type: "number" }] }
      expect(() => siteSchemaFiles([collection])).toThrow(SitePlanError)
      expect(() => siteSchemaFiles([collection])).toThrow(new RegExp(`bookings.*${name}`))
    },
  )

  it("rejects __proto__ because Zod neither checks nor keeps that key", () => {
    // If this starts failing, Zod keeps __proto__ now and the field could be allowed.
    const probe = zodModule.z.object({ ["__proto__"]: zodModule.z.number() }).safeParse(JSON.parse('{"__proto__":"x"}'))
    expect(probe.success).toBe(true)
    expect(Object.hasOwn(probe.data ?? {}, "__proto__")).toBe(false)
  })

  it.each([
    ["a name with a space", { ...bookings, name: "my bookings" }, /my bookings/],
    ["a name that isn't camelCase", { ...bookings, name: "Bookings" }, /Bookings/],
    ["a typeName that isn't PascalCase", { ...bookings, typeName: "booking" }, /bookings/],
    ["an unknown field type", { ...bookings, fields: [{ name: "x", type: "date" as never }] }, /bookings/],
    ["a field declared twice", { ...bookings, fields: [{ name: "x", type: "string" }, { name: "x", type: "number" }] }, /bookings/],
    ["a field that shadows id", { ...bookings, fields: [{ name: "id", type: "number" }] }, /bookings/],
  ] as const)("throws a SitePlanError naming the collection for %s", (_label, collection, message) => {
    expect(() => siteSchemaFiles([collection as DataCollection])).toThrow(SitePlanError)
    expect(() => siteSchemaFiles([collection as DataCollection])).toThrow(message)
  })

  it("throws on duplicate names and type names", () => {
    expect(() => siteSchemaFiles([bookings, { ...bookings, name: "others" }])).toThrow(SitePlanError)
    expect(() => siteSchemaFiles([bookings, { ...bookings, name: "others" }])).toThrow(/Booking/)
    expect(() => siteSchemaFiles([bookings, { ...bookings, typeName: "Other" }])).toThrow(/bookings/)
    // NewBooking is already Booking's insert type.
    expect(() => siteSchemaFiles([bookings, { ...clients, name: "newBookings", typeName: "NewBooking" }])).toThrow(/NewBooking/)
  })

  it("refuses a type name the site's code or TypeScript already uses", () => {
    for (const typeName of ["Document", "Record", "Date", "File"]) {
      expect(() => checkSiteCollections([{ ...bookings, typeName }])).toThrow(/already used by the site's code/)
    }
    expect(() => checkSiteCollections([{ ...bookings, typeName: "Document" }])).toThrow(
      'Collection "bookings": the type name "Document" is already used by the site\'s code; call it something more specific, such as "SiteDocument"',
    )
    expect(() => checkSiteCollections([{ ...bookings, typeName: "Document2" }])).not.toThrow()
    // A lib/backend export.
    expect(() => checkSiteCollections([{ ...bookings, typeName: "Collection" }])).toThrow(SitePlanError)
    // Common business records, which only shadow a DOM global the site's code doesn't use.
    for (const typeName of ["Event", "Comment", "Notification"]) expect(() => checkSiteCollections([{ ...bookings, typeName }])).not.toThrow()
  })

  it("keeps the reserved site type names equal to what lib/backend and lib/types.ts export", () => {
    const files = [
      ...siteBackendFiles({ ...SITE_PLAN_FIXTURE, collections: [] }).filter((file) => file.path.startsWith("lib/backend/")),
      { path: "lib/types.ts", content: siteTypesFile([]) },
    ]
    const exported = new Set<string>()
    for (const file of files) {
      const program = parse(file.content, { sourceType: "module", plugins: ["typescript", "jsx"] }).program
      for (const node of program.body) {
        if (node.type !== "ExportNamedDeclaration") continue
        const declaration = node.declaration
        if (declaration && "id" in declaration && declaration.id?.type === "Identifier") exported.add(declaration.id.name)
        if (declaration?.type === "VariableDeclaration") {
          for (const declarator of declaration.declarations) if (declarator.id.type === "Identifier") exported.add(declarator.id.name)
        }
        for (const specifier of node.specifiers) {
          exported.add(specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value)
        }
      }
    }
    // Only a PascalCase name can be a collection's type name.
    const typeLike = [...exported].filter((name) => COMPONENT_NAME.test(name)).sort()
    expect([...SITE_CODE_TYPE_NAMES].sort()).toEqual(typeLike)
    for (const name of SITE_CODE_TYPE_NAMES) expect(RESERVED_TYPE_NAMES).toContain(name)
    expect(RESERVED_TYPE_NAMES).toContain("BackendError")
    expect(() => checkSiteCollections([{ ...bookings, typeName: "BackendError" }])).toThrow(/already used by the site's code/)
  })

  it("lets a unique field be cleared to null", () => {
    const slots: DataCollection = {
      name: "bookings",
      typeName: "Booking",
      fields: [
        { name: "time", type: "string" },
        { name: "slot", type: "string", unique: true },
        { name: "seat", type: "number", unique: true },
      ],
      items: [
        { id: "b1", time: "09:00", slot: "a", seat: 1 },
        { id: "b2", time: "10:00", slot: null, seat: null },
        { id: "b3", time: "11:00" },
        { id: "b4", time: "12:00", slot: 3 },
      ],
    }
    const [file] = siteSchemaFiles([slots])
    expect(file.content).toContain('"slot": z.string().nullable().optional()')
    expect(file.content).toContain('"seat": z.number().nullable().optional()')
    expect(file.content).toContain('"time": z.string(),')
    const mod = loadSchemas([slots])
    expect(mod.bookingSchema.safeParse({ id: "b", time: "x", slot: null, seat: null }).success).toBe(true)
    expect(mod.bookingSchema.safeParse({ id: "b", time: "x" }).success).toBe(true)
    expect(mod.bookingSchema.safeParse({ id: "b", time: null }).success).toBe(false)
    expect(validSeedItems(slots).map((item) => item.id)).toEqual(["b1", "b2", "b3"])
  })

  it("says why a field can't be one every record already has", () => {
    for (const name of ["id", "createdAt", "updatedAt"]) {
      expect(() => checkSiteCollections([{ ...bookings, fields: [{ name, type: "string" }] }])).toThrow(
        `Collection "bookings": the field "${name}" needs another name, because every record already has one`,
      )
    }
  })

  it("matches the collection name pattern", () => {
    expect(COLLECTION_NAME.test("blogPosts")).toBe(true)
    expect(COLLECTION_NAME.test("__proto__")).toBe(false)
    expect(COLLECTION_NAME.test("blog-posts")).toBe(false)
  })

  it("writes an empty index with no collections", () => {
    const files = siteSchemaFiles([])
    expect(files.map((f) => f.path)).toEqual(["lib/schemas/index.ts"])
    expect(parses(files[0].content)).not.toThrow()
  })
})

describe("siteTypesFile", () => {
  it("re-exports the record types and lists the collections", () => {
    const code = siteTypesFile([bookings, clients])
    expect(parses(code)).not.toThrow()
    expect(code).toContain('export type { Booking, NewBooking, BlogPost, NewBlogPost } from "@/lib/schemas";')
    expect(code).toContain('export const COLLECTIONS = ["bookings", "blogPosts"] as const;')
    expect(code).toContain("export type CollectionName = (typeof COLLECTIONS)[number];")
    expect(code).toContain('export type CollectionRecords = { "bookings": Booking; "blogPosts": BlogPost };')
    expect(loadSiteModule([{ path: "lib/types.ts", content: code }], "lib/types.ts", {}).COLLECTIONS).toEqual(["bookings", "blogPosts"])
  })

  it("is valid with no collections", () => {
    const code = siteTypesFile([])
    expect(parses(code)).not.toThrow()
    expect(code).toContain("Record<never, never>")
    expect(code).toContain("export const COLLECTIONS = [] as const;")
  })

  it("checks the collections like the schemas do", () => {
    expect(() => siteTypesFile([{ ...bookings, name: "my bookings" }])).toThrow(SitePlanError)
  })
})
