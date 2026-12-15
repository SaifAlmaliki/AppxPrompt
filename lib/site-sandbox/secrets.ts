// The secrets a website's VM gets in its env, besides the preview's own: the owner secret for the target it runs as,
// the site's server key and, with the integrations on, its services' credentials (lib/site-server/credentials.ts).
// Sent to the VM on stdin only (vercel-site-runner.ts), and redacted from what it prints (siteOutputSecrets).

import { createHash } from "node:crypto"

import { SERVER_KEY_NAME } from "@/lib/services/protocol"
import { type SiteOwnerTarget, siteOwnerSecret } from "@/lib/site-sandbox/token"

/** What siteRuntimeSecrets sends that isn't secret: host and variable names, which the owner may read. */
export const SITE_PUBLIC_RUNTIME_NAMES: readonly string[] = ["APPX_ALLOWED_HOSTS", "APPX_SECRET_NAMES"]

/**
 * `APPX_OWNER_SECRET` for `target`, `APPXPROMPT_SERVER_KEY` when the project has one (loading the project's
 * environment gives it one first), and siteServiceCredentials, which are the same for both targets. A failed load
 * throws.
 */
export async function siteRuntimeSecrets(projectId: string, target: SiteOwnerTarget): Promise<Record<string, string>> {
  // Loaded here, so what imports this (the agent's output cleaning) doesn't load the database until it's called.
  const [{ loadProjectEnvironment }, { siteServiceCredentials }] = await Promise.all([
    import("@/lib/services/store"),
    import("@/lib/site-server/credentials"),
  ])
  const { env } = await loadProjectEnvironment(projectId)
  const serverKey = env[SERVER_KEY_NAME]
  return {
    ...(await siteServiceCredentials(projectId, env)),
    APPX_OWNER_SECRET: siteOwnerSecret(projectId, target),
    ...(typeof serverKey === "string" && serverKey !== "" ? { [SERVER_KEY_NAME]: serverKey } : {}),
  }
}

/** The values of `runtime` that are secret: all but SITE_PUBLIC_RUNTIME_NAMES. */
export function siteRuntimeSecretValues(runtime: Record<string, string>): string[] {
  return Object.entries(runtime).flatMap(([name, value]) => (SITE_PUBLIC_RUNTIME_NAMES.includes(name) ? [] : [value]))
}

/**
 * A digest of the names and values a VM was started with, saved with it, so a change since can be told without
 * keeping any value: sha256 of the sorted [name, value] pairs.
 */
export function siteCredentialsFingerprint(credentials: Record<string, string>): string {
  const pairs = Object.entries(credentials).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash("sha256").update(JSON.stringify(pairs)).digest("hex")
}
