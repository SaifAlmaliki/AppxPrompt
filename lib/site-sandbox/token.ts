import { createHash, createHmac } from "node:crypto"

export const SITE_PREVIEW_TOKEN_TTL_SECONDS = 3600

function key() {
  const secret = process.env.CLOUDHIKE_ENCRYPTION_KEY
  if (!secret) throw new Error("CLOUDHIKE_ENCRYPTION_KEY is not set")
  return createHash("sha256").update(`appxprompt-site:${secret}`).digest()
}

function sign(secret: Buffer | string, payload: string) {
  return createHmac("sha256", secret).update(payload).digest("base64url")
}

/** The secret a project's preview VM verifies visitor tokens with (its `APPX_PREVIEW_SECRET`). */
export function sitePreviewSecret(projectId: string) {
  return sign(key(), `site-preview:${projectId}`)
}

/** The secret AppxPrompt's own server-side requests present to a project's VM (its `APPX_INTERNAL_SECRET`). */
export function siteInternalSecret(projectId: string) {
  return sign(key(), `site-internal:${projectId}`)
}

/** A token the project's VM accepts at `/appx-enter`; verified there by `site-template/appx/preview-auth.ts`. */
export function createSitePreviewToken(
  projectId: string,
  userId: number,
  now = Date.now(),
  ttl = SITE_PREVIEW_TOKEN_TTL_SECONDS,
) {
  const payload = `${projectId}.${userId}.${Math.floor(now / 1000) + ttl}`
  return `${payload}.${sign(sitePreviewSecret(projectId), payload)}`
}

export function sitePreviewEnterUrl(domain: string, token: string, to = "/") {
  return `${domain}/appx-enter?t=${token}&to=${encodeURIComponent(to)}`
}
