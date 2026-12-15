// Generated files must compile inside the real site template: TypeScript with the template's own compiler and
// packages, and every stylesheet with the template's Tailwind. Needs `npm ci --prefix site-template` first.

import { execFile } from "node:child_process"
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { afterAll, describe, expect, it } from "vitest"

import { DESIGN_DIRECTIONS, DIRECTION_IDS } from "@/lib/generated-site/directions"
import type { SiteFile } from "@/lib/generated-site/files"
import { siteFontsFile } from "@/lib/generated-site/generate/fonts"
import { siteGlobalsCss } from "@/lib/generated-site/generate/tokens"
import { type SampleSiteOptions, sampleSiteFiles } from "@/lib/generated-site/sample-site"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { SitePlan } from "@/lib/site-protocol"

import { SITE_PLAN_FIXTURE } from "./site-plan-fixture"
import { templateDependency, templateRequire } from "./template-deps"

const TEMPLATE = resolve("site-template")
const run = promisify(execFile)

// The kit and the header and footer sections are in place, so every generated file compiles; none may be skipped.
const SKIPPED: string[] = []

const RESOLVE = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]

/** The files whose `@/` imports all resolve among the generated files or the template's own. */
function compilable(files: SiteFile[]): { kept: SiteFile[]; skipped: string[] } {
  let kept = files
  for (;;) {
    const paths = new Set(kept.map((file) => file.path))
    const resolves = (specifier: string) =>
      RESOLVE.some((extension) => {
        const path = specifier.slice(2) + extension
        return paths.has(path) || (extension !== "" && existsSync(join(TEMPLATE, path)))
      })
    const next = kept.filter((file) =>
      [...file.content.matchAll(/(?:from|import) "(@\/[^"]+)"/g)].every(([, spec]) => resolves(spec)),
    )
    if (next.length === kept.length) break
    kept = next
  }
  const keptPaths = new Set(kept.map((file) => file.path))
  return { kept, skipped: files.filter((file) => !keptPaths.has(file.path)).map((file) => file.path) }
}

const temps: string[] = []

function removeTemp(dir: string) {
  const link = join(dir, "node_modules")
  if (existsSync(link) && lstatSync(link).isSymbolicLink()) {
    try {
      unlinkSync(link)
    } catch {
      rmdirSync(link)
    }
  }
  // Never delete through the link into the template's own packages.
  if (existsSync(link)) throw new Error(`Couldn't remove the link at ${link}`)
  rmSync(dir, { recursive: true, force: true })
}

afterAll(() => {
  for (const dir of temps) removeTemp(dir)
})

/** A copy of the template with `files` written over it, sharing the template's node_modules. */
function templateCopy(files: SiteFile[]): string {
  const packages = templateDependency(".")
  const dir = mkdtempSync(join(tmpdir(), "appx-site-compile-"))
  temps.push(dir)
  cpSync(TEMPLATE, dir, {
    recursive: true,
    filter: (source) => {
      const path = relative(TEMPLATE, source)
      return !/^(?:node_modules|\.next)(?:[\\/]|$)/.test(path) && !path.endsWith(".tsbuildinfo") && path !== "next-env.d.ts"
    },
  })
  symlinkSync(packages, join(dir, "node_modules"), "junction")
  writeFileSync(join(dir, "next-env.d.ts"), '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n')
  for (const file of files) {
    mkdirSync(dirname(join(dir, file.path)), { recursive: true })
    writeFileSync(join(dir, file.path), file.content)
  }
  return dir
}

async function typeCheck(dir: string): Promise<string> {
  const tsc = templateDependency("typescript/bin/tsc")
  try {
    await run(process.execPath, [tsc, "--noEmit", "--incremental", "false", "-p", dir], { cwd: dir })
    return ""
  } catch (error) {
    const { stdout, stderr, message } = error as { stdout?: string; stderr?: string; message: string }
    return `${stdout ?? ""}${stderr ?? ""}` || message
  }
}

async function biome(dir: string, args: string[]): Promise<string> {
  const bin = templateDependency("@biomejs/biome/bin/biome")
  try {
    await run(process.execPath, [bin, ...args], { cwd: dir })
    return ""
  } catch (error) {
    const { stdout, stderr, message } = error as { stdout?: string; stderr?: string; message: string }
    return `${stdout ?? ""}${stderr ?? ""}` || message
  }
}

const boldDark = DESIGN_DIRECTIONS["bold-modern"].themes.find((theme) => theme.mode === "dark")!
const PLANS: Record<string, SitePlan> = {
  "calm-clinical, light, English": SITE_PLAN_FIXTURE,
  "bold-modern, dark, Arabic": {
    ...SITE_PLAN_FIXTURE,
    locale: "ar",
    design: { direction: "bold-modern", themeId: boldDark.id, mode: "dark" },
  },
  "a CloudHike backend and a unique field": {
    ...SITE_PLAN_FIXTURE,
    backend: { apiPath: "/api/apps/p1", authUrl: "https://auth.cloudhike.test/api/auth", authKey: "ck_pub", services: ["postgres", "auth"] },
    collections: SITE_PLAN_FIXTURE.collections.map((collection) =>
      collection.name === "bookings"
        ? { ...collection, fields: [...collection.fields, { name: "idempotencyKey", type: "string" as const, unique: true }] }
        : collection,
    ),
  },
}

// A page written against the backend's whole surface: Phase 3's `backend`, and getBackend, BackendError and SignedInOnly.
const BACKEND_PAGE: SiteFile = {
  path: "app/(app)/account/bookings/page.tsx",
  content: `"use client";

import { SignedInOnly } from "@/components/appx/signed-in-only";
import {
  type AuthUser,
  authHeaders,
  BackendError,
  backend,
  describeList,
  getBackend,
  useAuth,
  useCollection,
  useStoredValue,
} from "@/lib/backend";
import type { Booking } from "@/lib/types";

export default function BookingsPage() {
  const { items, loading, error, empty, add, reload } = useCollection("bookings");
  const [theme, saveTheme, { loading: themeLoading }] = useStoredValue("theme", "light");
  const { user, signOut }: { user: AuthUser | null; signOut: () => Promise<void> } = useAuth();
  const first: Booking | undefined = items[0];
  const book = async () => {
    try {
      await add({ serviceId: "s1", date: "2026-12-14", time: "09:00", name: "Ana", email: "a@b.c" });
    } catch (reason) {
      if (reason instanceof BackendError && reason.code === "conflict") await reload();
    }
    await getBackend().collection<Booking>("bookings").list();
    await backend.refresh();
    await authHeaders();
    await saveTheme(theme === "light" ? "dark" : "light");
  };
  return (
    <SignedInOnly signInPath="/sign-in">
      <p>{[first?.time, loading, error?.message, empty, themeLoading, user?.email, describeList({ items, loading, error }).empty].join(" ")}</p>
      <button type="button" onClick={book}>Book</button>
      <button type="button" onClick={signOut}>Sign out</button>
    </SignedInOnly>
  );
}
`,
}

// An admin page written against useAdminCollection, the way admin pages read records.
const ADMIN_PAGE: SiteFile = {
  path: "app/(admin)/admin/page.tsx",
  content: `"use client";

import { BackendError } from "@/lib/backend";
import { useAdminCollection } from "@/lib/backend/admin";
import type { Booking } from "@/lib/types";

export default function AdminPage() {
  const { items, loading, error, empty, add, update, remove, reload } = useAdminCollection<Booking>("bookings");
  const first: Booking | undefined = items[0];
  const change = async () => {
    try {
      const added: Booking = await add({ serviceId: "s1", date: "2026-12-14", time: "09:00", name: "Ana", email: "a@b.c" });
      const changed: Booking | null = await update(added.id, { time: "10:00" });
      await remove(changed?.id ?? added.id);
    } catch (reason) {
      if (reason instanceof BackendError && reason.code === "conflict") await reload();
    }
  };
  return (
    <section>
      <p>{[first?.time, loading, error?.message, empty].join(" ")}</p>
      <button type="button" onClick={change}>Change</button>
    </section>
  );
}
`,
}

// A route written against server/data.ts and server/http.ts, for the plan with a CloudHike backend and a unique key.
const SERVER_ROUTE: SiteFile = {
  path: "app/api/bookings/route.ts",
  content: `import { z } from "zod";

import type { Booking } from "@/lib/types";
import {
  BackendNotConnected,
  data,
  RecordConflictError,
  type ServerCollection,
} from "@/server/data";
import { ok, parseJson, withErrors } from "@/server/http";

const body = z.object({ time: z.string(), key: z.string().min(1) });

export const POST = withErrors(async (request: Request) => {
  const { time, key } = await parseJson(request, body);
  const bookings: ServerCollection<Booking> = data
    .asCaller(request)
    .collection<Booking>("bookings");
  const { record, created } = await bookings.insertOnce(
    { serviceId: "s1", date: "2026-12-14", time, name: "Ana", email: "a@b.c" },
    key,
  );
  const all = await data.asApp().collection<Booking>("bookings").list();
  const one: Booking | null = await bookings.get(record.id);
  await bookings.update(record.id, { time });
  await bookings.remove(record.id);
  const conflict = new RecordConflictError("Taken.", "time");
  return ok(
    {
      id: record.id,
      created,
      count: all.length,
      found: one !== null,
      field: conflict.field,
      offline: new BackendNotConnected() instanceof Error,
    },
    created ? 201 : 200,
  );
});
`,
}

// A route written against the route kit and server/auth.ts, and a page that calls it through lib/api.ts.
const KIT_ROUTE: SiteFile = {
  path: "app/api/book/route.ts",
  content: `import { z } from "zod";

import { requireCaller } from "@/server/auth";
import { data } from "@/server/data";
import {
  Conflict,
  idempotencyKeyOf,
  ok,
  readForm,
  requireCredential,
  route,
  serverFetch,
} from "@/server/http";

const body = z.object({ time: z.string(), website: z.string().optional() });

export const POST = route(async (request) => {
  const { time } = await readForm(request, body, { bucket: "book", limit: 5, windowSeconds: 600 });
  const caller = await requireCaller(request);
  const key = requireCredential("OPENAI_API_KEY", "openai");
  const answer = await serverFetch("https://api.openai.com/v1/models", { headers: { authorization: "Bearer " + key } });
  if (!answer.ok) throw new Conflict("time");
  const { record } = await data.asCaller(request).collection("bookings").insertOnce({ time }, idempotencyKeyOf(request));
  return ok({ id: record.id, email: caller.email });
});
`,
}

const API_PAGE: SiteFile = {
  path: "app/(marketing)/book/page.tsx",
  content: `"use client";

import { ApiError, callApi, useIdempotencyKey } from "@/lib/api";

export default function BookPage() {
  const { key, reset } = useIdempotencyKey();
  const book = async () => {
    try {
      const { id } = await callApi<{ id: string }>("/api/book", { time: "09:00" }, { idempotencyKey: key });
      if (id) reset();
    } catch (error) {
      if (error instanceof ApiError && error.code === "conflict" && error.field !== "idempotencyKey") reset();
    }
  };
  return (
    <button type="button" onClick={book}>
      Book
    </button>
  );
}
`,
}

describe("generated files in the site template", () => {
  it.each(Object.keys(PLANS))("type-check for %s", { timeout: 120_000 }, async (name) => {
    const { kept, skipped } = compilable(generatedSiteFiles(PLANS[name]))
    expect([...skipped].sort(), "the files that import something the template lacks").toEqual(SKIPPED)
    expect(kept.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        "lib/env.ts",
        "lib/fonts.ts",
        "lib/backend/index.ts",
        "server/http.ts",
        "server/data.ts",
        "server/owner.ts",
        "server/auth.ts",
        "lib/api.ts",
        "app/api/appx/owner/route.ts",
        "app/api/appx/admin/[collection]/route.ts",
        "app/api/appx/admin/[collection]/[id]/route.ts",
        "lib/backend/admin.ts",
        "app/(admin)/layout.tsx",
        "app/sitemap.ts",
        "app/layout.tsx",
        "app/not-found.tsx",
        "app/(marketing)/layout.tsx",
        "app/(app)/layout.tsx",
        "app/(marketing)/loading.tsx",
        "app/(marketing)/error.tsx",
      ]),
    )
    // Every direction's font loader, in both scripts, checked against next/font's own option types.
    const fonts = DIRECTION_IDS.flatMap((direction) =>
      (["en", "ar"] as const).map((locale) => ({
        path: `lib/fonts-check/${direction}-${locale}.ts`,
        content: siteFontsFile(direction, locale),
      })),
    )
    const route = PLANS[name].backend ? [SERVER_ROUTE, KIT_ROUTE, API_PAGE] : []
    expect(await typeCheck(templateCopy([...kept, ...fonts, BACKEND_PAGE, ADMIN_PAGE, ...route]))).toBe("")
  })

  it.each(Object.keys(PLANS))("passes the template's Biome as generated for %s", { timeout: 60_000 }, async (name) => {
    const dir = templateCopy(generatedSiteFiles(PLANS[name]))
    // components/appx/ is written as Biome formats it, so checking it changes nothing.
    expect(await biome(dir, ["check", "--vcs-enabled=false", "components/appx"])).toBe("")
    // lib/backend/ is left out of the formatter, but still linted.
    expect(await biome(dir, ["lint", "--vcs-enabled=false", "lib/backend"])).toBe("")
    // So is server/: its generated files are left out of the formatter too.
    expect(await biome(dir, ["lint", "--vcs-enabled=false", "server", "lib/api.ts"])).toBe("")
    // And the site's own routes, and the admin layout's owner gate.
    expect(await biome(dir, ["lint", "--vcs-enabled=false", "app/api/appx", "app/(admin)/layout.tsx"])).toBe("")
  })

  // The sample site's pages are the first that compose the library's sections, so they check the sections' props too.
  const SAMPLES: Record<string, SampleSiteOptions> = {
    "calm-clinical, English": { direction: "calm-clinical" },
    "editorial, Arabic": { direction: "editorial", locale: "ar" },
  }

  it.each(Object.keys(SAMPLES))("type-checks the sample site for %s", { timeout: 120_000 }, async (name) => {
    const files = sampleSiteFiles("Harbour Physio", SAMPLES[name])
    const { kept, skipped } = compilable(files)
    expect(skipped).toEqual([])
    expect(kept.map((file) => file.path)).toEqual(
      expect.arrayContaining(["app/(marketing)/page.tsx", "app/(marketing)/book/page.tsx", "components/booking/booking-form.tsx"]),
    )
    expect(await typeCheck(templateCopy(kept))).toBe("")
  })

  it("compiles every theme's stylesheet with Tailwind", { timeout: 60_000 }, async () => {
    type Compile = (
      css: string,
      options: { base: string; onDependency: (path: string) => void },
    ) => Promise<{ build: (candidates: string[]) => string }>
    const { compile } = (await import(pathToFileURL(templateRequire.resolve("@tailwindcss/node")).href)) as { compile: Compile }
    const candidates = [
      "bg-background",
      "text-foreground",
      "bg-card",
      "text-display",
      "text-title",
      "eyebrow",
      "container",
      "font-display",
      "shadow-card",
      "rounded-lg",
      "dark:bg-surface",
      "md:px-8",
    ]
    for (const direction of DIRECTION_IDS)
      for (const theme of DESIGN_DIRECTIONS[direction].themes)
        for (const locale of ["en", "ar"] as const) {
          const label = `${direction}/${theme.id}/${locale}`
          const css = siteGlobalsCss({ direction, themeId: theme.id, mode: theme.mode }, locale)
          const output = (await compile(css, { base: TEMPLATE, onDependency: () => {} })).build(candidates)
          for (const selector of [".bg-background", ".text-display", ".text-title", ".eyebrow", ".container", ".shadow-card"])
            expect(output, `${label} ${selector}`).toContain(selector)
          expect(output, label).toContain(".font-display")
        }
  })
})
