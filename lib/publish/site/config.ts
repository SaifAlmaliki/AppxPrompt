// The sites team: the Vercel team published websites live on, one project per site. By default it's AppxPrompt's
// own team (VERCEL_TOKEN / VERCEL_TEAM_ID); SITES_VERCEL_TOKEN / SITES_VERCEL_TEAM_ID move it to a separate one.
// On the shared team, the client refuses AppxPrompt's own projects (`protectedProjects`) and addresses.

import { legacySessionAccepted } from "@/lib/session"

type Env = Record<string, string | undefined>

export type SitesConfig = {
  token: string
  teamId: string
  domain: string
  holdingProject: string
  /** The sites team is AppxPrompt's own (VERCEL_TEAM_ID). */
  shared: boolean
  /**
   * Ids and names, lowercased, of AppxPrompt's own projects, which the client never touches: VERCEL_PROJECT_ID (the
   * preview sandboxes) and every APPXPROMPT_VERCEL_PROJECTS entry (AppxPrompt's production project).
   */
  protectedProjects: ReadonlySet<string>
}

const DEFAULT_DOMAIN = "appxprompt.com"
const DOMAIN_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/

/** The trimmed value, or undefined when it's unset or empty. */
const setting = (value: string | undefined) => value?.trim() || undefined

function protectedProjectsOf(env: Env): Set<string> {
  const listed = [env.VERCEL_PROJECT_ID ?? "", ...(env.APPXPROMPT_VERCEL_PROJECTS ?? "").split(",")]
  return new Set(listed.map((entry) => entry.trim().toLowerCase()).filter(Boolean))
}

/**
 * Null unless a token, a team and the holding project are set and the domain is a domain. The token and team are
 * SITES_VERCEL_TOKEN and SITES_VERCEL_TEAM_ID, each falling back to VERCEL_TOKEN and VERCEL_TEAM_ID.
 */
export function sitesConfig(env: Env = process.env): SitesConfig | null {
  const token = setting(env.SITES_VERCEL_TOKEN) ?? setting(env.VERCEL_TOKEN)
  const teamId = setting(env.SITES_VERCEL_TEAM_ID) ?? setting(env.VERCEL_TEAM_ID)
  const holdingProject = setting(env.SITES_HOLDING_PROJECT)
  if (!token || !teamId || !holdingProject) return null
  const domain = (env.SITES_DOMAIN?.trim() || DEFAULT_DOMAIN).toLowerCase()
  if (!DOMAIN_PATTERN.test(domain)) return null
  const shared = teamId === setting(env.VERCEL_TEAM_ID)
  return { token, teamId, domain, holdingProject, shared, protectedProjects: protectedProjectsOf(env) }
}

/** A legacy cookie window longer than this keeps publishing off for long enough to be a mistake worth a warning. */
const LEGACY_WINDOW_WARN_MS = 14 * 24 * 60 * 60 * 1000

let warnedLegacyWindow = false

/** Warns once per process when SESSION_COOKIE_LEGACY_UNTIL is far off. Never logs the date itself. */
function warnLongLegacyWindow(env: Env, now: number) {
  if (warnedLegacyWindow) return
  const until = Date.parse(env.SESSION_COOKIE_LEGACY_UNTIL ?? "")
  if (!Number.isFinite(until) || until - now <= LEGACY_WINDOW_WARN_MS) return
  warnedLegacyWindow = true
  console.warn("SESSION_COOKIE_LEGACY_UNTIL is more than 14 days away, so publishing websites stays off until then.")
}

/**
 * Publishing needs the sites team and the encryption key, and waits until the legacy session cookie (which a
 * published site on a sibling subdomain could set) is no longer accepted.
 */
export function sitePublishingAvailable(env: Env = process.env, now = Date.now()): boolean {
  warnLongLegacyWindow(env, now)
  return sitesConfig(env) !== null && Boolean(env.CLOUDHIKE_ENCRYPTION_KEY) && !legacySessionAccepted(now, env)
}

const LOOPBACK_HOST = /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1?\]|0\.0\.0\.0)$/i

/**
 * Whether NEXT_PUBLIC_APP_URL is AppxPrompt's public https address. A published site bakes it in (its hosts and its
 * backend config), so a local or plain-http one can't go out.
 */
export function appOriginReady(env: Env = process.env): boolean {
  const raw = env.NEXT_PUBLIC_APP_URL?.trim()
  if (!raw) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  return url.protocol === "https:" && !LOOPBACK_HOST.test(url.hostname)
}

/** Whether a publish may start: what `start` checks and the publish panel shows, so the two can't disagree. */
export function sitePublishOpen(env: Env = process.env, now = Date.now()): boolean {
  return sitePublishingAvailable(env, now) && appOriginReady(env)
}

export function siteProjectName(projectId: string): string {
  return `site-${projectId}`
}

export function siteHost(name: string, config: SitesConfig): string {
  return `${name}.${config.domain}`
}
