type Env = Record<string, string | undefined>

/**
 * API paths the origin check skips. Each takes cross-origin calls by design and
 * reads none of AppxPrompt's cookies, so a sibling site gains nothing by calling it.
 */
export const ORIGIN_CHECK_EXEMPT: readonly { prefix: string; reason: string }[] = [
  { prefix: "/api/apps/", reason: "The generated apps' and sites' gateway. It sends CORS * and uses no AppxPrompt cookies." },
  { prefix: "/api/jobs/", reason: "CloudHike Jobs, signed." },
  { prefix: "/api/billing/webhook", reason: "Stripe, signed." },
]

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

let warnedExtraOrigins = false

function originOf(value: string | undefined) {
  if (!value) return null
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

/** APP_EXTRA_ORIGINS: comma-separated bare https origins, such as https://www.appxprompt.com. */
function extraOrigins(raw: string | undefined) {
  const valid: string[] = []
  let invalid = 0
  for (const entry of (raw ?? "").split(",").map((e) => e.trim()).filter(Boolean)) {
    let url: URL | null = null
    try {
      url = new URL(entry)
    } catch {}
    if (url && url.protocol === "https:" && url.origin === entry.replace(/\/$/, "")) valid.push(url.origin)
    else invalid++
  }
  if (invalid && !warnedExtraOrigins) {
    warnedExtraOrigins = true
    // The count only: the entries may be anything someone pasted.
    console.warn(`APP_EXTRA_ORIGINS has ${invalid} entr${invalid === 1 ? "y" : "ies"} that isn't a bare https origin; ignoring ${invalid === 1 ? "it" : "them"}.`)
  }
  return valid
}

/** The origins AppxPrompt's own pages call the API from. */
export function appOrigins(request: Request, env: Env = process.env): string[] {
  const requestOrigin = new URL(request.url).origin
  const appOrigin = originOf(env.NEXT_PUBLIC_APP_URL)
  const origins = appOrigin ? [appOrigin] : [requestOrigin]
  // Local dev and AppxPrompt's own preview deployments are served from wherever they are.
  if (appOrigin && env.VERCEL_ENV !== "production") origins.push(requestOrigin)
  origins.push(...extraOrigins(env.APP_EXTRA_ORIGINS))
  return [...new Set(origins)]
}

function exempt(pathname: string) {
  return ORIGIN_CHECK_EXEMPT.some(({ prefix }) =>
    prefix.endsWith("/") ? pathname.startsWith(prefix) : pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

export function originCheckApplies(method: string, pathname: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase()) && pathname.startsWith("/api/") && !exempt(pathname)
}

function refuse() {
  return Response.json({ code: "cross-origin" }, { status: 403 })
}

/**
 * Refuses a state-changing API request another site made with the signed-in
 * person's cookies. SameSite=Lax doesn't, because the published sites on
 * *.appxprompt.com are the same site as AppxPrompt.
 */
export function assertSameOrigin(request: Request, env: Env = process.env): Response | null {
  if (!originCheckApplies(request.method, new URL(request.url).pathname)) return null

  const origin = request.headers.get("origin")
  if (origin !== null) return appOrigins(request, env).includes(origin) ? null : refuse()

  // Without Origin: a client that sends no Sec-Fetch-Site isn't a browser, so it carries no ambient cookies.
  const site = request.headers.get("sec-fetch-site")
  return site === null || site === "same-origin" ? null : refuse()
}
