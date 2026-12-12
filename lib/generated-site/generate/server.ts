// Writes a generated site's server plumbing: lib/env.ts, which checks its secrets, server/http.ts, which
// every route answers through, and lib/site-hosts.json, the hosts its security headers allow.

import type { SiteBackend } from "@/lib/site-protocol"

/** A server environment variable the site reads through lib/env.ts. `schema` is Zod 4 source. */
export type SiteEnvVar = { name: string; schema: string; purpose: string }

export const SITE_ENV_VARS: readonly SiteEnvVar[] = [
  {
    name: "SITE_URL",
    schema: 'z.url().default("http://localhost:3000")',
    purpose: "The site's public address, for metadata, the sitemap and robots.txt.",
  },
  {
    name: "APPX_PROJECT_ID",
    schema: "z.string().min(1).optional()",
    purpose: "The AppxPrompt project this site belongs to. Set by AppxPrompt.",
  },
  {
    name: "APPX_OWNER_SECRET",
    schema: "z.string().min(1).optional()",
    purpose: "Proves the site's owner to the site. Set by AppxPrompt; never send it anywhere.",
  },
  {
    name: "APPX_PREVIEW_SECRET",
    schema: "z.string().min(1).optional()",
    purpose: "Lets AppxPrompt's preview open the site. Set by AppxPrompt.",
  },
  {
    name: "APPXPROMPT_SERVER_KEY",
    schema: "z.string().min(1).optional()",
    purpose: "The site's key to its data on AppxPrompt. Only server/data.ts sends it, and only to that API.",
  },
]

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/

/** The content of lib/env.ts. Every variable is server-only: the file throws if a client component imports it. */
export function siteEnvFile(vars: readonly SiteEnvVar[] = SITE_ENV_VARS): string {
  const seen = new Set<string>()
  for (const variable of vars) {
    if (!ENV_NAME.test(variable.name)) throw new Error(`${JSON.stringify(variable.name)} isn't an environment variable name`)
    if (variable.name.startsWith("NEXT_PUBLIC_"))
      throw new Error(`${variable.name} would reach the browser; lib/env.ts only holds server variables`)
    if (seen.has(variable.name)) throw new Error(`${variable.name} is listed twice`)
    seen.add(variable.name)
  }
  const server = vars
    .map((variable) => {
      const purpose = variable.purpose.replace(/\s+/g, " ").trim()
      return `${purpose ? `    // ${purpose}\n` : ""}    ${variable.name}: ${variable.schema},\n`
    })
    .join("")
  return `import "server-only";

import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
${server}  },
  experimental__runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
`
}

export const SITE_HTTP_FILE = `import "server-only";

import type { z } from "zod";

export const FAIL_STATUS = {
  bad_request: 400,
  sign_in: 401,
  owner_required: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  not_connected: 503,
  unavailable: 503,
} as const;

export type FailCode = keyof typeof FAIL_STATUS;

/** Throw it from a route to answer with \`fail(code, message)\`. \`service\` names a service that isn't connected yet. */
export class HttpError extends Error {
  code: FailCode;
  service?: string;

  constructor(code: FailCode, message: string, service?: string) {
    super(message);
    this.name = "HttpError";
    this.code = code;
    this.service = service;
  }
}

function json(body: unknown, status: number, headers?: HeadersInit): Response {
  const merged = new Headers(headers);
  merged.set("content-type", "application/json");
  return new Response(JSON.stringify(body ?? null), { status, headers: merged });
}

export function ok(body: unknown, status = 200): Response {
  return json(body, status);
}

/**
 * Answers \`{ error: { code, message, service?, field? } }\`. The message is shown to visitors, so keep it plain.
 * \`field\` names the field a conflict is about.
 */
export function fail(
  code: FailCode,
  message: string,
  init?: { service?: string; field?: string; headers?: HeadersInit },
): Response {
  const error = {
    code,
    message,
    ...(init?.service ? { service: init.service } : {}),
    ...(init?.field ? { field: init.field } : {}),
  };
  return json({ error }, FAIL_STATUS[code], init?.headers);
}

type Issue = { path?: readonly PropertyKey[]; message?: unknown };

function isZodError(error: unknown): error is { issues: Issue[] } {
  return (
    error instanceof Error && error.name === "ZodError" && Array.isArray((error as { issues?: unknown }).issues)
  );
}

// server/data.ts's errors, told apart by name so neither file imports the other.
function isNamed(error: unknown, name: string): error is Error & { field?: unknown } {
  return error instanceof Error && error.name === name;
}

/** The answer for anything a route throws. Unexpected errors are logged here and never sent to the visitor. */
export function jsonError(error: unknown): Response {
  if (error instanceof HttpError) return fail(error.code, error.message, { service: error.service });
  if (isNamed(error, "RecordConflictError"))
    return fail("conflict", error.message, { field: typeof error.field === "string" ? error.field : undefined });
  if (isNamed(error, "RecordInputError")) return fail("bad_request", error.message);
  if (isNamed(error, "SignInRequired")) return fail("sign_in", error.message);
  if (isNamed(error, "BackendNotConnected")) return fail("not_connected", error.message, { service: "backend" });
  if (isZodError(error)) {
    const issue = error.issues[0];
    const path = issue?.path?.length ? issue.path.map(String).join(".") : "the request";
    const message = typeof issue?.message === "string" ? issue.message : "Invalid value";
    return fail("bad_request", "Please check " + path + ": " + message);
  }
  if (error instanceof SyntaxError) return fail("bad_request", "The request wasn't valid JSON.");
  console.error(error);
  return json({ error: { code: "unavailable", message: "Something went wrong. Try again." } }, 500);
}

/** Wraps a route handler so whatever it throws becomes a \`jsonError\` answer. */
export function withErrors<A extends unknown[]>(handler: (request: Request, ...args: A) => Promise<Response> | Response) {
  return async (request: Request, ...args: A): Promise<Response> => {
    try {
      return await handler(request, ...args);
    } catch (error) {
      return jsonError(error);
    }
  };
}

/** The request's JSON body, checked against \`schema\`. A failed check reaches \`jsonError\` as a 400. */
export async function parseJson<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new HttpError("bad_request", "The request wasn't valid JSON.");
  }
  return schema.parse(body);
}

/** fetch() that gives up after \`ms\`, so a slow service can't hold a route open. */
export async function fetchWithTimeout(input: string | URL, init?: RequestInit, ms = 10_000): Promise<Response> {
  const timeout = AbortSignal.timeout(ms);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    return await fetch(input, { ...init, signal });
  } catch (error) {
    if (timeout.aborted) throw new HttpError("unavailable", "The service took too long to answer.");
    throw error;
  }
}
`

/** The hosts a site's security headers allow, besides its own. */
export type SiteHosts = { images: string[]; connect: string[]; frameAncestors: string[] }

const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/

// Only a plain https address counts, since what comes out goes straight into a Content-Security-Policy.
function httpsUrl(value: string | undefined): URL | null {
  if (!value) return null
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== "https:" || url.username || url.password || !HOSTNAME.test(url.hostname)) return null
  return url
}

// AppxPrompt running on this machine over http. Only a local AppxPrompt writes such an address, so a deployed
// one never lets a local page frame its previews.
function localHttpOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" || url.username || url.password) return undefined
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" ? url.origin : undefined
}

function list(values: (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort()
}

/** The hosts lib/site-hosts.json lets a site show images from: ImageKit's, when it's set. */
export function siteImageHosts(): string[] {
  return list([httpsUrl(process.env.IMAGEKIT_URL_ENDPOINT)?.host])
}

/** AppxPrompt's own origin, when NEXT_PUBLIC_APP_URL is a plain https address. */
export function siteAppOrigin(): string | undefined {
  return httpsUrl(process.env.NEXT_PUBLIC_APP_URL)?.origin
}

/**
 * The content of lib/site-hosts.json, from AppxPrompt's own settings and the site's backend: the browser calls
 * AppxPrompt's data API and, once the site has one, CloudHike Auth. A published site (`publish`) never lets a local
 * AppxPrompt frame it.
 */
export function siteHostsFile(backend?: SiteBackend | null, options: { publish?: boolean } = {}): string {
  const app = siteAppOrigin()
  const localApp = options.publish ? undefined : localHttpOrigin(process.env.NEXT_PUBLIC_APP_URL)
  const auth = httpsUrl(backend?.authUrl ?? undefined)?.origin
  const hosts: SiteHosts = { images: siteImageHosts(), connect: list([app, auth]), frameAncestors: list([app, localApp]) }
  const sorted = { connect: hosts.connect, frameAncestors: hosts.frameAncestors, images: hosts.images }
  return JSON.stringify(sorted, null, 2) + "\n"
}
