// What the launcher's front server lets through to next dev. next dev answers its own dev endpoints (source maps,
// the HMR socket, the dev overlay's helpers) before proxy.ts runs, so every request is checked here first.
// proxy.ts stays behind it: it still owns /appx-enter, the cookie and the /appx-internal answers.

import { constantTimeEqual, PREVIEW_COOKIE, verifyPreviewToken } from "./preview-auth.ts"

/** Never served, even to the owner: they control next dev itself, not just the site. */
const BLOCKED = ["/_next/mcp", "__nextjs_attach-nodejs-inspector"]
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]

/** The raw URL, lowercased, decoded and resolved the ways next might read it. */
function readings(rawUrl) {
  const out = [rawUrl.toLowerCase()]
  try {
    out.push(decodeURIComponent(rawUrl).toLowerCase())
  } catch {
    // Malformed escapes: the raw reading stays.
  }
  for (const value of [...out]) {
    for (const make of [() => new URL(value, "http://n"), () => new URL(`http://n${value}`)]) {
      try {
        out.push(make().pathname)
      } catch {
        // Not a URL this way.
      }
    }
  }
  return out
}

function previewCookie(header) {
  if (typeof header !== "string") return null
  for (const part of header.split(";")) {
    const eq = part.indexOf("=")
    if (eq !== -1 && part.slice(0, eq).trim() === PREVIEW_COOKIE) return part.slice(eq + 1).trim()
  }
  return null
}

/**
 * @param {{ method: string; rawUrl: string; cookieHeader?: string; internalHeader?: string; isUpgrade: boolean }} request
 * @param {{ APPX_PROJECT_ID?: string; APPX_PREVIEW_SECRET?: string; APPX_INTERNAL_SECRET?: string }} env
 * @returns {Promise<"pass" | "unauthorized" | "blocked">}
 */
export async function gateDecision(request, env, nowSeconds = Math.floor(Date.now() / 1000)) {
  const rawUrl = typeof request.rawUrl === "string" ? request.rawUrl : ""
  const seen = readings(rawUrl)
  if (seen.some((reading) => BLOCKED.some((blocked) => reading.includes(blocked)))) return "blocked"

  const secret = env.APPX_INTERNAL_SECRET
  const internal = !!secret && typeof request.internalHeader === "string" && constantTimeEqual(request.internalHeader, secret)
  if (internal) return "pass"
  if (seen.some((reading) => reading.startsWith("/appx-internal"))) return "unauthorized"

  // The one way in without credentials: proxy.ts checks the token and sets the cookie. Compared raw, unnormalised.
  if (!request.isUpgrade && request.method === "GET" && (rawUrl === "/appx-enter" || rawUrl.startsWith("/appx-enter?"))) {
    return "pass"
  }

  const token = previewCookie(request.cookieHeader)
  if (token && (await verifyPreviewToken(token, env.APPX_PROJECT_ID ?? "", env.APPX_PREVIEW_SECRET ?? "", nowSeconds))) {
    return "pass"
  }
  return "unauthorized"
}

/**
 * The headers sent on to next dev. Host is kept, so redirects and server actions see the public host. On next's dev
 * resources, an Origin that is exactly this host over https becomes the internal origin, which next's cross-origin
 * check accepts; any other Origin is left for that check to refuse.
 * @param {Record<string, string | string[] | undefined>} headers
 * @param {{ rawUrl: string; internalOrigin: string; upgrade?: boolean }} options
 */
export function upstreamHeaders(headers, { rawUrl, internalOrigin, upgrade = false }) {
  /** @type {Record<string, string | string[]>} */
  const out = {}
  for (const [name, value] of Object.entries(headers)) if (value !== undefined) out[name.toLowerCase()] = value
  if (!upgrade) {
    const listed = typeof out.connection === "string" ? out.connection.split(",").map((name) => name.trim().toLowerCase()) : []
    for (const name of [...HOP_BY_HOP, ...listed]) delete out[name]
  }
  // Only the path: a page's query or fragment may mention /_next too.
  const end = rawUrl.search(/[?#]/)
  const path = (end === -1 ? rawUrl : rawUrl.slice(0, end)).toLowerCase()
  const devResource = path.includes("/_next") || path.includes("/__nextjs")
  if (devResource && typeof out.host === "string" && out.origin === `https://${out.host}`) out.origin = internalOrigin
  return out
}
