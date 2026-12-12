# Website projects, Phase 5: CloudHike data, sign-in and owner pages — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Behind `WEB_PROJECTS=1`, a website owner connects CloudHike exactly as a mobile owner does, and the site's bookings, customer sign-up and sign-in, "my bookings" and a private admin area work for real in the preview. A database unique constraint stops two customers from booking the same slot.

**Architecture:** Connecting a website and `setUpBackend` (`lib/cloudhike/backend.ts`) are reused. They branch only where they read the plan or screen code. After a backend change, a web project's deterministic generated files are rewritten into `site_files` and synced to the running VM.

The site gets a generated browser client (`lib/backend/*`). It has a local provider and a CloudHike provider over `fetch` and `localStorage`, and hooks that expose loading, empty and error states. It also gets a generated server data module (`server/data.ts`) that calls the gateway with the app's server key.

Owner access works like this:
- AppxPrompt signs a 5-minute owner link with `siteOwnerSecret(projectId)`.
- The site's generated `app/api/appx/owner/route.ts` turns that link into a 12-hour HttpOnly session cookie.
- A generated `app/(admin)/layout.tsx` gates every admin page.
- Generated admin data routes read and change records in `app` mode, after `requireOwner`.

`lib/cloudhike/app-schema.ts` gains additive `unique` fields, enforced by unique indexes that `prepareAppDatabase` creates when it's safe to.

**Tech Stack:** Next.js 16.4 (AppxPrompt) and Next.js 16.4.6 (site template, from `Skolaczk/next-starter`), React 19.2, TypeScript, `@t3-oss/env-nextjs` + zod 4 (the site's `lib/env.ts`), `postgres` (postgres.js), Drizzle ORM, Web Crypto (generated code), `node:crypto` (AppxPrompt), Vitest 4 with `sucrase` to load generated code in tests, next-intl.

**Spec:** `docs/superpowers/specs/2026-12-05-web-apps-design.md` (build-order step 6: §7, the owner pages of §3, and the data rules of §13). The cross-phase names come from `docs/superpowers/plans/2026-12-05-web-apps-contract.md`.

## Contract changes

Folded into the contract on 2026-12-05. Specific to this plan's internals:
- `prepareAppDatabase` returns `Promise<{ skippedUnique: string[] }>` instead of `Promise<void>`; existing callers ignore the value.
- The browser backend files this phase generates replace Phase 2's `lib/backend/*` output in Phase 2's own generator (`lib/generated-site/generate/backend.ts`), keeping Phase 2's names, storage keys (`site:*`) and hook shapes.
- Websites get server routes only in Phase 7, so `SITE_DATA_RULES` (Task 9) words the booking rules for client inserts now, and Phase 7 Task 12 adds the server-route wording.

## Global Constraints

- "A mobile project created after this ships must get the same prompts, files, preview and publishing as before, and every existing test must keep passing." `tests/mobile-guard/` snapshots are never updated. Mobile modules change only at a web branch, or additively when a mobile app can never reach the change (an optional type field, a new error class).
- Read `node_modules/next/dist/docs/` before writing AppxPrompt routes. Read `site-template/node_modules/next/dist/docs/` (Next 16.4.6) before writing generated site code (`AGENTS.md`). Each step names the file to read.
- "Files AppxPrompt generates (backend client, schemas, types, env, layout shell) are deterministic code, not model output, and the agent may not edit them." Every file this phase generates is covered by `GENERATED_SITE_PATHS`.
- "Server modules import `server-only`; secrets are read only through `lib/env.ts`; client components never import `server/`." `lib/env.ts` is built on `@t3-oss/env-nextjs` (Phase 2).
- "Route handlers return one error shape (`{ error: { code, message } }`)." Generated routes build errors with Phase 2's `jsonError` from `@/server/http`.
- "Data hooks expose loading, empty and error states"; "outbound calls have timeouts"; "a missing or rejected credential shows a friendly message, not a crash."
- No credential value in logs, API responses, the browser, `site_files`, VM create options or VM files. Credentials reach the VM only over the launcher's stdin (Phase 1).
- The gateway's ownership rules don't change. Admin reads and writes use `x-appxprompt-as: app` with the server key.
- `shared` collections are only for data meant to be public. Anything spanning other customers' records goes through a server route that returns only safe fields.
- Generated site text follows `plan.locale` (`en` or `ar`). AppxPrompt UI text goes in both `messages/en.json` and `messages/ar.json`, uses logical classes, and puts `dir="auto"` on user text.
- No Next-auth, Drizzle or Neon in generated sites (removed from the starter). CloudHike is the only data and sign-in system.
- Everything stays behind `webProjectsEnabled()`.
- Tests: `npx vitest run <path> --configLoader runner`; the phase ends with `npx tsc --noEmit` and `npm test` passing.

## Review Focus

1. **A field becomes `unique` on a table that already has duplicate values**: the migration completes and every other table, column and link is still added. That one index is skipped, logged by `collection.field` only (never values), and tried again on the next prepare. Test in Task 1.
2. **Two customers book the same slot at the same moment**: the second insert answers **409** with a plain message, not 503. The generated `server/data.ts` turns it into `RecordConflictError`, and the admin route answers `conflict`. Tests in Tasks 1, 4 and 6.
3. **An owner link that's expired, for another project, tampered with, reused as a session cookie, or carrying `to=//evil.com`** is refused with 401, or redirected to the admin path. Test in Task 5.
4. **A cross-site POST, PATCH or DELETE to an admin route that carries the owner cookie (CSRF)** is refused with 403 when `Origin` is missing or isn't the site's own host. GETs aren't affected. Test in Task 5.
5. **`localStorage` throws (Safari private mode, storage disabled, quota) or holds corrupted JSON**: the providers fall back to memory or to the seed, and nothing throws into a page. Test in Task 3.
6. **An idempotency key comes back with different details** (another service, slot, name or email): `insertOnce` and the browser provider compare the stored record with what was sent. Only an identical repeat returns the original record. A changed one answers 409 `conflict` and is never reported as booked (Phase 2's `BookingWidget` comment says the same). Tests in Tasks 3 and 4.
7. **A page hydrates after the browser already holds data** (a late Suspense boundary, a second `useAuth` on the page): the hooks read `peek()` and the known user through `useSyncExternalStore`, whose `getServerSnapshot` is the seed (and no user), so hydration always matches the server's markup. Test in Task 3.

---

### Task 1: `unique` fields in the app schema, without breaking existing data

**Files:**
- Modify: `lib/agent-protocol.ts:52` (field type gains `unique?: boolean`)
- Modify: `lib/cloudhike/app-schema.ts` (`AppColumn.unique`, `appTables`, SQL builders)
- Modify: `lib/cloudhike/gateway.ts` (`addUniqueIndexes`, `prepareAppDatabase` order and return value, `RecordConflictError` in `insertRecord` / `updateRecord`)
- Modify: `app/api/apps/[projectId]/[...path]/route.ts:203` (map `RecordConflictError` to 409)
- Test: `tests/cloudhike/app-schema-unique.test.ts`, `tests/cloudhike/unique-indexes.test.ts`, `tests/cloudhike/gateway-route-conflict.test.ts`

**Interfaces:**
- Produces (`lib/agent-protocol.ts`): `DataCollection["fields"][number]` = `{ name; type; references?: string | null; unique?: boolean }`. Mobile's foundation zod schema doesn't list `unique`, so mobile plans never carry it.
- Produces (`app-schema.ts`):
  - `AppColumn.unique: boolean`. It's true only when the field has `unique === true` and its type is `"string"` or `"number"`.
  - `uniqueIndexName(table: AppTable, column: AppColumn): string` returns `appxprompt_uq_` + the first 16 hex characters of `sha256("<table.name>.<column.column>")`.
  - `uniqueIndexSql(table: AppTable, column: AppColumn): string` returns `create unique index if not exists "<name>" on "<table>" ("<column>")`. Postgres treats NULLs as distinct, so clearing the field frees the value.
  - `duplicateValuesSql(table: AppTable, column: AppColumn): string` returns `select 1 from "<table>" where "<column>" is not null group by "<column>" having count(*) > 1 limit 1`.
- Produces (`gateway.ts`):
  - `addUniqueIndexes(tx: Pick<postgres.TransactionSql, "unsafe">, tables: Map<string, AppTable>): Promise<string[]>`. For each unique column whose index doesn't exist yet (`select 1 from pg_class where relname = '<name>'`), it runs `duplicateValuesSql`. It creates the index when there are no rows, and otherwise adds `"<collection>.<field>"` to the returned list.
  - `prepareAppDatabase(env, collections): Promise<{ skippedUnique: string[] }>`. The order is `updateTables → moveLegacyRecords → addForeignKeys → addUniqueIndexes → insertSamples`. Indexes come before samples, so a duplicate sample is dropped by `insertRows`'s `on conflict do nothing` instead of blocking the index. When the list isn't empty, it logs it with `console.warn`.
  - `uniqueViolation(error: unknown, table: AppTable): { field: string } | null`. It reads Postgres code `23505` and the column in `detail` (`Key (<column>)=`), then maps the column to its field through `table.columns`. The value is never read.
  - `class RecordConflictError extends Error { field: string }`. `insertRecord` and `updateRecord` throw it on a `uniqueViolation`, with the message ``This ${table.collection} record already has that ${field}, such as a time that was just taken.``
  - `ensureAppDatabase`'s `prepared.done` becomes `Promise<unknown>`.
- An index is never dropped. A field that loses `unique` in the plan keeps its index (additive, like columns).

- [ ] **Step 1: Write the failing tests**

```ts
// app-schema-unique.test.ts
const tables = appTables([{ name: "bookings", typeName: "Booking", items: [], fields: [
  { name: "slot", type: "string", unique: true }, { name: "seats", type: "number", unique: true },
  { name: "tags", type: "string[]", unique: true }, { name: "done", type: "boolean", unique: true }, { name: "note", type: "string" } ] }])
const t = tables.get("bookings")!
expect(t.columns.filter((c) => c.unique).map((c) => c.field)).toEqual(["slot", "seats"])
expect(uniqueIndexName(t, t.columns[0])).toMatch(/^appxprompt_uq_[0-9a-f]{16}$/)
expect(uniqueIndexName(t, t.columns[0])).not.toBe(uniqueIndexName(t, t.columns[1]))
expect(uniqueIndexSql(t, t.columns[0])).toBe(`create unique index if not exists "${uniqueIndexName(t, t.columns[0])}" on "app_bookings" ("slot")`)
expect(duplicateValuesSql(t, t.columns[0])).toContain(`where "slot" is not null group by "slot" having count(*) > 1`)

// unique-indexes.test.ts: a fake tx whose unsafe(sql) records each statement and answers from a script
it("creates the index when no values repeat", ...)           // statements end with uniqueIndexSql(slot); returns []
it("skips a column whose values already repeat and carries on", ...) // duplicate check for slot answers [{ "?column?": 1 }] → no create for slot, create for seats; returns ["bookings.slot"]
it("does nothing for an index that already exists", ...)     // pg_class answers a row → no duplicate check, no create
it("never puts a stored value in the returned list or the statements", ...)

expect(uniqueViolation({ code: "23505", detail: "Key (slot_at)=(2026-12-07 10:00) already exists." }, tableWithSlotAt)).toEqual({ field: "slotAt" })
expect(uniqueViolation({ code: "23503" }, tableWithSlotAt)).toBeNull()

// gateway-route-conflict.test.ts (mocking pattern of gateway-route-limit.test.ts; getGatewayApp returns { sql: {}, tables: new Map([["bookings", table]]), env: {} }, ensureAppDatabase resolves, insertRecord rejects new RecordConflictError("This bookings record already has that slot…", "slot"))
const response = await POST(request("/collections/bookings", { slot: "2026-12-05T10:00" }), ctx)
expect(response.status).toBe(409)
const body = await response.json()
expect(body).toEqual({ message: expect.stringContaining("slot"), code: "unique", field: "slot" })
expect(JSON.stringify(body)).not.toContain("2026-12-05T10:00")                     // the field name only, never the value
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/cloudhike --configLoader runner`
Expected: FAIL (`uniqueIndexName` and `addUniqueIndexes` are missing, and the route answers 503).

- [ ] **Step 3: Implement the type, schema builders, `addUniqueIndexes`, the prepare order, `RecordConflictError` and the route mapping**

`addUniqueIndexes` only builds SQL from quoted identifiers and the hex index name, so `unsafe` never sees a stored value. Map the error in `respond()` next to `RecordLimitError`, in the insert and update branches before the generic 503: `if (error instanceof RecordConflictError) return json({ message: error.message, code: "unique", field: error.field }, 409)`. This is the one unique-conflict answer every later phase reads.

- [ ] **Step 4: Run the tests and the mobile guard**

Run: `npx vitest run tests/cloudhike tests/mobile-guard --configLoader runner`
Expected: PASS; snapshots unchanged.

- [ ] **Step 5: Commit**

```bash
git add lib/agent-protocol.ts lib/cloudhike/app-schema.ts lib/cloudhike/gateway.ts "app/api/apps/[projectId]/[...path]/route.ts" tests/cloudhike
git commit -m "feat(cloudhike): unique fields, added safely when existing rows repeat"
```

---

### Task 2: Connecting CloudHike and setting it up for a website

**Files:**
- Modify: `lib/site-protocol.ts` (`export type SiteBackend = AppBackend`)
- Modify: `lib/cloudhike/backend.ts` (`cloudhikeProjectName`, `servicesTheCodeNeeds`, and one web branch after a successful set-up)
- Create: `lib/generated-site/refresh.ts`
- Modify: `app/api/projects/[projectId]/backend/connect/route.ts` (remove Phase 1's `mobileOnly` call)
- Modify: `app/api/projects/[projectId]/backend/route.ts` (select `platform`; after `disconnectProject`, call `siteBackendChanged` for web)
- Modify: `tests/web-projects/guard.test.ts` (drop `backend/connect` from `MOBILE_ONLY_ROUTES`)
- Test: `tests/cloudhike/services-needed.test.ts`, `tests/generated-site/refresh.test.ts`

**Interfaces:**
- Consumes: `listSiteFiles`, `putSiteFiles` (Phase 1); `generatedSiteFiles`, `GENERATED_SITE_PATHS`, `isSitePlan` (Phase 2); `TEMPLATE_OWNED` (Phase 1); `getSiteRunner().sync` / `.stop` (Phase 1); `isWebPlatform` (Phase 1).
- Produces (`backend.ts`):
  - `servicesNeededBy(sources: string[], web: boolean): BackendService[]`. It always includes `"postgres"`. It adds `"auth"` when a source matches `/\buseAuth\b/`, or, for web, `/\b(useAuth|SignedInOnly)\b/`. It adds `"storage"` for `/\buploadFile\b/`. Mobile results must equal today's for the same code.
  - `servicesTheCodeNeeds(project: Project)`. Mobile reads `screens.code` as today. Web reads `listSiteFiles(project.id)` without the paths where `GENERATED_SITE_PATHS(path)` is true or the path is template-owned, because the generated hooks themselves contain `useAuth` and `uploadFile`.
  - `cloudhikeProjectName(project)` uses `plan.siteName` for a web project (`isSitePlan`), and `appName` otherwise, falling back to `project.title` as today.
  - After `mergePlan(... backend ...)` succeeds in `setUpBackend`: `if (isWebPlatform(project.platform)) await siteBackendChanged(project.id, "set-up")`.
- Produces (`lib/generated-site/refresh.ts`):
  - `refreshGeneratedSiteFiles(projectId: string): Promise<SiteFile[]>` loads the plan. If it's a `SitePlan`, it calls `putSiteFiles(projectId, generatedSiteFiles(plan))`, then `getSiteRunner().sync(projectId, files)`, and returns the files. Otherwise it returns `[]`.
  - `siteBackendChanged(projectId: string, change: "set-up" | "disconnected"): Promise<void>`. It always refreshes the generated files. For `"disconnected"` it also calls `getSiteRunner().stop(projectId)`, because `disconnectProject` rotated the server key that the running VM holds, and the next open starts a VM with the new key. A failure is logged and never fails the caller. *(Updated 2026-12-12, ruling SETUP-RESTART: a `"set-up"` whose refreshed files include `lib/site-hosts.json` stops the VM too, after the refresh, as `next.config.ts` reads those hosts only at start; the workspace reloads the preview when a `site-files` event or a backend answer carries that file.)*
- `disconnectProject` stays as it is. The DELETE route calls `siteBackendChanged(project.id, "disconnected")` after it, only for `web`.

- [ ] **Step 1: Write the failing tests**

```ts
// services-needed.test.ts
expect(servicesNeededBy(["const { user } = useAuth()"], false)).toEqual(["postgres", "auth"])
expect(servicesNeededBy(["uploadFile(uri)"], false)).toEqual(["postgres", "storage"])
expect(servicesNeededBy(["<SignedInOnly>"], false)).toEqual(["postgres"])   // mobile unchanged
expect(servicesNeededBy(["<SignedInOnly>"], true)).toEqual(["postgres", "auth"])
expect(servicesNeededBy([], true)).toEqual(["postgres"])

// refresh.test.ts (vi.mock the store, the runner and the project query)
it("writes the generated files and syncs them to the running VM", ...)   // putSiteFiles called with generatedSiteFiles(plan); sync called with the same files
it("does nothing for a mobile plan", ...)                                // returns [] and touches neither
it("stops the VM after a disconnect, so the next start gets the new server key", ...)
it("never throws when the sync fails", ...)                              // sync rejects → siteBackendChanged resolves
it("ignores the generated hooks when deciding services", ...)            // web project whose only files are generated lib/backend/* → ["postgres"]
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/cloudhike/services-needed.test.ts tests/generated-site/refresh.test.ts --configLoader runner`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement the branches, `refresh.ts` and the route changes**

Where `tsc` complains about the `AppPlan | SitePlan` union in mobile code, narrow at the web branch. Never widen mobile types.

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npx vitest run tests/cloudhike tests/generated-site tests/web-projects tests/mobile-guard --configLoader runner` → PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/site-protocol.ts lib/cloudhike/backend.ts lib/generated-site/refresh.ts "app/api/projects/[projectId]/backend" tests/cloudhike tests/generated-site tests/web-projects/guard.test.ts
git commit -m "feat(web): connect and set up CloudHike for websites, refresh generated files after"
```

---

### Task 3: The generated browser backend client

**Files:**
- Create: `lib/site-backend-protocol.ts`
- Modify: `lib/generated-site/generate/backend.ts` (Phase 2's generator: `siteBackendFiles(collections)` becomes `siteBackendFiles(plan)` with the files below; add `siteBackendConfig`)
- Modify: `lib/generated-site/generate/server.ts` (Phase 2's `siteHostsFile()` becomes `siteHostsFile(backend?: SiteBackend | null)`: `connect` also gets the origin of `backend.authUrl`, so the site's CSP lets the browser reach CloudHike Auth)
- Modify: `lib/generated-site/site-files.ts` (pass `plan` and `plan.backend`; extend `GENERATED_SITE_PATHS`)
- Test: `tests/generated-site/backend-files.test.ts`, `tests/generated-site/backend-sync.test.ts`

**Interfaces:**
- Produces (`lib/site-backend-protocol.ts`, shared by AppxPrompt and the generated code by interpolation, so the two can't drift):
  - `SITE_BACKEND_READY = "appx:backend-ready"`, `SITE_SYNC_MESSAGE = "appx:syncing"`, `SITE_SYNC_INTERVAL_MS = 5000` (the mobile preview's interval).
  - `isSiteBackendReady(data: unknown): boolean`.
  - `type SiteSyncMessage = { type: typeof SITE_SYNC_MESSAGE; syncing: boolean }`.
- Produces (`generate/backend.ts`): `siteBackendConfig(backend: SiteBackend | null | undefined): SiteBackendConfig` and `siteBackendFiles(plan: SitePlan): SiteFile[]`. The generated files keep Phase 2's names, storage-key prefix (`site:`) and hook shapes (`useCollection<N extends CollectionName>(name: N)` typed through `CollectionRecords`, `error: Error | null`), so pages written since Phase 3 keep working. The generated files are:

| Path | Contents |
|---|---|
| `lib/backend/types.ts` | `Document`, `NewDocument<T>`, `Collection<T>` (`peek`, `list`, `get`, `insert`, `update`, `remove`, `subscribe`), `KeyValueStore`, `StoredFile`, `FileStorage.upload(file: Blob, name?: string)`, `AuthUser`, `Auth`, `BackendProvider` (with `refresh()`), and `BackendError extends Error { status: number; code?: string }` (`code` is `"conflict"` for a reused idempotency key). Same names as mobile's `BACKEND_TYPES_FILE`, plus `BackendError`. |
| `lib/backend/config.ts` | `BackendConfig = { provider: "local" } \| { provider: "cloudhike"; apiUrl: string; authUrl: string \| null; authKey: string \| null }`; `backendConfig` from `siteBackendConfig(plan.backend)`. `apiUrl` = `NEXT_PUBLIC_APP_URL` (trailing `/` removed) + `apiPath`, as mobile's `backendConfigFile` does. `APP_ORIGIN`: the origin of `NEXT_PUBLIC_APP_URL`. |
| `lib/backend/seed.ts` | `seedData` from `plan.collections` items filtered by Phase 2's `validSeedItems`, as Phase 2 writes it. |
| `lib/backend/storage.ts` | `readJson<T>(key, fallback: T): T`, `writeJson(key, value): void`, `readText(key): string \| null`, `writeText(key, value): void`, `removeKey(key): void`. Each wraps `localStorage` in `try`. When storage throws or is missing, an in-memory `Map` is used for the rest of the session. Corrupt JSON returns `fallback`. |
| `lib/backend/local.ts` | `createLocalProvider(): BackendProvider`, Phase 2's behaviour on `storage.ts`. Keys are Phase 2's `site:collection:<name>`, `site:value:<key>` and `site:auth:user`; passwords are ignored. Phase 2's `storage` listener stays: another tab's change reloads that collection from storage, unless this tab holds the key in memory (a failed write), and a `null` key (clear) reloads them all. `upload` stores a data URL (`FileReader`) and throws `BackendError(413, copy.fileTooLarge)` over `1_000_000` bytes. `email.sendToMe` throws `copy.needsBackend`. |
| `lib/backend/cloudhike.ts` | `createCloudHikeProvider(config): BackendProvider`, a port of mobile's `BACKEND_CLOUDHIKE_FILE` (device id from `POST /devices`, kept as `site:backend:device`; token `site:auth:token`; user `site:auth:user`; a 401 with a token clears the session and retries once as the device). Differences from mobile: storage through `storage.ts`; every request has `signal: AbortSignal.timeout(15_000)`; `list()` **rejects** on failure (with `BackendError`), so the hook can show an error; `upload(file)` takes a `Blob`; `insert` of a record carrying `idempotencyKey` that gets the gateway's `409 { code: "unique", field: "idempotencyKey" }` lists and finds the record with that key. It returns that record only when its details match what was sent: every sent field deep-equal, ignoring `id`, `createdAt` and `updatedAt`. That's the booking retry, since Phase 2's `BookingWidget` keeps one key across retries. A record with that key and different details rejects with `BackendError(409, copy.keyReused)` with `code: "conflict"`, never as booked. A 409 on any other field rejects with `BackendError(409)` and the gateway's message; `authRequest` throws `copy.signInNotSetUp` when `authUrl` is null and sends `x-api-key` only when `authKey` isn't null (Task 11 relies on this). |
| `lib/backend/provider.ts` | `getBackend(): BackendProvider`, a lazy singleton created on the first call, only in the browser (throws `copy.clientOnly` on the server). In development and inside a frame (`window.parent !== window`), it posts `{ type: SITE_BACKEND_READY }` to `window.parent` with target origin `APP_ORIGIN` when it's created. It then accepts `SiteSyncMessage` only when `event.source === window.parent && event.origin === APP_ORIGIN`. While `syncing` is true, it calls `refresh()` every `SITE_SYNC_INTERVAL_MS`. Nothing of this runs when `process.env.NODE_ENV === "production"`. |
| `lib/backend/hooks.ts` | `"use client"`. `useCollection<N extends CollectionName>(name: N)` returns `{ items: CollectionRecords[N][], loading, error, empty, add, update, remove, reload }`. `useStoredValue<T>(key, initial)` returns `[value, save, { loading, error }]`. `useAuth()` returns `{ user, loading, error, signIn, signUp, signOut }`. `uploadFile(file: Blob, name?)`, `sendEmailToMe(subject, text)`, and `authHeaders(): Promise<Record<string, string>>` (the `authorization` or `x-device-id` header the CloudHike provider would send; `{}` on the local provider). The hooks read `collection.peek()` and the known user (Phase 2's module-level `knownUser`) through `useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)`. `getServerSnapshot` returns the collection's seed (`seedData[name]`, a stable array) and `null` for the user, with `loading: true`. So the server's render and every hydration match, including a Suspense boundary that hydrates after the browser already holds stored data or a signed-in user. Client navigations read the current snapshot straight away. Snapshots are the same reference until the data changes, so React doesn't loop. `getBackend()` is only called in effects, handlers and the store's `subscribe`/`getSnapshot` (never during the server render). `error` is `Error \| null` (Phase 2's shape), carrying a plain message. |
| `lib/backend/list-state.ts` | `describeList({ items, loading, error }): { empty: boolean }`, where `empty = !loading && !error && items.length === 0`. The hooks use it, and it's the testable part of their state. |
| `lib/backend/index.ts` | Re-exports the hooks, `getBackend`, `BackendError` and `export type *` from `types`. |
| `components/appx/signed-in-only.tsx` | `"use client"`. `SignedInOnly({ children, signInPath = "/sign-in" })` shows a loading skeleton while `useAuth().loading`. With no user, it shows a short message and a `next/link` to `signInPath` (adding `?next=<current path>`). Otherwise it renders `children`. Styled only with theme tokens. |

- `GENERATED_SITE_PATHS` also returns true for `lib/backend/*` and `components/appx/*`.
- Copy (`copy.*`, picked by `plan.locale` at generation, exact text):
  - en: `needsBackend` "This needs the site's backend. Connect it in AppxPrompt."; `fileTooLarge` "Files over 1 MB need the site's backend."; `signInNotSetUp` "Sign-in isn't set up for this site yet."; `unreachable` "Couldn't reach the site's backend. Try again."; `clientOnly` "The backend only runs in the browser."; `signInTitle` "Sign in to see this page"; `signInAction` "Sign in"; `keyReused` "This request was already sent with different details. Start again."
  - ar: `needsBackend` "تحتاج هذه الميزة إلى خلفية الموقع. اربطها في AppxPrompt."; `fileTooLarge` "الملفات الأكبر من 1 ميغابايت تحتاج إلى خلفية الموقع."; `signInNotSetUp` "تسجيل الدخول غير مُعدّ لهذا الموقع بعد."; `unreachable` "تعذّر الوصول إلى خلفية الموقع. حاول مرة أخرى."; `clientOnly` "تعمل الخلفية في المتصفح فقط."; `signInTitle` "سجّل الدخول لعرض هذه الصفحة"; `signInAction` "تسجيل الدخول"; `keyReused` "أُرسل هذا الطلب من قبل بتفاصيل مختلفة. ابدأ من جديد."

- [ ] **Step 1: Write the failing tests**

Load the generated files with the `load()` helper from `tests/generated-app/server-files.test.ts` (sucrase `typescript` + `imports`). Pass `requires` for the module's imports, and add `window`, `localStorage`, `fetch`, `FileReader`, `AbortSignal` and `setInterval` as extra `new Function` parameters.

```ts
// backend-files.test.ts
expect(siteBackendConfig(null)).toEqual({ provider: "local" })
expect(siteBackendConfig({ apiPath: "/api/apps/p1", authUrl: "https://auth.x/api/auth", authKey: "ck_pub", services: [] }))
  .toEqual({ provider: "cloudhike", apiUrl: "https://appx.test/api/apps/p1", authUrl: "https://auth.x/api/auth", authKey: "ck_pub" }) // NEXT_PUBLIC_APP_URL=https://appx.test/
it("compiles every generated file", ...)                       // babel parse with jsx + typescript
it("keeps one device id in localStorage across providers", ...) // fetch /devices once → localStorage["site:backend:device"]; second provider reuses it, header x-device-id sent
it("sends the bearer token instead of the device id when signed in", ...)
it("clears an expired session and retries once as the device", ...) // 401 with token → token removed → retried with x-device-id
it("rejects list() with a BackendError carrying the status", ...)    // fetch 503 → status 503, message from body.message or copy.unreachable
it("omits x-api-key when authKey is null and refuses sign-in when authUrl is null", ...)
it("falls back to memory when localStorage throws", ...)             // getItem/setItem throw → insert then list returns the item; nothing thrown
it("treats corrupted stored JSON as empty and uses the seed", ...)   // "site:collection:services" = "{oops" → list() equals seed items
it("reloads a collection another tab changed, when this tab never wrote it", ...) // regression: "site:collection:bookings" not in the memory overlay; list() once; other tab sets it to [b2] and fires StorageEvent { key: "site:collection:bookings" } → subscriber gets [b2], peek() equals [b2]; an overlaid key (setItem threw) keeps its memory value on the same event
it("hydrates with the seed and no user even when the browser already has data", ...) // jsdom: renderToString then hydrateRoot of a useCollection + useAuth component after list() and signIn ran → no hydration mismatch (onRecoverableError not called), first hydrated output equals the server's seed markup, then the stored items and user show
it("returns the first booking when a retry repeats its idempotency key", ...) // insert → 409 { code: "unique", field: "idempotencyKey" } → list → resolves with the record holding that key
it("refuses a repeated idempotency key with different details", ...) // stored { idempotencyKey: KEY, time: "09:00" }, insert { idempotencyKey: KEY, time: "10:00" } → 409 → BackendError status 409, code "conflict"; nothing resolves as booked
it("rejects a taken slot with the gateway's message", ...)            // 409 field "slot" → BackendError status 409
it("refuses local uploads over 1 MB", ...)                           // Blob of 1_000_001 bytes → BackendError status 413
expect(describeList({ items: [], loading: false, error: null }).empty).toBe(true)
expect(describeList({ items: [], loading: true, error: null }).empty).toBe(false)
expect(describeList({ items: [], loading: false, error: new Error("x") }).empty).toBe(false)
expect(JSON.parse(siteHostsFile({ apiPath: "/api/apps/p1", authUrl: "https://auth.x/api/auth", authKey: null, services: [] })).connect).toContain("https://auth.x")
it("uses Arabic copy for an Arabic site", ...)                       // plan.locale "ar" → local.ts contains "تحتاج هذه الميزة"
it("marks every file as generated", ...)                             // siteBackendFiles(plan).every((f) => GENERATED_SITE_PATHS(f.path))

// backend-sync.test.ts (fake window with parent.postMessage spy and captured message listener; fake setInterval)
it("announces itself to AppxPrompt's origin when created in a frame", ...)  // postMessage({ type: SITE_BACKEND_READY }, "https://appx.test")
it("refreshes every 5 s while syncing and stops when told", ...)
it("ignores sync messages from another origin or another window", ...)
it("does nothing in production or outside a frame", ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/generated-site --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement the protocol file and the generator**

Read `site-template/node_modules/next/dist/docs/01-app/01-getting-started/05-server-and-client-components.md` (or the `server-and-client-components` file in that folder) first, for `"use client"` boundaries. Phase 2's `tests/generated-site/backend.test.ts` and `server-files.test.ts` now pass a plan (`siteBackendFiles(plan)`, `siteHostsFile(plan.backend)`); their assertions stay. Keep each generated file a template string next to its siblings, as `lib/generated-app/project-files.ts` does. Interpolate values with `JSON.stringify` only.

- [ ] **Step 4: Run** `npx vitest run tests/generated-site tests/mobile-guard --configLoader runner` and `npx tsc --noEmit` → PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/site-backend-protocol.ts lib/generated-site tests/generated-site
git commit -m "feat(web): generated browser backend with local and CloudHike providers"
```

---

### Task 4: Server-side data access

**Files:**
- Create: `lib/generated-site/server-files.ts`
- Modify: `lib/generated-site/site-files.ts` (include `siteServerFiles(plan)`; `GENERATED_SITE_PATHS` covers `server/data.ts`)
- Modify: `lib/generated-site/generate/server.ts` (append to Phase 2's `SITE_ENV_VARS`; `siteEnvFile` itself doesn't change)
- Test: `tests/generated-site/server-data.test.ts`

**Interfaces:**
- Produces (generated `lib/env.ts`, through Phase 2's `SITE_ENV_VARS`): the `server` schema gains `APPX_PROJECT_ID`, `APPX_OWNER_SECRET`, `APPX_PREVIEW_SECRET` and `APPXPROMPT_SERVER_KEY`, each `z.string().min(1).optional()`, with `emptyStringAsUndefined: true`. All four are optional, so a site without them still builds.
- Produces (`server-files.ts`): `siteServerFiles(plan: SitePlan): SiteFile[]` returns `server/data.ts`, which:
  - starts with `import "server-only"` and reads the key as `env.APPXPROMPT_SERVER_KEY` from `@/lib/env`
  - bakes `API_URL` from `plan.backend` as `siteBackendConfig` does (`null` when not connected)
  - exports `BackendNotConnected`, `SignInRequired`, `RecordInputError` and `RecordConflictError` (all `extends Error`)
  - exports `ServerCollection<T>` (`list`, `get`, `insert`, `update`, `remove`, `insertOnce`)
  - exports `data = { asApp(), asCaller(request: Request) }`, each with `collection<T>(name)`, the same shape as mobile's `server/data.ts`
- `insertOnce(values, key: string): Promise<{ record: T; created: boolean }>` is the one duplicate-protection mechanism for bookings, orders and payment events. It POSTs the values with `idempotencyKey: key` (a `unique` field in the plan). A 409 with `code: "unique", field: "idempotencyKey"` → `list()`, then the record whose `idempotencyKey === key`. If its details equal `values` (every field of `values` deep-equal, ignoring `id`, `createdAt` and `updatedAt`), it returns `{ record, created: false }`. If they differ, it throws `RecordConflictError(copy.keyReused, "idempotencyKey")`, which routes answer as 409 `conflict` (code `"conflict"`) and never as booked. A 409 on any other field → `RecordConflictError(body.message, body.field)`. `copy` is Task 3's, picked by `plan.locale`.
- Calls send `x-appxprompt-server-key`. `asApp` adds `x-appxprompt-as: app`; `asCaller` forwards `authorization` and `x-device-id`. Every call has `signal: AbortSignal.timeout(10_000)`.
- Gateway bodies are outside data, so they're checked with the collection's schema from `lib/schemas` using `safeParse` (lists with `z.array(schema)`), never `parse`. A body that doesn't match throws `HttpError("unavailable", copy.unreachable)` from `@/server/http`, logged by collection name only. It never surfaces as a ZodError, which `jsonError` would answer as the visitor's 400.
- How gateway answers map: no URL or no key → `BackendNotConnected`; 400 → `RecordInputError(body.message)`; 409 → `RecordConflictError(body.message, body.field)`; 401 → `SignInRequired` for `asCaller` and `BackendNotConnected` for `asApp` (a rotated key); 404 on one record → `null`; anything else → `Error("The backend answered <status>")`.
- [ ] **Step 1: Write the failing tests**

```ts
// server-data.test.ts: load server/data.ts with requires { "server-only": {}, "@/lib/env": { env: { APPXPROMPT_SERVER_KEY: "k" } } } and a fake fetch
it("lists as the app with the server key and app mode", ...)    // headers include x-appxprompt-server-key: k, x-appxprompt-as: app; URL https://appx.test/api/apps/p1/collections/bookings
it("forwards the caller's token and device id, and never app mode", ...)
it("throws BackendNotConnected without a backend or a key", ...)
it("turns a 409 into RecordConflictError with the gateway's message and field", ...)
it("insertOnce returns the existing record for a repeated key", ...)   // 409 { code: "unique", field: "idempotencyKey" } then list [{ id: "b1", idempotencyKey: KEY, time: "09:00" }], same values sent → { record: { id: "b1", … }, created: false }
it("insertOnce refuses a repeated key with different details", ...)   // list [{ id: "b1", idempotencyKey: KEY, time: "09:00" }], values { time: "10:00" } → RecordConflictError, .field === "idempotencyKey"; through jsonError → 409 { error: { code: "conflict" } }, never created/returned as booked
it("insertOnce creates once when two calls race", ...)                 // fake gateway with a real unique map: Promise.all of two insertOnce → one stored record, both results id "b1"
it("insertOnce throws RecordConflictError for a taken slot", ...)      // 409 field "slot" → .field === "slot"
it("turns a 400 into RecordInputError and a 404 on get into null", ...)
it("answers unavailable when the gateway sends data that doesn't match the schema", ...) // list body [{ id: 1 }] → HttpError code "unavailable"; jsonError → 503, not 400; console.error never gets the body
it("treats a rejected server key in app mode as not connected", ...) // 401 → BackendNotConnected
it("never sends the key to any host but the gateway", ...)          // every fetch URL starts with API_URL
```

- [ ] **Step 2: Run to verify they fail** → `npx vitest run tests/generated-site/server-data.test.ts --configLoader runner` → FAIL.

- [ ] **Step 3: Implement the env additions and `server/data.ts`.** Read `site-template/node_modules/next/dist/docs/01-app/02-guides/data-security.md` first.

- [ ] **Step 4: Run** `npx vitest run tests/generated-site --configLoader runner` and `npx tsc --noEmit` → PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/generated-site tests/generated-site
git commit -m "feat(web): generated server data access through the app's server key"
```

---

### Task 5: Owner tokens, the VM's secrets, the owner route and the admin gate

**Files:**
- Modify: `lib/site-sandbox/token.ts`
- Create: `lib/site-sandbox/secrets.ts`
- Create: `lib/site-sandbox/admin-link.ts` (`adminPathFor` only)
- Modify: `lib/site-sandbox/vercel-site-runner.ts` (`createProductionSiteRunner` uses `siteRuntimeSecrets` for `credentials`)
- Create: `lib/generated-site/owner-files.ts`
- Modify: `lib/generated-site/site-files.ts` (include `siteOwnerFiles(plan)`; `GENERATED_SITE_PATHS` covers `server/owner.ts`, `app/api/appx/**`, `lib/backend/admin.ts`)
- Modify: `lib/generated-site/generate/shell.ts` (Phase 2's `app/(admin)/layout.tsx` gains the owner gate; it stays one generated file)
- Test: `tests/site-sandbox/owner-token.test.ts`, `tests/site-sandbox/secrets.test.ts`, `tests/generated-site/owner-files.test.ts`

**Interfaces:**
- Produces (`lib/site-sandbox/token.ts`):
  - `SITE_OWNER_TOKEN_TTL_SECONDS = 300`
  - `siteOwnerSecret(projectId: string): string`. It's built like `sitePreviewSecret`, with the label `site-owner:${projectId}`.
  - `createSiteOwnerToken(projectId: string, userId: number, now = Date.now(), ttl = SITE_OWNER_TOKEN_TTL_SECONDS): string`. It returns `${projectId}.${userId}.${exp}.${base64url HMAC-SHA256(siteOwnerSecret(projectId), "owner-link:" + projectId + "." + userId + "." + exp)}`.
- Produces (`lib/site-sandbox/secrets.ts`): `siteRuntimeSecrets(projectId: string): Promise<Record<string, string>>`.
  - *(Updated 2026-12-12: `siteRuntimeSecrets(projectId, target)` per P5-R14b supersedes this one-argument form.)*
  - It returns `{ APPX_OWNER_SECRET: siteOwnerSecret(projectId), APPXPROMPT_SERVER_KEY: env[SERVER_KEY_NAME] }`.
  - It reads `loadProjectEnvironment(projectId).env`, which ensures the key exists, and picks only `SERVER_KEY_NAME`. Phase 7 widens it.
  - `createProductionSiteRunner` passes it as `credentials`. Phase 1's self-check then expects `envKeys === 2`.
- Produces (generated `server/owner.ts`, `import "server-only"`, Web Crypto only):
  - `OWNER_COOKIE = "__Host-appx_owner"` (host-only: `Path=/`, `Secure`, no `Domain`, so a sibling site on `appxprompt.com` can't toss it; the preview is https on `*.vercel.run`, so the prefix works there too), `OWNER_SESSION_SECONDS = 43_200`, `PREVIEW_COOKIE = "appx_preview"`
  - `signSiteToken(projectId: string, userId: string, exp: number, secret: string, purpose: string): Promise<string>`
  - `verifySiteToken(token: string, projectId: string, secret: string, nowSeconds: number, purpose?: string): Promise<boolean>`. It signs `purpose + ":" + payload` when a purpose is given, and the bare `payload` otherwise (Phase 1's preview format). It never throws, and compares in constant time.
  - `safeAdminPath(to: string | null, fallback: string): string`. It applies Phase 1's `safeReturnPath` rule and falls back to `fallback`.
  - `ownerFromCookies(read: (name: string) => string | undefined, nowSeconds: number): Promise<boolean>`. It's true when `OWNER_COOKIE` verifies with purpose `"owner-session"` and `APPX_OWNER_SECRET`, or when `APPX_PREVIEW_SECRET` is set and `appx_preview` verifies with no purpose. It uses `env.APPX_PROJECT_ID` in both cases.
  - `requireOwner(request: Request): Promise<Response | null>`. For methods other than `GET`, `HEAD` and `OPTIONS`, it answers 403 `forbidden` unless `Origin` is present and its host equals `x-forwarded-host ?? host`. It answers 401 `owner_required` unless `ownerFromCookies` holds for the request's `cookie` header. Otherwise it returns `null`.
  - `isOwnerSession(): Promise<boolean>` is `ownerFromCookies` over `await cookies()` from `next/headers`.
- Produces (generated `app/api/appx/owner/route.ts`): `GET` with `?t&to`.
  - Without `APPX_OWNER_SECRET` or `APPX_PROJECT_ID`, it answers 503.
  - When `t` doesn't verify with purpose `"owner-link"`, it answers 401 with `copy.linkExpired` as plain text.
  - Otherwise it answers 303 to `safeAdminPath(to, ADMIN_PATH)`. The response sets `__Host-appx_owner=<signSiteToken(projectId, userId, now + 43200, secret, "owner-session")>; Path=/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax` (no `Domain`), `cache-control: no-store` and `referrer-policy: no-referrer`.
  - `ADMIN_PATH` is `adminPathFor(plan)`, baked in. Define `adminPathFor` here in `lib/site-sandbox/admin-link.ts` (Task 7 adds `siteAdminUrl` to the same file).
- Changes (Phase 2's generated `app/(admin)/layout.tsx`): it becomes an async server component that `await isOwnerSession()`. When it's false, the layout renders an owner-only notice (`copy.ownerOnlyTitle`, `copy.ownerOnlyBody`) inside its slim bar instead of `children`. It keeps Phase 2's `metadata = { robots: { index: false, follow: false } }`.
- Copy:
  - en: `linkExpired` "This admin link has expired. Open the admin again from AppxPrompt."; `ownerOnlyTitle` "This page is for the site's owner"; `ownerOnlyBody` "Open it from your AppxPrompt workspace with Open admin."; `ownerRequired` "Open the admin from AppxPrompt to continue."; `forbidden` "This request didn't come from this site."
  - ar: `linkExpired` "انتهت صلاحية رابط الإدارة. افتح لوحة الإدارة مرة أخرى من AppxPrompt."; `ownerOnlyTitle` "هذه الصفحة لمالك الموقع"; `ownerOnlyBody` "افتحها من مساحة عملك في AppxPrompt عبر «فتح لوحة الإدارة»."; `ownerRequired` "افتح لوحة الإدارة من AppxPrompt للمتابعة."; `forbidden` "لم يصدر هذا الطلب من هذا الموقع."

- [ ] **Step 1: Write the failing tests**

```ts
// owner-token.test.ts (stubEnv CLOUDHIKE_ENCRYPTION_KEY)
expect(siteOwnerSecret(A)).not.toBe(sitePreviewSecret(A))
expect(siteOwnerSecret(A)).not.toBe(siteOwnerSecret(B))

// secrets.test.ts (mock loadProjectEnvironment → { env: { APPXPROMPT_SERVER_KEY: "sk", OPENAI_API_KEY: "x" }, secretNames: [...] })
// Updated 2026-12-12: siteRuntimeSecrets(projectId, target) per P5-R14b supersedes the one-argument form below.
expect(await siteRuntimeSecrets(A)).toEqual({ APPX_OWNER_SECRET: siteOwnerSecret(A), APPXPROMPT_SERVER_KEY: "sk" })
expect(Object.keys(await siteRuntimeSecrets(A))).not.toContain("OPENAI_API_KEY")   // services are Phase 7's

// owner-files.test.ts: load server/owner.ts and the owner route (requires: server-only, @/lib/env with APPX_PROJECT_ID=A, APPX_OWNER_SECRET=siteOwnerSecret(A), next/headers fake, @/server/http from generatedSiteFiles)
const link = createSiteOwnerToken(A, 7, NOW)
expect(await owner.verifySiteToken(link, A, siteOwnerSecret(A), NOW / 1000, "owner-link")).toBe(true)
expect(await owner.verifySiteToken(link, A, siteOwnerSecret(A), NOW / 1000 + 301, "owner-link")).toBe(false) // expired
expect(await owner.verifySiteToken(link, B, siteOwnerSecret(B), NOW / 1000, "owner-link")).toBe(false)       // other site
expect(await owner.verifySiteToken(link, A, siteOwnerSecret(A), NOW / 1000, "owner-session")).toBe(false)    // a link isn't a session
expect(await owner.verifySiteToken(createSitePreviewToken(A, 7, NOW), A, sitePreviewSecret(A), NOW / 1000)).toBe(true) // Phase 1 format
it("sets the owner cookie and redirects to the admin path", ...)  // 303, location ends "/admin", set-cookie starts "__Host-appx_owner=", has Path=/, HttpOnly, Secure, SameSite=Lax, Max-Age=43200 and no Domain; referrer-policy no-referrer
it("never names the cookie without its prefix", ...)               // no generated file matches /["']appx_owner["']/
it.each(["//evil.com", "https://evil.com", "/\\evil.com"])("redirects to /admin for to=%s", ...)
it("answers 401 for an expired or foreign link and sets no cookie", ...)
it("accepts the session cookie it set", ...)                       // requireOwner(GET with that cookie) → null
it("accepts the preview cookie only when the preview secret is set", ...)
it("refuses a cross-site POST with the owner cookie", ...)         // Origin https://evil.com, host site.test → 403 forbidden
it("refuses a POST without Origin", ...)                           // 403
it("allows a same-site POST", ...)                                 // Origin https://site.test, x-forwarded-host site.test → null
it("answers 401 owner_required with no cookie", ...)               // body.error.code === "owner_required"
it("gates the admin layout and keeps it out of search", ...)       // layout.tsx source contains "isOwnerSession" and robots index false; compiles
```

- [ ] **Step 2: Run to verify they fail** → `npx vitest run tests/site-sandbox/owner-token.test.ts tests/site-sandbox/secrets.test.ts tests/generated-site/owner-files.test.ts --configLoader runner` → FAIL.

- [ ] **Step 3: Implement `token.ts`'s additions, `secrets.ts` with the runner wiring, and `owner-files.ts` (`server/owner.ts`, the owner route, the admin layout)**

Read these first:
- `site-template/node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md`
- `.../04-functions/cookies.md`
- `.../03-file-conventions/layout.md`
- `.../02-guides/authentication.md`

Build the route's response with `new Response(null, { status: 303, headers })`, setting `location` to an absolute URL built from `request.url`, since `Response.redirect` headers can't take `set-cookie`.

- [ ] **Step 4: Run** `npx vitest run tests/site-sandbox tests/generated-site --configLoader runner` (Phase 1's runner tests included) → PASS. `npx tsc --noEmit` → no errors.

- [ ] **Step 5: Commit**

```bash
git add lib/site-sandbox lib/generated-site tests/site-sandbox tests/generated-site/owner-files.test.ts
git commit -m "feat(web): signed owner links, owner secrets in the VM, session cookie and the admin gate"
```

---

### Task 6: Admin data routes and `useAdminCollection`

**Files:**
- Modify: `lib/generated-site/owner-files.ts` (add the admin routes and `lib/backend/admin.ts`)
- Test: `tests/generated-site/admin-routes.test.ts`

**Interfaces:**
- Consumes: `requireOwner` (Task 5), `data.asApp()` and its errors (Task 4), `jsonError` from `@/server/http` (Phase 2), `getBackend`, `describeList`, `BackendError` (Task 3).
- Produces (generated `app/api/appx/admin/[collection]/route.ts`):
  - `GET` answers `{ items }`.
  - `POST` takes a JSON object body and answers 201 with the record.
- Produces (generated `app/api/appx/admin/[collection]/[id]/route.ts`):
  - `PATCH` answers the record, or 404 `not_found`.
  - `DELETE` answers `{ ok: true }`.
- Every handler does the same three checks before acting:
  1. `const denied = await requireOwner(request); if (denied) return denied`
  2. The collection name must be in the baked `ADMIN_COLLECTIONS` (the plan's collection names), or it answers 404 `not_found`.
  3. The body must parse as an object, or it answers 400 `bad_request`.

  Errors map as follows: `BackendNotConnected` → 503 `not_connected` (`copy.needsBackend`), `RecordConflictError` → 409 `conflict`, `RecordInputError` → 400 `bad_request` with its message, anything else → 503 `unavailable` (`copy.unreachable`), with the error logged by name only. `params` is a `Promise`, as in Next 16. All responses carry `cache-control: no-store`.
- Produces (generated `lib/backend/admin.ts`, `"use client"`): `useAdminCollection<T>(name: string)` returns `{ items, loading, error, empty, add, update, remove, reload }`, the same shape as `useCollection`.
  - With the local provider, it reads and writes `getBackend().collection(name)`, which is all of this browser's data.
  - With CloudHike, it uses `fetch("/api/appx/admin/<name>…", { credentials: "same-origin", signal: AbortSignal.timeout(15_000) })` and sets `error` to an `Error` carrying the response's `error.message`.

- [ ] **Step 1: Write the failing tests**

```ts
// load the routes with requires { "@/server/owner": { requireOwner }, "@/server/data": { data, ...errors }, "@/server/http": phase2Http }
it("refuses everything without the owner", ...)               // requireOwner returns a 401 Response → handler returns it, data never called
it("lists every record in app mode for the owner", ...)       // data.asApp().collection("bookings").list() called; body { items }
it("404s a collection the plan doesn't have", ...)            // "users" → 404 not_found, no data call
it("answers 409 conflict when a slot was just taken", ...)    // insert rejects RecordConflictError → 409, body.error.code "conflict"
it("answers 503 not_connected before CloudHike is set up", ...)
it("answers 400 for a body that isn't an object", ...)        // "[1]" → 400 bad_request
it("compiles admin.ts and points it at /api/appx/admin", ...)
```

- [ ] **Step 2: Run to verify they fail** → `npx vitest run tests/generated-site/admin-routes.test.ts --configLoader runner` → FAIL.

- [ ] **Step 3: Implement the two routes and `admin.ts`.** Read `site-template/node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` (dynamic segments, `params`) first.

- [ ] **Step 4: Run the tests** → PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/generated-site/owner-files.ts tests/generated-site/admin-routes.test.ts
git commit -m "feat(web): owner-only admin data routes and useAdminCollection"
```

---

### Task 7: The admin link route

**Files:**
- Modify: `lib/site-sandbox/admin-link.ts` (created in Task 5)
- Create: `app/api/projects/[projectId]/site-admin-link/route.ts`
- Modify: `messages/en.json`, `messages/ar.json` (`errors.sitePreviewNotRunning`, `errors.siteNotPublished`)
- Test: `tests/site-sandbox/admin-link.test.ts`, `tests/site-sandbox/admin-link-route.test.ts`

**Interfaces:**
- Produces (`admin-link.ts`):
  - `adminPathFor(plan: SitePlan): string` (Task 5) returns the path of the first page with `access === "owner"`, or `"/admin"`.
  - `siteAdminUrl(input: { projectId: string; userId: number; adminPath: string; previewDomain: string; now?: number }): string` returns `sitePreviewEnterUrl(previewDomain, createSitePreviewToken(projectId, userId, now), "/api/appx/owner?t=" + createSiteOwnerToken(projectId, userId, now) + "&to=" + encodeURIComponent(adminPath))`.
- Produces (route): `POST /api/projects/[projectId]/site-admin-link`, with body `{ target?: "preview" | "live" }`.
  - Its access checks match `site-preview` exactly: owner of a `web` project, the flag on, and `sandboxAllowedFor`. It answers 401 `signInRequired` and 404 `projectNotFound` as that route does.
  - `"live"` answers 409 `siteNotPublished` (Phase 6 Task 9 makes it answer the live site's link once the site is published).
  - `"preview"` reads `dbSiteSandboxStore.get(projectId)`. Without a running VM (no `domain`, or `deadline_at <= now`), it answers 409 `sitePreviewNotRunning`. Otherwise it answers 200 `{ url }` with `cache-control: no-store`.
  - It never starts a VM.
- Messages:
  - `errors.sitePreviewNotRunning`: "Start the preview first, then open the admin." / "شغّل المعاينة أولاً، ثم افتح لوحة الإدارة."
  - `errors.siteNotPublished`: "Publish the site first." / "انشر الموقع أولاً."

- [ ] **Step 1: Write the failing tests**

```ts
// admin-link.test.ts
const url = new URL(siteAdminUrl({ projectId: A, userId: 7, adminPath: "/admin", previewDomain: "https://abc.vercel.run", now: NOW }))
expect(url.origin + url.pathname).toBe("https://abc.vercel.run/appx-enter")
expect(await verifyPreviewToken(url.searchParams.get("t")!, A, sitePreviewSecret(A), NOW / 1000)).toBe(true)
const to = new URL(url.searchParams.get("to")!, "https://abc.vercel.run")
expect(to.pathname).toBe("/api/appx/owner")
expect(to.searchParams.get("to")).toBe("/admin")
expect(safeReturnPath(url.searchParams.get("to"))).toBe(url.searchParams.get("to"))   // passes Phase 1's gate unchanged
expect(adminPathFor(planWith([{ path: "/dashboard", access: "owner", kind: "admin" }]))).toBe("/dashboard")
expect(adminPathFor(planWith([]))).toBe("/admin")

// admin-link-route.test.ts (pattern of site-preview-route.test.ts)
it("returns a link for the owner while the preview runs", ...)
it("409s sitePreviewNotRunning without a running VM and starts none", ...)
it("409s siteNotPublished for target live", ...)
it.each([["a viewer"], ["a stranger"], ["a mobile project"], ["the flag off"]])("404s %s", ...)
it("401s a signed-out visitor", ...)
```

- [ ] **Step 2: Run to verify they fail** → `npx vitest run tests/site-sandbox/admin-link.test.ts tests/site-sandbox/admin-link-route.test.ts --configLoader runner` → FAIL.

- [ ] **Step 3: Implement `admin-link.ts`, the route and the messages.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.

- [ ] **Step 4: Run the tests and `npm test`** → PASS (i18n checks included).

- [ ] **Step 5: Commit**

```bash
git add lib/site-sandbox/admin-link.ts "app/api/projects/[projectId]/site-admin-link" messages tests/site-sandbox
git commit -m "feat(web): owner-only admin link into the running preview"
```

---

### Task 8: The website workspace: backend, Open admin, and live data while building

**Files:**
- Modify: `components/workspace/workspace-header.tsx` (export `BackendButton`; no other change)
- Modify: `components/workspace/site/site-workspace.tsx` (backend button, `BackendDialog`, `BackendCard`, Open admin), `hooks/use-site-agent.ts`, `lib/site-agent-state.ts` (backend members)
- Modify: `components/workspace/site/site-preview.tsx` (prop `syncing: boolean`; uses `useSiteBackendSync`)
- Create: `hooks/use-site-backend-sync.ts`
- Modify: `app/workspace/[projectId]/page.tsx` (the web branch passes `backend` and `backendConnectResult`, read exactly as the mobile branch reads them)
- Modify: `messages/en.json`, `messages/ar.json` (`workspace.site.openAdmin`, `workspace.site.openAdminFailed`, `workspace.site.openAdminNeedsPreview`)
- Test: `tests/web-projects/site-backend-sync.test.ts`

**Interfaces:**
- Consumes: Phase 3's website chat state in `SiteWorkspace`, from `useSiteAgent`: `status`, `send`, `plan`. This task adds `backend`, `changeBackend`, `backendRequest` and `clearBackendRequest` to `useSiteAgent` (and `lib/site-agent-state.ts`'s reducer handles the `backend-request` event), with the same names and behaviour as `useProjectAgent`'s. Also `BackendDialog`, `BackendCard`, `BackendButton`, `SITE_BACKEND_READY`, `SITE_SYNC_MESSAGE`, and `isSafePreviewUrl` (Phase 1).
- Produces (`hooks/use-site-backend-sync.ts`):
  - `useSiteBackendSync(frame: HTMLIFrameElement | null, frameOrigin: string | null, syncing: boolean): void` answers each `SITE_BACKEND_READY` from `frame.contentWindow` (checked by `event.source` and `event.origin === frameOrigin`) with the current `{ type: SITE_SYNC_MESSAGE, syncing }`, and posts again whenever `syncing` changes. It always posts with the target origin `frameOrigin`, never `"*"`.
  - `syncMessageFor(event: { source: unknown; origin: string; data: unknown }, frame: { contentWindow: unknown }, frameOrigin: string, syncing: boolean): SiteSyncMessage | null` is the pure part.
- `SiteWorkspace` behaviour:
  - **Backend**: it passes `BackendButton` as `SiteWorkspaceHeader`'s `actions.backend`, which enables the Connect Backend button Phase 3 rendered as "Coming soon for websites", and mounts `BackendDialog` with the same handlers as `workspace-layout.tsx:283-303`. `onLink` → `changeBackend("POST")`, then sends `t("workspace.setUpBackendMessage")` when `status === "ready"`. `onDisconnect` → `changeBackend("DELETE")`.
  - It opens the dialog once for a `backendRequest`, and once on `?backend=` from the CloudHike callback (then `history.replaceState`), as mobile does.
  - It shows `BackendCard` in the chat with `name = plan.siteName` where mobile shows it (`plan.backendNeeded` and not connected).
  - **Open admin** appears only when `!readOnly` and the plan has a page with `access === "owner"`. It's enabled only while the preview status is `running`; otherwise it shows `openAdminNeedsPreview` as its tooltip.
  - On click, it opens a blank tab **synchronously** (`const tab = window.open("", "_blank")`, so popup blockers allow it). It then POSTs `site-admin-link`. On 200 it sets `tab.opener = null; tab.location.href = url`. On failure it closes the tab and shows `openAdminFailed`.
  - **Live data while building**: `SitePreview` gets `syncing={status === "building"}`.
  - `BackendDialog`, `BackendCard` and their copy are reused unchanged ("app" in that copy covers a web app).
- Messages:
  - `workspace.site.openAdmin`: "Open admin" / "فتح لوحة الإدارة"
  - `openAdminFailed`: "We couldn't open the admin. Try again." / "تعذّر فتح لوحة الإدارة. حاول مرة أخرى."
  - `openAdminNeedsPreview`: "Start the preview to open the admin." / "شغّل المعاينة لفتح لوحة الإدارة."

- [ ] **Step 1: Write the failing test**

```ts
const frame = { contentWindow: {} }
expect(syncMessageFor({ source: frame.contentWindow, origin: "https://abc.vercel.run", data: { type: SITE_BACKEND_READY } }, frame, "https://abc.vercel.run", true))
  .toEqual({ type: SITE_SYNC_MESSAGE, syncing: true })
expect(syncMessageFor({ source: {}, origin: "https://abc.vercel.run", data: { type: SITE_BACKEND_READY } }, frame, "https://abc.vercel.run", true)).toBeNull()
expect(syncMessageFor({ source: frame.contentWindow, origin: "https://evil.run", data: { type: SITE_BACKEND_READY } }, frame, "https://abc.vercel.run", true)).toBeNull()
expect(syncMessageFor({ source: frame.contentWindow, origin: "https://abc.vercel.run", data: { type: "other" } }, frame, "https://abc.vercel.run", true)).toBeNull()
```

- [ ] **Step 2: Run to verify it fails** → `npx vitest run tests/web-projects/site-backend-sync.test.ts --configLoader runner` → FAIL.

- [ ] **Step 3: Implement the hook, the workspace changes and the messages.** The UI follows `components/ui` and the existing workspace header: keyboard reachable, logical classes, correct right to left, and no layout jump while the button enables.

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS (mobile guard and i18n checks included).

- [ ] **Step 5: Commit**

```bash
git add components/workspace hooks/use-site-backend-sync.ts hooks/use-site-agent.ts lib/site-agent-state.ts "app/workspace/[projectId]/page.tsx" messages tests/web-projects
git commit -m "feat(web): backend and Open admin in the website workspace, live data while building"
```

---

### Task 9: Data rules for the web agents

**Files:**
- Create: `lib/agent/web/data-rules.ts`
- Create: `lib/agent/web/page-access.ts`
- Create: `lib/agent/web/validate-site-data.ts`
- Modify: `lib/agent/web/instructions.ts` (append `SITE_DATA_RULES` to `webPlannerInstructions(...)`, `SITE_FOUNDATION_INSTRUCTIONS` and `SITE_PAGE_INSTRUCTIONS`; **no file under `lib/agent/` outside `web/` changes**)
- Modify: `lib/agent/web/validate-site-file.ts` (`siteFileProblems` also returns `siteDataProblems(file, ctx)`)
- Modify: the web plan normalisation in `lib/agent/web/planner.ts` and `lib/agent/web/changes.ts` (pages pass through `normalizePageAccess`)
- Modify: `lib/agent/web/planner.ts` (`setup_backend` and `request_backend` replace Phase 3's `WEB_NOT_YET` answers and `{ request }` schemas with mobile's behaviour and parameters: `setup_backend` runs `setUpBackend(project, { emit })`, `request_backend` emits `backend-request` for the workspace's dialog)
- Modify: the web foundation's collection schema in `lib/agent/web/`, which is the file that turns the foundation step's output into `DataCollection[]` (`grep -rl DATA_FIELD_TYPES lib/agent/web`)
- Test: `tests/agent/web/data-rules.test.ts`

**Interfaces:**
- Produces (`data-rules.ts`): `SITE_DATA_RULES: string`. It must say each of these, in the builder's own words:
  1. A record belongs to whoever created it. A page never shows other customers' records: a booking page can't list taken slots, and the unique slot field refuses a double booking when it's added. (Websites get server routes in Phase 7, which then show taken times through `data.asApp()` and safe fields only.)
  2. `shared` is only for data meant to be public, such as services, prices, team or opening hours, and never for bookings, orders, messages or anything personal.
  3. Bookings and orders are added with `useCollection(...).add` as the visitor, so the customer owns the record and sees it in "My bookings".
  4. A bookable slot is a `string` field with `unique: true` holding one key per slot, such as `"2026-12-05T10:00|room-1"`. Cancelling sets it to `null`, which frees the slot.
  5. The form sends an idempotency key (`crypto.randomUUID()` made once per form and kept across retries, as `BookingWidget` does), stored in a `unique` `idempotencyKey` field. A retry with the same key gets the first booking back (the CloudHike provider in the browser, `insertOnce` in `server/data.ts` on the server); a conflict on the slot field means "just taken".
  6. Admin pages are `kind: "admin"` and `access: "owner"` under `/admin`. They read through `useAdminCollection` or `data.asApp()` in a server component, never `useCollection`. A site that stores customer data gets an Admin page.
  7. Pages with `access: "signed-in"` wrap their content in `<SignedInOnly>`, and the plan then includes a public `/sign-in` page that uses `useAuth()`.
  8. Hooks give `loading`, `empty` and `error`, and every data page shows all three.
  9. Never use the server key or `x-appxprompt-as` outside `@/server/data`.
- Produces (`page-access.ts`): `normalizePageAccess(page: PlannedPage): PlannedPage`. `access: "owner"` forces `kind: "admin"`, and `kind: "admin"` forces `access: "owner"`. Other pages are unchanged.
- Produces (`validate-site-data.ts`): `siteDataProblems(file: SiteFile, ctx: { plan: SitePlan; existing: SiteFile[] }): string[]`, with these exact messages:
  - A planned page (`pageFilePath(page) === file.path`) with `access: "signed-in"` that doesn't use `SignedInOnly` gets: `"This page is for signed-in customers. Wrap its content in <SignedInOnly> from \"@/components/appx/signed-in-only\"."`
  - A file under `app/(admin)/` that uses `useCollection` gets: `"Admin pages see every customer's records. Use useAdminCollection from \"@/lib/backend/admin\" instead of useCollection."`
  - A non-generated file that contains `APPXPROMPT_SERVER_KEY` or `x-appxprompt-as` gets: `"Reach the backend only through \"@/server/data\"; never use the server key directly."`
- The web foundation's collection field schema gains `unique: z.boolean().optional()`. The conversion keeps `unique: true` only for `string` and `number` fields. A field that is already `unique` in the saved plan stays `unique` (the index is never dropped).

- [ ] **Step 1: Write the failing tests**

```ts
for (const text of [webPlannerInstructions(WEB_STATE), SITE_FOUNDATION_INSTRUCTIONS, SITE_PAGE_INSTRUCTIONS]) expect(text).toContain(SITE_DATA_RULES)
expect(SITE_DATA_RULES).toMatch(/idempotencyKey/)
expect(SITE_DATA_RULES).toMatch(/unique/)
expect(SITE_DATA_RULES).toMatch(/useAdminCollection/)
expect(SITE_DATA_RULES).toMatch(/SignedInOnly/)
expect(SITE_DATA_RULES).not.toMatch(/requestId/)
expect(names(webPlannerTools())).toEqual(expect.arrayContaining(["setup_backend", "request_backend"]))
it("setup_backend and request_backend work for websites", ...) // setup_backend → setUpBackend(project, …) called; request_backend → emits { type: "backend-request" }; neither answers WEB_NOT_YET
expect(normalizePageAccess({ ...page, kind: "app", access: "owner" }).kind).toBe("admin")
expect(normalizePageAccess({ ...page, kind: "admin", access: "public" }).access).toBe("owner")
expect(normalizePageAccess({ ...page, kind: "app", access: "signed-in" })).toEqual({ ...page, kind: "app", access: "signed-in" })
expect(siteDataProblems(file("app/(app)/account/bookings/page.tsx", "export default function P() { return <div/> }"), ctx)).toHaveLength(1)
expect(siteDataProblems(file("app/(app)/account/bookings/page.tsx", "import { SignedInOnly } from \"@/components/appx/signed-in-only\"; …<SignedInOnly>…"), ctx)).toEqual([])
expect(siteDataProblems(file("app/(admin)/admin/page.tsx", "useCollection(\"bookings\")"), ctx)[0]).toMatch(/useAdminCollection/)
expect(siteDataProblems(file("app/api/slots/route.ts", "process.env.APPXPROMPT_SERVER_KEY"), ctx)[0]).toMatch(/@\/server\/data/)
// foundation: { name: "slot", type: "string", unique: true } kept; { name: "tags", type: "string[]", unique: true } → unique dropped; saved unique field keeps unique when the new output omits it
```

- [ ] **Step 2: Run to verify they fail** → `npx vitest run tests/agent/web/data-rules.test.ts --configLoader runner` → FAIL.

- [ ] **Step 3: Implement the rules, the normalisation, the validator and the schema change**

- [ ] **Step 4: Run** `npx vitest run tests/agent tests/mobile-guard --configLoader runner` → PASS; mobile snapshots unchanged.

- [ ] **Step 5: Commit**

```bash
git add lib/agent/web tests/agent/web
git commit -m "feat(web): agent rules for private data, bookings, admin and signed-in pages; backend tools for websites"
```

---

### Task 10: Website builds bring the backend up to date

**Files:**
- Modify: `lib/agent/web/build-step.ts` (at the point where the build has finished and passed the quality gate)
- Test: `tests/agent/web/build-step-backend.test.ts` (mocking as Phase 3's build-step tests do)

**Interfaces:**
- Consumes: `isBackendLinked(project)` and `setUpBackend(project, { emit })` from `lib/cloudhike/backend.ts`; Phase 3's `BuildLog`.
- Behaviour, mirroring `lib/agent/builder.ts:445-454`:
  - When nothing failed and `isBackendLinked(project)` is true, the step emits `statusEvent("settingUpBackend")` and returns `true`, so deploying gets a step of its own and is safe to repeat. The next run calls `setUpBackend`, which in turn refreshes the generated files (Task 2).
  - The final chat message adds `t("backendSynced")` or `t("backendFailed", { message })`. Without a backend it adds `t("backendLocal")`, and with one it adds `t("backendCloud")`.
  - If Phase 3 already does exactly this, only add the test.

- [ ] **Step 1: Write the failing tests**

```ts
it("sets the backend up in a step of its own after a clean website build", ...) // first run returns true and doesn't call setUpBackend; second run calls it once
it("skips the backend after a failed build", ...)                              // a failed page → setUpBackend not called; status "failed"
it("leaves a site without CloudHike on the local provider", ...)               // isBackendLinked false → no call; message contains t("backendLocal")
```

- [ ] **Step 2: Run to verify they fail** → FAIL (or PASS if Phase 3 already did it, in which case record that in the commit message).
- [ ] **Step 3: Implement the branch.**
- [ ] **Step 4: Run** `npx vitest run tests/agent --configLoader runner` → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/build-step.ts tests/agent/web/build-step-backend.test.ts
git commit -m "feat(web): finished website builds set their CloudHike backend up"
```

---

### Task 11 (CONDITIONAL): Sign-in through AppxPrompt's gateway

**Run this task only if Phase 1 Task 10's CORS check, recorded in `docs/app-builder-roadmap.md` under "Website previews (phase 1)", shows CloudHike Auth refusing any of the three origins.** If all three were allowed, skip it and write "Sign-in proxy not needed: CloudHike Auth allows the preview, hosted and custom origins (Phase 1 check)" in Task 12's roadmap section.

**Files:**
- Modify: `app/api/apps/[projectId]/[...path]/route.ts` (an `auth` resource, before `resolveRequestOwner`)
- Modify: `lib/cloudhike/gateway.ts` (`isAuthRateLimited`)
- Modify: `lib/generated-site/generate/backend.ts` (`SITE_AUTH_VIA_PROXY = true`; `siteBackendConfig` then gives `authUrl: apiUrl + "/auth"`, `authKey: null`)
- Test: `tests/cloudhike/gateway-auth-proxy.test.ts`, plus a case in `tests/generated-site/backend-files.test.ts`

**Interfaces:**
- Produces (`gateway.ts`): `isAuthRateLimited(projectId: string, address: string): boolean`, which allows 30 per minute per project and address, in its own map like `isRateLimited`.
- Produces (route): the `auth` resource answers `POST /api/apps/[projectId]/auth/sign-in/email | sign-up/email | sign-out` and `GET …/auth/get-session`. Any other auth path or method gets 404.
  - It runs after `getGatewayApp`. Without `AUTH_URL` or `AUTH_PUBLISHABLE_KEY`, it answers 503 "This app's sign-in isn't deployed."
  - Over `isAuthRateLimited`, it answers 429.
  - Bodies over `MAX_BODY_BYTES` get 413.
  - It forwards to `${AUTH_URL without trailing /}/<path>` with `x-api-key: AUTH_PUBLISHABLE_KEY`, `content-type: application/json`, the caller's `authorization` if present, and `signal: AbortSignal.timeout(10_000)`.
  - It answers with the upstream status and JSON body under `CORS_HEADERS`. It never passes upstream `set-cookie` or other upstream headers through.
  - An upstream failure or timeout answers 503 "Sign-in isn't reachable right now."
- Mobile apps never call `/auth` on the gateway, so their behaviour doesn't change. Before this task, the path answered 404.

- [ ] **Step 1: Write the failing tests**

```ts
it("forwards sign-in with the publishable key and returns CloudHike's answer", ...) // upstream URL https://auth.x/api/auth/sign-in/email; x-api-key ck_pub; status and body passed through
it("forwards the bearer token for get-session and sign-out", ...)
it("never passes CloudHike's cookies through", ...)            // upstream set-cookie → absent
it("404s other auth paths and methods", ...)                   // /auth/admin/list-users, GET /auth/sign-in/email
it("limits sign-in attempts per address", ...)                 // 31st POST in a minute → 429
it("503s when sign-in isn't deployed or doesn't answer", ...)
// backend-files.test.ts
expect(siteBackendConfig(backend)).toEqual({ provider: "cloudhike", apiUrl, authUrl: apiUrl + "/auth", authKey: null })
```

- [ ] **Step 2: Run to verify they fail** → `npx vitest run tests/cloudhike/gateway-auth-proxy.test.ts tests/generated-site/backend-files.test.ts --configLoader runner` → FAIL.
- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.
- [ ] **Step 4: Run** `npm test` → PASS (mobile guard unchanged).
- [ ] **Step 5: Commit**

```bash
git add "app/api/apps/[projectId]/[...path]/route.ts" lib/cloudhike/gateway.ts lib/generated-site/generate/backend.ts tests/cloudhike tests/generated-site
git commit -m "feat(web): sign-in through the gateway where CloudHike Auth refuses site origins"
```

---

### Task 12: Check it end to end and record it

**Files:**
- Modify: `docs/app-builder-roadmap.md` (new section "Website data and sign-in (phase 5)")
- Modify: `README.md` (nothing new in the environment; note that a field's `unique` index is added on the next prepare and skipped while duplicates exist)

- [ ] **Step 1: Rebuild the template snapshot if Phases 2–4 changed it since the last build** — `node scripts/build-site-template.mjs` → prints `SITE_TEMPLATE_SNAPSHOT_ID=…`.

- [ ] **Step 2: Check by hand.** Use `WEB_PROJECTS=1`, `SANDBOX_PROVIDER=vercel`, a CloudHike-enabled AppxPrompt, and a Pro test account. Create "a site for my physiotherapy clinic with online booking", confirm the plan, and let it build. Expected:
  1. Before connecting, the Book page answers that the backend isn't connected, and the Admin page in the canvas shows local data.
  2. Connect CloudHike. `setUpBackend` runs, the backend button turns green, and the preview restarts with the CloudHike config: the set-up rewrote `lib/site-hosts.json`, which `next.config.ts` reads only when it starts, so the server stops the VM and the workspace asks for a new one. *(Updated 2026-12-12, ruling SETUP-RESTART.)*
  3. Sign up and sign in inside the preview frame. "My bookings" lists only your bookings.
  4. Two private windows booking the same slot: one succeeds and the other is told it was just taken. The database has one row and the unique index `appxprompt_uq_*` exists.
  5. Open admin opens a new tab on the admin page and lists both customers' bookings. Copying the admin URL into another browser shows the owner-only notice. `curl -X POST` to `/api/appx/admin/bookings` with the owner cookie and `Origin: https://evil.com` answers 403.
  6. While a change builds, a booking made in another window appears in the preview within 5 s. After the build, it stops polling (network panel).
  7. Disconnect: the VM stops, the next preview uses the local provider, and admin routes answer `not_connected`.
  8. A mobile project's backend dialog, connect, set-up and preview behave exactly as before.

- [ ] **Step 3: Write the roadmap section.** Cover:
  - the web backend client and its providers
  - owner links, the session cookie and the preview-cookie rule
  - the admin routes
  - unique fields and how duplicates are handled
  - the sync-while-building messages
  - whether the sign-in proxy was needed
  - what Phases 6 and 7 build on, as the contract records it (`APPX_PROJECT_ID` plain plus `siteRuntimeSecrets` sensitive on published sites; never `APPX_PREVIEW_SECRET`; the gateway's 409 `{ message, code: "unique", field }`; Phase 7 extends `siteRuntimeSecrets` and builds on `server/data.ts`, `insertOnce` and `authHeaders()`)

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS.

- [ ] **Step 5: Commit**

```bash
git add docs/app-builder-roadmap.md README.md
git commit -m "docs(web): record website data, sign-in and owner pages"
```
