// One-time setup of the sites team (the Vercel team that hosts published websites). Run
// `node --env-file=.env scripts/setup-sites-domain.mjs`. Like sitesConfig, it uses SITES_VERCEL_TOKEN and
// SITES_VERCEL_TEAM_ID, each falling back to VERCEL_TOKEN and VERCEL_TEAM_ID (AppxPrompt's own team, the default),
// and SITES_DOMAIN (default appxprompt.com). It never uses VERCEL_PROJECT_ID or an APPXPROMPT_VERCEL_PROJECTS entry
// as the holding or scratch project. Every step is safe to repeat:
//   1. the holding project appx-sites-holding (framework null), which serves "This site is unavailable"
//   2. the holding page deployed to production, unless the newest production deployment already is this page
//   3. *.<SITES_DOMAIN> on the holding project: verified at once when the domain is on this team, else it prints the
//      TXT record Vercel asks for and stops
//   4. a check subdomain added to a scratch project and removed again: does a site's host attach with no challenge?
//   5. the SITES_HOLDING_PROJECT=... line to put in the env
// `--dry-run` prints the calls a first run would make, and sends nothing. The token is never printed.

import { createHash, randomBytes } from "node:crypto"
import { pathToFileURL } from "node:url"

export const HOLDING_PROJECT = "appx-sites-holding"
export const CHECK_PROJECT = "appx-setup-check"
const BASE_URL = "https://api.vercel.com"
const DEFAULT_DOMAIN = "appxprompt.com"
const DOMAIN_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
const TIMEOUT_MS = 30_000
const DEPLOY_WAIT_MS = 5 * 60_000
const DEPLOY_POLL_MS = 3_000
const MESSAGE_MAX = 300
/** Exit code when the operator has a DNS record to create before running again. */
export const EXIT_NEEDS_DNS = 2
export const SHARED_TEAM_NOTE = "Using AppxPrompt's own Vercel team for customer sites"

export class SetupError extends Error {
  constructor(message, exitCode = 1) {
    super(message)
    this.name = "SetupError"
    this.exitCode = exitCode
  }
}

/** The holding page: English, then Arabic. No scripts, no cookies, never indexed. */
export function holdingPageHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>This site is unavailable</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: Canvas; color: CanvasText; }
main { max-width: 32rem; padding: 2rem 1.5rem; display: grid; gap: 2.5rem; text-align: center; }
h1, h2 { margin: 0 0 0.5rem; font-size: 1.5rem; line-height: 1.3; }
p { margin: 0; opacity: 0.8; line-height: 1.5; }
</style>
</head>
<body>
<main>
<section lang="en" dir="ltr">
<h1>This site is unavailable</h1>
<p>It may have been moved or taken down.</p>
</section>
<section lang="ar" dir="rtl">
<h2>هذا الموقع غير متاح</h2>
<p>ربما نُقل أو أُوقف.</p>
</section>
</main>
</body>
</html>
`
}

export const HOLDING_VERCEL_JSON = { rewrites: [{ source: "/(.*)", destination: "/index.html" }] }

/** The holding deployment's files, inlined in the deployment request. */
export function holdingFiles() {
  return [
    { file: "index.html", data: holdingPageHtml(), encoding: "utf-8" },
    { file: "vercel.json", data: `${JSON.stringify(HOLDING_VERCEL_JSON, null, 2)}\n`, encoding: "utf-8" },
  ]
}

/** Marks a deployment of exactly these files, so a re-run doesn't deploy the same page again. */
export function holdingDigest(files = holdingFiles()) {
  const hash = createHash("sha1")
  for (const { file, data } of files) hash.update(`${file}\0${data}\0`)
  return hash.digest("hex")
}

/** The trimmed value, or undefined when it's unset or empty. */
const setting = (value) => value?.trim() || undefined

/** AppxPrompt's own projects, lowercased, as sitesConfig's protectedProjects reads them. */
function protectedProjectsOf(env) {
  const listed = [env.VERCEL_PROJECT_ID ?? "", ...(env.APPXPROMPT_VERCEL_PROJECTS ?? "").split(",")]
  return new Set(listed.map((entry) => entry.trim().toLowerCase()).filter(Boolean))
}

const OWN_PROJECT_MESSAGE = "is one of AppxPrompt's own projects (VERCEL_PROJECT_ID or APPXPROMPT_VERCEL_PROJECTS). Nothing was changed on it. Check those settings and the team."

/** Throws when `idOrName` is one of AppxPrompt's own projects. The message names the role, never the value. */
function refuseOwnProject(protectedProjects, idOrName, role) {
  if (protectedProjects.has(String(idOrName).trim().toLowerCase())) throw new SetupError(`The ${role} ${OWN_PROJECT_MESSAGE}`)
}

/**
 * The settings the script runs with, read as sitesConfig reads them: SITES_* first, else the main VERCEL_* ones.
 * `shared` is whether the team is AppxPrompt's own (VERCEL_TEAM_ID). Refuses a holding or scratch project name that
 * is one of AppxPrompt's own projects. Error messages name variables, never their values.
 * @param {Record<string, string | undefined>} [env]
 */
export function readSetupEnv(env = process.env) {
  const token = setting(env.SITES_VERCEL_TOKEN) ?? setting(env.VERCEL_TOKEN)
  const teamId = setting(env.SITES_VERCEL_TEAM_ID) ?? setting(env.VERCEL_TEAM_ID)
  if (!token || !teamId) {
    throw new SetupError(
      "Set VERCEL_TOKEN and VERCEL_TEAM_ID (AppxPrompt's own team), or SITES_VERCEL_TOKEN and SITES_VERCEL_TEAM_ID for a separate sites team (e.g. node --env-file=.env scripts/setup-sites-domain.mjs).",
    )
  }
  const domain = (env.SITES_DOMAIN?.trim() || DEFAULT_DOMAIN).toLowerCase()
  if (!DOMAIN_PATTERN.test(domain)) throw new SetupError("SITES_DOMAIN isn't a domain name (for example appxprompt.com).")
  const protectedProjects = protectedProjectsOf(env)
  refuseOwnProject(protectedProjects, HOLDING_PROJECT, `holding project ${HOLDING_PROJECT}`)
  refuseOwnProject(protectedProjects, CHECK_PROJECT, `scratch project ${CHECK_PROJECT}`)
  return { token, teamId, domain, shared: teamId === setting(env.VERCEL_TEAM_ID), protectedProjects }
}

/** The throwaway host step 4 attaches: what a published site's own host looks like. */
export function checkHost(domain, suffix = randomBytes(3).toString("hex")) {
  return `appx-setup-check-${suffix}.${domain}`
}

/** The TXT records Vercel's challenge asks for, as lines to print. */
export function txtRecordLines(verification) {
  const records = Array.isArray(verification) ? verification.filter((item) => item && item.type === "TXT") : []
  return records.map((item) => `  TXT  ${item.domain}  ${item.value}`)
}

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value)
const clip = (text) => (text.length > MESSAGE_MAX ? `${text.slice(0, MESSAGE_MAX)}…` : text)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Shortens a request body for the dry run's printout: inlined files show their size, not their content. */
function describeBody(json) {
  if (json === undefined) return ""
  const shown = isRecord(json) && Array.isArray(json.files)
    ? { ...json, files: json.files.map((file) => ({ file: file.file, data: `<${Buffer.byteLength(file.data)} bytes>`, encoding: file.encoding })) }
    : json
  return ` ${JSON.stringify(shown)}`
}

/**
 * A client for the sites team's REST API. In a dry run it prints each call and answers as a first run would: no project
 * or domain exists yet (a GET that allows 404 gets one), everything it creates gets a placeholder id, and every domain
 * verifies.
 */
export function createClient({ token, teamId, dryRun = false, fetchImpl = fetch, log = console.log }) {
  const redact = (text) => String(text).split(token).join("[redacted]").split(teamId).join("[team]")
  let dryIds = 0

  async function call(method, path, { query = {}, json, allow = [] } = {}) {
    if (dryRun) {
      const search = new URLSearchParams(query).toString()
      log(`  would send: ${method} ${path}${search ? `?${search}` : ""}${describeBody(json)}`)
      if (method === "GET" && allow.includes(404)) return { status: 404, ok: false, data: null }
      dryIds += 1
      return { status: 200, ok: true, data: { id: `dry-run-id-${dryIds}`, readyState: "READY", verified: true, deployments: [] } }
    }
    const params = new URLSearchParams({ ...query, teamId })
    const headers = { authorization: `Bearer ${token}` }
    let body
    if (json !== undefined) {
      headers["content-type"] = "application/json"
      body = JSON.stringify(json)
    }
    const response = await fetchImpl(`${BASE_URL}${path}?${params}`, { method, headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
    const text = await response.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    const reply = { status: response.status, ok: response.ok, data }
    if (!reply.ok && !allow.includes(reply.status)) throw vercelFailure(method, path, reply)
    return reply
  }

  function vercelFailure(method, path, reply) {
    const error = isRecord(reply.data) && isRecord(reply.data.error) ? reply.data.error : {}
    const code = typeof error.code === "string" ? ` ${clip(redact(error.code))}` : ""
    const message = typeof error.message === "string" ? `: ${clip(redact(error.message))}` : ""
    return new SetupError(`Vercel ${method} ${path} failed (${reply.status}${code})${message}`)
  }

  return { call, vercelFailure, dryRun, redact }
}

const segment = (value) => encodeURIComponent(value)

function idOf(reply, what) {
  const id = isRecord(reply.data) ? reply.data.id : undefined
  if (typeof id !== "string" || !id) throw new SetupError(`Vercel answered without an id for ${what}.`)
  return id
}

/** The project's id, creating it with `framework: null` when it's missing. */
async function ensureProject(client, name) {
  const path = `/v9/projects/${segment(name)}`
  const found = await client.call("GET", path, { allow: [404] })
  if (found.status !== 404) return idOf(found, name)
  const created = await client.call(
    "POST",
    "/v11/projects",
    { json: { name, framework: null, ssoProtection: { deploymentType: "all_except_custom_domains" } }, allow: [409] },
  )
  if (created.status !== 409) return idOf(created, name)
  return idOf(await client.call("GET", path), name)
}

/** Deploys the holding page to production, unless the newest ready production deployment already is it. */
async function ensureHoldingDeployment(client, projectId, log) {
  const files = holdingFiles()
  const digest = holdingDigest(files)
  const listed = await client.call("GET", "/v7/deployments", { query: { projectId, target: "production", state: "READY", limit: "1" } })
  const newest = isRecord(listed.data) && Array.isArray(listed.data.deployments) ? listed.data.deployments[0] : undefined
  if (isRecord(newest) && isRecord(newest.meta) && newest.meta.appxHolding === digest) {
    log("  the holding page is already deployed to production")
    return
  }
  const created = await client.call("POST", "/v13/deployments", {
    query: { skipAutoDetectionConfirmation: "1" },
    json: { name: HOLDING_PROJECT, project: projectId, target: "production", files, meta: { appxHolding: digest }, projectSettings: { framework: null } },
  })
  const deploymentId = idOf(created, "the holding deployment")
  log("  waiting for the holding deployment to be ready")
  const until = Date.now() + DEPLOY_WAIT_MS
  for (;;) {
    const got = await client.call("GET", `/v13/deployments/${segment(deploymentId)}`)
    const state = isRecord(got.data) ? got.data.readyState : undefined
    if (state === "READY") break
    if (state === "ERROR" || state === "CANCELED") throw new SetupError(`The holding deployment ended ${state}. Check it in the sites team's dashboard.`)
    if (Date.now() >= until) throw new SetupError("The holding deployment wasn't ready after 5 minutes. Run the script again.")
    await sleep(DEPLOY_POLL_MS)
  }
  log("  the holding page is deployed to production")
}

/**
 * Adds the domain to the project, or reads it back when it's already there. Throws Vercel's error when the domain
 * belongs elsewhere (for example another project). Answers the project domain: `{ verified, verification }`.
 */
async function attachDomain(client, projectId, domain) {
  const path = `/v10/projects/${segment(projectId)}/domains`
  const added = await client.call("POST", path, { json: { name: domain }, allow: [400, 409] })
  if (added.ok) return added.data
  const mine = await client.call("GET", `/v9/projects/${segment(projectId)}/domains/${segment(domain)}`, { allow: [404] })
  if (mine.status === 404) throw client.vercelFailure("POST", path, added)
  return mine.data
}

/** `*.<domain>` on the holding project, verified. Throws an EXIT_NEEDS_DNS error with the TXT record to create. */
async function ensureWildcard(client, projectId, domain, log) {
  const wildcard = `*.${domain}`
  const attached = await attachDomain(client, projectId, wildcard)
  if (isRecord(attached) && attached.verified === true) {
    log(`  ${wildcard} attached verified: ${domain} is already on this team, so no TXT record is needed`)
    return
  }
  const verified = await client.call("POST", `/v9/projects/${segment(projectId)}/domains/${segment(wildcard)}/verify`, { allow: [400] })
  if (verified.ok && isRecord(verified.data) && verified.data.verified === true) {
    log(`  ${wildcard} is on the holding project and now verified`)
    return
  }
  const lines = txtRecordLines(isRecord(attached) ? attached.verification : undefined)
  throw new SetupError(
    lines.length > 0
      ? `${wildcard} needs a TXT record before Vercel can use it: ${domain} isn't on this team yet. Create this record in ${domain}'s DNS zone, wait for it to resolve, then run this script again:\n${lines.join("\n")}`
      : `${wildcard} isn't verified yet and Vercel gave no TXT record. Check that ${domain} is on this team, or on Vercel's nameservers, then run this script again.`,
    EXIT_NEEDS_DNS,
  )
}

/** Step 4: attaches a site-like host to a scratch project, reports whether it needed a challenge, and removes both. */
async function checkSubdomainAttaches(client, domain, protectedProjects, log) {
  const host = checkHost(domain)
  const scratchId = await ensureProject(client, CHECK_PROJECT)
  // Before the try, so AppxPrompt's own project is never given the host or deleted.
  refuseOwnProject(protectedProjects, scratchId, `scratch project ${CHECK_PROJECT}`)
  let verified = false
  try {
    const attached = await attachDomain(client, scratchId, host)
    verified = isRecord(attached) && attached.verified === true
    log(`  check: ${host} attached with verified: ${verified}${verified ? ", no challenge" : ""}`)
  } finally {
    await client.call("DELETE", `/v9/projects/${segment(scratchId)}/domains/${segment(host)}`, { allow: [404] })
    await client.call("DELETE", `/v9/projects/${segment(CHECK_PROJECT)}`, { allow: [404] })
    log("  check: the scratch host and project are removed")
  }
  return verified
}

/**
 * The whole setup. Returns the holding project's id once every step is done.
 * @param {{ env?: Record<string, string | undefined>, dryRun?: boolean, fetchImpl?: typeof fetch, log?: (line: string) => void }} [options]
 */
export async function setupSitesDomain({ env = process.env, dryRun = false, fetchImpl = fetch, log = console.log } = {}) {
  const { token, teamId, domain, shared, protectedProjects } = readSetupEnv(env)
  const client = createClient({ token, teamId, dryRun, fetchImpl, log })
  if (shared) log(SHARED_TEAM_NOTE)
  if (dryRun) log(`dry run for ${domain}: nothing is sent. It shows a first run, where nothing exists yet and every domain verifies.`)

  log(`1. the holding project ${HOLDING_PROJECT}`)
  const holdingId = await ensureProject(client, HOLDING_PROJECT)
  refuseOwnProject(protectedProjects, holdingId, `holding project ${HOLDING_PROJECT}`)
  log("2. the holding page")
  await ensureHoldingDeployment(client, holdingId, log)
  log(`3. *.${domain} on the holding project`)
  await ensureWildcard(client, holdingId, domain, log)
  log("4. does a site's host attach without its own challenge?")
  if (!(await checkSubdomainAttaches(client, domain, protectedProjects, log))) {
    throw new SetupError(
      `A subdomain of ${domain} needed its own verification on another project. Stop here and report it: publishing assumes a site's host attaches with no challenge once *.${domain} is verified. SITES_HOLDING_PROJECT isn't printed, so publishing stays off.`,
    )
  }
  return holdingId
}

async function main() {
  const dryRun = process.argv.slice(2).includes("--dry-run")
  const secrets = [process.env.SITES_VERCEL_TOKEN, process.env.VERCEL_TOKEN].map(setting).filter(Boolean)
  const redact = (text) => secrets.reduce((out, secret) => out.split(secret).join("[redacted]"), String(text))
  try {
    const holdingId = await setupSitesDomain({ dryRun })
    console.log(dryRun ? "5. a real run ends by printing SITES_HOLDING_PROJECT=<the holding project's id>" : `SITES_HOLDING_PROJECT=${holdingId}`)
  } catch (error) {
    console.error(redact(error instanceof Error ? error.message : error))
    process.exitCode = error instanceof SetupError ? error.exitCode : 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
