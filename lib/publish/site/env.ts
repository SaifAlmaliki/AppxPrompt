// A published site's production environment: what its lib/env.ts declares, where each value comes from, how it's
// synced to the site's Vercel project, and how a build's output is cleaned of those values before anyone sees it.
// Server only.
//
// The AppxPrompt origin isn't an env var here: the generated files bake it in (lib/backend/config.ts,
// lib/site-hosts.json), and publishing regenerates them, so nothing on the site reads NEXT_PUBLIC_APP_URL.

import { createHash } from "node:crypto"

import { parse } from "@babel/parser"

import { isSiteProjectName, VercelError, type SiteEnvVar, type VercelSites } from "@/lib/publish/site/vercel"
import { SERVER_KEY_NAME } from "@/lib/services/protocol"
import { siteEnvNameProblem } from "@/lib/site-server/env-names"

export type EnvRequirement = { name: string; scope: "server" | "client" }

export type EnvDeclaration = EnvRequirement & { required: boolean }

/** lib/env.ts can't be read. The message names the file and why, never anything in it, so the owner may see it. */
export class EnvFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EnvFileError"
  }
}

// Babel's node types are large and we only touch a few fields of them.
type Node = { type: string; [key: string]: any }

const SKIPPED_KEYS: ReadonlySet<string> = new Set(["loc", "extra", "comments", "errors", "tokens", "leadingComments", "trailingComments", "innerComments"])

function walk(value: unknown, enter: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, enter)
    return
  }
  if (!value || typeof value !== "object" || typeof (value as Node).type !== "string") return
  enter(value as Node)
  for (const key of Object.keys(value)) if (!SKIPPED_KEYS.has(key)) walk((value as Node)[key], enter)
}

function keyName(property: Node): string | null {
  if (property.computed) return property.key?.type === "StringLiteral" ? property.key.value : null
  if (property.key?.type === "Identifier") return property.key.name
  if (property.key?.type === "StringLiteral") return property.key.value
  return null
}

const OPTIONAL_CALLS: ReadonlySet<string> = new Set(["optional", "default"])

/** Whether a schema's member chain calls `.optional(` or `.default(` anywhere, `z.optional(...)` included. */
function isOptional(schema: Node): boolean {
  let node: Node | undefined = schema
  while (node) {
    if (node.type === "CallExpression") {
      const callee: Node = node.callee
      if (callee?.type === "MemberExpression" && !callee.computed && OPTIONAL_CALLS.has(callee.property?.name)) return true
      node = callee
    } else if (node.type === "MemberExpression") {
      node = node.object
    } else if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "ParenthesizedExpression") {
      node = node.expression
    } else {
      return false
    }
  }
  return false
}

/**
 * Every key of the `server` and `client` objects of the file's first `createEnv({...})` call, and whether it's
 * required. A file with no `createEnv` call has none. Throws when the file doesn't parse, since then nothing can be
 * said about what it needs.
 */
export function envDeclarations(envSource: string): EnvDeclaration[] {
  let program: Node
  try {
    program = parse(envSource, { sourceType: "module", plugins: ["typescript"] }).program as unknown as Node
  } catch {
    throw new EnvFileError("lib/env.ts doesn't parse, so its variables can't be read")
  }
  let options = null as Node | null
  walk(program, (node) => {
    if (options || node.type !== "CallExpression") return
    if (node.callee?.type !== "Identifier" || node.callee.name !== "createEnv") return
    if (node.arguments?.[0]?.type === "ObjectExpression") options = node.arguments[0]
  })
  if (!options) return []
  const found: EnvDeclaration[] = []
  for (const scope of ["server", "client"] as const) {
    const group = options.properties.find(
      (property: Node) => property.type === "ObjectProperty" && keyName(property) === scope,
    )
    if (group?.value?.type !== "ObjectExpression") continue
    for (const property of group.value.properties as Node[]) {
      if (property.type !== "ObjectProperty") continue
      const name = keyName(property)
      if (name !== null) found.push({ name, scope, required: !isOptional(property.value) })
    }
  }
  return found
}

/** The keys of the `createEnv` call's `server` and `client` objects that are neither `.optional(` nor `.default(`. */
export function envRequirements(envSource: string): EnvRequirement[] {
  return envDeclarations(envSource)
    .filter((declaration) => declaration.required)
    .map(({ name, scope }) => ({ name, scope }))
}

export type SiteEnvContext = {
  projectId: string
  /** The live site's address, for SITE_URL. */
  siteUrl: string
  /** siteRuntimeSecrets(projectId, "live"). Only the names SITE_ENV_SOURCES lists are taken from it. */
  runtimeSecrets: Record<string, string>
  /** The project's service credentials, all sent as secrets. */
  credentials: Record<string, string>
  /** The hosts the site's routes may call, for APPX_ALLOWED_HOSTS. */
  allowedHosts: string[]
  /** The names of the credentials that are secret, for APPX_SECRET_NAMES. Names only, never values. */
  secretNames: string[]
}

export type SiteEnvSource = { secret: boolean; value: (ctx: SiteEnvContext) => string | null }

const runtimeSecret = (name: string) => (ctx: SiteEnvContext) => {
  const value = Object.hasOwn(ctx.runtimeSecrets, name) ? ctx.runtimeSecrets[name] : undefined
  return typeof value === "string" ? value : null
}

/**
 * Where the live site gets each variable the generated lib/env.ts declares, except the preview-only ones. Every one
 * is sent when it has a value, whether or not the schema requires it: they're all optional so a build passes
 * without them, but the admin pages and server data need them.
 */
export const SITE_ENV_SOURCES: Record<string, SiteEnvSource> = {
  SITE_URL: { secret: false, value: (ctx) => ctx.siteUrl },
  APPX_PROJECT_ID: { secret: false, value: (ctx) => ctx.projectId },
  // The live target's, which the preview VM never holds.
  APPX_OWNER_SECRET: { secret: true, value: runtimeSecret("APPX_OWNER_SECRET") },
  [SERVER_KEY_NAME]: { secret: true, value: runtimeSecret(SERVER_KEY_NAME) },
  // Host and variable names, which the owner may read; the values they name stay secret.
  APPX_ALLOWED_HOSTS: { secret: false, value: (ctx) => ctx.allowedHosts.join(",") },
  APPX_SECRET_NAMES: { secret: false, value: (ctx) => ctx.secretNames.join(",") },
}

/**
 * Names the preview VM is given that a published site must never be: the launcher's (site-template/appx/
 * launch-config.mjs `childEnv`) and the quality gate's build folder (lib/site-sandbox/runner.ts). With
 * APPX_PREVIEW_SECRET set, the site's owner check would take preview cookies; APPX_INTERNAL_SECRET and
 * APPX_SELFCHECK belong to the preview gate; PORT, NEXT_TELEMETRY_DISABLED and APPX_DIST_DIR are how the VM runs
 * next, and APPX_DIST_DIR would move the build's output. APPX_PROJECT_ID is given to both, so it isn't here.
 */
export const PREVIEW_ONLY_ENV: readonly string[] = [
  "APPX_PREVIEW_SECRET",
  "APPX_INTERNAL_SECRET",
  "APPX_SELFCHECK",
  "PORT",
  "NEXT_TELEMETRY_DISABLED",
  "APPX_DIST_DIR",
]

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/
const isClient = (name: string) => name.startsWith("NEXT_PUBLIC_")

// The malformed name isn't repeated: it may be a value pasted in the wrong place.
function checkCredentialName(name: string) {
  if (!ENV_NAME.test(name)) throw new Error("A credential's name isn't an environment variable name")
  if (isClient(name)) throw new Error(`The credential ${name} would be sent to browsers`)
  if (Object.hasOwn(SITE_ENV_SOURCES, name)) throw new Error(`The credential ${name} takes a name AppxPrompt sets`)
  if (PREVIEW_ONLY_ENV.includes(name)) throw new Error(`The credential ${name} takes a name only the preview has`)
  const problem = siteEnvNameProblem(name)
  if (problem) throw new Error(`The credential ${name} can't be sent: ${problem}`)
}

/**
 * The live site's variables: every source with a value and every credential (as a secret), and the `required`
 * names neither gives a value for. A `NEXT_PUBLIC_` variable is never a secret. Throws on a credential with a name it
 * can't send.
 */
export function siteEnvVars(required: EnvRequirement[], ctx: SiteEnvContext): { vars: SiteEnvVar[]; missing: string[] } {
  const credentials = Object.entries(ctx.credentials)
  for (const [name] of credentials) checkCredentialName(name)
  const vars: SiteEnvVar[] = []
  for (const [key, source] of Object.entries(SITE_ENV_SOURCES)) {
    const value = source.value(ctx)
    if (value !== null && value !== "") vars.push({ key, value, secret: source.secret && !isClient(key) })
  }
  for (const [key, value] of credentials) {
    if (typeof value === "string" && value !== "") vars.push({ key, value, secret: true })
  }
  const set = new Set(vars.map((v) => v.key))
  const missing = [...new Set(required.map((r) => r.name))].filter((name) => !set.has(name))
  return { vars, missing }
}

/** A published site's services: the context's credentials, allowedHosts and secretNames, from one list. */
export type PublishedSiteServices = Pick<SiteEnvContext, "credentials" | "allowedHosts" | "secretNames">

/**
 * What a published site gets for its services (siteLiveServices): the credentials, each sent as a sensitive
 * production variable, and the hosts and secret names built from that same list, for APPX_ALLOWED_HOSTS and
 * APPX_SECRET_NAMES. Nothing with the integrations off.
 */
export async function publishedSiteServices(projectId: string): Promise<PublishedSiteServices> {
  const { siteLiveServices } = await import("@/lib/site-server/credentials")
  return siteLiveServices(projectId)
}

/** The service credentials a published site gets: publishedSiteServices' values alone. */
export async function publishedSiteCredentials(projectId: string): Promise<Record<string, string>> {
  return (await publishedSiteServices(projectId)).credentials
}

/**
 * The most a published site's variables may add up to, names and values in UTF-8: under Vercel's 64 KB for all of a
 * deployment's variables, which leaves room for the system ones Vercel adds.
 */
export const SITE_ENV_MAX_BYTES = 60_000

export function siteEnvBytes(vars: readonly SiteEnvVar[]): number {
  return vars.reduce((sum, v) => sum + Buffer.byteLength(v.key) + Buffer.byteLength(v.value), 0)
}

/**
 * A digest of a live site's variables, names and values, saved after they're synced (`env_fingerprint`), so a
 * credential change that leaves them as they are redeploys nothing. It holds no value: sha256 of the sorted
 * [name, value] pairs.
 */
export function siteEnvFingerprint(vars: readonly SiteEnvVar[]): string {
  const pairs = vars.map((v) => [v.key, v.value] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash("sha256").update(JSON.stringify(pairs)).digest("hex")
}

/**
 * Makes a site's production variables `desired`: upserts them, then removes every other variable the project lists,
 * except Vercel's own (VERCEL_*, or marked system). Each site has its own project, so every other variable is one
 * AppxPrompt sent before. `siteProject` is the project's `site-<uuid>` name, refused before any call otherwise.
 */
export async function syncSiteEnv(
  vercel: Pick<VercelSites, "upsertEnv" | "listEnv" | "removeEnv">,
  siteProject: string,
  desired: SiteEnvVar[],
): Promise<void> {
  if (!isSiteProjectName(siteProject)) {
    throw new VercelError("POST", "/v10/projects/:project/env", 0, "protected_project", "refused before sending: not a site project's name")
  }
  await vercel.upsertEnv(siteProject, desired)
  const keep = new Set(desired.map((v) => v.key))
  const stale = (await vercel.listEnv(siteProject)).filter((entry) => !keep.has(entry.key) && !entry.system && !entry.key.startsWith("VERCEL_"))
  if (stale.length > 0) await vercel.removeEnv(siteProject, stale.map((entry) => entry.id))
}

/** The most of a build's output (or its error) that's kept. */
export const MAX_BUILD_OUTPUT = 8000

const MIN_SECRET_LENGTH = 6
const HIDDEN = "[hidden]"

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * `text` with every secret of 6 or more characters replaced by `[hidden]`, as written and URL-, base64- or
 * hex-encoded, longest first, then cut to its last MAX_BUILD_OUTPUT characters.
 */
export function scrubSecrets(text: string, secrets: string[]): string {
  const forms = new Set<string>()
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < MIN_SECRET_LENGTH) continue
    const bytes = Buffer.from(secret)
    const hex = bytes.toString("hex")
    for (const form of [
      secret,
      encodeURIComponent(secret),
      bytes.toString("base64url"),
      bytes.toString("base64").replace(/=+$/, ""),
      hex,
      hex.toUpperCase(),
    ]) {
      if (form.length >= MIN_SECRET_LENGTH) forms.add(form)
    }
  }
  let out = text
  if (forms.size > 0) {
    const pattern = [...forms].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|")
    out = out.replace(new RegExp(pattern, "g"), HIDDEN)
  }
  if (out.length <= MAX_BUILD_OUTPUT) return out
  const tail = out.slice(-MAX_BUILD_OUTPUT)
  // Never start on the second half of a surrogate pair.
  return /^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail
}
