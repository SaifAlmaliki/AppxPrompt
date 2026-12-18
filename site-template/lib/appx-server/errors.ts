// What a site's route can throw to answer with an error. The route kit (runtime.ts) words each answer in the site's
// language, so the messages here are never shown to a visitor.

/** The same list as the generated server/http.ts's FAIL_STATUS, which tests/site-server keeps in step. */
export const SITE_ERROR_STATUS = {
  bad_request: 400,
  sign_in: 401,
  owner_required: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  not_connected: 503,
  unavailable: 503,
} as const

export type SiteErrorCode = keyof typeof SITE_ERROR_STATUS

/** The shape of server/http.ts's HttpError: a `code`, and the `service` that isn't connected. */
export class SiteError extends Error {
  code: SiteErrorCode
  service?: string

  constructor(code: SiteErrorCode, message: string, service?: string) {
    super(message)
    this.name = "SiteError"
    this.code = code
    this.service = service
  }
}

/** A credential the route needs isn't set: the answer names the service, so the owner can connect it. */
export class ServiceNotConnected extends SiteError {
  constructor(service: string) {
    super("not_connected", `${service} isn't connected.`, service)
    this.name = "ServiceNotConnected"
  }
}

export class SignInRequired extends SiteError {
  constructor() {
    super("sign_in", "Sign-in is required.")
    this.name = "SignInRequired"
  }
}

export class Forbidden extends SiteError {
  constructor() {
    super("forbidden", "Not allowed.")
    this.name = "Forbidden"
  }
}

/** Something is already taken. `field` names what, so a page can tell a taken time from a reused key. */
export class Conflict extends SiteError {
  field?: string

  constructor(field?: string) {
    super("conflict", field ? `${field} is taken.` : "Already taken.")
    this.name = "Conflict"
    this.field = field
  }
}

export class RateLimited extends SiteError {
  retryAfterSeconds: number

  constructor(retryAfterSeconds: number) {
    super("rate_limited", "Too many requests.")
    this.name = "RateLimited"
    this.retryAfterSeconds = Number.isFinite(retryAfterSeconds) ? Math.max(1, Math.ceil(retryAfterSeconds)) : 60
  }
}

/** The whole site's form allowance is used up, which is not this visitor's own limit. */
export class SiteBusy extends SiteError {
  retryAfterSeconds: number

  constructor(retryAfterSeconds: number) {
    super("rate_limited", "The site is busy.")
    this.name = "SiteBusy"
    this.retryAfterSeconds = Number.isFinite(retryAfterSeconds) ? Math.max(1, Math.ceil(retryAfterSeconds)) : 60
  }
}

/** The request is wrong. Its message is the answer's, so keep it plain. */
export class BadRequest extends SiteError {
  constructor(message: string) {
    super("bad_request", message)
    this.name = "BadRequest"
  }
}

/** A form's hidden `website` field was filled in, which only a bot does. The bot is told it worked. */
export class HoneypotTripped extends Error {
  constructor() {
    super("The honeypot field was filled in.")
    this.name = "HoneypotTripped"
  }
}
