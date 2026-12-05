# Website projects, Phase 8: custom domains, export, and launch — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pro owners attach their own domain to a published website, every owner can download or push their website as a standard Next.js project (the adapted `next-starter` base) that builds on its own, and the home page (including website cards that show the live site or the page wireframes, never a VM), pricing, docs and README speak to website builders. After that, `WEB_PROJECTS=1` goes on for everyone.

**Architecture:** All domain calls are added to `lib/publish/site/vercel.ts`. The domain rules are pure functions in `lib/publish/site/domains.ts`. The flows (connect, check, remove, and the downgrade rule applied at publish) are in `lib/publish/site/domain-service.ts`, with the Vercel client and the store injected so tests use fakes. `exportedSiteFiles` starts from Phase 6's clean production project (`publishFiles(plan, files, { badge: false })`). It removes everything preview-only and adds the files an owner needs: `package.json` and its lock renamed and pinned, `.env.example` with names only, a README, the starter's licence and Biome config, and a CI workflow. The export route and `pushProject` each branch once by platform. `lib/github/push.ts` gets a `kind` so site commits read in website words. Launch is copy, docs, and a checklist that ends with setting the flag.

**Tech Stack:** Next.js 16.4 (App Router route handlers), React 19.2, the Vercel REST API through Phase 6's `fetch` client in `lib/publish/site/vercel.ts` (projects and domains endpoints; no `@vercel/sdk`), `fflate`, GitHub Git Data API, Vitest 4, next-intl. Exported sites: the adapted `Skolaczk/next-starter` (Next 16.4.6, TypeScript 7, Tailwind 4, shadcn/ui, Biome, Vitest).

**Spec:** `docs/superpowers/specs/2026-12-05-web-apps-design.md` (build-order steps 9, 10, 11; §2, §8 "Custom domain", §9, §10, §11). Cross-phase names: `docs/superpowers/plans/2026-12-05-web-apps-contract.md`.

## Contract changes

Folded into the contract on 2026-12-05. Specific to this plan's internals:
- `exportedSiteFiles(plan, files)` is built on `publishFiles(plan, files, { badge: false })`, so the export and the published site are the same production project. `files` are filtered by role **before** the call (`siteFilesForRole`, Phase 3), not inside it.
- The custom domain's www/apex companion is added by `domain-service.ts` with its redirect; Phase 6's `reconcileSiteDomains` keeps it (Task 2) rather than adding or removing it.

## Global Constraints

- Mobile is unchanged: "A mobile project created after this ships must get the same prompts, files, preview and publishing as before, and every existing test must keep passing." `tests/mobile-guard/` snapshots are never updated. Mobile export, GitHub push and the GitHub connect scope (`repo`) stay byte-for-byte what they are today.
- Read the named file in `node_modules/next/dist/docs/` before writing any Next.js route, page or layout (`AGENTS.md`):
  - route handlers: `01-app/03-api-reference/03-file-conventions/route.md`
  - pages: `01-app/03-api-reference/03-file-conventions/page.md`
  - layouts: `01-app/03-api-reference/03-file-conventions/layout.md`
  - metadata: `01-app/03-api-reference/04-functions/generate-metadata.md`
  - the CLI (`next typegen`): `01-app/03-api-reference/06-cli/next.md`
- Custom domains are Pro only, through `PLANS[plan].customDomain`. "A downgrade to Free keeps the domain attached until the next publish, which then removes it and adds the badge back."
- "A site published on a Free plan without the badge" must never happen.
- A credential value never appears in an export, an API response, a log or the browser. `.env.example` lists "variable names (never values)".
- Exports contain no stamps (`data-af-source`), inspector, preview gate (`proxy.ts`, `appx_preview`), launcher, or anything under `appx/`.
- "Server code is included for the owner only, as today". For a website, server code is `app/api/**` and `server/**`.
- Exported `package.json` is "pinned to the template's versions".
- The export is the adapted `next-starter` project: it includes `LICENSE-next-starter.md`, the Biome config and `.github/workflows/ci.yml` (adapted from the starter's `lint.yml`: `biome check`, `tsc --noEmit`, `vitest run`), and its README credits the starter.
- All Vercel calls stay in `lib/publish/site/vercel.ts`, and flows get them injected (spec §14). Every multi-step operation is safe to repeat and resumes from what already exists.
- State-changing AppxPrompt routes call `assertSameOrigin(request)` (Phase 6).
- All interface text goes in both `messages/en.json` and `messages/ar.json` with the same key paths. Use logical classes only, and `dir="ltr"` on domains, DNS values and commands. `npm test` enforces this.
- Website copy on the home page, pricing page, upgrade dialog and docs appears only when `webProjectsEnabled()`. With the flag off, those pages render exactly as today.

## Review Focus

1. **A GitHub connection made before this phase (scope `repo` only) pushes a website.** GitHub refuses any push that adds `.github/workflows/*` without the `workflow` scope. Expected: the push still succeeds without the CI file, and the done view says how to add it. Test in Task 7.
2. **The owner types the domain the way people do:** `https://WWW.Example.com/path`, `example.com.`, `café.fr`, ` example.com `, an IP address, `localhost`, `x.appxprompt.com`, `mysite.vercel.app`. Expected: the first four are normalised to a hostname (punycode for IDN), and the rest are refused with a plain reason. Test in Task 1.
3. **Connect is clicked twice, or retried after it half-failed** (primary added, companion failed, or the domain was removed in Vercel by hand). Expected: the second call finishes the job without a "domain already exists" error. Test in Task 2.
4. **An exported file still imports something that the export dropped** (`@/appx/...`, `./appx/...`), or still carries a stamp or a preview-gate string. Expected: the export build would break, so a test fails first. Test in Task 5.
5. **The domain is already used by another AppxPrompt site, or by a project in the sites team.** Expected: `domainInUse` in plain words, and the current site's domains are left untouched. Test in Task 2.

---

### Task 1: Plan flags and the domain rules

**Files:**
- Modify: `lib/plans.ts`
- Create: `lib/site-domain-protocol.ts` (client-safe types)
- Create: `lib/publish/site/domains.ts` (pure, no I/O)
- Test: `tests/publish/site/domains.test.ts`

**Interfaces:**
- Consumes (`lib/plans.ts`): `PLANS[*].customDomain` and `.removeBadge`, which Phase 6 Task 3 added (Free `false, false`; Pro `true, true`).
- Produces (`lib/plans.ts`): adds `"custom-domain"` to `UPGRADE_REASONS` (last).
- Produces (`lib/site-domain-protocol.ts`):

```ts
export type DnsRecord = { type: "A" | "CNAME" | "TXT"; name: string; host: string; value: string; purpose: "verify" | "point"; optional: boolean }
// name: what DNS providers ask for ("@", "www", "_vercel", "book"); host: the full name; optional: true for the www/apex companion's records
export type SiteDomainState =
  | { state: "none" }
  | { state: "pending" | "connected"; domain: string; companion: string | null; url: string; records: DnsRecord[]; checkedAt: string; removeOnNextPublish: boolean }
```

- Produces (`lib/publish/site/domains.ts`):
  - `VercelProjectDomain = { name: string; apexName: string; verified: boolean; redirect?: string | null; verification?: { type: string; domain: string; value: string; reason: string }[] }`
  - `VercelDomainConfig = { misconfigured: boolean; recommendedIPv4: { rank: number; value: string[] }[]; recommendedCNAME: { rank: number; value: string }[] }`. These are the fields the REST endpoints return: `GET /v9/projects/{id}/domains/{domain}`, `POST /v10/projects/{id}/domains`, `POST /v9/projects/{id}/domains/{domain}/verify` and `GET /v6/domains/{domain}/config` (check them against Vercel's REST docs).
  - `normalizeCustomDomain(input: string, sitesDomain: string): { ok: true; domain: string } | { ok: false; reason: "invalid" | "reserved" }`. It trims and lowercases. It removes a scheme, a path, a query, a port and one trailing dot, then applies `domainToASCII` from `node:url`. It is **invalid** when the name has fewer than 2 labels, a label longer than 63 characters or outside `[a-z0-9-]` (no leading or trailing `-`), a total length over 253, or is an IPv4 or IPv6 address. It is **reserved** when it equals `sitesDomain`, ends with `.${sitesDomain}`, or ends with `.vercel.app`, `.vercel.run` or `.vercel.dev`.
  - `companionFor(domain: string, apexName: string): { name: string; redirectTo: string } | null`. For the apex, it returns `{ name: "www." + apex, redirectTo: apex }`. For `www.<apex>`, it returns `{ name: apex, redirectTo: "www." + apex }`. For any other subdomain, it returns `null`. **Decision:** the name the owner typed is the primary, and its apex or www twin redirects to it with a 308.
  - `relativeDnsName(host: string, apexName: string): string`. `host === apex` gives `"@"`, otherwise the host without `.${apex}`.
  - `dnsRecordsFor(domain: VercelProjectDomain, config: VercelDomainConfig, optional: boolean): DnsRecord[]`. It adds a `TXT` record from each `verification` entry of type `TXT` when `!verified`. It adds the pointing record when `config.misconfigured`: `A` with the rank-1 `recommendedIPv4` value for an apex, `CNAME` with the rank-1 `recommendedCNAME` value (trailing dot removed) for a subdomain. When the list is empty, it falls back to `76.76.21.21` and `cname.vercel-dns.com`.
  - `domainStatus(primary: VercelProjectDomain, config: VercelDomainConfig): "pending" | "connected"`. It is `connected` when the domain is verified and not misconfigured.

- [ ] **Step 1: Write the failing tests**

```ts
it.each([
  ["https://WWW.Example.com/path?x=1", "www.example.com"],
  ["example.com.", "example.com"],
  [" example.com ", "example.com"],
  ["café.fr", "xn--caf-dma.fr"],
  ["example.com:8080", "example.com"],
])("normalizes %s", (input, domain) => expect(normalizeCustomDomain(input, "appxprompt.com")).toEqual({ ok: true, domain }))
it.each(["localhost", "192.168.0.1", "[::1]", "-bad.com", "a".repeat(64) + ".com", "exa mple.com", ""])("refuses %s as invalid", (input) =>
  expect(normalizeCustomDomain(input, "appxprompt.com")).toEqual({ ok: false, reason: "invalid" }))
it.each(["appxprompt.com", "x.appxprompt.com", "mysite.vercel.app", "abc.vercel.run"])("refuses %s as reserved", (input) =>
  expect(normalizeCustomDomain(input, "appxprompt.com")).toEqual({ ok: false, reason: "reserved" }))
expect(companionFor("example.com", "example.com")).toEqual({ name: "www.example.com", redirectTo: "example.com" })
expect(companionFor("www.example.co.uk", "example.co.uk")).toEqual({ name: "example.co.uk", redirectTo: "www.example.co.uk" })
expect(companionFor("book.example.com", "example.com")).toBeNull()
// unverified apex: TXT + A, named for DNS providers
expect(dnsRecordsFor(unverifiedApex, { misconfigured: true, recommendedIPv4: [{ rank: 1, value: ["216.198.79.1"] }], recommendedCNAME: [] }, false)).toEqual([
  { type: "TXT", name: "_vercel", host: "_vercel.example.com", value: "vc-domain-verify=example.com,abc", purpose: "verify", optional: false },
  { type: "A", name: "@", host: "example.com", value: "216.198.79.1", purpose: "point", optional: false },
])
expect(dnsRecordsFor(verifiedWww, { misconfigured: true, recommendedIPv4: [], recommendedCNAME: [{ rank: 1, value: "d1d4.vercel-dns-017.com." }] }, true))
  .toEqual([{ type: "CNAME", name: "www", host: "www.example.com", value: "d1d4.vercel-dns-017.com", purpose: "point", optional: true }])
expect(dnsRecordsFor(verifiedWww, { misconfigured: false, recommendedIPv4: [], recommendedCNAME: [] }, true)).toEqual([])
expect(domainStatus(verifiedApex, { ...config, misconfigured: false })).toBe("connected")
expect(domainStatus(unverifiedApex, { ...config, misconfigured: false })).toBe("pending")
expect(PLANS.free.customDomain || PLANS.free.removeBadge).toBe(false)
expect(PLANS.pro.customDomain && PLANS.pro.removeBadge).toBe(true)
expect(isUpgradeReason("custom-domain")).toBe(true)
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/publish/site/domains.test.ts --configLoader runner`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement `lib/plans.ts` changes, `lib/site-domain-protocol.ts`, `lib/publish/site/domains.ts`.** Add `upgrade["custom-domain"]` to both message files now, because `UPGRADE_REASONS` drives `upgrade.${reason}.*` lookups. The copy is in Task 11's table. Add `GlobeIcon` for it in `REASON_ICONS` (`components/billing/upgrade-dialog.tsx`).

- [ ] **Step 4: Run tests and types**

Run: `npx vitest run tests/publish/site/domains.test.ts --configLoader runner`, then `npx tsc --noEmit`
Expected: PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add lib/plans.ts lib/site-domain-protocol.ts lib/publish/site/domains.ts components/billing/upgrade-dialog.tsx messages tests/publish/site/domains.test.ts
git commit -m "feat(web): custom domain plan flags and domain rules"
```

---

### Task 2: Domain calls, the domain service, and the downgrade rule at publish

**Files:**
- Modify: `lib/publish/site/vercel.ts` (add the domain calls to Phase 6's `fetch` client)
- Create: `lib/publish/site/domain-service.ts`
- Modify: `lib/publish/site/store.ts` (`dbSiteDomainStore`, since the store is the only module touching `site_publishes`)
- Modify: `lib/publish/site/reconcile.ts` (Phase 6's `reconcileSiteDomains` treats the custom domain's `companionFor` twin as wanted, and leaves adding both to `domain-service.ts`, which sets the redirect)
- Modify: `lib/publish/site/publish.ts` (`startSitePublish` calls `applyPlanToSitePublish` before it deploys)
- Test: `tests/publish/site/domain-service.test.ts`, plus one case added to Phase 6's `startSitePublish` test file

**Interfaces:**
- Consumes: Task 1's rules and types. `site_publishes` (Phase 6): `vercelProjectId`, `status`, `badge`, `customDomain`, `customDomainStatus`.
- Produces (`vercel.ts`):

```ts
export interface SiteDomainVercel {
  addProjectDomain(projectId: string, name: string, redirect?: string): Promise<VercelProjectDomain>  // body { name, redirect, redirectStatusCode: 308 }; 409 → DomainInUseError; 400 "already exists on this project" → returns getProjectDomain
  getProjectDomain(projectId: string, name: string): Promise<VercelProjectDomain | null>       // 404 → null
  verifyProjectDomain(projectId: string, name: string): Promise<VercelProjectDomain>           // a 4xx "not verified yet" → getProjectDomain's answer
  getDomainConfig(name: string, projectId: string): Promise<VercelDomainConfig>              // pass projectIdOrName when the SDK's GetDomainConfigRequest has it
  removeProjectDomain(projectId: string, name: string): Promise<void>                        // 404 is success
}
export class DomainInUseError extends Error {}
export function siteDomainsVercel(): SiteDomainVercel // SITES_VERCEL_TOKEN + SITES_VERCEL_TEAM_ID, through Phase 6's request helper, errors as Phase 6's VercelError
```

  Endpoints: `POST /v10/projects/{id}/domains` (`{ name, redirect, redirectStatusCode }`), `GET /v9/projects/{id}/domains/{domain}`, `POST /v9/projects/{id}/domains/{domain}/verify`, `GET /v6/domains/{domain}/config` (pass `projectIdOrName` when the docs list it; it gives the project's own A and CNAME values), `DELETE /v9/projects/{id}/domains/{domain}`, each with `?teamId=`.
- Changes (`reconcile.ts`): the wanted set is `siteHost(name)`, plus, when `PLANS[plan].customDomain`, `customDomain` and its `companionFor` twin. Reconcile never removes them; it adds only the `SITES_DOMAIN` host. After a downgrade both are unwanted and removed, as `applyPlanToSitePublish` also does.
- Produces (`domain-service.ts`):

```ts
export type SiteDomainRow = { vercelProjectId: string | null; status: string; badge: boolean; customDomain: string | null; customDomainStatus: "pending" | "connected" | null }
export interface SiteDomainStore {
  get(projectId: string): Promise<SiteDomainRow | null>
  projectUsingDomain(domain: string): Promise<string | null>
  setDomain(projectId: string, domain: string | null, status: "pending" | "connected" | null): Promise<void>
}
export const dbSiteDomainStore: SiteDomainStore // implemented in lib/publish/site/store.ts, re-exported here
export type SiteDomainDeps = { vercel: SiteDomainVercel; store: SiteDomainStore; sitesDomain: string; now: () => Date }
export type DomainError = "domainLocked" | "domainPublishFirst" | "domainSuspended" | "domainInvalid" | "domainReserved" | "domainInUse"
export function connectSiteDomain(deps, input: { projectId: string; plan: PlanId; input: string }): Promise<SiteDomainState | { error: DomainError }>
export function checkSiteDomain(deps, input: { projectId: string; plan: PlanId }): Promise<SiteDomainState>
export function removeSiteDomain(deps, projectId: string): Promise<void>
export function applyPlanToSitePublish(deps, input: { projectId: string; plan: PlanId }): Promise<{ badge: boolean }>
export function productionDomainDeps(): SiteDomainDeps
```

- Behaviour:
  - **connect:** The checks run in this order:
    1. `!PLANS[plan].customDomain` → `domainLocked`
    2. no row or no `vercelProjectId` → `domainPublishFirst`
    3. `status === "suspended"` → `domainSuspended`
    4. the domain fails `normalizeCustomDomain` → `domainInvalid` or `domainReserved`
    5. `projectUsingDomain` returns another project → `domainInUse`

    If a different domain is already attached, it is removed first (primary and companion). Then the service adds the primary, adds the companion with `redirect`, saves `setDomain(projectId, domain, "pending")`, and returns `checkSiteDomain`. A `DomainInUseError` from Vercel becomes `domainInUse`, and nothing is saved.
  - **check:**
    - No `customDomain` returns `{ state: "none" }`.
    - Otherwise, for the primary and then the companion, it calls `getProjectDomain`. If that returns null, it re-adds the domain (the resume path). If the domain isn't verified, it calls `verifyProjectDomain`, then `getDomainConfig`.
    - The state comes from `domainStatus(primary)`.
    - `records` lists the primary's records, then the companion's with `optional: true`.
    - `url` is `https://<domain>`. `checkedAt` is `now()` as an ISO string.
    - `removeOnNextPublish` is `!PLANS[plan].customDomain`.
    - It saves the status when it changed.
  - **remove:** removes the primary and the companion from Vercel (the companion is derived from the primary's `apexName`), then clears the columns. This is allowed on any plan.
  - **applyPlanToSitePublish:** when `!PLANS[plan].customDomain` and a domain is set, it calls `removeSiteDomain`. It returns `{ badge: PLANS[plan].removeBadge ? row.badge : true }`.

- [ ] **Step 1: Write the failing tests** (a fake `SiteDomainVercel` holding domains per project, with `verified` and `misconfigured` switches, and an in-memory store)

```ts
it("refuses a Free owner without calling Vercel", async () => {
  expect(await connectSiteDomain(deps, { projectId: A, plan: "free", input: "physioclinic.com" })).toEqual({ error: "domainLocked" })
  expect(fake.calls).toEqual([])
})
it("asks to publish first when there's no Vercel project yet", ...)      // { error: "domainPublishFirst" }
it("refuses a suspended site", ...)                                      // { error: "domainSuspended" }
it("adds an unverified apex and its www, and shows the TXT and A records", async () => {
  fake.unverified("physioclinic.com")
  const state = await connectSiteDomain(deps, { projectId: A, plan: "pro", input: "PhysioClinic.com" })
  expect(state).toMatchObject({ state: "pending", domain: "physioclinic.com", companion: "www.physioclinic.com", removeOnNextPublish: false })
  expect(state.records.map((r) => [r.type, r.name, r.optional])).toEqual([["TXT", "_vercel", false], ["A", "@", false], ["CNAME", "www", true]])
  expect(fake.domains(A).find((d) => d.name === "www.physioclinic.com")!.redirect).toBe("physioclinic.com")
  expect(store.rows[A].customDomainStatus).toBe("pending")
})
it("shows Connected once Vercel reports it verified and configured", async () => {
  // after connect: fake.verify("physioclinic.com"); fake.configure("physioclinic.com")
  expect((await checkSiteDomain(deps, { projectId: A, plan: "pro" })).state).toBe("connected")
  expect(store.rows[A].customDomainStatus).toBe("connected")
})
it("connect twice, or after the companion failed once, ends with both domains and no error", ...) // fake.failOnce("addProjectDomain", "www.physioclinic.com"); first call rejects, second resolves pending; fake has exactly 2 domains
it("check re-adds a domain removed in Vercel by hand", ...)
it("replacing a domain removes the old pair first", ...)                // old apex and www gone from fake, new pair present
it("reports domainInUse from another AppxPrompt site or from Vercel, leaving this site's domains alone", ...) // both paths; store and fake unchanged
it("downgrade: the next publish removes the domain and turns the badge back on", async () => {
  store.rows[A] = { ...publishedRow, customDomain: "physioclinic.com", customDomainStatus: "connected", badge: false }
  expect(await applyPlanToSitePublish(deps, { projectId: A, plan: "free" })).toEqual({ badge: true })
  expect(fake.domains(A)).toEqual([]); expect(store.rows[A].customDomain).toBeNull()
})
it("Pro keeps the domain and the owner's badge choice", ...)          // { badge: false }, domains untouched
it("a downgraded site still shows its domain with removeOnNextPublish until then", ...) // checkSiteDomain with plan "free" → removeOnNextPublish: true
```

  In Phase 6's `startSitePublish` test file, add: "a Free owner with a connected domain: both domains are removed before the deployment is created, and the deployed files contain the badge". Use Phase 6's fakes.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/publish/site --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement the Vercel calls, `domain-service.ts`, the reconcile change, and the call in `startSitePublish`** (before it creates the deployment, passing its `badge` to `publishFiles`). It gives the same answer as Phase 6's `row.badge || !PLANS[plan].removeBadge`; use this result in place of that expression.

- [ ] **Step 4: Run tests and types**

Run: `npx vitest run tests/publish/site --configLoader runner`, then `npx tsc --noEmit`
Expected: PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add lib/publish/site tests/publish/site
git commit -m "feat(web): connect, check and remove custom domains; downgrade removes them at the next publish"
```

---

### Task 3: The domain route

**Files:**
- Create: `app/api/projects/[projectId]/publish/site/domain/route.ts`
- Modify: `messages/en.json`, `messages/ar.json` (`errors.domain*`)
- Test: `tests/publish/site/domain-route.test.ts`

**Interfaces:**
- Consumes: `connectSiteDomain`, `checkSiteDomain`, `removeSiteDomain`, `productionDomainDeps` (Task 2); `getCurrentUser`, `getProjectAccess`, `isWebPlatform`, `webProjectsEnabled`, `assertSameOrigin`, `errorResponse`.
- Produces:
  - `GET` returns `200 SiteDomainState`.
  - `PUT { domain: string }` returns `200 SiteDomainState`.
  - `DELETE` returns `200 { state: "none" }`.
  - All three send `cache-control: no-store`. They return 401 `signInRequired` when signed out. They return 404 `projectNotFound` unless the caller owns a `web` project and the flag is on.
  - Errors: `domainLocked` → 403 with `code: "custom-domain"`, the same way `nativePublishLocked` is sent with `"native-publish"` in `app/api/projects/[projectId]/publish/route.ts`. `domainPublishFirst` and `domainSuspended` → 409. `domainInvalid`, `domainReserved` and `domainInUse` → 400. Any other failure → 500 `domainFailed`, logged without the request body.
  - `PUT` and `DELETE` call `assertSameOrigin(request)` first.
- Messages (EN; write the AR equivalents):
  - `domainLocked`: "Your own domain is part of Pro."
  - `domainPublishFirst`: "Publish your site first, then connect your domain."
  - `domainSuspended`: "This site is unavailable, so its domain can't be changed."
  - `domainInvalid`: "That doesn't look like a domain. Type it like physioclinic.com."
  - `domainReserved`: "That address belongs to AppxPrompt or Vercel. Use a domain you own."
  - `domainInUse`: "That domain is already connected to another site."
  - `domainFailed`: "We couldn't reach the domain service. Please try again."

- [ ] **Step 1: Write the failing tests** (in the style of `tests/sandbox/token-route.test.ts`: mock the session, the access check, the i18n server, and `domain-service`)

```ts
it("PUT connects for the owner of a web project", ...)          // connectSiteDomain called with { projectId, plan: "pro", input: "physioclinic.com" }; 200 body is its state
it("PUT answers 403 with code custom-domain for a Free owner", ...) // body.code === "custom-domain"
it.each([["domainInvalid", 400], ["domainInUse", 400], ["domainPublishFirst", 409]])("maps %s to %i", ...)
it("GET checks again", ...)                                       // checkSiteDomain called; cache-control no-store
it("DELETE removes the domain on any plan", ...)
it("refuses a cross-origin PUT", ...)
it.each([["a viewer"], ["a stranger"], ["a mobile project"], ["the flag off"]])("404s %s", ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/publish/site/domain-route.test.ts --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement the route.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` first.

- [ ] **Step 4: Run tests and types**

Run: `npx vitest run tests/publish/site/domain-route.test.ts --configLoader runner`, then `npx tsc --noEmit`
Expected: PASS; no type errors.

- [ ] **Step 5: Commit**

```bash
git add app/api/projects/[projectId]/publish/site/domain messages tests/publish/site/domain-route.test.ts
git commit -m "feat(web): owner-only custom domain route"
```

---

### Task 4: "Your domain" in the website Publish dialog

**Files:**
- Create: `components/workspace/site/site-domain-section.tsx`
- Create: `hooks/use-site-domain.ts`
- Modify: the website Publish dialog from Phase 6 in `components/workspace/site/` (render `<SiteDomainSection>` below the live address)
- Modify: `messages/en.json`, `messages/ar.json` (`publish.site.domain.*`)
- Test: `tests/web-projects/site-domain-view.test.ts`

**Interfaces:**
- Consumes: `SiteDomainState`, `DnsRecord` (Task 1); the route (Task 3); `useUpgradeDialog`.
- Produces:
  - `useSiteDomain(projectId: string, enabled: boolean): { state: SiteDomainState | null; error: string | null; busy: boolean; connect(domain: string): Promise<void>; checkAgain(): Promise<void>; remove(): Promise<void> }`. It GETs once when enabled.
  - `domainView(input: { plan: PlanId; published: boolean; state: SiteDomainState | null }): "locked" | "publish-first" | "form" | "pending" | "connected" | "loading"`, exported from the hook file. It picks `locked` when the plan has no `customDomain` and the state is `none`, so a downgraded owner still sees their domain.
  - `SiteDomainSection({ projectId, plan, published })`:
    - **locked:** one line and an Upgrade button (`openUpgrade("custom-domain")`).
    - **publish-first:** a one-line hint.
    - **form:** a labelled `Input` with `dir="ltr"` and placeholder `physioclinic.com`, plus a Connect button.
    - **pending:** "Add these records where you bought your domain", then a table of the records with columns Type / Name / Value. Each value has a copy button. Optional records go under "Also make www work" (or "Also make the bare domain work"). Below that: a "Check again" button (disabled while checking and for 5 s after), "Last checked {time}", and a note that DNS changes can take up to 48 hours.
    - **connected:** a "Connected" badge, a link to `url`, and a Remove button with a confirm step.
    - When `removeOnNextPublish` is true, an amber notice reads "You're on Free now. Your domain stays until you publish again; publishing then removes it and adds the badge back.", with an Upgrade button.
    - Use AppxPrompt's `components/ui`. Records use `font-mono`. There are no layout jumps between states. All controls work by keyboard.

- [ ] **Step 1: Write the failing test**

```ts
expect(domainView({ plan: "free", published: true, state: { state: "none" } })).toBe("locked")
expect(domainView({ plan: "pro", published: false, state: { state: "none" } })).toBe("publish-first")
expect(domainView({ plan: "pro", published: true, state: { state: "none" } })).toBe("form")
expect(domainView({ plan: "free", published: true, state: connectedState })).toBe("connected") // a downgraded owner still sees the domain
expect(domainView({ plan: "pro", published: true, state: null })).toBe("loading")
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/web-projects/site-domain-view.test.ts --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement the hook, the section and the messages in both languages.**

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`
Expected: PASS, including `no-literal-text`, `logical-classes` and the message-parity checks.

- [ ] **Step 5: Check it by hand** with a Pro test account and a domain you control.
Expected:
- Connecting `example.com` shows TXT (when Vercel asks for it), A and an optional www CNAME.
- After you add them at the registrar, "Check again" turns to Connected, and `https://example.com` serves the site with a valid certificate. `www.` redirects with a 308.
- Downgrading the test account shows the amber notice. Publishing again removes the domain and shows the badge.

- [ ] **Step 6: Commit**

```bash
git add components/workspace/site hooks/use-site-domain.ts messages tests/web-projects/site-domain-view.test.ts
git commit -m "feat(web): Your domain section in the website Publish dialog"
```

---

### Task 5: `exportedSiteFiles`: the owner's Next.js project

**Files:**
- Create: `lib/generated-site/export.ts`
- Create: `tests/generated-site/export-fixtures.ts`
- Test: `tests/generated-site/export.test.ts`

**Interfaces:**
- Consumes: `publishFiles(plan, files, { badge })` and `siteTemplateFiles()` (Phase 6, `lib/generated-site/template-files.ts`); `generatedSiteFiles`, `GENERATED_SITE_PATHS` (Phase 2); `SitePlan`, `pageFilePath`; `projectSlug`, `ExportedFile` from `lib/generated-app/export-project.ts` (imported, not changed); `redactKeys` from `lib/services/key-patterns`.
- Consumes (Phase 3 Task 14, `lib/generated-site/roles.ts`, unchanged): `isSiteServerFile` (`app/api/**` and `server/**`, generated server plumbing included, so a viewer's copy may not build, as the README says) and `siteFilesForRole`, which the Code tab already uses.
- Produces (`export.ts`):
  - `EXPORT_EXCLUDED: (path: string) => boolean`. True for everything Phase 6's `isPublishedPath` already drops (`proxy.ts`, `instrumentation-client.ts`, anything under `appx/`, `.github/`, `.env*`), plus `node_modules/`, `.next/`, `next-env.d.ts`, and the template's own `README.md`. Template-owned production code under `lib/` (`lib/security-headers.ts`, `lib/server-only-stub.ts`, `lib/appx-server/**`) is kept.
  - `EXPORT_SCRIPTS = { dev: "next dev", build: "next build", start: "next start", lint: "biome check", format: "biome check --write", typecheck: "next typegen && tsc --noEmit", test: "vitest run --passWithNoTests" }`. Confirm `next typegen` in `node_modules/next/dist/docs/01-app/03-api-reference/06-cli/next.md`.
  - `EXPORT_CI_PATH = ".github/workflows/ci.yml"`, and `EXPORT_CI_WORKFLOW: string`, adapted from the starter's `.github/workflows/lint.yml` at the commit recorded in `site-template/README.md` (fetch it from GitHub at that commit). The workflow is named `CI` and runs on `push` and `pull_request` on `ubuntu-latest`. Its steps:
    1. `actions/checkout@v4`
    2. `actions/setup-node@v4` with `node-version: 24` and `cache: npm`
    3. `npm ci`
    4. `npx biome check .`
    5. `npx next typegen`
    6. `npx tsc --noEmit`
    7. `npx vitest run --passWithNoTests`
  - `envNamesIn(files: ExportedFile[]): string[]`. It takes every `process.env.NAME` in any file, plus the keys of the `server` and `client` objects in `lib/env.ts` (`/^\s*([A-Z][A-Z0-9_]*)\s*:/gm`). It drops `NODE_ENV` and anything starting with `APPX_` or `NEXT_RUNTIME`, then sorts and dedupes.
  - `exportedSiteFiles(plan: SitePlan, files: SiteFile[]): ExportedFile[]`. In order:
    1. Take `publishFiles(plan, files, { badge: false })` and drop the `EXPORT_EXCLUDED` paths.
    2. Rewrite `package.json`: `name: slug`, `version: "0.1.0"`, `private: true`, `scripts: EXPORT_SCRIPTS`. Copy `dependencies` and `devDependencies` from the template's `package.json` unchanged.
    3. Add `package-lock.json` from the template, with `name` and `packages[""].name` set to the slug.
    4. Add `LICENSE-next-starter.md` and the Biome config (`biome.json` or `biome.jsonc`, whichever the template has) from `siteTemplateFiles()`.
    5. Add `.gitignore`: `node_modules/`, `.next/`, `out/`, `next-env.d.ts`, `*.tsbuildinfo`, `.env*`, `!.env.example`, `.vercel`, `.DS_Store`.
    6. Add `.env.example`. A comment header says to copy it to `.env.local` and fill it in, and never to commit real values. Then one `NAME=` line per `envNamesIn`.
    7. Add `EXPORT_CI_PATH` and `README.md` from `exportReadme(...)`.

    Paths are unique; later entries win.
  - `exportReadme(plan: SitePlan, envNames: string[], opts: { serverIncluded: boolean }): string`. Sections:
    - Name and tagline.
    - "Built with AppxPrompt on [next-starter](https://github.com/Skolaczk/next-starter) by Skolaczk (MIT, see `LICENSE-next-starter.md`)".
    - **Run it:** Node.js 20.9 or newer; `npm install`, `cp .env.example .env.local`, `npm run dev`, then <http://localhost:3000>.
    - **Scripts:** a table of `EXPORT_SCRIPTS`.
    - **What's inside:** the spec §13 folder list.
    - **Environment variables:** each name, with "server-only unless it starts with `NEXT_PUBLIC_`; set the same names in your host's settings". When the list is empty: "This site needs none."
    - **Deploy:** any Next.js host; on Vercel, import the repository and add the variables.
    - **Continuous integration:** what `ci.yml` runs.
    - When `!serverIncluded`: "Server code (`app/api/`, `server/`) is only in the owner's copy, so this copy may not build."

- [ ] **Step 1: Check the Phase 6 base.** Read `lib/publish/site/bundle.ts` and confirm that `publishFiles` returns the complete deployable tree: it includes `package.json`, `next.config.ts`, `tsconfig.json` and `lib/security-headers.ts`, and contains no `appx_preview` or `data-af-source`. **If `publishFiles` returns only the project's own files, stop and report**, because the export needs a single production tree to start from.

- [ ] **Step 2: Write the failing tests**

  `export-fixtures.ts` defines:
  - `EXPORT_PLAN: SitePlan`: "Physio Clinic", pages `/` and `/book`, one `bookings` collection, one server route `{ id: "availability", path: "app/api/availability/route.ts", … }`, and `backend: { apiPath: "/api/apps/p1", authUrl: "https://auth.example", authKey: "pk_live_EXPORTSECRET123", services: [] }`.
  - `EXPORT_FILES: SiteFile[]`: the built pages, `app/api/availability/route.ts`, and `server/availability.ts` reading `env.STRIPE_SECRET_KEY`.
  - `SECRET_VALUES = ["pk_live_EXPORTSECRET123", "sk_live_SHOULDNOTLEAK", "srv_key_SHOULDNOTLEAK"]`.

```ts
const out = exportedSiteFiles(EXPORT_PLAN, EXPORT_FILES)
const paths = out.map((f) => f.path)
it("is the starter project an owner needs", () => {
  for (const p of ["package.json", "package-lock.json", "tsconfig.json", "next.config.ts", "postcss.config.mjs", "components.json", "LICENSE-next-starter.md", ".env.example", ".gitignore", "README.md", ".github/workflows/ci.yml", "app/api/availability/route.ts"])
    expect(paths).toContain(p)
  expect(paths.some((p) => /^biome\.jsonc?$/.test(p))).toBe(true)
  expect(paths.some((p) => p.startsWith("components/ui/"))).toBe(true)        // template-owned kit
  expect(paths.some((p) => p.startsWith("components/sections/"))).toBe(true)  // section library
  for (const f of generatedSiteFiles(EXPORT_PLAN)) expect(paths).toContain(f.path)
})
it("pins package.json to the template's versions", () => {
  const pkg = JSON.parse(file("package.json")), tpl = JSON.parse(readFileSync("site-template/package.json", "utf8"))
  expect(pkg.name).toBe("physio-clinic"); expect(pkg.scripts).toEqual(EXPORT_SCRIPTS)
  expect(pkg.dependencies).toEqual(tpl.dependencies); expect(pkg.devDependencies).toEqual(tpl.devDependencies)
  expect(pkg.dependencies.next).toMatch(/^\d+\.\d+\.\d+$/)
  const lock = JSON.parse(file("package-lock.json")); expect([lock.name, lock.packages[""].name]).toEqual(["physio-clinic", "physio-clinic"])
})
it("has no internal files, stamps, preview gate or badge", () => {
  expect(paths.filter((p) => p === "proxy.ts" || p === "instrumentation-client.ts" || p.startsWith("appx/") || p.startsWith("node_modules/") || p.startsWith(".next/"))).toEqual([])
  expect(paths.filter((p) => p.startsWith(".github/"))).toEqual([EXPORT_CI_PATH])   // the template's own workflows aren't shipped
  expect(paths).toContain("lib/security-headers.ts")                                // next.config.ts imports it
  for (const f of out) for (const s of ["data-af-source", "appx_preview", "APPX_PREVIEW_SECRET", "x-appxprompt-internal", "appx-enter", "Made with AppxPrompt"]) expect(f.content).not.toContain(s)
  for (const f of out) expect(f.content).not.toMatch(/from ["'](@\/|\.{1,2}\/)+appx\//)
})
it("never contains a credential value", () => {
  for (const f of out) for (const v of SECRET_VALUES) expect(f.content).not.toContain(v)
  for (const f of out.filter((f) => !f.path.endsWith(".lock") && f.path !== "package-lock.json")) expect(redactKeys(f.content).text).toBe(f.content)
})
it("lists env names in .env.example with no values", () => {
  const lines = file(".env.example").split("\n").filter((l) => l && !l.startsWith("#"))
  expect(lines.every((l) => /^[A-Z][A-Z0-9_]*=$/.test(l))).toBe(true)
  expect(lines).toContain("STRIPE_SECRET_KEY=")
  expect(lines.some((l) => l.startsWith("APPX_"))).toBe(false)
})
it("README credits the starter and explains running and env vars", () => {
  expect(file("README.md")).toContain("https://github.com/Skolaczk/next-starter")
  expect(file("README.md")).toContain("npm run dev"); expect(file("README.md")).toContain("STRIPE_SECRET_KEY")
})
it("CI runs biome, types and vitest", () => {
  for (const s of ["npx biome check", "npx tsc --noEmit", "npx vitest run"]) expect(file(".github/workflows/ci.yml")).toContain(s)
})
it("a viewer's copy has no server code", () => {
  expect(siteFilesForRole(EXPORT_FILES, "viewer").some((f) => isSiteServerFile(f.path))).toBe(false)
})
```

- [ ] **Step 3: Run to verify they fail**

Run: `npx vitest run tests/generated-site/export.test.ts --configLoader runner`
Expected: FAIL.

- [ ] **Step 4: Implement `export.ts`.** Serialise JSON with 2 spaces and a trailing newline, as `lib/generated-app/export-project.ts` does. Production template code already lives under `site-template/lib/` by contract; if the "no import from `appx/`" assertion still fails, move the offending module to `site-template/lib/` (and `TEMPLATE_OWNED`) and update its importers. Behaviour must not change. Note any move in the roadmap.

- [ ] **Step 5: Run tests and types**

Run: `npx vitest run tests/generated-site --configLoader runner`, then `npx tsc --noEmit`
Expected: PASS; no type errors.

- [ ] **Step 6: Commit**

```bash
git add lib/generated-site lib/publish/site/bundle.ts tests/generated-site
git commit -m "feat(web): export a website as the owner's Next.js project"
```

---

### Task 6: Download a website as a ZIP

**Files:**
- Create: `lib/generated-site/load-export.ts`
- Modify: `app/api/projects/[projectId]/export/route.ts` (one branch by platform; remove the `mobileOnly` call)
- Modify: `components/workspace/download-dialog.tsx` (optional `kind` prop)
- Create: `components/workspace/site/site-export-menu.tsx`
- Modify: `components/workspace/site/site-workspace.tsx` (passes `SiteExportMenu` as `SiteWorkspaceHeader`'s `actions.export`, which enables the Export button Phase 3 rendered as "Coming soon for websites", for owners and viewers alike)
- Modify: `app/workspace/[projectId]/page.tsx` (web branch only: pass `githubConnectResult` to `SiteWorkspace`)
- Modify: `tests/web-projects/guard.test.ts` (`export` leaves `MOBILE_ONLY_ROUTES` in this task; `github` leaves it in Task 7)
- Modify: `messages/en.json`, `messages/ar.json` (`download.site.*`)
- Test: `tests/generated-site/load-export.test.ts`

**Interfaces:**
- Consumes: `exportedSiteFiles` (Task 5), `siteFilesForRole` (Phase 3); `listSiteFiles`; `mergeSiteFiles`, `projectSiteServerFiles` (Phase 7); `site_pages` (Phase 3); `ExportUnavailableError`, `LoadedExport` from `lib/project-access.ts`; `activeBuild`, `getRun`.
- Produces:
  - `loadSiteExport(project: Project, options: { includeServer: boolean }, deps?: SiteExportDeps): Promise<LoadedExport>`.
    - It throws `ExportUnavailableError("exportBusy")` under the same conditions as `loadProjectExport`.
    - It throws `ExportUnavailableError("exportEmpty")` when no page has code.
    - `name` is `plan.siteName || project.title`. `slug` is `projectSlug(name)`.
    - `stored` is `mergeSiteFiles(await listFiles(id), await serverFiles(id, plan))`, the same merge the preview and publishing use (Phase 7's `projectSiteServerFiles` adds `lib/env.ts` with the credential names and the `server_routes` code).
    - `files` is `exportedSiteFiles(plan, siteFilesForRole(stored, includeServer ? "owner" : "viewer"))`.
    - `screenNames` maps `pageFilePath(page)` to the page name.
    - `SiteExportDeps = { listFiles, serverFiles, listPages, isBusy }` defaults to the DB and `projectSiteServerFiles`.
  - The export route: `const loaded = isWebPlatform(access.project.platform) ? await loadSiteExport(...) : await loadProjectExport(...)`, with the same arguments. Nothing else in the route changes.
  - `DownloadDialog` gains `kind?: "app" | "site"` (default `"app"`, which renders exactly as today). For `"site"`:
    - the description is `download.site.description`: "The complete Next.js project, ready to run on your computer."
    - the commands are `npm install` / `cp .env.example .env.local` / `npm run dev`
    - `download.site.open`: "Then open localhost:3000. The README explains the environment variables."
  - `SiteExportMenu({ project, githubConnectResult, beforeExport })` is a dropdown with "Download as ZIP" and "Push to GitHub". It opens `DownloadDialog kind="site"` and `GitHubDialog`, and opens the GitHub dialog by itself when `githubConnectResult` is set, as `workspace-layout.tsx` does. Pass the same save-pending-edits function the website's Publish button calls as `beforeExport`. Viewers see only Download.

- [ ] **Step 1: Write the failing tests**

```ts
it("gives the owner server code and a viewer none", ...)          // includeServer true → paths contain app/api/availability/route.ts; false → none match isSiteServerFile
it("names pages for commit messages", ...)                       // screenNames["app/(marketing)/page.tsx"] === "Home"
it("refuses while building, and when no page has code", ...)    // rejects ExportUnavailableError with key exportBusy / exportEmpty
// guard.test.ts: MOBILE_ONLY_ROUTES no longer lists export; add:
it("the export route branches to loadSiteExport", () => expect(readFileSync(EXPORT_ROUTE, "utf8")).toMatch(/isWebPlatform\([\s\S]*loadSiteExport/))
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/generated-site/load-export.test.ts tests/web-projects --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` (export route) and `.../page.md` (workspace page) first.

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`
Expected: PASS, with `tests/mobile-guard` unchanged.

- [ ] **Step 5: Commit**

```bash
git add lib/generated-site/load-export.ts app/api/projects/[projectId]/export components/workspace app/workspace messages tests
git commit -m "feat(web): download a website as a ZIP"
```

---

### Task 7: Push a website to GitHub

**Files:**
- Modify: `lib/github/push.ts` (`PushInput.kind`)
- Create: `lib/generated-site/commit-labels.ts`
- Create: `lib/github/site-push.ts`
- Modify: `lib/github/client.ts` (scope parameter, `grantedScopes`)
- Modify: `lib/github/projects.ts` (`pushProject`: one branch by platform)
- Modify: `app/api/projects/[projectId]/github/connect/route.ts` (scope for web projects)
- Modify: `app/api/projects/[projectId]/github/route.ts` (remove the `mobileOnly` call), `tests/web-projects/guard.test.ts` (`github` leaves `MOBILE_ONLY_ROUTES` in this task)
- Modify: `lib/github-protocol.ts` (`GitHubPushResult.workflowSkipped?: boolean`)
- Modify: `components/workspace/github-dialog.tsx` (`DoneView` notice)
- Modify: `messages/en.json`, `messages/ar.json` (`github.done.workflowSkipped`, `github.done.reconnect`)
- Test: `tests/github/site-push.test.ts`

**Interfaces:**
- Produces (`client.ts`):
  - `SITE_OAUTH_SCOPE = "repo workflow"`.
  - `githubAuthorizeUrl(redirectUri, state, scope = OAUTH_SCOPE)`. The default keeps mobile exactly as it is.
  - `GitHubClient.grantedScopes(): Promise<string[]>`. It calls `GET /user` and reads `x-oauth-scopes`, split on `,` and trimmed. A 401 throws `GitHubError("githubReauth", 401, "reauth")`, the same as `request`.
- Produces (`commit-labels.ts`):
  - `siteFileLabel(path: string, pageNames: Record<string, string>): string | null`:

    | Path | Label |
    |---|---|
    | a key in `pageNames` | "`<name>` page" |
    | `app/api/**/route.ts` | "`<route path>` server function" |
    | `server/*` | "server code" |
    | `components/ui/*` | "UI kit" |
    | `components/sections/*` | "sections" |
    | `components/<feature>/<name>.tsx` | "`<name>` component" (via `componentLabel`) |
    | `app/layout.tsx`, `app/(marketing\|app\|admin)/layout.tsx`, `lib/site-config.ts` | "site shell" |
    | `app/globals.css`, `lib/fonts.ts` | "theme" |
    | `lib/backend/*` | "backend setup" |
    | `lib/schemas/*` | "data schemas" |
    | anything else | `null` |

  - `siteFirstCommitMessage(name: string, fileCount: number): string`: "Add {name} Next.js website\n\n{n} files: the pages, components, theme, backend setup, and project configuration.\n\nPushed from AppxPrompt."
- Produces (`push.ts`): `PushInput.kind?: "app" | "site"` (default `"app"`). Inside `pushFiles`, one choice picks `fileLabel` or `siteFileLabel` (in `updateCommitMessage`, via a parameter defaulting to `fileLabel`) and `firstCommitMessage` or `siteFirstCommitMessage`. The mobile output is unchanged.
- Produces (`site-push.ts`): `prepareSitePush(files: ExportedFile[], previous: PushedFiles | null, scopes: string[]): { files: ExportedFile[]; previous: PushedFiles | null; workflowSkipped: boolean }`. Without `workflow` in `scopes`, it drops `EXPORT_CI_PATH` from both `files` and `previous`, so the file is neither added nor removed.
- `pushProject`, for a web project only: `loadSiteExport(project, { includeServer: true })`, then `prepareSitePush(..., await github.grantedScopes())`, then `pushFiles(..., { kind: "site" })`, and returns `{ ...result, workflowSkipped }`. Mobile keeps today's lines.
- The connect route passes `SITE_OAUTH_SCOPE` when `isWebPlatform(access.project.platform)`.
- `DoneView`: when `result.workflowSkipped`, it shows `github.done.workflowSkipped` ("Pushed without the CI workflow, because GitHub needs extra permission for workflow files.") and a "Reconnect GitHub" link to `/api/projects/${projectId}/github/connect`. `DoneView` gains a `projectId` prop.

- [ ] **Step 1: Write the failing tests**

```ts
expect(githubAuthorizeUrl("https://x/cb", "s").searchParams.get("scope")).toBe("repo")          // mobile unchanged
expect(githubAuthorizeUrl("https://x/cb", "s", SITE_OAUTH_SCOPE).searchParams.get("scope")).toBe("repo workflow")
const skipped = prepareSitePush(files, { [EXPORT_CI_PATH]: "abc", "README.md": "def" }, ["repo"])
expect(skipped.workflowSkipped).toBe(true)
expect(skipped.files.some((f) => f.path === EXPORT_CI_PATH)).toBe(false)
expect(skipped.previous).toEqual({ "README.md": "def" })
expect(prepareSitePush(files, null, ["repo", "workflow"])).toEqual({ files, previous: null, workflowSkipped: false })
expect(siteFileLabel("app/(marketing)/page.tsx", { "app/(marketing)/page.tsx": "Home" })).toBe("Home page")
expect(siteFileLabel("app/api/availability/route.ts", {})).toBe("/api/availability server function")
expect(siteFileLabel("package.json", {})).toBeNull()
// pushFiles with a fake GitHubClient on an empty repository:
it("a site's first commit says Next.js website", ...)            // kind "site" → commit message starts "Add Physio Clinic Next.js website"
it("an app's first commit is unchanged", ...)                     // no kind → "Add Habit Tracker Expo project"
it("a site's update commit names pages", ...)                     // updated page file → subject "Update Home page"
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/github --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route.md` before editing the two routes.

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`
Expected: PASS, with `tests/mobile-guard` unchanged.

- [ ] **Step 5: Check by hand.**
  - Push a website to a new private repository using a connection made from a mobile project (`repo` only). Expected: the push succeeds and the notice appears.
  - Reconnect, then push again. Expected: the new branch adds `.github/workflows/ci.yml`, and the workflow runs green on GitHub.
  - Push a mobile project. Expected: the commit message and files are the same as before.

- [ ] **Step 6: Commit**

```bash
git add lib/github lib/generated-site/commit-labels.ts lib/github-protocol.ts app/api/projects/[projectId]/github components/workspace/github-dialog.tsx messages tests/github tests/web-projects/guard.test.ts
git commit -m "feat(web): push a website to GitHub, with CI when GitHub allows workflow files"
```

---

### Task 8: Prove an exported site installs, builds and passes its own checks

**Files:**
- Create: `scripts/check-site-export.mjs`
- Create: `tests/generated-site/write-sample-export.test.ts`

**Interfaces:**
- Produces (`write-sample-export.test.ts`): `it.skipIf(!process.env.SITE_EXPORT_DIR)("writes the sample export", ...)`. It writes `exportedSiteFiles(EXPORT_PLAN, EXPORT_FILES)` (Task 5 fixtures) under `$SITE_EXPORT_DIR`. In a normal `npm test` it does nothing.
- Produces (`check-site-export.mjs`): `node scripts/check-site-export.mjs <dir>`.
  1. It writes `.env.local` with `NAME=placeholder` for each name in `.env.example`.
  2. It runs `npm install`, `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` in `<dir>`. A failing command stops the script and its output is printed.
  3. It starts `npm run start -- -p 3210`, waits for `GET /` to return 200, prints the status of `/` and `/book`, and stops the server.

  Each step prints a pass or fail line. The script exits non-zero on the first failure.

- [ ] **Step 1: Write both files.**

- [ ] **Step 2: Run on the sample**

Run (PowerShell): `$env:SITE_EXPORT_DIR="$env:TEMP\opencode\site-export"; npx vitest run tests/generated-site/write-sample-export.test.ts --configLoader runner; node scripts/check-site-export.mjs $env:TEMP\opencode\site-export`
Expected: every step passes, and `/` and `/book` return 200.

- [ ] **Step 3: Run on a real project.** In dev, build a website with the agent (at least 3 pages, a booking server route, CloudHike connected), download its ZIP from the workspace, unzip it, and run `node scripts/check-site-export.mjs <unzipped folder>`.
Expected: every step passes. Also `npm run dev` serves the home page. Search the folder for each connected credential's value, the server key and the CloudHike auth key: no matches.

- [ ] **Step 4: Run** `npm test`
Expected: PASS, with the sample writer skipped.

- [ ] **Step 5: Commit**

```bash
git add scripts/check-site-export.mjs tests/generated-site/write-sample-export.test.ts
git commit -m "test(web): script that installs, checks and builds an exported website"
```

---

### Task 9: Home page cards show the published site or the page wireframes

Spec §5: "home page cards, public visitors and shared viewers never start a VM. Cards show the published site in a non-interactive frame if there is one, otherwise the page wireframes." Phase 3 added `ProjectSummary.platform`, the "Website" label and a placeholder `SiteCardFrame`; this task finishes the card.

**Files:**
- Modify: `lib/projects.ts` (`ProjectSummary.site`), `lib/project-summaries.ts` (web rows only), `lib/publish/site/store.ts` (`liveUrls(projectIds)`, the read the summaries use)
- Modify: `components/home/site-card-frame.tsx` (Phase 3's)
- Create: `lib/site-card.ts`
- Modify: `messages/en.json`, `messages/ar.json` (`projects.card.siteFrameTitle`: "{name} website" / "موقع {name}")
- Test: `tests/web-projects/site-card.test.ts`

**Interfaces:**
- Consumes: `PageWireframe` (Phase 3 Task 15), `isWebPlatform`, `site_publishes` through Phase 6's store.
- Produces:
  - `ProjectSummary.site?: { liveUrl: string | null; pages: { name: string; kind: PageKind }[] }` — set only for web projects. `liveUrl` is `site_publishes.live_url` unless the row is `suspended`; `pages` come from `projects.plan->'pages'` (first 4).
  - `siteCardView(site: ProjectSummary["site"]): { kind: "live"; url: string } | { kind: "wireframes"; pages: { name: string; kind: PageKind }[] } | { kind: "empty" }` in `lib/site-card.ts` (pure).
  - `SiteCardFrame({ project })`:
    - **live:** an `<iframe src={url} sandbox="" tabIndex={-1} aria-hidden inert loading="lazy" referrerPolicy="no-referrer" title={t("siteFrameTitle")}>` at `DEVICE_WIDTHS.desktop`, scaled to the card, `pointer-events-none`. The live site's CSP `frame-ancestors` already allows AppxPrompt's origin (Phase 2). An empty `sandbox` means no scripts, so nothing in the frame can act.
    - **wireframes:** up to four `PageWireframe`s in a small grid, by page kind.
    - **empty:** Phase 3's initials and `noSitePreview`.
  - The card never calls `site-preview`, never renders a preview URL, and never imports `useSitePreview`. Public and shared cards use the same rules, since a live URL is public anyway.

- [ ] **Step 1: Write the failing tests**

```ts
expect(siteCardView({ liveUrl: "https://physio-clinic-x7k2.appxprompt.com", pages })).toEqual({ kind: "live", url: "https://physio-clinic-x7k2.appxprompt.com" })
expect(siteCardView({ liveUrl: null, pages })).toEqual({ kind: "wireframes", pages })
expect(siteCardView({ liveUrl: null, pages: [] })).toEqual({ kind: "empty" })
expect(siteCardView(undefined)).toEqual({ kind: "empty" })
expect(toProjectSummary({ ...row, platform: "web", liveUrl: null, sitePages: pages }, "owner", null).site).toEqual({ liveUrl: null, pages })
expect(toProjectSummary({ ...row, platform: "ios" }, "owner", null).site).toBeUndefined()
const frame = readFileSync("components/home/site-card-frame.tsx", "utf8")
expect(frame).not.toMatch(/site-preview|useSitePreview|vercel\.run/)     // never starts a VM
expect(frame).toMatch(/sandbox=""/)
// a suspended site's card shows wireframes: liveUrls() omits suspended rows
```

- [ ] **Step 2: Run to verify they fail** — `npx vitest run tests/web-projects/site-card.test.ts --configLoader runner` → FAIL.
- [ ] **Step 3: Implement the summary columns, the view helper, the frame and the message.**
- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test` → PASS, mobile cards unchanged.
- [ ] **Step 5: Check by hand.** With a published and an unpublished website and a mobile project on the home page: the published card shows the live site, scaled and inert; the unpublished one shows its pages' wireframes; the Vercel dashboard shows no new sandbox; the mobile card is as before.
- [ ] **Step 6: Commit**

```bash
git add lib/projects.ts lib/project-summaries.ts lib/publish/site/store.ts lib/site-card.ts components/home/site-card-frame.tsx messages tests/web-projects
git commit -m "feat(web): website cards show the live site or page wireframes, never a VM"
```

---

### Task 10: The home page speaks to website builders

**Files:**
- Modify: `app/page.tsx`, `app/layout.tsx` (`generateMetadata`)
- Modify: `components/home/prompt-composer.tsx`
- Modify: `components/home/templates-section.tsx` (website templates, Mobile apps / Websites switch)
- Modify: `lib/home-data.ts`
- Modify: `messages/en.json`, `messages/ar.json` (`home`, `meta.home`, `composer`, `quickPrompts`, `templates.kind`, `templates.pagesLabel`, `templates.web.*`)
- Test: `tests/home/composer-kind.test.ts`

> **Scheduling (ruling 2026-12-05):** this task depends only on Phase 1's platform helpers and the flag, so it runs **right after Phase 3** (when websites can actually be built from a prompt), not at the end of Phase 8. Its tests and copy are unchanged by the move.

**Interfaces:**
- Consumes: `webProjectsEnabled()`, `isWebPlatform`, `composerPlatforms` (Phase 1).
- Produces (`lib/home-data.ts`):
  - `WEB_QUICK_PROMPTS`: `[{ id: "saas-landing", emoji: "🚀" }, { id: "tutoring-centre", emoji: "📚" }, { id: "event-venue", emoji: "🎉" }, { id: "cleaning-service", emoji: "🧽" }, { id: "dental-clinic", emoji: "🦷" }, { id: "coffee-shop", emoji: "☕" }] as const` (spec §2: different ideas from the templates)
  - `quickPromptsFor(platform: ProjectPlatform)`: `WEB_QUICK_PROMPTS` for `web`, `QUICK_PROMPTS` otherwise.
  - `WEB_TEMPLATES`: `[{ id: "physio-clinic", emoji: "🩺" }, { id: "tech-consultancy", emoji: "🤖" }, { id: "restaurant", emoji: "🍽️" }, { id: "law-firm", emoji: "⚖️" }, { id: "salon-spa", emoji: "💇" }, { id: "fitness-studio", emoji: "🧘" }, { id: "real-estate", emoji: "🏡" }, { id: "photographer", emoji: "📷" }] as const` (spec §2)
  - `templatesFor(platform: ProjectPlatform)`: `WEB_TEMPLATES` for `web`, `TEMPLATES` otherwise.
  - `UsePromptDetail = string | { prompt: string; platform?: ProjectPlatform }` for `USE_PROMPT_EVENT`; a plain string keeps today's behaviour.
- Templates section (`components/home/templates-section.tsx`, only changed when `webProjects` is true; with it false it renders exactly as today):
  - A **Mobile apps / Websites** segmented control (`role="radiogroup"`, `templates.kind.label`) above the cards. It follows the composer's type: the composer sends `appxprompt:composer-kind` events on change and the section listens, and choosing a kind in the section sends the same event back so the composer switches too.
  - Website cards use the same card markup as mobile cards, with `templates.web.<id>.{name, category, description, pages[], prompt}`; the chip list is labelled `templates.pagesLabel` ("Pages" / "الصفحات").
  - "Use this template" on a website card dispatches `USE_PROMPT_EVENT` with `{ prompt, platform: "web" }`; the composer fills the prompt and switches to Website. Mobile cards keep dispatching a plain string.
  - Copy: the spec §2 list (names, categories, pages); each prompt is a detailed paragraph naming the business, every page and what it contains, the key features (booking, orders, enquiry forms, galleries) and the feel (which guides the design direction), in the same style as the mobile template prompts. Arabic versions are written natively, not literally translated, with Arabic page names.
- Composer (only when `webProjects` is true; with it false the composer renders exactly as today):
  - A segmented control (`role="radiogroup"`, label `composer.kind.label`) is first in the toolbar, with **Mobile app** (`SmartphoneIcon`) and **Website** (`GlobeIcon`). Choosing Website sets `platform = "web"`. Choosing Mobile app restores the last mobile choice (default `ios-android`).
  - The existing platform dropdown shows only while Mobile app is chosen, and lists only the three mobile options.
  - With `web` chosen, the label, placeholder and generate label switch to `composer.labelWeb`, `composer.placeholderWeb` and `composer.generateWeb`.
  - The chips come from `quickPromptsFor(platform)`.
  - A draft restored after sign-in keeps its type.
- `app/page.tsx` and `app/layout.tsx` use the `*Web` keys when `webProjectsEnabled()`.

Copy (EN / AR). The owner reviews it. Write equivalent Arabic prompts for the chips.

| Key | EN | AR |
|---|---|---|
| `home.taglineWeb` | AI agent for apps and websites | وكيل ذكاء اصطناعي للتطبيقات والمواقع |
| `home.heroTitleWeb` | Turn your idea into an `<highlight>`app or website`</highlight>` | حوّل فكرتك إلى `<highlight>`تطبيق أو موقع ويب`</highlight>` |
| `home.heroSubtitleWeb` | Describe what you want to build. AppxPrompt designs it, writes the code, and gets your iOS and Android app or your business website ready to launch. | صف ما تريد بناءه. يصمّمه AppxPrompt ويكتب الشيفرة، ويجهّز تطبيقك لـ iOS وAndroid أو موقع عملك للإطلاق. |
| `meta.home.titleWeb` / `descriptionWeb` | AppxPrompt — Build mobile apps and websites with AI / Describe your idea and AppxPrompt's AI agent builds your iOS and Android app or a website for your business, and hosts it for you. | equivalent |
| `composer.kind.label` / `.app` / `.web` | What are you building? / Mobile app / Website | ماذا تبني؟ / تطبيق جوال / موقع ويب |
| `composer.labelWeb` | Describe the website you want to build | صف الموقع الذي تريد بناءه |
| `composer.placeholderWeb` | Describe your website… e.g. A site for my physiotherapy clinic with online booking | صف موقعك… مثلًا: موقع لعيادة العلاج الطبيعي مع حجز عبر الإنترنت |
| `composer.generateWeb` | Generate website | أنشئ الموقع |
| `quickPrompts.saas-landing` | SaaS landing page — "A landing page for a scheduling app with features, pricing plans, FAQs, and a waitlist sign-up." | صفحة هبوط لمنتج SaaS |
| `quickPrompts.tutoring-centre` | Tutoring centre — "A website for a tutoring centre with subjects, tutors, prices, and a form to book a free trial lesson." | مركز دروس خصوصية |
| `quickPrompts.event-venue` | Event venue — "A website for a wedding and events venue with spaces, packages, a gallery, and an enquiry form with the event date." | قاعة مناسبات |
| `quickPrompts.cleaning-service` | Home cleaning service — "A website for a home cleaning company with services, prices by home size, and online booking of a cleaning slot." | خدمة تنظيف منازل |
| `quickPrompts.dental-clinic` | Dental clinic — "A website for a family dental clinic with treatments, the dentists, opening hours, and online appointment requests." | عيادة أسنان |
| `quickPrompts.coffee-shop` | Coffee shop — "A website for a specialty coffee shop with the menu, the story of our beans, opening hours, and a map." | مقهى |

- [ ] **Step 1: Write the failing test**

```ts
expect(quickPromptsFor("web").map((p) => p.id)).toEqual(["saas-landing", "tutoring-centre", "event-venue", "cleaning-service", "dental-clinic", "coffee-shop"])
expect(quickPromptsFor("ios")).toBe(QUICK_PROMPTS)
expect(templatesFor("web").map((t) => t.id)).toEqual(["physio-clinic", "tech-consultancy", "restaurant", "law-firm", "salon-spa", "fitness-studio", "real-estate", "photographer"])
expect(templatesFor("android")).toBe(TEMPLATES)
// chips and templates don't repeat each other
expect(WEB_QUICK_PROMPTS.map((p) => p.id).filter((id) => WEB_TEMPLATES.some((t) => t.id === id))).toEqual([])
it.each(["en", "ar"])("%s has a label and prompt for every website chip", (locale) => {
  const messages = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"))
  for (const { id } of WEB_QUICK_PROMPTS) expect(messages.quickPrompts[id]).toEqual({ label: expect.any(String), prompt: expect.any(String) })
})
it.each(["en", "ar"])("%s has a complete card for every website template", (locale) => {
  const messages = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"))
  for (const { id } of WEB_TEMPLATES) {
    const card = messages.templates.web[id]
    expect(card).toEqual({ name: expect.any(String), category: expect.any(String), description: expect.any(String), pages: expect.any(Array), prompt: expect.any(String) })
    expect(card.pages.length).toBeGreaterThanOrEqual(4)
    expect(card.prompt.length).toBeGreaterThan(200) // detailed, like the mobile templates
  }
})
// the composer reads both detail shapes
expect(readUsePromptDetail("A recipe app")).toEqual({ prompt: "A recipe app" })
expect(readUsePromptDetail({ prompt: "A clinic site", platform: "web" })).toEqual({ prompt: "A clinic site", platform: "web" })
expect(readUsePromptDetail({ prompt: "x", platform: "web" }, { webEnabled: false })).toEqual({ prompt: "x" }) // flag off: platform ignored
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/home --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/page.md`, `layout.md` and `04-functions/generate-metadata.md` first.

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`
Expected: PASS, including the i18n checks.

- [ ] **Step 5: Check by hand.**
  - With `WEB_PROJECTS=1`, in English and Arabic: the hero reads "app or website", the Website choice is visible without opening anything, the chips switch when you change type, and a website chip fills the composer.
  - The templates section switches between Mobile apps and Websites with the composer (both ways); "Use this template" on a website card fills the composer and switches it to Website; the website cards look like the mobile ones and list pages.
  - Keyboard: Tab reaches the control, and the arrow keys switch type.
  - With the flag off, the home page looks as it did before.

- [ ] **Step 6: Commit**

```bash
git add app/page.tsx app/layout.tsx components/home/prompt-composer.tsx lib/home-data.ts messages tests/home
git commit -m "feat(web): home page hero, type toggle and suggestions for websites"
```

---

### Task 11: Pricing and upgrade copy for websites

**Files:**
- Create: `lib/pricing-features.ts`
- Modify: `app/pricing/page.tsx`, `components/billing/pricing-plans.tsx`, `components/billing/upgrade-dialog.tsx`, `app/layout.tsx` (pass `webProjects` to `UpgradeDialogProvider`)
- Modify: `messages/en.json`, `messages/ar.json` (`pricing`, `upgrade`, `meta.pricing`)
- Test: `tests/billing/pricing-features.test.ts`

**Interfaces:**
- Produces:
  - `pricingFeatureIds(webProjects: boolean)` in `lib/pricing-features.ts`, used by `pricing-plans.tsx`. Without the flag it returns today's `["credits", "build", "projects", "screens", "web", "stores"]`. With the flag it returns `["credits", "build", "projects", "screens", "websites", "domain", "web", "stores"]`.
  - `PricingPlans({ checkout, webProjects })`.
  - `UpgradeDialogProvider({ children, webProjects })`.
  - The pricing page adds the `domain` question when the flag is on.
- Copy (EN; write the AR equivalents, using `{count, number, integer}` in Arabic counts):

| Key | EN |
|---|---|
| `pricing.titleWeb` | Simple pricing for building apps and websites |
| `pricing.subtitleWeb` | Start free, and upgrade for the app stores, your own domain, and more. |
| `pricing.features.screensWeb` | Up to {count, plural, one {# screen or page} other {# screens or pages}} per project |
| `pricing.features.websites.free` / `.pro` | Websites hosted at yourname.appxprompt.com, with a small AppxPrompt badge / Websites hosted for you, badge optional |
| `pricing.features.domain.pro` / `.free` | Your own domain for websites / No custom domain |
| `pricing.questions.domain` | Q "Can I use my own domain for a website?" A "On Pro, yes. Add it in the Publish dialog and we'll show the DNS records to create. If you move to Free, it stays connected until you next publish." |
| `upgrade.custom-domain` (Task 1) | title "Use your own domain with Pro" / description "Pro websites can live at a domain you own, like physioclinic.com, without the AppxPrompt badge. On Free, your site stays online at its appxprompt.com address." |
| `upgrade.highlightDomain` | Your own domain for websites, badge optional |
| `upgrade.screens.titleWeb` / `.descriptionWeb` | This project needs more screens or pages / The Free plan allows {free, plural, one {# screen or page} other {# screens or pages}} per project. Join Pro to build up to {pro, number, integer}. |

  When the flag is on: the "screens" feature row and the `screens` upgrade reason use the `*Web` variants, and `upgrade.highlightDomain` is added to the upgrade highlights.

- [ ] **Step 1: Write the failing test**

```ts
expect(pricingFeatureIds(false)).toEqual(["credits", "build", "projects", "screens", "web", "stores"])
expect(pricingFeatureIds(true)).toEqual(["credits", "build", "projects", "screens", "websites", "domain", "web", "stores"])
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/billing/pricing-features.test.ts --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/page.md` and `layout.md` first. `featureValue` returns `false` for `domain` on Free, so the existing "minus" row renders, using `pricing.features.domain.free` as its text. Today's fallback is `stores.free` for every false row, so key the fallback by feature id.

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/pricing app/layout.tsx components/billing lib/pricing-features.ts messages tests/billing
git commit -m "feat(web): pricing and upgrade copy for websites and custom domains"
```

---

### Task 12: Docs, README and roadmap

**Files:**
- Create: `lib/docs-sections.ts` (`docSectionIds`)
- Modify: `app/docs/page.tsx`, `messages/en.json`, `messages/ar.json` (`docs.websites.*`, `docs.domains.*`, `docs.export.item3`, `meta.docs.descriptionWeb`, `docs.credits.table.domain`)
- Modify: `README.md`
- Modify: `docs/app-builder-roadmap.md`

**Interfaces:**
- The docs page takes `SECTION_IDS` from `docSectionIds(webProjects: boolean)`. Without the flag it returns today's list. With the flag, `websites` comes right after `getting-started` and `domains` right after `publish`. Content:
  - **websites:** choosing Website, the page plan, the browser-frame preview at Desktop / Tablet / Phone, editing, publishing to `name.appxprompt.com`, the badge, and the daily preview time.
  - **domains:** Pro only. Add the domain in Publish. The table of records. The TXT record when asked. Check again. Up to 48 hours. Apex and www. What a downgrade does.
  - **export.item3:** a website downloads as a Next.js project (`npm install`, `.env.example`, `npm run dev`) with CI on GitHub.
  - The credits table gets a "Custom domain for websites" row (No / Yes).
- README:
  - **Features:** website bullets (build and host websites; custom domains on Pro; own the code).
  - **Tech stack:** rows for generated sites (Next.js 16, Tailwind 4, shadcn/ui, Biome, Vitest, on [next-starter](https://github.com/Skolaczk/next-starter)) and for hosting (Vercel).
  - **Plans:** rows for pages, badge and custom domain.
  - **Environment variables:** a "Websites" table listing every variable in the Task 13 checklist.
  - **Project structure:** lines for `lib/generated-site/`, `lib/site-sandbox/`, `lib/publish/site/` and `site-template/`.
  - **Deploying websites:** the migration order (Task 13).
- Roadmap: a "Custom domains, export and launch (phase 8)" section covering the domain flow and its apex/www rule, the downgrade rule, the export's contents and CI-scope behaviour, the launch date and limits, and any `appx/` module moved in Task 5. Update "Remaining".

- [ ] **Step 1: Write the failing test** in `tests/i18n/docs-sections.test.ts`: `docSectionIds(false)` equals today's 12 ids, and `docSectionIds(true)` contains `websites` at index 1 and `domains` immediately after `publish`.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/i18n/docs-sections.test.ts --configLoader runner`
Expected: FAIL.

- [ ] **Step 3: Implement.** Read `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/page.md` first.

- [ ] **Step 4: Run** `npx tsc --noEmit` and `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/docs lib/docs-sections.ts messages README.md docs/app-builder-roadmap.md tests/i18n/docs-sections.test.ts
git commit -m "docs(web): website docs, README and roadmap"
```

---

### Task 13: Launch checklist, then websites for everyone

**Files:**
- Create: `docs/website-launch-checklist.md`
- Modify: `docs/app-builder-roadmap.md` (record the launch)

**Interfaces:** none (operations). Each checklist line has a check that proves it is done.

- [ ] **Step 1: Write `docs/website-launch-checklist.md`** with these items in this order:
  1. **Migrations.** Apply every `drizzle/*.sql` from `0021` upward, in numeric order, to production **before** deploying the code. Confirm the order against `drizzle/meta/_journal.json`. Check: `select unnest(enum_range(null::project_platform))` includes `web`, and the `site_files`, `site_sandboxes`, `site_preview_usage`, `site_pages` and `site_publishes` tables exist.
  2. **AppxPrompt's Vercel team is on Pro.** This is needed for sandbox concurrency and session length (spec Constraints).
  3. **Environment variables, set in production.** Then diff `.env.example` against this list: every variable a phase added must be set or consciously left empty.
     - `NEXT_PUBLIC_APP_URL`, `CLOUDHIKE_ENCRYPTION_KEY`
     - `SANDBOX_PROVIDER=vercel`, `SANDBOX_ALLOWED_USERS` (empty at launch)
     - `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID`, `VERCEL_TOKEN` (AppxPrompt's team, for sandboxes)
     - `SITE_TEMPLATE_SNAPSHOT_ID`, `SITE_PREVIEW_MAX_RUNNING`
     - `SITES_DOMAIN=appxprompt.com`, `SITES_VERCEL_TEAM_ID`, `SITES_VERCEL_TOKEN`
     - the site-admin user list Phase 6 added for suspending sites
     - `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
     - `IMAGEKIT_ENABLED`, `IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_URL_ENDPOINT`
     - `WEB_PROJECTS` (left unset until item 9)
  4. **Template snapshot.** Run `node scripts/build-site-template.mjs` against the production team, put the printed `SITE_TEMPLATE_SNAPSHOT_ID` in production, and open one website preview from cold. Check: under 20 s (spec §5).
  5. **The sites team.** It is a separate team on Pro, with spend management and an alert set, and the token scoped to it. The wildcard `*.appxprompt.com` is on Vercel's nameservers in that team. Check: `curl -sI https://launch-check-x7k2.appxprompt.com` reaches Vercel over a valid certificate. One test site publishes to `<name>.appxprompt.com`, and `appxprompt.com` itself still serves AppxPrompt.
  6. **Google Search Console.** Add `appxprompt.com` as a Domain property (DNS TXT verification), with email alerts on for Security & Manual Actions. Check: the property shows as verified.
  7. **Staged rollout** (optional). Put a few user ids in `SANDBOX_ALLOWED_USERS` with `WEB_PROJECTS=1`. Watch Vercel sandbox and deployment usage for a few days. Compare it with `sitePreviewDailyMs` and `siteBuildDailyMs` in `lib/plans.ts`, and record the numbers in the roadmap. Free's preview limits stay tight (Phase 1: 45 minutes a day per project and per user); lower them if usage says so.
  8. **Smoke test as a normal Free user and a Pro user.**
     - **Free:** create a website, preview, build, publish. The badge shows, and Your domain is locked.
     - **Pro:** connect a domain, then remove the badge.
     - **Both:** a ZIP passes `scripts/check-site-export.mjs`, and a GitHub push runs CI green.
     - **Mobile:** a mobile project behaves as before.
  9. **Launch.** Empty `SANDBOX_ALLOWED_USERS` and set `WEB_PROJECTS=1` for everyone, Free included. Redeploy. Check: the home page shows the Website choice when signed out. `WEB_PROJECTS` stays as the kill switch: unsetting it hides the Website option and pauses previews, while published sites stay up.

- [ ] **Step 2: Work through the checklist**, ticking each item with its check's result (dates, the measured start time, the usage numbers).
Expected: every item ticked. **If the cold start is over 20 s or a smoke test fails, stop before item 9 and report.**

- [ ] **Step 3: Record the launch in the roadmap**: the date, the limits in force, and the measured numbers.

- [ ] **Step 4: Run** `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add docs/website-launch-checklist.md docs/app-builder-roadmap.md
git commit -m "docs(web): website launch checklist, websites on for everyone"
```
