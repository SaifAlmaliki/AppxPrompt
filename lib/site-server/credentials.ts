// A website's service credentials and the hosts its routes may call, as its preview VM and its live site get them.
// Server only. The names come from the project's service definitions and the values from its saved environment;
// neither the names' list nor any value is written into a file: the values reach the VM on stdin
// (vercel-site-runner.ts) and the live site as sensitive Vercel variables (lib/publish/site/env.ts).

import { siteAuthHost } from "@/lib/generated-site/server-files"
import { integrationsEnabled } from "@/lib/services/flags"
import { refreshTokenName, SERVER_KEY_NAME, type ServiceDefinition, type ServiceSummary } from "@/lib/services/protocol"
import { siteEnvNameProblem } from "@/lib/site-server/env-names"
import { isSitePlan, type SitePlan } from "@/lib/site-protocol"

export type SiteCredentialName = { name: string; secret: boolean }

/** The names the VM's launcher takes (site-template/appx/launch-config.mjs): one it refuses would stop the start. */
const LAUNCH_NAME = /^[A-Z][A-Z0-9_]*$/
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/**
 * Each service's field names (secret unless the field is public) and, for an OAuth service, its refresh token's
 * name (secret), in the definitions' order. A name siteEnvNameProblem refuses is left out, so nothing reads it.
 */
export function credentialNamesOf(definitions: readonly ServiceDefinition[]): SiteCredentialName[] {
  const names = new Map<string, SiteCredentialName>()
  const add = (name: string, secret: boolean) => {
    if (names.has(name) || !LAUNCH_NAME.test(name) || siteEnvNameProblem(name) !== null) return
    names.set(name, { name, secret })
  }
  for (const definition of definitions) {
    for (const field of definition.fields) add(field.name, field.kind !== "public")
    if (definition.authKind === "oauth2") add(refreshTokenName(definition.slug), true)
  }
  return [...names.values()]
}

/** The credential names a website's routes may read: credentialNamesOf the project's service definitions. */
export async function siteCredentialNames(projectId: string): Promise<SiteCredentialName[]> {
  const { listServiceDefinitions } = await import("@/lib/services/store")
  return credentialNamesOf(await listServiceDefinitions(projectId))
}

/** A host as serverFetch and the VM's network policy take it, or null: https only, never an IP or localhost. */
function cleanHost(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  let host = raw.trim().toLowerCase()
  if (host.includes("://")) {
    try {
      const url = new URL(host)
      if (url.protocol !== "https:") return null
      host = url.hostname
    } catch {
      return null
    }
  }
  if (host === "localhost" || host.endsWith(".localhost")) return null
  // A top-level label of letters only, so no IPv4 address passes, and no colon, so no IPv6 one does.
  return HOSTNAME.test(host) ? host : null
}

/**
 * The hosts a website's routes may call: those of its connected services, and CloudHike Auth's (siteAuthHost), which
 * server/auth.ts calls through serverFetch. Not AppxPrompt's: server/data.ts and the kit's reports call it with a
 * plain fetch, which the VM's network policy allows already. Lowercase, sorted and unique.
 */
export function siteServiceHosts(services: readonly Pick<ServiceSummary, "allowedHosts" | "status">[], plan: SitePlan | null): string[] {
  const hosts = new Set<string>()
  for (const service of services) {
    if (service.status !== "connected") continue
    for (const raw of service.allowedHosts) {
      const host = cleanHost(raw)
      if (host) hosts.add(host)
    }
  }
  const auth = plan ? cleanHost(siteAuthHost(plan)) : null
  if (auth) hosts.add(auth)
  return [...hosts].sort()
}

async function sitePlanOf(projectId: string): Promise<SitePlan | null> {
  const [{ db, projects }, { eq }] = await Promise.all([import("@/db"), import("drizzle-orm")])
  const [row] = await db.select({ plan: projects.plan }).from(projects).where(eq(projects.id, projectId))
  return row && isSitePlan(row.plan) ? row.plan : null
}

type ServicesStore = typeof import("@/lib/services/store")

async function projectServiceHosts(projectId: string, store: ServicesStore): Promise<string[]> {
  const [services, plan] = await Promise.all([store.listServiceSummaries(projectId), sitePlanOf(projectId)])
  return siteServiceHosts(services, plan)
}

/**
 * A website's services, as its server is given them: the credential values, the hosts its routes may call, and the
 * names of the secret ones among those same values, so the kit hides every secret it was sent.
 */
export type SiteServiceSet = { credentials: Record<string, string>; allowedHosts: string[]; secretNames: string[] }

/** The credentials `names` gives values for in `env`, `hosts`, and the names of the secret ones among them. */
export function siteServiceSetFrom(env: Record<string, string>, names: readonly SiteCredentialName[], hosts: readonly string[]): SiteServiceSet {
  const credentials: Record<string, string> = {}
  const secretNames: string[] = []
  for (const { name, secret } of names) {
    const value = Object.hasOwn(env, name) ? env[name] : undefined
    if (typeof value !== "string") continue
    credentials[name] = value
    if (secret) secretNames.push(name)
  }
  return { credentials, allowedHosts: [...hosts], secretNames }
}

/**
 * The credentials `names` gives values for in `env`, the server key, APPX_ALLOWED_HOSTS (`hosts`, comma-joined) and
 * APPX_SECRET_NAMES (siteServiceSetFrom's), as the preview VM takes them.
 */
export function serviceCredentialsFrom(
  env: Record<string, string>,
  names: readonly SiteCredentialName[],
  hosts: readonly string[],
): Record<string, string> {
  const { credentials, allowedHosts, secretNames } = siteServiceSetFrom(env, names, hosts)
  const values: Record<string, string> = { ...credentials }
  const serverKey = Object.hasOwn(env, SERVER_KEY_NAME) ? env[SERVER_KEY_NAME] : undefined
  if (typeof serverKey === "string" && serverKey !== "") values[SERVER_KEY_NAME] = serverKey
  values.APPX_ALLOWED_HOSTS = allowedHosts.join(",")
  values.APPX_SECRET_NAMES = secretNames.join(",")
  return values
}

const NO_SERVICES = (): SiteServiceSet => ({ credentials: {}, allowedHosts: [], secretNames: [] })

/**
 * What a published website gets for its services, from one read of the project: its credentials
 * (loadProjectEnvironment's values for siteCredentialNames), siteServiceHosts, and the secret names among those
 * credentials. Not the server key or the system names, which the publisher's own sources send. None with the
 * integrations off.
 */
export async function siteLiveServices(projectId: string): Promise<SiteServiceSet> {
  if (!integrationsEnabled()) return NO_SERVICES()
  const store = await import("@/lib/services/store")
  const [{ env }, definitions, hosts] = await Promise.all([
    store.loadProjectEnvironment(projectId),
    store.listServiceDefinitions(projectId),
    projectServiceHosts(projectId, store),
  ])
  return siteServiceSetFrom(env, credentialNamesOf(definitions), hosts)
}

/**
 * What a website's server gets for its services: the connected services' credentials (loadProjectEnvironment's,
 * limited to siteCredentialNames), the server key, APPX_ALLOWED_HOSTS and APPX_SECRET_NAMES. None with the
 * integrations off. `env` is the project's environment when the caller has loaded it already.
 */
export async function siteServiceCredentials(projectId: string, env?: Record<string, string>): Promise<Record<string, string>> {
  if (!integrationsEnabled()) return {}
  // Imported once and passed on: Vitest's module mocks don't hold for the same module imported twice at once.
  const store = await import("@/lib/services/store")
  const [loaded, definitions, hosts] = await Promise.all([
    env ? Promise.resolve(env) : store.loadProjectEnvironment(projectId).then((result) => result.env),
    store.listServiceDefinitions(projectId),
    projectServiceHosts(projectId, store),
  ])
  return serviceCredentialsFrom(loaded, credentialNamesOf(definitions), hosts)
}

/** The preview VM's egress allow-list: Phase 1's hosts and, with the integrations on, siteServiceHosts. */
export async function siteVmAllowedHosts(projectId: string): Promise<string[]> {
  const { siteAllowedHosts } = await import("@/lib/site-sandbox/vercel-site-runner")
  const base = siteAllowedHosts()
  if (!integrationsEnabled()) return base
  const hosts = await projectServiceHosts(projectId, await import("@/lib/services/store"))
  return [...new Set([...base, ...hosts])]
}
