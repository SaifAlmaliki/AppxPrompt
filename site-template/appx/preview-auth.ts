// Web Crypto only: shared by proxy.ts inside the preview VM and by AppxPrompt's tests.

export const PREVIEW_COOKIE = "appx_preview"
export const INTERNAL_HEADER = "x-appxprompt-internal"

const encoder = new TextEncoder()

/** Compares two strings without an early exit on the first differing character. */
export function constantTimeEqual(a: string, b: string) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function base64url(bytes: ArrayBuffer) {
  let binary = ""
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

async function sign(secret: string, payload: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return base64url(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)))
}

/** The token's expiry in epoch seconds, or null when it is not a well-formed token. */
export function previewTokenExpiry(token: string): number | null {
  if (typeof token !== "string") return null
  const parts = token.split(".")
  if (parts.length !== 4 || !/^\d+$/.test(parts[1]) || !/^\d+$/.test(parts[2]) || !parts[3]) return null
  const exp = Number(parts[2])
  return Number.isSafeInteger(exp) ? exp : null
}

/** Whether `token` was signed with `secret` for `projectId` and is unexpired at `nowSeconds`. Never throws. */
export async function verifyPreviewToken(token: string, projectId: string, secret: string, nowSeconds: number) {
  try {
    if (!secret || !projectId) return false
    const exp = previewTokenExpiry(token)
    if (exp === null || exp <= nowSeconds) return false
    const parts = token.split(".")
    if (parts[0] !== projectId) return false
    return constantTimeEqual(await sign(secret, parts.slice(0, 3).join(".")), parts[3])
  } catch {
    return false
  }
}

/**
 * A same-origin path to return to after entering: exactly one leading `/`, no `\`, no control characters.
 * Returns the resolved form, since `.`/`..` (and `%2e`) segments can resolve `/.//evil.com` into `//evil.com`.
 */
export function safeReturnPath(to: string | null): string {
  if (typeof to !== "string" || !to.startsWith("/") || to.startsWith("//")) return "/"
  if (to.includes("\\") || /[\u0000-\u001f\u007f]/.test(to)) return "/"
  try {
    const base = "http://appx.invalid"
    const url = new URL(to, base)
    if (url.origin !== base || !url.pathname.startsWith("/") || url.pathname.startsWith("//")) return "/"
    return url.pathname + url.search + url.hash
  } catch {
    return "/"
  }
}
