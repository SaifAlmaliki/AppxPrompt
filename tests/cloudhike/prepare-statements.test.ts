import { beforeEach, describe, expect, it, vi } from "vitest"

import type { DataCollection } from "@/lib/agent-protocol"

// Records every statement prepareAppDatabase sends, without a database. Values are
// shown as $n, and helpers only by their shape, so the list is the SQL itself.
const fake = vi.hoisted(() => {
  const state = {
    statements: [] as string[],
    existing: [] as { table_name: string; column_name: string }[],
    answers: [] as [string, unknown[]][],
    /** Statements containing one of these reject, as a failed index build would. */
    failing: [] as string[],
    savepoints: 0,
  }

  type Query = { text: string; then: (resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) => Promise<unknown> }

  function render(value: unknown, index: number): string {
    if (value && typeof value === "object" && "helper" in value) {
      const helped = (value as { helper: unknown }).helper
      if (typeof helped === "string") return `ident(${helped})`
      if (Array.isArray(helped) && helped.every((entry) => typeof entry === "string")) return `list(${helped.join(",")})`
      if (Array.isArray(helped)) return `rows(${Object.keys(helped[0] ?? {}).join(",")} x${helped.length})`
      return `object(${Object.keys(helped as object).join(",")})`
    }
    if (value && typeof value === "object" && "text" in value) return (value as Query).text
    return `$${index}`
  }

  function answer(text: string) {
    if (text.includes("as legacy")) return [{ legacy: null }]
    if (text.includes("information_schema.columns")) return state.existing
    return state.answers.find(([match]) => text.includes(match))?.[1] ?? []
  }

  function query(text: string): Query {
    let ran: Promise<unknown[]> | null = null
    return {
      text,
      then(resolve, reject) {
        ran ??= (state.statements.push(text.replace(/\s+/g, " ").trim()),
        state.failing.some((match) => text.includes(match)) ? Promise.reject(new Error("could not build")) : Promise.resolve(answer(text)))
        return ran.then(resolve, reject)
      },
    }
  }

  function tx(first: unknown, ...values: unknown[]) {
    if (Array.isArray(first) && "raw" in first) {
      const strings = first as unknown as TemplateStringsArray
      return query(strings.reduce((text, part, i) => text + part + (i < values.length ? render(values[i], i + 1) : ""), ""))
    }
    return { helper: first }
  }
  tx.unsafe = (text: string) => query(text)
  // As postgres.js does: savepoint, then roll back to it and rethrow when the body fails.
  tx.savepoint = async (body: (point: typeof tx) => Promise<unknown>) => {
    const name = `s${state.savepoints++}`
    state.statements.push(`savepoint ${name}`)
    try {
      return await body(tx)
    } catch (error) {
      state.statements.push(`rollback to ${name}`)
      throw error
    }
  }

  const client = {
    begin: async (run: (t: typeof tx) => Promise<unknown>) => run(tx),
    end: async () => {},
  }
  return { state, client }
})

vi.mock("postgres", () => ({ default: () => fake.client }))
vi.mock("@/db", () => ({ db: {}, projectBackends: {}, projects: {} }))

import { prepareAppDatabase } from "@/lib/cloudhike/gateway"

const ENV = { DATABASE_URL: "postgres://fake" }

// A mobile plan: links, a shared collection with samples, and no `unique` anywhere.
const MOBILE_PLAN: DataCollection[] = [
  {
    name: "habits",
    typeName: "Habit",
    shared: true,
    fields: [
      { name: "title", type: "string" },
      { name: "streak", type: "number" },
      { name: "done", type: "boolean" },
      { name: "tags", type: "string[]" },
    ],
    items: [{ id: "h1", title: "Walk", streak: 3, done: false, tags: ["health"] }],
  },
  {
    name: "checkIns",
    typeName: "CheckIn",
    fields: [
      { name: "habitId", type: "string", references: "habits" },
      { name: "note", type: "string" },
    ],
    items: [],
  },
]

async function statementsFor(collections: DataCollection[]) {
  fake.state.statements = []
  await prepareAppDatabase(ENV, collections)
  return fake.state.statements
}

beforeEach(() => {
  fake.state.existing = []
  fake.state.answers = []
  fake.state.failing = []
})

describe("prepareAppDatabase for a plan without unique fields", () => {
  it("sends the same statements as before unique fields existed, on a new database", async () => {
    expect(await statementsFor(MOBILE_PLAN)).toMatchSnapshot()
  })

  it("sends the same statements as before unique fields existed, on a database that's up to date", async () => {
    fake.state.existing = [
      ...["id", "owner_id", "created_at", "updated_at", "title", "streak", "done", "tags"].map((column_name) => ({ table_name: "app_habits", column_name })),
      ...["id", "owner_id", "created_at", "updated_at", "habit_id", "note"].map((column_name) => ({ table_name: "app_check_ins", column_name })),
    ]
    expect(await statementsFor(MOBILE_PLAN)).toMatchSnapshot()
  })

  it("never looks up or creates a unique index", async () => {
    const statements = await statementsFor(MOBILE_PLAN)
    expect(statements.join("\n")).not.toMatch(/pg_class where relname|appxprompt_uq_|unique index|having count/)
  })

  it("skips nothing and warns about nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await prepareAppDatabase(ENV, MOBILE_PLAN)).toEqual({ skippedUnique: [] })
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe("prepareAppDatabase for a plan with a unique field", () => {
  const WEB_PLAN: DataCollection[] = [
    MOBILE_PLAN[0],
    { ...MOBILE_PLAN[1], fields: [...MOBILE_PLAN[1].fields, { name: "slot", type: "string", unique: true }] },
  ]

  it("adds the index after the links and before the samples, and nothing else changes", async () => {
    const mobile = await statementsFor([MOBILE_PLAN[0], { ...MOBILE_PLAN[1], fields: [...MOBILE_PLAN[1].fields, { name: "slot", type: "string" }] }])
    const web = await statementsFor(WEB_PLAN)
    const added = web.filter((statement) => !mobile.includes(statement))
    expect(added).toHaveLength(4)
    expect(added[0]).toMatch(/^select 1 from pg_class where relname = 'appxprompt_uq_[0-9a-f]{16}' and relnamespace = current_schema\(\)::regnamespace$/)
    expect(added[1]).toBe(`select 1 from "app_check_ins" where "slot" is not null group by "slot" having count(*) > 1 limit 1`)
    expect(added[2]).toMatch(/^savepoint s\d+$/)
    expect(added[3]).toMatch(/^create unique index if not exists "appxprompt_uq_[0-9a-f]{16}" on "app_check_ins" \("slot"\)$/)
    expect(web.filter((statement) => !added.includes(statement))).toEqual(mobile)
    const at = web.indexOf(added[0])
    expect(web[at - 1]).toMatch(/^alter table "app_check_ins" add constraint "appxprompt_fk_/)
    expect(web[at + 4]).toBe("set constraints all deferred")
  })

  it("lists a field whose index fails to build, rolls back only that, and still finishes", async () => {
    fake.state.failing = ["create unique index"]
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const statements: string[] = []
    fake.state.statements = statements
    expect(await prepareAppDatabase(ENV, WEB_PLAN)).toEqual({ skippedUnique: ["checkIns.slot"] })
    const create = statements.findIndex((statement) => statement.startsWith("create unique index"))
    expect(statements[create - 1]).toMatch(/^savepoint (s\d+)$/)
    expect(statements[create + 1]).toBe(statements[create - 1].replace("savepoint", "rollback to"))
    expect(statements[create + 2]).toBe("set constraints all deferred")
    expect(statements.at(-1)).toMatch(/^insert into ident\(app_habits\)/)
    expect(JSON.stringify(warn.mock.calls)).toContain("checkIns.slot")
    warn.mockRestore()
  })

  it("skips an index whose values already repeat, warns with the field only, and still finishes", async () => {
    fake.state.answers = [[`having count(*) > 1`, [{ "?column?": 1 }]]]
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const statements: string[] = []
    fake.state.statements = statements
    expect(await prepareAppDatabase(ENV, WEB_PLAN)).toEqual({ skippedUnique: ["checkIns.slot"] })
    expect(statements.some((statement) => statement.startsWith("create unique index"))).toBe(false)
    expect(statements.at(-1)).toMatch(/^insert into ident\(app_habits\)/)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).toContain("checkIns.slot")
    warn.mockRestore()
  })
})
