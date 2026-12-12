import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import { describe, expect, it, vi } from "vitest"

// The instructions read these when their module loads, so they're stubbed before any import.
vi.hoisted(() => {
  vi.stubEnv("IMAGEKIT_ENABLED", "")
  vi.stubEnv("IMAGEKIT_PRIVATE_KEY", "")
  vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
})

vi.mock("@openai/agents", () => ({
  Agent: class {
    constructor(public config: { instructions: string }) {}
  },
  assistant: (content: string) => ({ role: "assistant", content }),
  user: (content: string) => ({ role: "user", content }),
  run: vi.fn(),
}))
vi.mock("@/lib/agent/config", () => ({ BUILDER_MODEL: "test-builder" }))

import { run } from "@openai/agents"

import type { DataCollection } from "@/lib/agent-protocol"
import { SITE_DATA_RULES, SITE_UPLOADS_LATER } from "@/lib/agent/web/data-rules"
import {
  SITE_COMPONENT_INSTRUCTIONS,
  SITE_FOUNDATION_INSTRUCTIONS,
  SITE_PAGE_INSTRUCTIONS,
  webPlannerInstructions,
  type WebPlannerState,
} from "@/lib/agent/web/instructions"
import { isAdminPath, normalizePageAccess } from "@/lib/agent/web/page-access"
import { SITE_VISITOR_ACCOUNTS } from "@/lib/agent/web/site-plan"
import { siteDataCheck, siteDataProblems } from "@/lib/agent/web/validate-site-data"
import { siteFileCheck } from "@/lib/agent/web/validate-site-file"
import { generateSiteFoundation } from "@/lib/agent/web/writers"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { PlannedPage, SitePlan } from "@/lib/site-protocol"
import { adminPathFor } from "@/lib/site-sandbox/admin-link"

import { sitePlanFixture } from "./fixtures"

const WEB_STATE: WebPlannerState = {
  status: "planning",
  plan: null,
  builtPages: 0,
  assetNames: [],
  account: { plan: "free", credits: 100 },
  locale: "en",
}

const page: PlannedPage = { id: "x", name: "X", path: "/admin", purpose: "p", keyElements: [], kind: "app", access: "public" }

const bookings: DataCollection = {
  name: "bookings",
  typeName: "Booking",
  fields: [
    { name: "slot", type: "string", references: null, unique: true },
    { name: "idempotencyKey", type: "string", references: null, unique: true },
  ],
  items: [],
  shared: false,
}
const services: DataCollection = {
  name: "services",
  typeName: "Service",
  fields: [{ name: "title", type: "string", references: null }],
  items: [],
  shared: true,
}

const accountBookings: PlannedPage = {
  id: "my-bookings",
  name: "My bookings",
  path: "/account/bookings",
  purpose: "A visitor's own bookings",
  keyElements: ["bookings list"],
  kind: "app",
  access: "signed-in",
}
const signIn: PlannedPage = { id: "sign-in", name: "Sign in", path: "/sign-in", purpose: "Sign in", keyElements: ["form"], kind: "app", access: "public" }
const book: PlannedPage = { id: "book", name: "Book", path: "/book", purpose: "Book", keyElements: ["form"], kind: "app", access: "public" }

const plan: SitePlan = {
  ...sitePlanFixture(),
  pages: [...sitePlanFixture().pages, accountBookings, signIn, book],
  collections: [bookings, services],
  components: [
    { name: "BookingsTable", feature: "admin", purpose: "Every booking, for the owner" },
    { name: "BookingForm", feature: "booking", purpose: "Books a visit" },
  ],
}
const ctx = { plan, existing: [] as SiteFile[] }

const file = (path: string, content: string): SiteFile => ({ path, content })

const SIGNED_IN_PAGE = `import type { Metadata } from "next";

import { SignedInOnly } from "@/components/appx/signed-in-only";

export const metadata: Metadata = { title: "My bookings", robots: { index: false, follow: false } };

export default function MyBookingsPage() {
  return (
    <SignedInOnly>
      <h1>My bookings</h1>
    </SignedInOnly>
  );
}
`

describe("SITE_DATA_RULES", () => {
  it("is in the planner's, the foundation's, the components' and the pages' instructions", () => {
    for (const text of [webPlannerInstructions(WEB_STATE), SITE_FOUNDATION_INSTRUCTIONS, SITE_COMPONENT_INSTRUCTIONS, SITE_PAGE_INSTRUCTIONS]) {
      expect(text).toContain(SITE_DATA_RULES)
    }
  })

  it("teaches idempotency keys, unique slots, the admin hook and SignedInOnly", () => {
    expect(SITE_DATA_RULES).toMatch(/idempotencyKey/)
    expect(SITE_DATA_RULES).toMatch(/unique/)
    expect(SITE_DATA_RULES).toMatch(/useAdminCollection/)
    expect(SITE_DATA_RULES).toMatch(/SignedInOnly/)
    expect(SITE_DATA_RULES).not.toMatch(/requestId/)
    expect(SITE_DATA_RULES).toContain('"@/lib/backend/admin"')
    expect(SITE_DATA_RULES).toContain('"@/components/appx/signed-in-only"')
    expect(SITE_DATA_RULES).toContain('"/sign-in"')
  })

  it("keeps admin pages to the admin hook: no server data, no server actions", () => {
    expect(SITE_DATA_RULES).not.toMatch(/asApp\(\)` in a server component/)
    expect(SITE_DATA_RULES).toMatch(/never import `@\/server\/data`/)
    expect(SITE_DATA_RULES).toMatch(/"use server"/)
    // Rule 1's note about server routes stays.
    expect(SITE_DATA_RULES).toMatch(/server routes in a later update/)
  })

  it("says websites can't take uploads yet", () => {
    expect(SITE_DATA_RULES).toContain(SITE_UPLOADS_LATER)
    expect(SITE_UPLOADS_LATER).toMatch(/uploadFile/)
    expect(webPlannerInstructions(WEB_STATE)).toMatch(/File uploads[^\n]*coming/)
  })

  it("is on for websites now that visitors can sign in", () => {
    expect(SITE_VISITOR_ACCOUNTS).toBe(true)
  })
})

describe("normalizePageAccess", () => {
  it("makes owner pages admin pages, and admin pages the owner's", () => {
    expect(normalizePageAccess({ ...page, kind: "app", access: "owner" }).kind).toBe("admin")
    expect(normalizePageAccess({ ...page, kind: "marketing", access: "owner" }).kind).toBe("admin")
    expect(normalizePageAccess({ ...page, kind: "admin", access: "public" }).access).toBe("owner")
    expect(normalizePageAccess({ ...page, kind: "admin", access: "signed-in" }).access).toBe("owner")
  })

  it("leaves other pages as they are", () => {
    expect(normalizePageAccess({ ...page, kind: "app", access: "signed-in" })).toEqual({ ...page, kind: "app", access: "signed-in" })
    expect(normalizePageAccess({ ...page, kind: "marketing", access: "signed-in" })).toEqual({ ...page, kind: "marketing", access: "signed-in" })
  })
})

describe("isAdminPath", () => {
  it("is /admin and the paths under it, which the plan's rules and Open admin share", () => {
    expect(isAdminPath("/admin")).toBe(true)
    expect(isAdminPath("/admin/bookings")).toBe(true)
    expect(isAdminPath("/administrator")).toBe(false)
    expect(isAdminPath("/account/admin")).toBe(false)
    expect(adminPathFor({ pages: [{ ...page, kind: "admin", access: "owner", path: "/administrator" }] as never })).toBe("/admin")
  })
})

describe("siteDataProblems", () => {
  it("reads settings only in server code: pages and components never import @/lib/env", () => {
    const message = "Read settings only in server code (server/ or app/api/); pages and components never import @/lib/env."
    const reads = `import { env } from "@/lib/env";\nexport const url = env.SITE_URL;\n`
    for (const where of ["app/(marketing)/page.tsx", "app/(admin)/admin/page.tsx", "components/contact/contact-form.tsx", "lib/links.ts", "app/sitemap-extra.ts"]) {
      expect(siteDataCheck(file(where, reads), ctx).fatal, where).toContain(message)
    }
    for (const source of [`export { env } from "@/lib/env.ts";`, `const m = await import("@/lib/env");`, `import "@/lib/env";`]) {
      expect(siteDataCheck(file("components/x/y.tsx", source), ctx).fatal, source).toContain(message)
    }
    for (const where of ["server/bookings.ts", "app/api/bookings/route.ts", "app/api/appx/x/[id]/route.ts"]) {
      expect(siteDataCheck(file(where, reads), ctx).fatal, where).not.toContain(message)
    }
    expect(siteDataCheck(file("components/x/y.tsx", `import { siteConfig } from "@/lib/site-config";\n`), ctx).fatal).toEqual([])
  })

  it("lets the generated files read settings where they do, as it skips them", () => {
    const generated = generatedSiteFiles({ ...plan, buildSteps: { foundation: true, shell: true } })
    const readers = generated.filter((f) => f.content.includes('from "@/lib/env"')).map((f) => f.path)
    expect(readers).toContain("app/layout.tsx")
    for (const f of generated) expect(siteDataCheck(f, ctx).fatal, f.path).toEqual([])
  })

  it("matches the site template, whose own files read settings only in server code", () => {
    const root = path.join(process.cwd(), "site-template")
    const sources = (readdirSync(root, { recursive: true }) as string[])
      .map((entry) => entry.split(path.sep).join("/"))
      .filter((entry) => /\.(ts|tsx|mjs)$/.test(entry) && !/(^|\/)(node_modules|\.next[^/]*)\//.test(entry))
    expect(sources.length).toBeGreaterThan(10)
    const readers = sources.filter((entry) => /["']@\/lib\/env["']/.test(readFileSync(path.join(root, entry), "utf8")))
    expect(readers.filter((entry) => !entry.startsWith("server/") && !entry.startsWith("app/api/"))).toEqual([])
  })

  it("asks a signed-in page to wrap its content in SignedInOnly", () => {
    const problems = siteDataProblems(file("app/(app)/account/bookings/page.tsx", "export default function P() { return <div/> }"), ctx)
    expect(problems).toEqual(['This page is for signed-in customers. Wrap its content in <SignedInOnly> from "@/components/appx/signed-in-only".'])
    expect(siteDataProblems(file("app/(app)/account/bookings/page.tsx", SIGNED_IN_PAGE), ctx)).toEqual([])
    // Imported but never rendered isn't wrapping.
    const unused = SIGNED_IN_PAGE.replaceAll("<SignedInOnly>", "<div>").replaceAll("</SignedInOnly>", "</div>")
    expect(siteDataProblems(file("app/(app)/account/bookings/page.tsx", unused), ctx)).toHaveLength(1)
    // A public page doesn't need it.
    expect(siteDataProblems(file("app/(app)/book/page.tsx", "export default function P() { return <div/> }"), ctx)).toEqual([])
  })

  it("keeps admin files off useCollection", () => {
    expect(siteDataProblems(file("app/(admin)/admin/page.tsx", 'useCollection("bookings")'), ctx)[0]).toMatch(/useAdminCollection/)
    expect(siteDataProblems(file("app/(admin)/admin/page.tsx", 'useCollection("bookings")'), ctx)[0]).toBe(
      'Admin pages see every customer\'s records. Use useAdminCollection from "@/lib/backend/admin" instead of useCollection.',
    )
    const table = `"use client";\nimport { useCollection } from "@/lib/backend";\nexport function BookingsTable() { useCollection("bookings"); return null; }\n`
    expect(siteDataProblems(file("components/admin/bookings-table.tsx", table), ctx)[0]).toMatch(/useAdminCollection/)
  })

  it("keeps admin files off @/server/data and server actions, even through a component", () => {
    const message = 'Admin pages read data only through useAdminCollection from "@/lib/backend/admin"; they can\'t import @/server/data.'
    const direct = `import { data } from "@/server/data";\nexport default async function AdminPage() { await data.asApp().collection("bookings").list(); return null; }\n`
    expect(siteDataProblems(file("app/(admin)/admin/page.tsx", direct), ctx)).toContain(message)
    const action = `export default function AdminPage() {\n  async function save() {\n    "use server";\n  }\n  return <form action={save} />;\n}\n`
    expect(siteDataProblems(file("app/(admin)/admin/page.tsx", action), ctx)).toContain(message)
    expect(siteDataProblems(file("app/(admin)/admin/page.tsx", `"use server";\nexport async function x() {}\n`), ctx)).toContain(message)

    const helper = file("components/booking/all-bookings.tsx", `import { data } from "@/server/data";\nexport async function AllBookings() { return null; }\n`)
    const viaComponent = `import { AllBookings } from "@/components/booking/all-bookings";\nexport default function AdminPage() { return <AllBookings />; }\n`
    const [problem] = siteDataProblems(file("app/(admin)/admin/page.tsx", viaComponent), { plan, existing: [helper] })
    expect(problem).toContain(message)
    expect(problem).toContain("@/components/booking/all-bookings")
  })

  it("keeps the admin hook to admin files", () => {
    const hook = `"use client";\nimport { useAdminCollection } from "@/lib/backend/admin";\nexport function X() { useAdminCollection("bookings"); return null; }\n`
    expect(siteDataProblems(file("components/admin/bookings-table.tsx", hook), ctx)).toEqual([])
    expect(siteDataProblems(file("app/(admin)/admin/page.tsx", `import { useAdminCollection } from "@/lib/backend/admin";\n`), ctx)).toEqual([])
    expect(siteDataProblems(file("components/booking/booking-form.tsx", hook), ctx)).toEqual([
      "useAdminCollection is for admin pages only; other pages use useCollection.",
    ])
    expect(siteDataProblems(file("app/(app)/book/page.tsx", `import { useAdminCollection } from "@/lib/backend/admin.ts";\n`), ctx)).toEqual([
      "useAdminCollection is for admin pages only; other pages use useCollection.",
    ])
  })

  it("keeps the server key and the as-header inside @/server/data", () => {
    expect(siteDataProblems(file("app/api/slots/route.ts", "process.env.APPXPROMPT_SERVER_KEY"), ctx)[0]).toMatch(/@\/server\/data/)
    expect(siteDataProblems(file("components/booking/booking-form.tsx", 'headers: { "X-AppxPrompt-As": "app" }'), ctx)).toEqual([
      'Reach the backend only through "@/server/data"; never use the server key directly.',
    ])
    // The generated server/data.ts is the one place that may.
    expect(siteDataProblems(file("server/data.ts", "process.env.APPXPROMPT_SERVER_KEY"), ctx)).toEqual([])
  })

  it("lets a page read only shared collections as the app", () => {
    const read = (body: string) =>
      siteDataProblems(file("app/(marketing)/services/page.tsx", `import { data } from "@/server/data";\nexport default async function P() { ${body} return null; }\n`), ctx)
    expect(read(`await data.asApp().collection("services").list();`)).toEqual([])
    expect(read("await data.asApp().collection<Service>(`services`).list();")).toEqual([])
    expect(read(`const app = data.asApp(); await app.collection("services").list();`)).toEqual([])
    expect(read(`await data.asApp().collection("bookings").list();`)[0]).toMatch(/"bookings" isn't shared/)
    expect(read(`const app = data.asApp(); await app.collection("bookings").list();`)[0]).toMatch(/"bookings" isn't shared/)
    expect(read(`const name = "services"; await data.asApp().collection(name).list();`)[0]).toMatch(/written out/)
    expect(read(`const app = data.asApp(); await read(app);`)[0]).toMatch(/written out/)
    expect(read(`await data.asCaller(request).collection("bookings").list();`)).toEqual([])
  })

  it("refuses an exported asApp() value, since other files use it unchecked", () => {
    const exported = `import { data } from "@/server/data";\nexport const app = data.asApp();\nexport default function P() { return null; }\n`
    const problems = siteDataProblems(file("app/(marketing)/services/page.tsx", exported), ctx)
    expect(problems.some((problem) => /written out/.test(problem))).toBe(true)
    expect(siteFileCheck(file("components/booking/booking-form.tsx", exported.replace("export default function P", "export function BookingForm")), ctx).fatal).toEqual(
      expect.arrayContaining([expect.stringMatching(/written out/)]),
    )
  })

  it.each([
    ["destructured", `const { asApp } = data; await asApp().collection("services").list();`],
    ["a string key", `await data["asApp"]().collection("services").list();`],
    ["a template key", "await data[`asApp`]().collection(\"services\").list();"],
    ["a computed key", `const key = "x"; await data[asApp]().collection("services").list();`],
    ["renamed", `const { asApp: all } = data; await all().collection("services").list();`],
  ])("refuses asApp %s, which the check can't follow", (_label, body) => {
    const code = `import { data } from "@/server/data";\nexport default async function P() { ${body} return null; }\n`
    const problems = siteDataProblems(file("app/(marketing)/services/page.tsx", code), ctx)
    expect(problems.some((problem) => /written out/.test(problem))).toBe(true)
  })

  it("asks a non-admin file not to use the admin's components", () => {
    const table = `import { BookingsTable } from "@/components/admin/bookings-table";\nexport function BookingForm() { return <BookingsTable />; }\n`
    expect(siteDataProblems(file("components/booking/booking-form.tsx", table), ctx)).toEqual(["Admin components show owner data; use them only on admin pages."])
    expect(siteFileCheck(file("app/(app)/book/page.tsx", `import { BookingsTable } from "@/components/admin/bookings-table";\n`), ctx).style).toContain(
      "Admin components show owner data; use them only on admin pages.",
    )
    expect(siteDataProblems(file("app/(admin)/admin/page.tsx", `import { BookingsTable } from "@/components/admin/bookings-table";\n`), ctx)).toEqual([])
  })

  it("refuses uploads for now", () => {
    const upload = `"use client";\nimport { uploadFile } from "@/lib/backend";\nexport function X() { return <input type="file" onChange={(e) => uploadFile(e.target.files![0])} />; }\n`
    expect(siteDataProblems(file("components/booking/booking-form.tsx", upload), ctx)).toEqual([SITE_UPLOADS_LATER])
  })
})

describe("siteFileCheck's data problems", () => {
  it("fails a file on the server key, admin data, app reads and uploads, and asks once for SignedInOnly", () => {
    const check = (path: string, content: string) => siteFileCheck(file(path, content), ctx)
    const signedIn = check("app/(app)/account/bookings/page.tsx", "export default function P() { return <div/> }")
    expect(signedIn.fatal).toEqual([])
    expect(signedIn.style).toContain('This page is for signed-in customers. Wrap its content in <SignedInOnly> from "@/components/appx/signed-in-only".')

    const key = check("components/booking/booking-form.tsx", "export function BookingForm() { return process.env.APPXPROMPT_SERVER_KEY }\n")
    expect(key.fatal).toContain('Reach the backend only through "@/server/data"; never use the server key directly.')

    const admin = check("app/(admin)/admin/page.tsx", `import { data } from "@/server/data";\nexport default function AdminPage() { return null; }\n`)
    expect(admin.fatal.some((problem) => problem.startsWith("Admin pages read data only through useAdminCollection"))).toBe(true)

    const hook = check("components/booking/booking-form.tsx", `"use client";\nimport { useAdminCollection } from "@/lib/backend/admin";\nexport function BookingForm() { useAdminCollection("bookings"); return null; }\n`)
    expect(hook.style).toContain("useAdminCollection is for admin pages only; other pages use useCollection.")
    expect(hook.fatal).not.toContain("useAdminCollection is for admin pages only; other pages use useCollection.")
  })
})

describe("the foundation's unique fields", () => {
  const runMock = vi.mocked(run)
  const answer = (collections: unknown[]) =>
    runMock.mockResolvedValueOnce({ finalOutput: JSON.stringify({ collections, components: [] }) } as never)

  it("keeps unique on string and number fields only", async () => {
    answer([
      {
        name: "bookings",
        typeName: "Booking",
        fields: [
          { name: "slot", type: "string", unique: true },
          { name: "seat", type: "number", unique: true },
          { name: "tags", type: "string[]", unique: true },
          { name: "paid", type: "boolean", unique: true },
          { name: "notes", type: "string", unique: false },
        ],
        items: [],
        shared: false,
      },
    ])
    const [collection] = (await generateSiteFoundation({ ...plan, collections: [] })).collections
    expect(collection.fields).toEqual([
      { name: "slot", type: "string", references: null, unique: true },
      { name: "seat", type: "number", references: null, unique: true },
      { name: "tags", type: "string[]", references: null },
      { name: "paid", type: "boolean", references: null },
      { name: "notes", type: "string", references: null },
    ])
  })

  it("never drops a unique the saved plan already has", async () => {
    answer([
      {
        name: "bookings",
        typeName: "Booking",
        fields: [
          { name: "slot", type: "string" },
          { name: "idempotencyKey", type: "string", unique: false },
        ],
        items: [],
        shared: false,
      },
    ])
    const [collection] = (await generateSiteFoundation(plan)).collections
    expect(collection.fields).toEqual([
      { name: "slot", type: "string", references: null, unique: true },
      { name: "idempotencyKey", type: "string", references: null, unique: true },
    ])
  })

  it("asks for unique in the collection shape", () => {
    expect(SITE_FOUNDATION_INSTRUCTIONS).toMatch(/"unique"\?: boolean/)
  })
})
