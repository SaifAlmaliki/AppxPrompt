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

export const SITE_OWNER_TOKEN_TTL_SECONDS = 300

/** Which copy of the site an owner secret is for. The preview VM runs model-written code, so it never gets "live"'s. */
export type SiteOwnerTarget = "preview" | "live"

const OWNER_TARGETS: readonly SiteOwnerTarget[] = ["preview", "live"]

/** The secret a project's site proves its owner with (its `APPX_OWNER_SECRET`), one for the preview and one live. */
export function siteOwnerSecret(projectId: string, target: SiteOwnerTarget) {
  if (!OWNER_TARGETS.includes(target)) throw new TypeError("An owner secret is for the preview or the live site")
  return sign(key(), `site-owner:${target}:${projectId}`)
}

/**
 * A short-lived link token the site's `/api/appx/owner` route turns into an owner session; verified there by the
 * generated server/owner.ts with the purpose "owner-link".
 */
export function createSiteOwnerToken(
  projectId: string,
  userId: number,
  target: SiteOwnerTarget,
  now = Date.now(),
  ttl = SITE_OWNER_TOKEN_TTL_SECONDS,
) {
  const payload = `${projectId}.${userId}.${Math.floor(now / 1000) + ttl}`
  return `${payload}.${sign(siteOwnerSecret(projectId, target), `owner-link:${payload}`)}`
}

/**
 * The token AppxPrompt's own ownership record for a custom domain carries (`_appxprompt.<domain>`). The same every
 * time for a project and domain, so the owner can add the record before connecting. Public once it's in DNS: it only
 * says this project may use this domain.
 */
export function siteDomainToken(projectId: string, domain: string) {
  return sign(key(), `site-domain|${projectId}|${domain}`)
}

export function sitePreviewEnterUrl(domain: string, token: string, to = "/") {
  return `${domain}/appx-enter?t=${token}&to=${encodeURIComponent(to)}`
}
