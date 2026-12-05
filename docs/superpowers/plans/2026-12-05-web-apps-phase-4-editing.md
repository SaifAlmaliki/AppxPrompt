# Website projects, Phase 4: editing a website — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner changes a built website by chat (add, edit, rename, move or remove pages, edit components and navigation, switch design direction), by clicking an element in the live preview and changing its text, image, spacing, font size, theme colours or alignment, by switching themes instantly, and with AI images. Only the affected pages and components are rebuilt, and mobile editing behaves exactly as before. While a site builds, a page canvas shows every page at once, as a scaled frame of the same preview server or a wireframe before its code exists.

**Architecture:** Before a file goes into the preview VM, the site runner stamps every JSX element with `data-af-source="<file>:<line>:<tag>"` (plus a `data-af-version` content hash). It does this only at that write boundary, so stamps never reach `site_files`, exports or publishing. A dev-only inspector in the template (`instrumentation-client.ts` → `appx/inspector.ts`) reports hover, clicks and navigation to the workspace over origin-checked `postMessage`, and applies theme CSS variables. The workspace splices edits into the source with `lib/site-element-source.ts` (Tailwind class tokens restricted to allowed values and theme-token colours, text, image `src`/`alt`). A new `PUT /api/projects/[id]/site-files` runs each edited file through Biome in the VM, using the class-sorting fix and `biome check --write`, the same formatting the quality gate uses. The route then stores the file and syncs it, and fast refresh shows it. Chat edits go through a web `update_app` → `planSiteChanges` → `applySiteChanges` → `SitePendingChanges`, built by `runSiteBuildStep`. A rewrite only replaces stored code after it passes the file checks and the render check (`checkedRewrite`).

**Tech Stack:** Next.js 16.4 (AppxPrompt) and the template's Next.js 16.4.6 (`instrumentation-client.ts`, `proxy.ts`), React 19.2, Tailwind 4, shadcn/ui, Biome 2.5 (in the template), `@babel/parser` (already a dependency), Drizzle, Vitest 4, next-intl.

**Spec:** `docs/superpowers/specs/2026-12-05-web-apps-design.md` (build-order step 5; §4 agents, §6 workspace, §10 credits, §12 direction switching). Contract: `docs/superpowers/plans/2026-12-05-web-apps-contract.md`.

## Contract changes

Folded into the contract on 2026-12-05. Specific to this plan's internals:
- Stamps carry a second attribute, `data-af-version="<8 hex>"` = `sourceVersion(unstamped file)`. After a save, fast refresh changes line numbers, and without the version the workspace couldn't tell which code a click refers to.
- The inspector's message types and validators live in `site-template/appx/inspector-protocol.ts` (no imports, because the template can't import AppxPrompt's `lib/`). `lib/site-inspector-protocol.ts` re-exports them and adds `sourceVersion`.
- Phase 3 names this plan builds on: `siteComponentPath(component)`, `PAGE_PATH` and `RESERVED_PAGE_SEGMENTS`, `listSitePages`, `deleteSiteFiles`, `useSiteAgent`, and the page and component writers (`writeSiteFile`, `fixSiteFile`). Task 11 gives the writers an optional `edit: { code: string; request: string } | null` (default `null`), and Phase 3's page step stores a page only through `checkedRewrite`, so an edited page keeps its old code, in `site_files` and in the VM, until the new code passes.
- The layout shell, header, footer and navigation are Phase 2's generated files. A navigation or site-name change is a plan change that `applySiteChanges` regenerates; no chat request rebuilds the shell.

## Global Constraints

- "A mobile project created after this ships must get the same prompts, files, preview and publishing as before, and every existing test must keep passing." `tests/mobile-guard/` snapshots are never updated. `lib/element-source.ts`, `hooks/use-inline-editor.ts`, `preview-runtime/*`, `lib/preview-protocol.ts`, `lib/agent/changes.ts`, `components/workspace/element-editor.tsx`, `theme-switcher.tsx`, and the mobile `files` and `theme` routes are not edited. Pure exports from them (`parseSource`, `slugify`, `COMPONENT_NAME`, `componentLabel`, `messageWithElement`, `ElementContext`) are imported unchanged.
- Read the matching file in `node_modules/next/dist/docs/` before any AppxPrompt route (`01-app/03-api-reference/03-file-conventions/route.md`). For template files, read `site-template/node_modules/next/dist/docs/` (`instrumentation-client.md`, `proxy.md` in `01-app/03-api-reference/03-file-conventions/`).
- Generated site code never runs in AppxPrompt's functions. Parsing it with `@babel/parser` is allowed; running Biome or Next happens only in the VM.
- Stamps exist only in files written to the preview VM. Nothing that reads `site_files` (export, publish, Code tab, agent prompts) ever sees one.
- `postMessage` never uses `"*"`. The workspace accepts only messages whose `origin` equals the current preview URL's origin and whose `source` is that iframe's `contentWindow`. The inspector accepts only `source === window.parent` with `origin === appx_parent`.
- Colours set by click-to-edit are only `text-|bg-|border-<token>` for `SITE_COLOR_TOKENS`. Directions are logical (`ps-/pe-`, `text-start/end`).
- Every edited file is stored only after `SiteRunner.format`, which applies Biome's `nursery/useSortedClasses` fix (configured in the starter's `biome.json` with `functions: ["clsx", "cva", "cn", "tw"]`) and then `biome check --write`.
- Credits as mobile: 5 (`EDIT_CREDITS`) per round of changes, plus 10 per new page; 1 (`IMAGE_CREDITS`) per AI image; theme switches and a direction-only switch are free.
- Owner-only and behind `webProjectsEnabled()`. Shared viewers never get edit mode or start a VM.
- All interface text is in `messages/en.json` and `messages/ar.json`; logical classes; `dir="auto"` on user text.
- Any change under `site-template/` ends with `npx biome check` passing in `site-template/` and a rebuilt snapshot (`node scripts/build-site-template.mjs`).

## Review Focus

1. **The owner keeps editing while a save is in flight, or clicks before fast refresh swaps the page.** No edit lands on the wrong element. A click whose `version` isn't the file's current base is shown as "Saving…" and isn't editable until the inspector reports the refreshed element. Test in Task 6.
2. **A message reaches the workspace from an old preview origin (VM replaced) or another window, or reaches the inspector from a page other than its parent.** It is ignored. Test in Task 2.
3. **The className is `cn("px-4", active && "px-2", className)`, a template literal with `${}`, `styles.card`, or has `md:px-8`.** Only the static first literal's unprefixed class changes. Dynamic forms are refused for class edits, while text and image edits still work. The code always still parses. Test in Task 4.
4. **A page's path moves (`/services` → `/treatments`).** Links in other pages, components and the plan's navigation all follow, and the generated shell is regenerated from that navigation. The old file is removed from the VM and stored files, so there are no 404s or duplicate routes. Tests in Tasks 9 and 10.
5. **An edit to a page or component fails its checks three times.** The stored code and the VM keep the old version, the page is marked failed, and the round's refund follows Phase 3's rule. Test in Task 11.

---

### Task 1: Stamp files on their way into the preview VM, and only there

**Files:**
- Create: `lib/generated-site/stamp.ts`
- Create: `lib/site-inspector-protocol.ts` with only `sourceVersion(code: string): string` (FNV-1a 32-bit, 8 lowercase hex; pure and sync, so the client can compute it too). Task 2 adds the rest.
- Modify: `lib/site-sandbox/vercel-site-runner.ts` (every write to the VM, on start and in `sync`, goes through `previewSiteFiles`)
- Modify: `lib/generated-site/store.ts` (`StampedSiteFileError`)
- Test: `tests/generated-site/stamp.test.ts`, `tests/site-sandbox/site-runner.test.ts` (add cases), `tests/generated-site/files.test.ts` (add case)

**Interfaces:**
- Consumes: `GENERATED_SITE_PATHS` (Phase 2), `SiteFile`, `putSiteFiles` (Phase 1).
- Produces (`stamp.ts`, server-only):
  - `STAMP_ATTRIBUTE = "data-af-source"`, `VERSION_ATTRIBUTE = "data-af-version"`
  - `stampSource(path: string, code: string): string` — for each `JSXElement` (not `JSXFragment`; skip `Fragment`, `React.Fragment`, `Suspense`, `StrictMode`), inserts ` data-af-source="<path>:<line>:<tag>" data-af-version="<sourceVersion(code)>"` right after the tag name (after type arguments), on the same line, so no line number moves. `<tag>` is the last part of the name, as `lib/element-source.ts`'s `tagName` does. On a parse error it returns `code` unchanged.
  - `previewSiteFiles(files: SiteFile[]): SiteFile[]` — stamps `.tsx` files that aren't `GENERATED_SITE_PATHS`; leaves the rest as they are.
  - `isStamped(code: string): boolean` — for Phases 6 and 8 to assert on.
- Produces (`store.ts`): `class StampedSiteFileError extends Error`, thrown by `putSiteFiles` before writing anything when any content `isStamped`.

- [ ] **Step 1: Write the failing tests**

```ts
// stamp.test.ts
const code = `export default function Page() {\n  return (\n    <main className="p-4">\n      <h1>Hi</h1><p>a</p>\n      <>\n        <Link href="/a">A</Link>\n      </>\n    </main>\n  )\n}\n`
const out = stampSource("app/(marketing)/page.tsx", code)
expect(out.split("\n")).toHaveLength(code.split("\n").length)
expect(out).toContain(`<main data-af-source="app/(marketing)/page.tsx:3:main" data-af-version="${sourceVersion(code)}" className="p-4">`)
expect(out).toContain(`data-af-source="app/(marketing)/page.tsx:4:h1"`)
expect(out).toContain(`data-af-source="app/(marketing)/page.tsx:6:Link"`)
expect(stampSource("x.tsx", "<React.Fragment><div/></React.Fragment>")).not.toMatch(/Fragment data-af/)
expect(stampSource("x.tsx", "const a = <motion.div />")).toContain(':1:div"')
expect(stampSource("x.tsx", "not (valid")).toBe("not (valid")
expect(previewSiteFiles([{ path: "app/(marketing)/error.tsx", content: "<div/>" }])[0].content).toBe("<div/>") // generated: untouched
expect(previewSiteFiles([{ path: "app/globals.css", content: "a{}" }])[0].content).toBe("a{}")
it("is imported only by the site runner", () => {
  // every .ts/.tsx under app, lib, components, hooks, scripts (not tests) that contains "generated-site/stamp" is exactly lib/site-sandbox/vercel-site-runner.ts
})
// files.test.ts
await expect(putSiteFiles(P, [{ path: "app/page.tsx", content: '<a data-af-source="x:1:a" />' }])).rejects.toBeInstanceOf(StampedSiteFileError)
// site-runner.test.ts
it("writes stamped .tsx to the VM but reads unstamped files from the store", ...) // fake sdk.writeFiles content contains data-af-source; the files dep's array is unchanged
it("stamps files written by sync", ...)
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/generated-site tests/site-sandbox --configLoader runner` → FAIL.
- [ ] **Step 3: Implement `stamp.ts`, the store check, and route both VM write paths in `vercel-site-runner.ts` through `previewSiteFiles`.** Parse as `lib/element-source.ts` does (`sourceType: "module"`, plugins `typescript`, `jsx`), and apply splices from the end of the file backwards.
- [ ] **Step 4: Run tests and types** → PASS; `npx tsc --noEmit` clean.
- [ ] **Step 5: Commit**

```bash
git add lib/generated-site lib/site-inspector-protocol.ts lib/site-sandbox/vercel-site-runner.ts tests/generated-site tests/site-sandbox
git commit -m "feat(web): stamp JSX elements only when writing to the preview VM"
```

---

### Task 2: Inspector protocol, origin checks, and the parent origin

**Files:**
- Create: `site-template/appx/inspector-protocol.ts` (no imports)
- Modify: `lib/site-inspector-protocol.ts` (created in Task 1)
- Modify: `lib/site-sandbox/token.ts` (`sitePreviewEnterUrl` gains `parent`), `site-template/proxy.ts` (`/appx-enter` sets `appx_parent`), `lib/site-sandbox/vercel-site-runner.ts` (`SiteRunnerDeps.parentOrigin`; production value `new URL(process.env.NEXT_PUBLIC_APP_URL!).origin`)
- Test: `tests/web-projects/site-inspector-protocol.test.ts`, `tests/site-sandbox/token.test.ts`, `tests/site-sandbox/proxy.test.ts`, `tests/site-sandbox/site-runner.test.ts` (add cases)

**Interfaces:**
- Produces (`inspector-protocol.ts`):

```ts
export const INSPECTOR_CHANNEL = "appx-inspector"
export const PARENT_COOKIE = "appx_parent"
export type SiteRect = { x: number; y: number; width: number; height: number }
export type InspectedSiteElement = { source: string; version: string; tag: string; rect: SiteRect; label: string; instances: number; hasParent: boolean }
export type WorkspaceMessage = { channel: typeof INSPECTOR_CHANNEL } & (
  | { type: "edit-mode"; enabled: boolean }
  | { type: "select-parent" }
  | { type: "clear-selection" }
  | { type: "theme"; variables: Record<string, string> | null; mode: "light" | "dark" | null })
export type InspectorMessage = { channel: typeof INSPECTOR_CHANNEL } & (
  | { type: "ready"; path: string }
  | { type: "location"; path: string }
  | { type: "hover"; element: Pick<InspectedSiteElement, "source" | "tag" | "rect"> | null }
  | { type: "element-selected"; element: InspectedSiteElement | null }
  | { type: "element-moved"; rect: SiteRect }
  | { type: "edit-escape" })
export function isParentOrigin(value: unknown): value is string // equals new URL(value).origin; https:, or http: on localhost / 127.0.0.1 only
export function readWorkspaceMessage(data: unknown): WorkspaceMessage | null   // full shape check; theme variable names must match /^--[a-z0-9-]+$/ and values have no ";" "{" "}"
export function readInspectorMessage(data: unknown): InspectorMessage | null   // full shape check, strings ≤ 500 chars
export function acceptFromParent(event: { origin: string; source: unknown; data: unknown }, parent: { origin: string | null; window: unknown }): WorkspaceMessage | null
export function acceptFromFrame(event: { origin: string; source: unknown; data: unknown }, frame: { origin: string | null; window: unknown }): InspectorMessage | null
```

- Produces (`lib/site-inspector-protocol.ts`): `export * from "@/site-template/appx/inspector-protocol"`, next to Task 1's `sourceVersion`.
- Consumes: Phase 2's `siteThemeCssVariables(theme: SiteTheme): Record<string, string>` (`lib/generated-site/generate/tokens.ts`), which gives `--<token>` for every `SITE_COLOR_TOKENS` entry, the variables `app/globals.css`'s `@theme inline { --color-<token>: var(--<token>) }` reads. Instant themes post exactly these.

- [ ] **Step 1: Write the failing tests**

```ts
const frame = { origin: "https://abc.vercel.run", window: FRAME }
const ok = { channel: "appx-inspector", type: "location", path: "/about" }
expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: FRAME, data: ok }, frame)).toEqual(ok)
expect(acceptFromFrame({ origin: "https://old.vercel.run", source: FRAME, data: ok }, frame)).toBeNull()      // replaced VM
expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: OTHER, data: ok }, frame)).toBeNull()      // another window
expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: FRAME, data: ok }, { origin: null, window: FRAME })).toBeNull()
expect(acceptFromFrame({ origin: "https://abc.vercel.run", source: FRAME, data: { ...ok, channel: "x" } }, frame)).toBeNull()
expect(acceptFromParent({ origin: "https://evil.com", source: PARENT, data: editOn }, { origin: "https://appxprompt.com", window: PARENT })).toBeNull()
expect(readWorkspaceMessage({ channel: "appx-inspector", type: "theme", variables: { "--primary": "red;}body{display:none" }, mode: null })).toBeNull()
it.each(["https://appxprompt.com", "http://localhost:3000"])("parent %s is allowed", (o) => expect(isParentOrigin(o)).toBe(true))
it.each(["https://appxprompt.com/x", "http://appxprompt.com", "javascript:alert(1)", "", null])("parent %s is refused", (o) => expect(isParentOrigin(o)).toBe(false))
expect(sourceVersion("a")).toMatch(/^[0-9a-f]{8}$/); expect(sourceVersion("a")).not.toBe(sourceVersion("b"))
it("globals.css defines every variable siteThemeCssVariables sets", () => {
  const css = generatedSiteFiles(SAMPLE_SITE_PLAN).find((f) => f.path === "app/globals.css")!.content
  for (const name of Object.keys(siteThemeCssVariables(theme))) expect(css).toContain(`${name}:`)
})
// token.test.ts
expect(sitePreviewEnterUrl("https://d", "t", "/", "https://appxprompt.com")).toBe("https://d/appx-enter?t=t&to=%2F&parent=https%3A%2F%2Fappxprompt.com")
// proxy.test.ts
// /appx-enter with a valid token and parent=https://appxprompt.com → Set-Cookie has "appx_parent=" + Partitioned + Secure + SameSite=None and no HttpOnly for that cookie
// /appx-enter with parent=https://evil.com/x → no appx_parent cookie, still 303
// site-runner.test.ts: the running url carries parent=<deps.parentOrigin>
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.** Read `site-template/node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md` before editing `proxy.ts`.
- [ ] **Step 4: Run** `npx vitest run tests/web-projects tests/site-sandbox --configLoader runner` and `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit**

```bash
git add site-template/appx/inspector-protocol.ts site-template/proxy.ts lib/site-inspector-protocol.ts lib/site-sandbox lib/generated-site tests
git commit -m "feat(web): origin-checked inspector protocol and parent origin for the preview"
```

---

### Task 3: The dev-only inspector in the template

**Files:**
- Create: `site-template/instrumentation-client.ts`, `site-template/appx/inspector.ts`
- Modify: `lib/generated-site/files.ts` (`TEMPLATE_OWNED` adds `instrumentation-client.ts`)
- Test: `tests/site-sandbox/inspector-wiring.test.ts`, `tests/generated-site/files.test.ts` (add `instrumentation-client.ts` to the refused list)

**Interfaces:**
- Consumes: Task 2's protocol (relative import `./inspector-protocol`).
- Produces (`instrumentation-client.ts`): `if (process.env.NODE_ENV === "development") void import("./appx/inspector").then((m) => m.startInspector())`, plus `onRouterTransitionStart`, which forwards to the inspector's location report when it has started.
- Produces (`inspector.ts`): `startInspector(): void`. It does nothing when `window.parent === window` or the `appx_parent` cookie fails `isParentOrigin`. Otherwise:
  - It posts `ready` with `location.pathname + location.search`.
  - It posts `location` on `popstate` and router transitions.
  - It handles `edit-mode`, `select-parent`, `clear-selection` and `theme`.
  - Edit mode follows `preview-runtime/inspector.ts`: capture-phase blocked events, hover and selection boxes, Escape posts `edit-escape`, and a crosshair cursor. The `[data-af-source]` closest match is the picked element.
  - Hover posts at most once per animation frame, and only when the source changes.
  - `track()` re-finds a disconnected selection by source. When the found element's `data-af-version` differs, it posts `element-selected` again, with the new version.
  - `theme` sets each variable on `document.documentElement.style`, sets `colorScheme`, and toggles the `dark` class. `null` removes what it set.
  - Every post uses `window.parent.postMessage(message, parentOrigin)`.

- [ ] **Step 1: Write the failing test**

```ts
const wiring = readFileSync("site-template/instrumentation-client.ts", "utf8")
expect(wiring).toContain('process.env.NODE_ENV === "development"')
expect(wiring).toMatch(/import\(\s*["']\.\/appx\/inspector["']\s*\)/)
expect(wiring).not.toMatch(/^import .*appx\/inspector/m)                   // never a static import
const inspector = readFileSync("site-template/appx/inspector.ts", "utf8")
expect(inspector).not.toContain('"*"')                                   // no wildcard target origin
expect(inspector).toContain("acceptFromParent(")
expect(isSafeSitePath("instrumentation-client.ts")).toBe(false)
```

- [ ] **Step 2: Run to verify it fails** → FAIL.
- [ ] **Step 3: Implement.** Read `site-template/node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/instrumentation-client.md` first. Use the selection colours of `preview-runtime/inspector.ts`, which are the workspace's, not the site's.
- [ ] **Step 4: Check the template** — in `site-template/`: `npx biome check instrumentation-client.ts appx` and `npx tsc --noEmit` → clean. Run tests → PASS.
- [ ] **Step 5: Check by hand.** Start the template locally as in Phase 1 Task 5 Step 5 with a sample page. Embed it from a scratch page on `http://localhost:3000` that enters with `parent=http://localhost:3000`, and post `edit-mode`.
Expected: hovering outlines elements; a click posts `element-selected` with `source` and `version`; a message from the browser console of another tab changes nothing; `next build && next start` of the template serves no inspector code (search the client chunks for `appx-inspector`: no match).
- [ ] **Step 6: Rebuild the snapshot** — `node scripts/build-site-template.mjs` → new `SITE_TEMPLATE_SNAPSHOT_ID`.
- [ ] **Step 7: Commit**

```bash
git add site-template/instrumentation-client.ts site-template/appx/inspector.ts lib/generated-site/files.ts tests
git commit -m "feat(web): dev-only element inspector in the site template"
```

---

### Task 4: Tailwind class tokens and splicing edits into site code

**Files:**
- Create: `lib/site-class-tokens.ts`, `lib/site-element-source.ts`
- Test: `tests/web-projects/site-class-tokens.test.ts`, `tests/web-projects/site-element-source.test.ts`

**Interfaces:**
- Consumes: `SITE_COLOR_TOKENS` (Phase 2), `parseSource` from `lib/element-source.ts` (unchanged).
- Produces (`site-class-tokens.ts`, pure, client-safe):
  - `SITE_CLASS_GROUPS` — `"px" | "py" | "pt" | "pb" | "ps" | "pe" | "mt" | "mb" | "gap" | "font-size" | "text-color" | "bg-color" | "border-color" | "text-align" | "items" | "justify"` → `{ family: RegExp; values: readonly string[] }`. `family` matches any **unprefixed** member, including arbitrary values and modifiers (`px-[13px]`, `text-lg/7`, `text-primary/80`). `values` are what the editor offers:
    - spacing: `0 0.5 1 1.5 2 3 4 5 6 8 10 12 16 20 24`
    - font size: `xs sm base lg xl 2xl 3xl 4xl 5xl 6xl 7xl`
    - colours: `<prefix>-<token>` for every `SITE_COLOR_TOKENS`
    - text alignment: `text-start text-center text-end`
    - `items-start|center|end|stretch`
    - `justify-start|center|end|between`
  - `type SiteClassGroup`; `classGroupOf(token: string): SiteClassGroup | null` (`null` for any `x:` variant).
  - `siteElementKind(tag: string): "heading" | "text" | "link" | "button" | "image" | "input" | "icon" | "section" | "container"` — h1–h6; p, span, li, blockquote, label; a and `Link`; button and `Button`; img and `Image`; input and textarea; tags ending in `Icon`; section, header, footer, nav, main, article, aside; anything else.
  - `fieldsForKind(kind): ("text" | "image" | SiteClassGroup)[]`.
- Produces (`site-element-source.ts`, loaded on demand like `lib/element-source.ts`):

```ts
export type SiteElementEdit = { source: string; classes?: Partial<Record<SiteClassGroup, string | null>>; text?: string; src?: string; alt?: string }
export type SiteElementInfo = {
  editable: boolean                 // false: "ambiguous" (two same-tag elements on one line), "not-found" or "parse" → AI only
  reason?: "ambiguous" | "not-found" | "parse"
  text: string | null               // literal JSX text only
  classes: { editable: boolean; current: Partial<Record<SiteClassGroup, string>>; responsive: SiteClassGroup[] } // responsive: groups that also have md:/lg: variants
  src?: string; alt?: string        // literal attributes only
}
export function inspectSiteElement(code: string, source: string): SiteElementInfo
export function applySiteElementEdit(code: string, edit: SiteElementEdit): string
export function applySiteElementEdits(code: string, edits: SiteElementEdit[]): string // one parse; splices sorted; edits whose element isn't found are skipped
export function siteElementInCurrentCode(base: string, edits: SiteElementEdit[], source: string): { line: number; snippet: string }
```

- Class rules:
  - The static class string is one of `className="…"`, `className={"…"}`, a template literal without expressions, or the **first string-literal argument** of `cn`, `clsx`, `cva` or `tw`.
  - Anything else makes `classes.editable` false.
  - With no `className`, one is added after the tag name.
  - Setting a group removes every unprefixed token in its `family` and adds the new value at the end. Task 5's format pass sorts it.
  - `null` removes the group.
  - A value outside `values` is ignored.
- Text and attributes are written as `lib/element-source.ts` does: plain text when safe, otherwise `{JSON.stringify(text)}`; attribute strings likewise.

- [ ] **Step 1: Write the failing tests**

```ts
expect(classGroupOf("text-lg")).toBe("font-size"); expect(classGroupOf("text-primary")).toBe("text-color")
expect(classGroupOf("text-center")).toBe("text-align"); expect(classGroupOf("md:px-4")).toBeNull()
expect(SITE_CLASS_GROUPS["text-color"].values).not.toContain("text-white")
expect(fieldsForKind(siteElementKind("Image"))).toEqual(expect.arrayContaining(["image"]))
expect(fieldsForKind(siteElementKind("h2"))).toEqual(expect.arrayContaining(["text", "font-size", "text-color", "text-align"]))
expect(fieldsForKind(siteElementKind("section"))).not.toContain("text")

const src = (line: number, tag: string) => `app/(marketing)/page.tsx:${line}:${tag}`
expect(applySiteElementEdit(`<h1 className="text-4xl text-foreground md:text-6xl">Hi</h1>`, { source: src(1, "h1"), classes: { "font-size": "text-5xl" } }))
  .toBe(`<h1 className="text-foreground md:text-6xl text-5xl">Hi</h1>`)
expect(applySiteElementEdit(`<p>Hi</p>`, { source: src(1, "p"), classes: { "text-color": "text-primary" } })).toBe(`<p className="text-primary">Hi</p>`)
expect(applySiteElementEdit(`<p className={cn("px-4", on && "px-2", className)}>a</p>`, { source: src(1, "p"), classes: { px: "px-6" } }))
  .toBe(`<p className={cn("px-6", on && "px-2", className)}>a</p>`)
for (const cls of ["{`p-4 ${x}`}", "{styles.card}"]) {
  const code = `<div className=${cls}>a</div>`
  expect(inspectSiteElement(code, src(1, "div")).classes.editable).toBe(false)
  expect(applySiteElementEdit(code, { source: src(1, "div"), classes: { px: "px-6" } })).toBe(code)
}
expect(applySiteElementEdit(`<p className="px-4">a</p>`, { source: src(1, "p"), classes: { px: "px-[999px]" } })).toBe(`<p className="px-4">a</p>`)
expect(inspectSiteElement(`<p>a</p><p>b</p>`, src(1, "p"))).toMatchObject({ editable: false, reason: "ambiguous" })
expect(applySiteElementEdit(`<h1>Hi</h1>`, { source: src(1, "h1"), text: "حجز {موعد} <الآن>" })).toBe(`<h1>{"حجز {موعد} <الآن>"}</h1>`)
expect(inspectSiteElement(`<h1>{title}</h1>`, src(1, "h1")).text).toBeNull()
expect(applySiteElementEdit(`<Image src="https://a/x.jpg" alt="Old" />`, { source: src(1, "Image"), src: "https://ik.imagekit.io/x/y.jpg", alt: "Treatment room" }))
  .toBe(`<Image src="https://ik.imagekit.io/x/y.jpg" alt="Treatment room" />`)
expect(inspectSiteElement(`<div className="px-4 md:px-8" />`, src(1, "div")).classes.responsive).toEqual(["px"])
it("always leaves code that parses", ...) // for each case above: parse(result, { plugins: ["typescript", "jsx"] }) doesn't throw
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement both files.** Keep the parse cache and splice approach of `lib/element-source.ts`, written fresh here: that file stays untouched.
- [ ] **Step 4: Run tests and types** → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/site-class-tokens.ts lib/site-element-source.ts tests/web-projects
git commit -m "feat(web): splice Tailwind class, text and image edits into site code"
```

---

### Task 5: Biome formatting in the VM and the site files endpoint

**Files:**
- Create: `site-template/appx/format-core.mjs`, `site-template/appx/format.mjs`
- Modify: `lib/site-sandbox/runner.ts`, `lib/site-sandbox/vercel-site-runner.ts` (`format`), `lib/generated-site/store.ts` (`replaceSiteFile`; `deleteSiteFiles` is Phase 3's)
- Modify: `lib/web-projects/guard.ts` (add `requireSiteOwner`)
- Modify: `lib/site-protocol.ts` (`siteFileOwner`)
- Create: `app/api/projects/[projectId]/site-files/route.ts`
- Modify: `messages/en.json`, `messages/ar.json` (`errors.sitePreviewNeededToSave`, `errors.siteFileNotEditable`)
- Test: `tests/site-sandbox/format-core.test.ts`, `tests/site-sandbox/site-runner.test.ts`, `tests/web-projects/site-files-route.test.ts`, `tests/web-projects/site-file-owner.test.ts`

**Interfaces:**
- Produces (`lib/site-protocol.ts`): `siteFileOwner(plan: SitePlan, path: string): { kind: "page"; page: PlannedPage } | { kind: "component"; name: string } | null` — by `pageFilePath` and Phase 3's `siteComponentPath`; `null` for anything else, including generated files (the layout shell among them) and template files. The route, the client (`saveable`) and the planner instructions all use it.
- Produces (`format-core.mjs`):
  - `SORT_RULE = "nursery/useSortedClasses"`
  - `formatFiles(files: { path: string; content: string }[], run: (args: string[], input: string) => Promise<{ code: number; stdout: string }>): Promise<{ path: string; content: string }[]>`
  - For each file it runs, feeding the content on stdin each time:
    1. `["lint", "--write", "--unsafe", `--only=${SORT_RULE}`, `--stdin-file-path=${path}`]`
    2. `["check", "--write", `--stdin-file-path=${path}`]`
  - Each stage's `stdout` replaces the content only when non-empty; otherwise the previous content is kept.
- Produces (`format.mjs`): reads the JSON file named in `argv[2]` (`{ files }`), deletes it, runs `formatFiles` with `spawn("node_modules/.bin/biome", args)`, and prints one JSON line `{ files }`.
- Produces (`SiteRunner`): `format(projectId: string, files: SiteFile[]): Promise<SiteFile[] | null>`. It writes `site/.appx-format/<uuid>.json` raw (unstamped, outside `isSafeSitePath`'s space), runs `node site/appx/format.mjs .appx-format/<uuid>.json` with the same handle call `exec` uses (cwd `site`, 15 s timeout), and parses the result. It returns `null` when no VM is running, on a non-zero exit, or on a bad result.
- Produces (store): `replaceSiteFile(projectId, path, previous, content, tx?): Promise<boolean>` (update where content = previous; refuses stamped and unsafe paths like `putSiteFiles`).
- Produces (`guard.ts`): `requireSiteOwner(projectId: string): Promise<{ project: Project; user: SessionUser } | Response>`. It answers 401 `signInRequired`, 404 `projectNotFound` unless the flag is on, the id is a UUID, and the caller owns a `web` project.
- Produces (route), mirroring `app/api/projects/[projectId]/files/route.ts`:
  - `GET ?path=` → `{ path, content }` for an editable file (`siteFileOwner(plan, path) !== null`, Task 9), 404 otherwise.
  - `PUT { path, code, previous }` checks, in order:
    1. `requireSiteOwner`
    2. types → 400 `invalidRequest`
    3. `code.length > 200_000` → 400 `fileTooBigToSave`
    4. `siteFileOwner` null → 422 `siteFileNotEditable`
    5. `project.status === "building" || getRun || activeBuild` → 409 `agentBusyEdit`
    6. `isStamped(code)`, or babel parse fails → 422 `editRejected`
  - Then `format` → `null` → 503 `sitePreviewNeededToSave`.
  - Problems from `siteFileProblems` on the formatted file that `previous` didn't have → 422 `editRejected` with the problem.
  - `replaceSiteFile` false → 409 `fileChanged`.
  - Then `sync` (stamped by the runner), and the answer is `{ ok: true, code: formatted }`.

- [ ] **Step 1: Write the failing tests**

```ts
// format-core.test.ts
const calls: string[][] = []
const run = async (args: string[], input: string) => (calls.push(args), { code: 0, stdout: args[0] === "lint" ? input.replace("px-6 text-lg", "text-lg px-6") : `${input}\n` })
expect(await formatFiles([{ path: "app/page.tsx", content: `<p className="px-6 text-lg" />` }], run)).toEqual([{ path: "app/page.tsx", content: `<p className="text-lg px-6" />\n` }])
expect(calls[0]).toEqual(["lint", "--write", "--unsafe", "--only=nursery/useSortedClasses", "--stdin-file-path=app/page.tsx"])
expect(calls[1]).toEqual(["check", "--write", "--stdin-file-path=app/page.tsx"])
// a stage with empty stdout keeps the previous content
expect(JSON.parse(readFileSync("site-template/biome.json", "utf8")).linter.rules.nursery.useSortedClasses.options.functions).toEqual(["clsx", "cva", "cn", "tw"])
// site-file-owner.test.ts
expect(siteFileOwner(plan, "app/(marketing)/about/page.tsx")).toMatchObject({ kind: "page", page: { id: "about" } })
expect(siteFileOwner(plan, siteComponentPath({ name: "ServiceCard" }))).toEqual({ kind: "component", name: "ServiceCard" })
for (const p of ["lib/env.ts", "app/layout.tsx", "app/(marketing)/layout.tsx", "lib/site-config.ts", "app/(marketing)/error.tsx", "components/ui/button.tsx", "components/sections/site-header.tsx", "proxy.ts"]) expect(siteFileOwner(plan, p)).toBeNull()
// site-runner.test.ts
it("format returns null with no VM, and the VM's answer when running", ...)
// site-files-route.test.ts (mock runner, db, i18n as tests/sandbox/token-route.test.ts)
it("saves the formatted code and syncs it", ...)                // replaceSiteFile called with the runner's output; sync called; body.code = formatted
it("refuses stamped code with 422 and stores nothing", ...)
it("answers 503 when the preview isn't running, storing nothing", ...)
it("answers 409 fileChanged when previous isn't what's stored", ...)
it("answers 409 while the agent is building", ...)
it("refuses a generated file (lib/env.ts) and a template file with 422", ...)
it("404s a mobile project, a viewer, and with WEB_PROJECTS off", ...)
it("only counts problems the edit added", ...)                  // previous already had the problem → saved
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.** Before relying on the flags, confirm them with `site-template/node_modules/.bin/biome lint --help` and `biome check --help` (Biome 2.5): `--only`, `--write`, `--unsafe`, `--stdin-file-path`. Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` before the route.
- [ ] **Step 4: Check by hand** — in `site-template/`: `echo '{"files":[{"path":"app/x.tsx","content":"export const X = () => <p className=\"px-6 text-lg flex\">a</p>"}]}' > .appx-format/t.json` then `node appx/format.mjs .appx-format/t.json`.
Expected: one JSON line whose content has the classes in Biome's order, and `npx biome lint --only=nursery/useSortedClasses` on that content reports nothing.
- [ ] **Step 5: Run** `npm test`, `npx tsc --noEmit`; rebuild the snapshot (`node scripts/build-site-template.mjs`).
- [ ] **Step 6: Commit**

```bash
git add site-template/appx lib/site-sandbox lib/generated-site/store.ts lib/web-projects/guard.ts lib/site-protocol.ts app/api/projects/[projectId]/site-files messages tests
git commit -m "feat(web): save hand edits through Biome in the preview VM"
```

---

### Task 6: Click-to-edit in the website workspace

**Files:**
- Create: `lib/site-edit-state.ts`, `hooks/use-site-inspector.ts`, `hooks/use-site-inline-editor.ts`, `components/workspace/site/site-element-editor.tsx`
- Modify: `components/workspace/site/site-preview.tsx` (iframe ref, an Edit toggle in the browser frame's toolbar, hover label, the address bar follows `location`), `components/workspace/site/site-workspace.tsx` (the editor panel; the website chat's composer shows the attached element like `components/workspace/chat-panel.tsx` does and sends through `editor.sendMessage`)
- Modify: `messages/en.json`, `messages/ar.json` (`workspace.site.editor.*`, `workspace.site.elements.*` for each `siteElementKind`)
- Test: `tests/web-projects/site-edit-state.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4 and 5; `messageWithElement`'s `ElementContext` (unchanged); Phase 3's `useSiteAgent`, which exposes `{ plan: SitePlan | null; busy: boolean; status; send(request): Promise<boolean> }`, named as `useProjectAgent`'s.
- Produces (`site-edit-state.ts`, pure):

```ts
export type SiteEditedFile = { base: string; baseVersion: string; saved: string; edits: Record<string, SiteElementEdit> }
export function openSiteFile(code: string): SiteEditedFile
export function canEditAt(file: SiteEditedFile | undefined, version: string): boolean   // true when no file yet, else version === baseVersion
export function addSiteEdit(file: SiteEditedFile, edit: SiteElementEdit): SiteEditedFile // merges by source; classes merged by group
export function nextSiteSave(file: SiteEditedFile, apply: (code: string, edits: SiteElementEdit[]) => string): { code: string; previous: string; sent: Record<string, SiteElementEdit> } | null
export function afterSiteSave(file: SiteEditedFile, sent: Record<string, SiteElementEdit>, code: string): SiteEditedFile
  // edits unchanged since sending → openSiteFile(code); otherwise keep base and edits, saved = code (the next save re-applies all edits to base)
```

- Produces (`use-site-inspector.ts`): `useSiteInspector(frame: React.RefObject<HTMLIFrameElement | null>, previewUrl: string | null)`. It returns `{ ready, path, hovered, selected, post(message) }`. It listens with `acceptFromFrame` against `new URL(previewUrl).origin`, and posts with that exact origin.
- Produces (`use-site-inline-editor.ts`): `useSiteInlineEditor(projectId, agent, imageTools: boolean, readOnly: boolean)`. It keeps the same member names as `InlineEditor` where they mean the same thing: `locked`, `editing`, `enter`, `exit`, `selection`, `attached`, `detach`, `updateSelected`, `changeImage`, `saving`, `saveError`, `retrySave`, `sendMessage`, `selectParent`, `clearSelection`. It also adds `waitingForSave: boolean`, which is true when the selection's version isn't the file's base.
  - On selection it `GET`s the file (cached by path) and runs `inspectSiteElement`.
  - A selection is `saveable` when `siteFileOwner(plan, file)` isn't `null`.
  - Saves are debounced 400 ms and queued like mobile's `flush`.
  - `sendMessage` puts `{ file, line, label: t(kind), screen: <page name, component label or file name>, snippet }` from `siteElementInCurrentCode`.
  - Edit mode stops while `locked`.
- `SiteElementEditor`: the fields from `fieldsForKind`, in AppxPrompt's design system:
  - text
  - image (Task 7)
  - colour swatches from the active theme for each colour group
  - selects for font size and spacing (labelled steps, "Default" = `null`)
  - start, center and end alignment buttons
  - a note when `classes.responsive` includes the group ("Wider screens use their own value")
  - a note when `!editable` ("Only the AI can change this one") and the "Edit with AI" input, as mobile's `EditWithAi`
  - a note when `instances > 1`

- [ ] **Step 1: Write the failing tests**

```ts
const apply = (code: string, edits: SiteElementEdit[]) => applySiteElementEdits(code, edits)
let f = openSiteFile(B)
expect(canEditAt(f, sourceVersion(B))).toBe(true); expect(canEditAt(f, sourceVersion(C))).toBe(false)
f = addSiteEdit(f, { source: S, classes: { px: "px-6" } })
f = addSiteEdit(f, { source: S, classes: { "text-color": "text-primary" } })
expect(f.edits[S].classes).toEqual({ px: "px-6", "text-color": "text-primary" })
const save = nextSiteSave(f, apply)!
expect(save.previous).toBe(B)
const during = addSiteEdit(f, { source: S2, text: "New" })                     // typed while saving
const after = afterSiteSave(during, save.sent, C)
expect(after.base).toBe(B); expect(after.saved).toBe(C); expect(Object.keys(after.edits)).toEqual([S, S2])
expect(nextSiteSave(after, apply)!.previous).toBe(C)                           // the follow-up save builds on the stored code
const settled = afterSiteSave(after, after.edits, C2)
expect(settled).toEqual(openSiteFile(C2)); expect(canEditAt(settled, sourceVersion(C))).toBe(false)
expect(nextSiteSave(openSiteFile(B), apply)).toBeNull()
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement the state, hooks, editor and workspace wiring; add the messages.** The iframe keeps the Phase 1 sandbox attributes. The workspace sends `edit-mode` again on every `ready`, because a page navigation reloads the inspector.
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS (including `no-literal-text` and `logical-classes`).
- [ ] **Step 5: Check by hand.** On a built website with the preview running, turn on Edit, click the hero heading, change its text and font size, and change a section's padding and background.
Expected: the frame shows each change within about 2 s with no full reload. The stored file has Biome-sorted classes (Code tab). Clicking one of two `<span>`s on one line offers only "Edit with AI". "Change this" in chat sends a `<selected-element … screen="Home">` block. Shared viewers see no Edit toggle. Works right to left.
- [ ] **Step 6: Commit**

```bash
git add lib/site-edit-state.ts hooks/use-site-inspector.ts hooks/use-site-inline-editor.ts components/workspace/site messages tests/web-projects
git commit -m "feat(web): click-to-edit text, images and Tailwind classes in the live site"
```

---

### Task 7: AI images for websites

**Files:**
- Modify: `app/api/projects/[projectId]/images/route.ts` (remove the `mobileOnly` call only)
- Modify: `tests/web-projects/guard.test.ts` (`images` leaves `MOBILE_ONLY_ROUTES`)
- Modify: `components/workspace/site/site-element-editor.tsx`, `hooks/use-site-inline-editor.ts` (`changeImage`)
- Test: `tests/web-projects/site-images.test.ts`

**Interfaces:**
- Consumes: `POST /api/projects/[projectId]/images` unchanged (upload, generate, transform; 1 credit per AI image, refunded on failure); `isImageKitEnabled` for `imageTools`.
- Produces:
  - `changeImage(request: ImageRequest)`, with `ImageRequest` imported from `hooks/use-inline-editor.ts` as a type.
  - It posts to the images route and then applies `{ source, src: url }` as a normal edit.
  - The result goes to the element it started on, and is refused with `t("screenChanged")` when that file's base changed meanwhile, as mobile does.
  - An image field also edits `alt` (required non-empty, `dir="auto"`).

- [ ] **Step 1: Write the failing test**

```ts
it("lets the owner of a web project generate an image and charges 1 credit", ...)   // mocks as for the route; spendCredits called with IMAGE_CREDITS; body.url returned
it("still serves mobile projects exactly as before", ...)                          // same request for an ios-android project → same calls and body
expect(readFileSync("app/api/projects/[projectId]/images/route.ts", "utf8")).not.toContain("mobileOnly(")
```

- [ ] **Step 2: Run to verify it fails** → FAIL.
- [ ] **Step 3: Implement.** `next/image` already loads the ImageKit endpoint's host: Phase 2's `next.config.ts` builds `images.remotePatterns` from the generated `lib/site-hosts.json`, whose `images` list holds `IMAGEKIT_URL_ENDPOINT`'s host. Confirm it with a generated image in the preview; no template change.
- [ ] **Step 4: Run** `npm test` → PASS; Task 1's mobile guard snapshots unchanged.
- [ ] **Step 5: Check by hand** — select a hero image, then Generate "sunlit physiotherapy treatment room".
Expected: credits drop by 1; the frame shows the new image after fast refresh; the stored file has the ImageKit URL and the new `alt`.
- [ ] **Step 6: Commit**

```bash
git add app/api/projects/[projectId]/images/route.ts components/workspace/site hooks/use-site-inline-editor.ts tests site-template
git commit -m "feat(web): AI images in website click-to-edit"
```

---

### Task 8: Instant themes

**Files:**
- Create: `lib/generated-site/theme.ts`
- Create: `app/api/projects/[projectId]/site-theme/route.ts`
- Create: `components/workspace/site/site-theme-switcher.tsx`
- Modify: `components/workspace/site/site-workspace.tsx`, Phase 3's web `set_theme` tool in `lib/agent/web/planner.ts` (save through `saveSiteTheme` if it doesn't already write `globals.css`)
- Modify: `messages/en.json`, `messages/ar.json` (`workspace.site.themeSwitcher.*`)
- Test: `tests/web-projects/site-theme.test.ts`

**Interfaces:**
- Consumes: `DESIGN_DIRECTIONS`, `generatedSiteFiles`, `putSiteFiles`, `getSiteRunner().sync`, `siteThemeCssVariables` (Phase 2), `requireSiteOwner`.
- Produces (`theme.ts`): `saveSiteTheme(projectId: string, themeId: string): Promise<SitePlan | null>`. It returns `null` when `themeId` isn't one of the current direction's themes. Otherwise it sets `plan.design.themeId` and `plan.design.mode` with one `jsonb_set` on `design`, rewrites only `app/globals.css` from `generatedSiteFiles(nextPlan)`, and syncs it (best-effort; a stopped VM gets it on next start).
- Produces (route): `PUT { themeId }` → 200 `{ ok: true }`; 400 `invalidRequest`; 404 `themeNotFound`; free; allowed while building.
- Produces (`SiteThemeSwitcher`): props `{ direction: DesignDirection; themeId: string; onChange(themeId: string): void }`. It shows the direction's five themes with swatches and mode, styled like `theme-switcher.tsx`. On a change, the workspace posts `theme` with `siteThemeCssVariables` and `mode` to the frame first, then `PUT`s, and reverts the frame and the selection when the save fails. It re-posts the current theme on every inspector `ready`.

- [ ] **Step 1: Write the failing tests**

```ts
it("switches to another theme of the direction and rewrites only globals.css", ...) // putSiteFiles called with one file, path "app/globals.css", containing the new theme's primary colour; sync called with the same
it("refuses a theme from another direction", ...)                                    // saveSiteTheme → null; nothing written
it("keeps going when no VM is running", ...)                                         // sync → false; still returns the plan
it("route: 401 signed out, 404 viewer or mobile project, 404 unknown theme, 200 owner", ...)
it("costs no credits", ...)                                                          // spendCredits never called
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.
- [ ] **Step 4: Run** `npx tsc --noEmit`, `npm test` → PASS.
- [ ] **Step 5: Check by hand** — switch themes four times quickly.
Expected: the frame recolours instantly each time with no reload, and after reloading the frame the last choice is still shown.
- [ ] **Step 6: Commit**

```bash
git add lib/generated-site/theme.ts app/api/projects/[projectId]/site-theme components/workspace/site lib/agent/web/planner.ts messages tests/web-projects
git commit -m "feat(web): instant website themes saved into globals.css"
```

---

### Task 9: Planning chat changes to a website

**Files:**
- Modify: `lib/site-protocol.ts` (`SitePendingChanges`)
- Create: `lib/agent/web/changes.ts` (pure part)
- Create: `lib/agent/web/change-schema.ts` (zod for `update_app`)
- Modify: `lib/agent/web/planner.ts` (web `update_app` executes like mobile's `updateApp`, replacing Phase 3's `WEB_NOT_YET` answer and `{ request }` schema; `WebPlannerContext.changes` and `runWebPlannerTurn`'s `changes` become `SiteChanges | null`)
- Test: `tests/agent/site-changes.test.ts`, `tests/agent/web-update-app.test.ts`

**Interfaces:**
- Produces (`lib/site-protocol.ts`):

```ts
export type SitePendingChanges = {
  edits: Record<string, string>                                  // page id → request, for pages that have code
  components?: Record<string, { purpose: string; request: string }>
  failed?: string[]
  added: string[]; updated: string[]; removed: string[]
}
```

- Produces (`changes.ts`):

```ts
export type SiteChangeRequest = {
  siteName: string | null
  direction: DirectionId | null
  navigation: SiteNavigation | null
  addPages: (PlannedPage & { linkFrom: string[] })[]   // ids of pages that get a link to it
  editPages: (PlannedPage & { request: string })[]     // the complete page; request "" = only name/path/kind/access changed
  removePageIds: string[]
  addComponents: { name: string; purpose: string; request: string }[]
  editComponents: { name: string; request: string }[]
}
export type PageMove = { id: string; fromPath: string; toPath: string; fromFile: string; toFile: string }
export type SiteChanges = { plan: SitePlan; removedPageIds: string[]; removedFiles: string[]; moves: PageMove[]; directionChanged: boolean }
export function planSiteChanges(plan: SitePlan, files: SiteFile[], request: SiteChangeRequest, maxPages: number): SiteChanges | string
export function rewriteSiteLinks(code: string, moves: Map<string, string>): string // string literals equal to a moved path, or followed by / ? #
export function linksToPath(code: string, path: string): boolean
```

- Rules (each refusal is one sentence the tool returns, ending with what to do instead):
  - Unknown page ids or component names are refused.
  - A new page is refused when its name key or path repeats another's. Paths must match Phase 3's `PAGE_PATH` with a first segment outside `RESERVED_PAGE_SEGMENTS`, and ids come from `slugify(id || name)`, made unique.
  - The `/` page can't be removed or moved.
  - The page count must be between 1 and `maxPages`; a site already over the limit after a downgrade may be edited but not grow.
  - Navigation links must point to page paths. Links to removed pages are dropped and links to moved pages follow.
  - A new non-`owner` page must be in the navigation or have a `linkFrom`. Each `linkFrom` page gets the note "Add a link to <name> (<path>)."
  - Pages and components that link to a removed path get "The <name> page (<path>) no longer exists. Remove every link to it."
  - Moved paths are rewritten in code by `applySiteChanges` (Task 10), not queued.
  - A changed navigation or `siteName` queues nothing: the header, footer and layouts are Phase 2's generated files, and `applySiteChanges` regenerates them from the new plan (free, like a direction switch, unless other changes are queued).
  - Earlier pending work comes first and is merged as mobile's `planAppChanges` does.
  - `direction` sets `design.direction`, keeps the theme position (`themes[index of old themeId] ?? themes[0]`) and that theme's `mode`.
  - When `direction`, `navigation` and `siteName` are the **only** changes, `pendingChanges` stays as it was and nothing is charged. Any other change sets `pendingChanges`, which costs `EDIT_CREDITS` through `buildCostParts`.
- Produces (`change-schema.ts`): `siteChangesSchema`, the zod object for `SiteChangeRequest`.
- `update_app` (web) follows mobile's `updateApp` checks and wording:
  - building → wait
  - no built pages → `propose_plan`
  - already queued
  - page limit → `screenLimitReached`
  - `planSiteChanges`, then `creditsMissing`, then `ctx.changes = changes`
  - It returns "Queued. …", or, for a direction-only change, "Queued. The new design direction applies right after your reply; no page is rebuilt."

- [ ] **Step 1: Write the failing tests** (fixture: Home `/`, Services `/services`, About `/about`, Book `/book`; header links to all; `components/shared/service-card.tsx` (`ServiceCard`) links to `/services`)

```ts
const moved = planSiteChanges(plan, files, req({ editPages: [{ ...services, path: "/treatments", name: "Treatments", request: "" }] }), 5) as SiteChanges
expect(moved.moves).toEqual([{ id: "services", fromPath: "/services", toPath: "/treatments", fromFile: "app/(marketing)/services/page.tsx", toFile: "app/(marketing)/treatments/page.tsx" }])
expect(moved.plan.navigation.header.map((l) => l.path)).toContain("/treatments")
expect(moved.plan.pendingChanges!.edits.services).toBeUndefined()            // request "" → not rebuilt
expect(generatedSiteFiles(moved.plan).find((f) => f.path === "lib/site-config.ts")!.content).toContain('"/treatments"') // the shell follows from the plan
expect(rewriteSiteLinks(`<Link href="/services">a</Link><Link href="/services/x?y=1#z" /><Link href="/servicesx" />`, new Map([["/services", "/treatments"]])))
  .toBe(`<Link href="/treatments">a</Link><Link href="/treatments/x?y=1#z" /><Link href="/servicesx" />`)
const removed = planSiteChanges(plan, files, req({ removePageIds: ["services"] }), 5) as SiteChanges
expect(removed.removedFiles).toEqual(["app/(marketing)/services/page.tsx"])
expect(removed.plan.pendingChanges!.components!.ServiceCard.request).toContain("no longer exists")
expect(removed.plan.navigation.header.map((l) => l.path)).not.toContain("/services")
expect(planSiteChanges(plan, files, req({ removePageIds: ["home"] }), 5)).toMatch(/home page/i)
expect(planSiteChanges(plan, files, req({ addPages: [page("faq", "/faq", { linkFrom: [] })] }), 5)).toMatch(/Nothing links to FAQ/)
expect(planSiteChanges(plan, files, req({ addPages: [page("svc", "/services", { linkFrom: ["home"] })] }), 5)).toMatch(/already has/)
expect(planSiteChanges(plan, files, req({ addPages: [page("a", "/a", { linkFrom: ["home"] }), page("b", "/b", { linkFrom: ["home"] })] }), 5)).toMatch(/between 1 and 5/)
const dir = planSiteChanges(plan, files, req({ direction: "editorial" }), 5) as SiteChanges
expect(dir.directionChanged).toBe(true); expect(dir.plan.pendingChanges).toBe(plan.pendingChanges)
expect(dir.plan.design.themeId).toBe(DESIGN_DIRECTIONS.editorial.themes[themeIndex].id)
expect(buildCost((planSiteChanges(plan, files, req({ editPages: [{ ...about, request: "Shorter copy" }] }), 5) as SiteChanges).plan, pageRows)).toBe(EDIT_CREDITS)
// web-update-app.test.ts (mock @openai/agents as tests/agent/planner-tools.test.ts does)
it("queues the changes and doesn't say they're done", ...)
it("returns planSiteChanges' reason as 'Nothing changed: … Fix it and call update_app again.'", ...)
it("refuses while building and before any page is built", ...)
it("no longer answers WEB_NOT_YET", ...)                  // update_app with a valid request → ctx.changes set; the reply isn't WEB_NOT_YET
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.** Import `slugify` from `lib/agent/changes.ts`, and `COMPONENT_NAME` and `componentLabel` from `lib/agent-protocol.ts`, all unchanged.
- [ ] **Step 4: Run** `npx vitest run tests/agent --configLoader runner`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/site-protocol.ts lib/agent/web tests/agent
git commit -m "feat(web): plan chat changes to pages, components, navigation and direction"
```

---

### Task 10: Saving the changes: pages, files, links, tokens and the VM

**Files:**
- Modify: `lib/agent/web/changes.ts` (`applySiteChanges`)
- Modify: `lib/site-sandbox/runner.ts`, `lib/site-sandbox/vercel-site-runner.ts` (`remove`)
- Modify: the web branch of `app/api/projects/[projectId]/agent/route.ts` that Phase 3 added (the `respond` path)
- Test: `tests/agent/apply-site-changes.test.ts`, `tests/site-sandbox/site-runner.test.ts`

**Interfaces:**
- Produces (`SiteRunner`): `remove(projectId: string, paths: string[]): Promise<boolean>` — refuses unsafe paths, then `rm -f` of `site/<path>` for each; `false` when no VM is running.
- Produces:

```ts
export type ApplySiteChangesDeps = { transaction: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>; runner: Pick<SiteRunner, "sync" | "remove"> } // defaults: db, getSiteRunner()
export async function applySiteChanges(projectId: string, changes: SiteChanges, deps?: ApplySiteChangesDeps): Promise<SitePlan>
```

  In one transaction:
  1. Delete the `site_pages` rows of `removedPageIds` and the `site_files` rows of `removedFiles`.
  2. For each move, store the old content at `toFile` and delete `fromFile`.
  3. Rewrite links with `rewriteSiteLinks` in every page and component file that links to a moved path.
  4. Upsert `site_pages` (name, path, position, kind, access). The status is `pending` for new pages and for pages in `pendingChanges.edits`; other pages keep theirs, and an edited page keeps its code.
  5. Write the `generatedSiteFiles(plan)` files whose content differs (tokens and fonts on a direction switch).
  6. Merge the plan as mobile's `applyAppChanges` does, without `backend`.

  After commit, it best-effort calls `runner.remove(removedFiles + move sources)` and `runner.sync(every written file)`; a VM failure is logged without the error's message and never fails the save.
- Agent route (web branch), mirroring mobile's `respond` (lines 146–171):
  - When `changes.plan.pendingChanges` is the plan's old value (only the direction, navigation or site name changed): `applySiteChanges`, emit `{ type: "site-plan" }`, with no charge and no build.
  - Otherwise: `chargeForBuild`, then `applySiteChanges` (refund on throw), then `startBuild`, then follow.
  - The web branch also stores the message with `storedUserMessage(content, element, body.failure)` like mobile, if Phase 3's branch doesn't yet.

- [ ] **Step 1: Write the failing tests** (in-memory tx double holding `site_pages` and `site_files`; fake runner)

```ts
it("moves a page's file, rewrites links to it everywhere and removes the old file from the VM", async () => {
  await applySiteChanges(P, moved, deps)
  expect(files.get("app/(marketing)/treatments/page.tsx")).toBe(oldServicesCode)
  expect(files.has("app/(marketing)/services/page.tsx")).toBe(false)
  expect(files.get("components/shared/service-card.tsx")).toContain('"/treatments"')
  expect(runner.remove).toHaveBeenCalledWith(P, ["app/(marketing)/services/page.tsx"])
  expect(runner.sync.mock.calls[0][1].map((f: SiteFile) => f.path)).toEqual(expect.arrayContaining(["app/(marketing)/treatments/page.tsx", "components/shared/service-card.tsx", "lib/site-config.ts"]))
})
it("marks new and edited pages pending and keeps an edited page's code", ...)
it("rewrites globals.css and fonts on a direction switch and leaves every page file as it was", ...)
it("saves even when the VM is gone", ...)                       // runner.sync rejects → resolves with the plan
it("stores no stamped content", ...)                            // every value in files has !isStamped
// site-runner.test.ts
it("remove deletes under site/ and refuses ../x", ...)
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` before touching the agent route.
- [ ] **Step 4: Run** `npm test`, `npx tsc --noEmit` → PASS; mobile guard unchanged.
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/changes.ts lib/site-sandbox app/api/projects/[projectId]/agent tests
git commit -m "feat(web): save website changes and sync them to the preview"
```

---

### Task 11: Building only what changed, with the old code kept until the new code passes

**Files:**
- Create: `lib/agent/web/checked-rewrite.ts`, `lib/agent/web/change-steps.ts`
- Modify: `lib/agent/web/build-step.ts` (changes come first after the foundation; the page step stores only through `checkedRewrite`; a finished round clears `pendingChanges`), Phase 3's page and component writers (optional `edit`)
- Test: `tests/agent/checked-rewrite.test.ts`, `tests/agent/site-change-steps.test.ts`

**Interfaces:**
- Produces (`checked-rewrite.ts`):

```ts
export const MAX_FIX_ROUNDS = 2
export type CheckedRewriteDeps = {
  previous: SiteFile[]                                    // stored now; [] for a new page
  write(feedback: string | null): Promise<SiteFile[]>     // one attempt of the model
  problems(files: SiteFile[]): string[]                   // siteFileProblems for each file
  sync(files: SiteFile[]): Promise<boolean>
  remove(paths: string[]): Promise<boolean>
  check(): Promise<{ ok: true } | { ok: false; problem: string }>
}
export async function checkedRewrite(deps: CheckedRewriteDeps): Promise<{ ok: true; files: SiteFile[] } | { ok: false; problem: string }>
```

  At most `1 + MAX_FIX_ROUNDS` attempts. Static problems skip the sync and the check, and become the next attempt's feedback. On final failure, the VM gets `previous` back, and paths with no previous version are removed. The caller stores files only on `ok`.
- Produces (`change-steps.ts`):

```ts
export type SiteChangeStep =
  | { kind: "component"; name: string; purpose: string; request: string }
  | { kind: "page"; pageId: string; request: string | null }  // null = new page
  | { kind: "gate" }
export function nextSiteChangeStep(plan: SitePlan, pages: { pageId: string; status: ScreenStatus; position: number }[], gateDone: boolean): SiteChangeStep | null
```

  The order is pending components (one per step), then `pending`/`generating` pages by position, then the quality gate (`runQualityGate(projectId, { build: false })`), then `null`.
  - A component's `check` renders every page whose code imports it.
  - A page goes through Phase 3's build → render check → design review, with `edit = { code: stored, request }` when it has code.
  - A failed component is added to `pendingChanges.failed` and keeps its old file. A failed page is marked `failed` and keeps its old file. The round then ends `failed`, with Phase 3's refund.
  - Each finished step removes its entry from `pendingChanges`. `pendingChanges` is cleared once the gate passes and nothing failed.

- [ ] **Step 1: Write the failing tests**

```ts
it("stores nothing and puts the old page back in the VM after three failed checks", async () => {
  const result = await checkedRewrite({ ...deps, previous: [OLD], check: async () => ({ ok: false, problem: "500" }) })
  expect(result).toEqual({ ok: false, problem: "500" })
  expect(deps.write).toHaveBeenCalledTimes(3)
  expect(deps.write.mock.calls.map((c) => c[0])).toEqual([null, expect.stringContaining("500"), expect.stringContaining("500")])
  expect(deps.sync.mock.calls.at(-1)![0]).toEqual([OLD])
})
it("removes a new page from the VM when it never passes", ...)        // previous [] → remove([path])
it("sends static problems back without syncing", ...)                 // problems → ["literal colour"] then [] → sync called once, ok
it("passes on the second attempt with the fixed files", ...)
expect(nextSiteChangeStep(planWith({ components: { Card: c }, edits: { about: "y" } }), rows, false)).toEqual({ kind: "component", name: "Card", ...c })
expect(nextSiteChangeStep(planWith({ edits: { about: "y" } }), rowsWith({ about: "pending" }), false)).toEqual({ kind: "page", pageId: "about", request: "y" })
expect(nextSiteChangeStep(planWith({ edits: {} }), rowsWith({ faq: "pending" }), false)).toEqual({ kind: "page", pageId: "faq", request: null })
expect(nextSiteChangeStep(planWith({ edits: {} }), doneRows, false)).toEqual({ kind: "gate" })
expect(nextSiteChangeStep(planWith({ edits: {} }), doneRows, true)).toBeNull()
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement both modules and wire them into `runSiteBuildStep`.** If Phase 3's page step already has a fix loop, replace it with `checkedRewrite` rather than keeping two.
- [ ] **Step 4: Run** `npm test`, `npx tsc --noEmit` → PASS.
- [ ] **Step 5: Check by hand** — on a built site, say "rename Services to Treatments and add an FAQ page linked from the footer".
Expected: one round charges 5 + 10 credits; only the generated shell files (`lib/site-config.ts`), FAQ, and pages linking to Services change (Activity tab); the frame shows `/treatments`; `/services` is a 404. Then ask for a change that can't compile (e.g. "import the package left-pad on About"): About keeps its old content in the frame and the Code tab, it's marked failed, and the refund note appears.
- [ ] **Step 6: Commit**

```bash
git add lib/agent/web tests/agent
git commit -m "feat(web): rebuild only changed pages and components, keeping old code until checks pass"
```

---

### Task 12: The page canvas

Spec §6: "The canvas shows one frame per page at desktop width, scaled down, while building. Each frame is the same preview server at a different path, so the canvas costs no extra VMs. Before code exists, frames show a page wireframe by `kind`." Phase 3 deferred it.

**Files:**
- Create: `lib/site-canvas.ts`, `components/workspace/site/site-canvas.tsx`, `components/workspace/site/page-wireframe.tsx`
- Modify: `components/workspace/site/site-workspace.tsx` (a Preview / Pages toggle above the preview; Pages is the default while `status === "building"`), `messages/en.json`, `messages/ar.json` (`workspace.site.canvas.*`)
- Test: `tests/web-projects/site-canvas.test.ts`

**Interfaces:**
- Consumes: `DEVICE_WIDTHS`, `withPreviewPath`, `shouldSwapFrame` (Phases 1 and 3), `ProjectPage` (Phase 3), the one `useSitePreview` status the workspace already holds.
- Produces (`lib/site-canvas.ts`, pure):
  - `type CanvasFrame = { pageId: string; name: string; path: string; kind: PageKind; src: string | null }`
  - `canvasFrames(pages: ProjectPage[], status: SitePreviewStatus | null): CanvasFrame[]` — in `position` order. `src` is `withPreviewPath(status.url, page.path)` only when `status.state === "running"` and the page has code (`code !== null` or `status === "done"`); otherwise `null`, and the frame shows the wireframe.
  - `canvasScale(columnWidth: number): number` — `columnWidth / DEVICE_WIDTHS.desktop`, at most 1.
- Produces (`page-wireframe.tsx`): `PageWireframe({ kind, name }: { kind: PageKind; name: string })`, a token-only, `aria-hidden` sketch: `marketing` (header bar, hero block, two section rows, footer), `app` (header bar, list or form blocks), `admin` (slim bar and a table). Phase 8's home page cards reuse it.
- `SiteCanvas({ pages, status, onOpenPage })`: a responsive grid of frames, each with the page name and path (`dir="ltr"`) under it. Each iframe renders at `DEVICE_WIDTHS.desktop` and is scaled with `transform: scale(canvasScale(...))`, with the Phase 1 sandbox attributes, `tabIndex={-1}`, `aria-hidden`, `inert`, `pointer-events-none` and `loading="lazy"`; the card around it is a button that calls `onOpenPage(page)`. A frame's `src` changes only when the page's status changes or `shouldSwapFrame` says its token is old. The canvas never calls `site-preview` itself, so it opens no VM; the inspector and the backend sync listen only to the main preview frame, so canvas frames' messages are ignored.

- [ ] **Step 1: Write the failing tests**

```ts
const running = { state: "running", url: "https://a.vercel.run/appx-enter?t=x&to=%2F" } as const
const frames = canvasFrames([page("home", "/", "done"), page("book", "/book", "pending", null)], running)
expect(frames.map((f) => f.src)).toEqual(["https://a.vercel.run/appx-enter?t=x&to=%2F", null])   // no code yet → wireframe
expect(canvasFrames([page("home", "/", "done")], { state: "starting" })[0].src).toBeNull()
expect(canvasFrames([page("services", "/services", "done")], running)[0].src).toContain("to=%2Fservices")
expect(canvasScale(320)).toBeCloseTo(0.25); expect(canvasScale(2000)).toBe(1)
expect(readFileSync("components/workspace/site/site-canvas.tsx", "utf8")).not.toMatch(/site-preview|useSitePreview\(/) // never opens a VM
```

- [ ] **Step 2: Run to verify they fail** → FAIL.
- [ ] **Step 3: Implement the helper, the wireframes, the canvas and the toggle; add the messages** (`workspace.site.canvas.tab`: "Pages" / "الصفحات", `.previewTab`: "Preview" / "المعاينة", `.open`: "Open {name}" / "افتح {name}", `.noCode`: "Not built yet" / "لم تُبنَ بعد").
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS (including `no-literal-text` and `logical-classes`).
- [ ] **Step 5: Check by hand** — start a build of a 4-page site. Expected: the Pages view shows four wireframes, each turns into a live scaled frame as its page finishes, the Vercel dashboard shows one sandbox, clicking a frame opens that page in the preview, and nothing inside a frame reacts to the mouse or keyboard.
- [ ] **Step 6: Commit**

```bash
git add lib/site-canvas.ts components/workspace/site messages tests/web-projects
git commit -m "feat(web): page canvas with one scaled frame per page and wireframes before code"
```

---

### Task 13: Web planner instructions for editing, and the roadmap

**Files:**
- Modify: `lib/agent/web/instructions.ts` (`webPlannerInstructions`: a "Changing the built site" section and a selected-element section)
- Modify: `docs/app-builder-roadmap.md` (new section "Website editing (phase 4)")
- Test: `tests/agent/web-edit-instructions.test.ts`

**Interfaces:**
- Produces the instruction text. It mirrors mobile's lines 124–140 in substance, with web terms:
  - Use `update_app` for every page, component, navigation or direction change, in one call per message. Use `editPages` with the complete page; `request: ""` when only the name or path changes.
  - A new page needs a navigation entry or `linkFrom`.
  - `/` can't be removed or moved.
  - `direction` restyles without rebuilding, so use it when the owner wants a different overall look. Use `set_theme` for colours within the direction.
  - A message can start with `<selected-element file line label screen>`. A file that `siteFileOwner` maps to a page means `editPages` for that page; a component file means `editComponents`. The header, footer and layouts are generated: a change there is a `navigation` or `siteName` change, or `set_theme` / `direction` for their look. Change that element and nothing else.
  - After `update_app`, one short sentence; don't claim it's done.

- [ ] **Step 1: Write the failing test**

```ts
const text = webPlannerInstructions(BUILT_SITE_STATE)
for (const word of ["update_app", "editPages", "linkFrom", "navigation", "direction", "<selected-element", "set_theme"]) expect(text).toContain(word)
expect(text).not.toContain("shellChange")
expect(plannerInstructions(MOBILE_PLANNER_STATE)).toMatchSnapshot() // the existing mobile guard snapshot, untouched
```

- [ ] **Step 2: Run to verify it fails** → FAIL.
- [ ] **Step 3: Write the instructions and the roadmap section.** The roadmap section covers how stamps reach only the VM, the inspector and its origin rules, Biome formatting on save, instant themes, change rounds and their credits, the page canvas, and that saving needs a running preview.
- [ ] **Step 4: Run everything** — `npx tsc --noEmit` then `npm test`.
Expected: all PASS, with `tests/mobile-guard` snapshots unchanged (0 written, 0 updated).
- [ ] **Step 5: Commit**

```bash
git add lib/agent/web/instructions.ts docs/app-builder-roadmap.md tests/agent
git commit -m "docs(web): teach the web planner to edit sites; record phase 4 in the roadmap"
```
