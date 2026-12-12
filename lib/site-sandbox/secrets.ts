// The secrets a website's VM gets in its env, besides the preview's own: the owner secret for the target it runs as
// and the site's server key. Sent to the VM on stdin only (vercel-site-runner.ts), and redacted from what it prints
// (siteOutputSecrets).

import { SERVER_KEY_NAME } from "@/lib/services/protocol"
import { type SiteOwnerTarget, siteOwnerSecret } from "@/lib/site-sandbox/token"

/**
 * `APPX_OWNER_SECRET` for `target`, and `APPXPROMPT_SERVER_KEY` when the project has one (loading the project's
 * environment gives it one first). The services' own secrets are Phase 7's. A failed load throws.
 */
export async function siteRuntimeSecrets(projectId: string, target: SiteOwnerTarget): Promise<Record<string, string>> {
  // Loaded here, so what imports this (the agent's output cleaning) doesn't load the database until it's called.
  const { loadProjectEnvironment } = await import("@/lib/services/store")
  const { env } = await loadProjectEnvironment(projectId)
  const serverKey = env[SERVER_KEY_NAME]
  return {
    APPX_OWNER_SECRET: siteOwnerSecret(projectId, target),
    ...(typeof serverKey === "string" && serverKey !== "" ? { [SERVER_KEY_NAME]: serverKey } : {}),
  }
}
