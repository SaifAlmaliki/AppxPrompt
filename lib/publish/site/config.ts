// The sites team: published websites live on their own Vercel team, with their own token. The main
// VERCEL_TOKEN / VERCEL_TEAM_ID / VERCEL_PROJECT_ID belong to the preview sandboxes and AppxPrompt itself.

import { legacySessionAccepted } from "@/lib/session"

type Env = Record<string, string | undefined>

export type SitesConfig = { token: string; teamId: string; domain: string; holdingProject: string }

const DEFAULT_DOMAIN = "appxprompt.com"
const DOMAIN_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/

/** Null unless the sites token, team and holding project are all set and the domain is a domain. */
export function sitesConfig(env: Env = process.env): SitesConfig | null {
  const token = env.SITES_VERCEL_TOKEN?.trim()
  const teamId = env.SITES_VERCEL_TEAM_ID?.trim()
  const holdingProject = env.SITES_HOLDING_PROJECT?.trim()
  if (!token || !teamId || !holdingProject) return null
  const domain = (env.SITES_DOMAIN?.trim() || DEFAULT_DOMAIN).toLowerCase()
  if (!DOMAIN_PATTERN.test(domain)) return null
  return { token, teamId, domain, holdingProject }
}

/**
 * Publishing needs the sites team and the encryption key, and waits until the legacy session cookie (which a
 * published site on a sibling subdomain could set) is no longer accepted.
 */
export function sitePublishingAvailable(env: Env = process.env, now = Date.now()): boolean {
  return sitesConfig(env) !== null && Boolean(env.CLOUDHIKE_ENCRYPTION_KEY) && !legacySessionAccepted(now, env)
}

export function siteProjectName(projectId: string): string {
  return `site-${projectId}`
}

export function siteHost(name: string, config: SitesConfig): string {
  return `${name}.${config.domain}`
}
