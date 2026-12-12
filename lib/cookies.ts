// Host-only cookie names and options, safe on the client and the server. A `__Host-` cookie must be Secure,
// at Path=/ and without a Domain, so a published site on a sibling subdomain can't set or replace it.
// Local development is plain http, so there the names stay unprefixed.

const HOST_PREFIX = "__Host-"

export function secureCookies(): boolean {
  return process.env.NODE_ENV === "production"
}

export function hostCookieName(base: string, secure: boolean): string {
  return secure ? `${HOST_PREFIX}${base}` : base
}

export function hostCookieOptions(
  maxAge: number,
  secure = secureCookies(),
): { httpOnly: true; secure: boolean; sameSite: "lax"; path: "/"; maxAge: number } {
  return { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge }
}

/**
 * What deletes a cookie set with `hostCookieOptions`. A delete sends no Secure unless asked, and the browser
 * ignores a `__Host-` Set-Cookie without it, so a `__Host-` name always gets Secure.
 */
export function hostCookieDeletion(name: string, secure = secureCookies()): { name: string; path: "/"; secure: boolean } {
  return { name, path: "/", secure: secure || name.startsWith(HOST_PREFIX) }
}
