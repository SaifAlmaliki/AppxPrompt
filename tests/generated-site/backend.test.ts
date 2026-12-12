import { parse } from "@babel/parser"
import * as React from "react"
import * as jsxRuntime from "react/jsx-runtime"
import { renderToString } from "react-dom/server"
import * as zodModule from "zod"
import { describe, expect, it, vi } from "vitest"

import type { DataCollection } from "@/lib/agent-protocol"
import { LOCAL_UPLOAD_MAX_BYTES, siteBackendFiles } from "@/lib/generated-site/generate/backend"
import { SitePlanError, siteSchemaFiles, siteTypesFile } from "@/lib/generated-site/generate/data"
import type { SiteFile } from "@/lib/generated-site/files"
import type { SitePlan } from "@/lib/site-protocol"

import { loadSiteModule } from "./load"
import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"

const bookings: DataCollection = {
  name: "bookings",
  typeName: "Booking",
  fields: [
    { name: "service", type: "string" },
    { name: "first name", type: "string" },
    { name: "2nd visit", type: "number" },
  ],
  items: [
    // An undeclared __proto__ key the planner wrote, which must not become the record's prototype.
    { id: "b1", service: "Massage", "first name": "Ana", "2nd visit": 7, ["__proto__"]: { polluted: true } },
    { id: "b2", service: 3, "first name": "Bo", "2nd visit": 1 },
  ],
}

function planWith(collections: DataCollection[]): SitePlan {
  return { ...SITE_PLAN_FIXTURE, collections }
}

const files: SiteFile[] = [
  ...siteBackendFiles(planWith([bookings])),
  ...siteSchemaFiles([bookings]),
  { path: "lib/types.ts", content: siteTypesFile([bookings]) },
]

function file(path: string) {
  const found = files.find((f) => f.path === path)
  if (!found) throw new Error(`No ${path}`)
  return found.content
}

class MemoryStorage {
  values = new Map<string, string>()
  get length() {
    return this.values.size
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null
  }
  getItem(key: string) {
    return this.values.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.values.set(key, String(value))
  }
  removeItem(key: string) {
    this.values.delete(key)
  }
  clear() {
    this.values.clear()
  }
}

const throwing = {
  getItem() {
    throw new Error("SecurityError")
  },
  setItem() {
    throw new Error("QuotaExceededError")
  },
  removeItem() {
    throw new Error("SecurityError")
  },
}

function local(globals: Record<string, unknown> = {}) {
  return loadSiteModule(files, "lib/backend/local.ts", {}, globals)
}

function provider(storage?: unknown, globals: Record<string, unknown> = {}) {
  return local(globals).createLocalProvider(storage)
}

const seedIds = ["b1"]

describe("siteBackendFiles", () => {
  it("writes the backend files, all parseable", () => {
    expect(siteBackendFiles(planWith([bookings])).map((f) => f.path)).toEqual([
      "lib/backend/types.ts",
      "lib/backend/config.ts",
      "lib/backend/seed.ts",
      "lib/backend/storage.ts",
      "lib/backend/local.ts",
      "lib/backend/cloudhike.ts",
      "lib/backend/provider.ts",
      "lib/backend/hooks.ts",
      "lib/backend/list-state.ts",
      "lib/backend/index.ts",
      "components/appx/signed-in-only.tsx",
    ])
    for (const f of siteBackendFiles(planWith([bookings])))
      expect(() => parse(f.content, { sourceType: "module", plugins: ["typescript", "jsx"] }), f.path).not.toThrow()
    expect(siteBackendFiles(planWith([bookings]))).toEqual(siteBackendFiles(planWith([bookings])))
  })

  it("marks the hooks as client code and exports them from the index", () => {
    expect(file("lib/backend/hooks.ts").startsWith('"use client";')).toBe(true)
    expect(file("lib/backend/hooks.ts")).toContain('from "@/lib/types"')
    expect(file("lib/backend/index.ts")).toMatch(/useCollection.*useStoredValue|useStoredValue.*useCollection/s)
    for (const name of ["useCollection", "useStoredValue", "useAuth", "uploadFile", "sendEmailToMe"])
      expect(file("lib/backend/index.ts")).toContain(name)
    expect(file("lib/backend/types.ts")).toContain("upload(file: Blob, name?: string): Promise<StoredFile>;")
  })

  it("seeds only valid items, through JSON.parse so a __proto__ field stays an own property", () => {
    const { seedData } = loadSiteModule(files, "lib/backend/seed.ts", {})
    expect(file("lib/backend/seed.ts")).toContain("JSON.parse(")
    expect(seedData.bookings.map((item: { id: string }) => item.id)).toEqual(seedIds)
    const [first] = seedData.bookings
    expect(Object.getOwnPropertyDescriptor(first, "2nd visit")?.value).toBe(7)
    expect(Object.hasOwn(first, "__proto__")).toBe(true)
    expect(Object.getOwnPropertyDescriptor(first, "__proto__")?.value).toEqual({ polluted: true })
    expect(Object.getPrototypeOf(first)).toBe(Object.prototype)
    expect(first.polluted).toBeUndefined()
  })

  it("checks the collections", () => {
    expect(() => siteBackendFiles(planWith([{ ...bookings, name: "constructor stuff" }]))).toThrow(SitePlanError)
  })
})

describe("createLocalProvider", () => {
  it("lists the seed on fresh storage", async () => {
    const backend = provider(new MemoryStorage())
    expect((await backend.collection("bookings").list()).map((i: { id: string }) => i.id)).toEqual(seedIds)
    expect(await backend.collection("unknown").list()).toEqual([])
  })

  it("doesn't take a collection's seed from Object.prototype", async () => {
    const backend = provider(new MemoryStorage())
    expect(await backend.collection("constructor").list()).toEqual([])
    expect(backend.collection("toString").peek()).toEqual([])
  })

  it("persists across providers sharing storage", async () => {
    const storage = new MemoryStorage()
    const added = await provider(storage).collection("bookings").insert({ service: "Facial", "first name": "Cy", "2nd visit": 2 })
    expect(added.id).toEqual(expect.any(String))
    expect(added.createdAt).toEqual(expect.any(String))
    const listed = await provider(storage).collection("bookings").list()
    expect(listed.map((i: { id: string }) => i.id)).toEqual([added.id, ...seedIds])
    expect(Object.getOwnPropertyDescriptor(listed[0], "2nd visit")?.value).toBe(2)
    expect([...storage.values.keys()]).toEqual(["site:collection:bookings"])
  })

  it("updates and removes records", async () => {
    const storage = new MemoryStorage()
    const collection = provider(storage).collection("bookings")
    expect((await collection.update("b1", { service: "Sauna" }))?.service).toBe("Sauna")
    expect(await collection.update("nope", { service: "x" })).toBeNull()
    expect((await collection.get("b1"))?.service).toBe("Sauna")
    await collection.remove("b1")
    expect(await provider(storage).collection("bookings").list()).toEqual([])
  })

  it("shows the seed while storage is corrupted", async () => {
    for (const corrupted of ["{oops", "null", '{"a":1}', "[1,2]", '[{"id":3}]']) {
      const storage = new MemoryStorage()
      storage.setItem("site:collection:bookings", corrupted)
      storage.setItem("site:value:theme", "{oops")
      storage.setItem("site:auth:user", "{oops")
      const backend = provider(storage)
      expect((await backend.collection("bookings").list()).map((i: { id: string }) => i.id), corrupted).toEqual(seedIds)
      expect(await backend.keyValue.get("theme")).toBeNull()
      expect(await backend.auth.getUser()).toBeNull()
    }
  })

  it("keeps working in memory when storage throws", async () => {
    const backend = provider(throwing)
    const bookingsCollection = backend.collection("bookings")
    expect(bookingsCollection.peek().map((i: { id: string }) => i.id)).toEqual(seedIds)
    expect((await bookingsCollection.list()).map((i: { id: string }) => i.id)).toEqual(seedIds)
    const added = await bookingsCollection.insert({ service: "Facial", "first name": "Cy", "2nd visit": 2 })
    expect((await bookingsCollection.list()).map((i: { id: string }) => i.id)).toEqual([added.id, ...seedIds])
    await backend.keyValue.set("theme", "dark")
    expect(await backend.keyValue.get("theme")).toBe("dark")
    await backend.keyValue.remove("theme")
    expect(await backend.keyValue.get("theme")).toBeNull()
    const user = await backend.auth.signUp("a@b.c", "secret", "Ana")
    expect(await backend.auth.getUser()).toEqual(user)
    await backend.auth.signOut()
    expect(await backend.auth.getUser()).toBeNull()
  })

  it("falls back to memory when only writes throw, keeping what it had", async () => {
    const storage = new MemoryStorage()
    storage.setItem("site:collection:bookings", JSON.stringify([{ id: "stored", service: "x" }]))
    const full = Object.assign(storage, {
      setItem() {
        throw new Error("QuotaExceededError")
      },
    })
    const collection = provider(full).collection("bookings")
    const added = await collection.insert({ service: "Facial" })
    expect((await collection.list()).map((i: { id: string }) => i.id)).toEqual([added.id, "stored"])
  })

  describe("after a write fails", () => {
    const user = { id: "a@b.c", email: "a@b.c", name: "Ana" }

    // Real storage with a signed-in user, a setting and stored records, where writes over 100 characters fail.
    function nearlyFull() {
      const storage = new MemoryStorage()
      storage.setItem("site:auth:user", JSON.stringify(user))
      storage.setItem("site:value:theme", '"dark"')
      storage.setItem("site:value:lang", '"ar"')
      storage.setItem("site:collection:bookings", JSON.stringify([{ id: "stored" }]))
      storage.setItem("site:collection:posts", JSON.stringify([{ id: "post" }]))
      const setItem = storage.setItem.bind(storage)
      storage.setItem = (key: string, value: string) => {
        if (value.length > 100) throw new Error("QuotaExceededError")
        setItem(key, value)
      }
      const removeItem = storage.removeItem.bind(storage)
      storage.removeItem = (key: string) => {
        if (key === "site:value:lang") throw new Error("SecurityError")
        removeItem(key)
      }
      return storage
    }

    async function failOneWrite(backend: any) {
      await backend.collection("bookings").list()
      await backend.collection("bookings").insert({ service: "x".repeat(200) })
    }

    it("still reads what real storage holds", async () => {
      const storage = nearlyFull()
      const backend = provider(storage)
      await failOneWrite(backend)
      expect(storage.getItem("site:collection:bookings")).toBe('[{"id":"stored"}]')
      expect(await backend.auth.getUser()).toEqual(user)
      expect(await backend.keyValue.get("theme")).toBe("dark")
      expect((await backend.collection("posts").list()).map((i: { id: string }) => i.id)).toEqual(["post"])
    })

    it("reads back from memory what it couldn't write, and keeps writing other keys to storage", async () => {
      const storage = nearlyFull()
      const backend = provider(storage)
      await failOneWrite(backend)
      const bookingsCollection = provider(storage).collection("bookings")
      expect((await bookingsCollection.list()).map((i: { id: string }) => i.id)).toEqual(["stored"])
      const ids = (await backend.collection("bookings").list()).map((i: { id: string }) => i.id)
      expect(ids).toHaveLength(2)
      expect(ids[1]).toBe("stored")
      await backend.keyValue.set("long", "y".repeat(200))
      expect(await backend.keyValue.get("long")).toBe("y".repeat(200))
      await backend.keyValue.set("short", 1)
      expect(storage.getItem("site:value:short")).toBe("1")
      // Once a key is in memory, its later writes stay there, even small ones.
      await backend.collection("bookings").remove(ids[0])
      expect(storage.getItem("site:collection:bookings")).toBe('[{"id":"stored"}]')
      expect(await backend.collection("bookings").get(ids[0])).toBeNull()
    })

    it("reads a removed key as missing", async () => {
      const storage = nearlyFull()
      const backend = provider(storage)
      await failOneWrite(backend)
      await backend.keyValue.remove("lang")
      expect(storage.getItem("site:value:lang")).toBe('"ar"')
      expect(await backend.keyValue.get("lang")).toBeNull()
      await backend.keyValue.set("long", "y".repeat(200))
      await backend.keyValue.remove("long")
      expect(await backend.keyValue.get("long")).toBeNull()
      await backend.auth.signOut()
      expect(await backend.auth.getUser()).toBeNull()
    })

    it("keeps its loaded records on a storage event", async () => {
      const window = new EventTarget()
      const storage = nearlyFull()
      const backend = provider(storage, { window })
      await failOneWrite(backend)
      const before = (await backend.collection("bookings").list()).map((i: { id: string }) => i.id)
      window.dispatchEvent(Object.assign(new Event("storage"), { key: "site:collection:bookings" }))
      window.dispatchEvent(Object.assign(new Event("storage"), { key: null }))
      expect(backend.collection("bookings").peek().map((i: { id: string }) => i.id)).toEqual(before)
      expect(before).toHaveLength(2)
    })
  })

  it("uses localStorage by default, and memory when there is none", async () => {
    const storage = new MemoryStorage()
    await provider(undefined, { localStorage: storage }).keyValue.set("theme", "dark")
    expect(storage.getItem("site:value:theme")).toBe('"dark"')
    const memory = provider(undefined)
    await memory.keyValue.set("theme", "dark")
    expect(await memory.keyValue.get("theme")).toBe("dark")
    const none = provider(null, { localStorage: storage })
    await none.keyValue.set("other", 1)
    expect(storage.getItem("site:value:other")).toBeNull()
  })

  it("peek returns the seed before list, even with stored data", async () => {
    const storage = new MemoryStorage()
    storage.setItem("site:collection:bookings", JSON.stringify([{ id: "stored" }]))
    const collection = provider(storage).collection("bookings")
    expect(collection.peek().map((i: { id: string }) => i.id)).toEqual(seedIds)
    await collection.list()
    expect(collection.peek().map((i: { id: string }) => i.id)).toEqual(["stored"])
  })

  it("reloads on a storage event for its key", async () => {
    const window = new EventTarget()
    const storage = new MemoryStorage()
    const collection = provider(storage, { window }).collection("bookings")
    await collection.list()
    const listener = vi.fn()
    collection.subscribe(listener)
    storage.setItem("site:collection:bookings", JSON.stringify([{ id: "elsewhere" }]))
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "site:value:other" }))
    expect(listener).not.toHaveBeenCalled()
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "site:collection:bookings" }))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0][0].map((i: { id: string }) => i.id)).toEqual(["elsewhere"])
    expect(collection.peek().map((i: { id: string }) => i.id)).toEqual(["elsewhere"])
  })

  it("refuses uploads over 1 MB with the friendly message", async () => {
    expect(LOCAL_UPLOAD_MAX_BYTES).toBe(1_000_000)
    await expect(provider(new MemoryStorage()).storage.upload(new Blob([new Uint8Array(1_000_001)]))).rejects.toThrow(
      "Files over 1 MB need the site's backend.",
    )
  })

  it("returns a data URL for small uploads", async () => {
    const backend = provider(new MemoryStorage())
    const stored = await backend.storage.upload(new Blob(["hi"], { type: "text/plain" }), "note.txt")
    expect(stored).toEqual({ url: "data:text/plain;base64,aGk=", name: "note.txt" })
    const exact = await backend.storage.upload(new Blob([new Uint8Array(LOCAL_UPLOAD_MAX_BYTES)]))
    expect(exact.url.startsWith("data:application/octet-stream;base64,")).toBe(true)
    expect(exact.name).toBe("file")
  })

  it("never stores a password", async () => {
    const storage = new MemoryStorage()
    const backend = provider(storage)
    const user = await backend.auth.signUp("a@b.c", "secret")
    expect(user).toEqual({ id: "a@b.c", email: "a@b.c", name: "a" })
    await backend.auth.signIn("a@b.c", "secret")
    for (const value of storage.values.values()) expect(value).not.toContain("secret")
    expect(await provider(storage).auth.getUser()).toEqual(user)
  })

  it("can't send email", async () => {
    await expect(provider(new MemoryStorage()).email.sendToMe("s", "t")).rejects.toThrow("This needs the site's backend.")
  })
})

describe("hooks", () => {
  const externals = { react: React, "react/jsx-runtime": jsxRuntime, zod: zodModule }

  function renderPage(globals: Record<string, unknown>) {
    const pageFiles: SiteFile[] = [
      ...files,
      {
        path: "app/page.tsx",
        content: `"use client";
import { useAuth, useCollection, useStoredValue } from "@/lib/backend";
export default function Page() {
  const { items, loading, error, empty } = useCollection("bookings");
  const [theme] = useStoredValue("theme", "light");
  const { user } = useAuth();
  return <p>{[items.map((item) => item.service).join(","), loading, error, empty, theme, user].map(String).join("|")}</p>;
}
`,
      },
    ]
    const Page = loadSiteModule(pageFiles, "app/page.tsx", externals, globals).default
    return renderToString(React.createElement(Page))
  }

  it("render the seed when localStorage throws or holds corrupted JSON", () => {
    const corrupted = new MemoryStorage()
    corrupted.setItem("site:collection:bookings", "{oops")
    for (const localStorage of [throwing, corrupted, undefined])
      expect(renderPage({ localStorage, window: new EventTarget() })).toBe("<p>Massage|true|null|false|light|null</p>")
  })
})
