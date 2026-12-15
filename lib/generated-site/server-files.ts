// Writes a generated site's server/data.ts: how its routes and server components reach the site's records on
// AppxPrompt's data API, with the site's server key, which never leaves the server. Also the rest of its server
// plumbing: lib/env.ts, server/http.ts, server/auth.ts, and lib/api.ts, which pages call the routes with.

import type { SiteFile } from "@/lib/generated-site/files"
import { SITE_BACKEND_COPY, SITE_HOLDS_SOURCE, SITE_NO_ID_SOURCE, siteBackendConfig } from "@/lib/generated-site/generate/backend"
import { checkSiteCollections, siteSchemaName } from "@/lib/generated-site/generate/data"
import { SITE_SERVER_MESSAGES, siteEnvFile, siteHttpFile } from "@/lib/generated-site/generate/server"
import type { SitePlan } from "@/lib/site-protocol"

/** How long a server call to the data API may take before it's given up. */
export const SERVER_DATA_TIMEOUT_MS = 10_000

// Only an absolute address can be fetched from the server; anything else counts as not connected.
function serverApiUrl(plan: SitePlan): string | null {
  const config = siteBackendConfig(plan.backend)
  if (config.provider !== "cloudhike" || !/^https?:\/\/[^/]/.test(config.apiUrl)) return null
  return config.apiUrl
}

function dataFile(plan: SitePlan): string {
  const collections = Array.isArray(plan.collections) ? plan.collections : []
  checkSiteCollections(collections)
  const copy = SITE_BACKEND_COPY[plan.locale === "ar" ? "ar" : "en"]
  const schemas = collections.map((collection) => ({ name: collection.name, schema: siteSchemaName(collection.typeName) }))
  const imported = schemas.map((entry) => entry.schema).sort()
  const entries = schemas.map((entry) => `  ${JSON.stringify(entry.name)}: ${entry.schema},\n`).join("")
  return `import "server-only";

import { z } from "zod";

import { env } from "@/lib/env";
${imported.length > 0 ? `import { ${imported.join(", ")} } from "@/lib/schemas";\n` : ""}import { HttpError, isDryRun } from "@/server/http";

// The site's records live on AppxPrompt's data API. Only this file holds the site's server key, and it only ever
// sends it there: a page or a client component never sees it.

const API_URL: string | null = ${JSON.stringify(serverApiUrl(plan))};
const TIMEOUT_MS = ${SERVER_DATA_TIMEOUT_MS};

const COPY = ${JSON.stringify(copy, null, 2)};

/** Each collection's schema from lib/schemas, which the gateway's answers are checked against. */
const SCHEMAS: Record<string, z.ZodObject> = {
${entries}};

// A collection the plan doesn't have: its records are only known to have an id.
const ANY_RECORD = z.looseObject({ id: z.string() });

const COLLECTION_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

type Mode = { kind: "app" } | { kind: "caller"; request: Request };
type Stamp = "id" | "createdAt" | "updatedAt";
type Answer = { message?: unknown; code?: unknown; field?: unknown } | null;

/** The site's backend isn't connected, or doesn't take the site's server key. Routes answer it as 503. */
export class BackendNotConnected extends Error {
  constructor() {
    super(COPY.needsBackend);
    this.name = "BackendNotConnected";
  }
}

/** The request needs a signed-in visitor. Routes answer it as 401. */
export class SignInRequired extends Error {
  constructor() {
    super(COPY.signInRequired);
    this.name = "SignInRequired";
  }
}

/** The data API is turning the site's calls away for a moment. Routes answer it as 503, asking to try again later. */
export class BackendBusy extends Error {
  readonly status = 429;

  constructor() {
    super(COPY.unreachable);
    this.name = "BackendBusy";
  }
}

/** The backend refused the values, with its message for the visitor. Routes answer it as 400. */
export class RecordInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordInputError";
  }
}

/**
 * Another record already has a unique value, such as a time that was just booked, or an idempotency key was used
 * for different details. \`field\` names the field. Routes answer it as 409 "conflict", never as done.
 */
export class RecordConflictError extends Error {
  field?: string;

  constructor(message: string, field?: string) {
    super(message);
    this.name = "RecordConflictError";
    this.field = field;
  }
}

/**
 * A write in AppxPrompt's test call of a route (a dry run), refused before anything is sent: the test never saves.
 * The route answers it as 200 { dryRun: true }.
 */
export class DryRunWrite extends Error {
  constructor() {
    super("A dry run doesn't save anything.");
    this.name = "DryRunWrite";
  }
}

function refuseInDryRun(): void {
  if (isDryRun()) throw new DryRunWrite();
}

export interface ServerCollection<T> {
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  insert(values: Omit<T, Stamp>): Promise<T>;
  update(id: string, changes: Partial<Omit<T, Stamp>>): Promise<T | null>;
  remove(id: string): Promise<void>;
  /**
   * Inserts the values with \`idempotencyKey: key\`, once: sent again with the same key and details, it returns the
   * first record with \`created: false\`. The same key with different details throws RecordConflictError.
   * Use it for bookings, orders and payment events.
   */
  insertOnce(values: Omit<T, Stamp | "idempotencyKey">, key: string): Promise<{ record: T; created: boolean }>;
}

${SITE_HOLDS_SOURCE}
const fields = (value: unknown) => value as Record<string, unknown>;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function answerOf(body: unknown): Answer {
  return typeof body === "object" && body !== null ? (body as Answer) : null;
}

const isOk = (status: number) => status >= 200 && status < 300;

${SITE_NO_ID_SOURCE}
function recordSchema(name: string): z.ZodType {
  return Object.hasOwn(SCHEMAS, name) ? SCHEMAS[name].partial().extend({ id: z.string() }) : ANY_RECORD;
}

// What a gateway answer that isn't a success means. Its body is never logged.
function failure(mode: Mode, status: number, body: unknown): Error {
  const answer = answerOf(body);
  const message = text(answer?.message) ?? COPY.unreachable;
  if (status === 400) return new RecordInputError(message);
  if (status === 409) return new RecordConflictError(message, text(answer?.field));
  // In app mode only the key is checked, so a 401 means it was rotated or revoked.
  if (status === 401) return mode.kind === "caller" ? new SignInRequired() : new BackendNotConnected();
  if (status === 429) return new BackendBusy();
  return new Error("The backend answered " + status);
}

async function send(
  mode: Mode,
  name: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  // Every write is refused in a dry run, whichever method sends it.
  if ((init.method ?? "GET") !== "GET") refuseInDryRun();
  const key = env.APPXPROMPT_SERVER_KEY;
  if (!API_URL || !key) throw new BackendNotConnected();
  if (!COLLECTION_NAME.test(name)) throw new Error("There's no collection called " + JSON.stringify(name));

  const headers: Record<string, string> = { "x-appxprompt-server-key": key };
  if (mode.kind === "app") {
    headers["x-appxprompt-as"] = "app";
  } else {
    // Only who's asking is passed on. Whatever else the request carries stays here.
    const authorization = mode.request.headers.get("authorization");
    const device = mode.request.headers.get("x-device-id");
    if (authorization) headers.authorization = authorization;
    if (device) headers["x-device-id"] = device;
  }
  if (init.body !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(API_URL + "/collections/" + encodeURIComponent(name) + path, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      // A redirect would carry the key to wherever it points.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    console.error("Couldn't reach the backend for the " + name + " collection");
    throw new HttpError("unavailable", COPY.unreachable);
  }
  const body: unknown = await response.json().catch(() => null);
  return { status: response.status, body };
}

// The gateway's answer is outside the site's data, so it's checked like a visitor's. One that doesn't fit is the
// backend's fault, never the visitor's: it answers 503, and only the collection and status are logged.
function checked<R>(name: string, status: number, schema: z.ZodType, value: unknown): R {
  const result = schema.safeParse(value);
  if (result.success) return result.data as R;
  console.error("The backend's answer for the " + name + " collection (" + status + ") didn't match its schema");
  throw new HttpError("unavailable", COPY.unreachable);
}

function collection<T>(mode: Mode, name: string): ServerCollection<T> {
  const schema = recordSchema(name);
  const one = (id: string) => "/" + encodeURIComponent(id);

  async function list(): Promise<T[]> {
    const { status, body } = await send(mode, name, "");
    if (!isOk(status)) throw failure(mode, status, body);
    return checked<T[]>(name, status, z.array(schema), answerOf(body) && fields(body).items);
  }

  // One record, or null when there's none with that id.
  async function record(id: string, init?: { method?: string; body?: unknown }): Promise<T | null> {
    if (isNoId(id)) return null;
    const { status, body } = await send(mode, name, one(id), init);
    if (status === 404) return null;
    if (!isOk(status)) throw failure(mode, status, body);
    return checked<T>(name, status, schema, body);
  }

  async function insert(values: unknown): Promise<{ status: number; body: unknown }> {
    return send(mode, name, "", { method: "POST", body: values });
  }

  return {
    list,
    get: (id) => record(id),
    async insert(values) {
      refuseInDryRun();
      const { status, body } = await insert(values);
      if (!isOk(status)) throw failure(mode, status, body);
      return checked<T>(name, status, schema, body);
    },
    async update(id, changes) {
      refuseInDryRun();
      return record(id, { method: "PATCH", body: changes });
    },
    async remove(id) {
      refuseInDryRun();
      if (isNoId(id)) return;
      const { status, body } = await send(mode, name, one(id), { method: "DELETE" });
      if (!isOk(status) && status !== 404) throw failure(mode, status, body);
    },
    async insertOnce(values, key) {
      refuseInDryRun();
      if (typeof key !== "string" || key === "") throw new TypeError("insertOnce needs a key");
      const sent = { ...fields(values), idempotencyKey: key };
      const { status, body } = await insert(sent);
      if (isOk(status)) return { record: checked<T>(name, status, schema, body), created: true };
      const answer = answerOf(body);
      if (status !== 409 || answer?.code !== "unique") throw failure(mode, status, body);
      // Maybe a retry of a request that went through. The gateway names the first unique field it checked, which
      // may be the slot the first request took, so the key is looked up whichever it names. A list that fails
      // throws why, rather than the bare conflict.
      const earlier = (await list()).find((item) => fields(item).idempotencyKey === key);
      const reused = new RecordConflictError(COPY.keyReused, "idempotencyKey");
      const field = text(answer.field);
      // Without a record of its own, a taken key belongs to a request this caller can't see, and a taken slot is taken.
      if (!earlier) throw field === "idempotencyKey" ? reused : new RecordConflictError(text(answer.message) ?? COPY.unreachable, field);
      if (holds(fields(earlier), sent)) return { record: earlier, created: false };
      throw reused;
    },
  };
}

export const data = {
  /** The site's records as the person who made the request sees them: only their own. */
  asCaller(request: Request) {
    return { collection: <T = Record<string, unknown>>(name: string) => collection<T>({ kind: "caller", request }, name) };
  },
  /** Every record of the site, whoever owns it. Use it only for what the site itself does. */
  asApp() {
    return { collection: <T = Record<string, unknown>>(name: string) => collection<T>({ kind: "app" }, name) };
  },
};
`
}

/** The server's access to the site's records, the only file that holds the server key. */
export const SITE_DATA_FILE = "server/data.ts"

/** server/data.ts, the server's access to the site's records. */
export function siteServerFiles(plan: SitePlan): SiteFile[] {
  return [{ path: SITE_DATA_FILE, content: dataFile(plan) }]
}

// CloudHike Auth's address, when it's one the server may call (https only, without a trailing slash), and its host.
function serverAuth(plan: SitePlan): { url: string; host: string; key: string | null } | null {
  const config = siteBackendConfig(plan.backend)
  if (config.provider !== "cloudhike" || !config.authUrl || !/^https:\/\/[^/]/.test(config.authUrl)) return null
  const url = config.authUrl.replace(/\/+$/, "")
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return null
  }
  return host ? { url, host, key: config.authKey } : null
}

/** The host server/auth.ts calls CloudHike Auth on, or null when it calls none. It must be one of APPX_ALLOWED_HOSTS. */
export function siteAuthHost(plan: SitePlan): string | null {
  return serverAuth(plan)?.host ?? null
}

/** server/auth.ts: who sent a route's request, asked of CloudHike Auth through the kit's serverFetch. */
export function siteAuthFile(plan: SitePlan): string {
  const auth = serverAuth(plan)
  return `import "server-only";

import { BackendBusy, SignInRequired } from "@/server/data";
import { serverFetch } from "@/server/http";

// Who sent a route's request: the visitor signed in to the site. The browser sends its CloudHike Auth session as a
// bearer token (lib/api.ts's callApi does), and CloudHike Auth says whose it is. Its host must be one of
// APPX_ALLOWED_HOSTS, as every host serverFetch calls.

const AUTH_URL: string | null = ${JSON.stringify(auth?.url ?? null)};
const AUTH_KEY: string | null = ${JSON.stringify(auth?.key ?? null)};

const BEARER = /^Bearer\\s+(\\S+)$/i;

export type Caller = { id: string; email: string; name: string };

type Session = { user?: { id?: unknown; email?: unknown; name?: unknown } } | null;

/** Who sent the request, or null when nobody is signed in. It only throws when sign-in itself is down or busy. */
export async function getCaller(request: Request): Promise<Caller | null> {
  const token = request.headers.get("authorization")?.match(BEARER)?.[1];
  if (!token || !AUTH_URL) return null;
  const headers: Record<string, string> = { authorization: "Bearer " + token };
  if (AUTH_KEY) headers["x-api-key"] = AUTH_KEY;
  const response = await serverFetch(AUTH_URL + "/get-session", { headers, cache: "no-store" });
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) throw new BackendBusy();
    throw new Error("Sign-in answered " + response.status);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const session = (await response.json().catch(() => null)) as Session;
  const user = session?.user;
  if (typeof user?.id !== "string" || typeof user.email !== "string" || !user.id || !user.email) return null;
  const name = typeof user.name === "string" && user.name ? user.name : user.email.split("@")[0];
  return { id: user.id, email: user.email, name };
}

/** The signed-in visitor. Nobody signed in throws SignInRequired, which answers 401 sign_in. */
export async function requireCaller(request: Request): Promise<Caller> {
  const caller = await getCaller(request);
  if (!caller) throw new SignInRequired();
  return caller;
}
`
}

/** How long a page waits for one of the site's routes: a little over the kit's 30-second limit. */
export const SITE_API_TIMEOUT_MS = 35_000

/** lib/api.ts: how pages call the site's own routes. Client code: it reads only NODE_ENV and imports nothing server-only. */
export function siteApiClientFile(plan: SitePlan): string {
  const messages = SITE_SERVER_MESSAGES[plan.locale === "ar" ? "ar" : "en"]
  return `"use client";

import { useCallback, useState } from "react";

import { authHeaders } from "@/lib/backend";
import hosts from "@/lib/site-hosts.json";

// How a page calls the site's own routes under app/api/: a JSON POST that says who's asking, with an
// idempotency-key header for a booking or an order. A failure throws ApiError, in the route's own words.

const COPY = ${JSON.stringify({ failed: messages.failed, tooLong: messages.tooLong }, null, 2)};

const TIMEOUT_MS = ${SITE_API_TIMEOUT_MS};
const SERVICE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PLAIN_HOSTNAME = /^[a-z0-9.-]+$/;

/** A route's error answer. \`status\` is 0 when the site couldn't be reached. */
export class ApiError extends Error {
  status: number;
  /** The route's code, such as "conflict" or "not_connected". */
  code: string;
  /** The service that isn't connected yet. */
  service?: string;
  /** The field a conflict is about. */
  field?: string;

  constructor(status: number, code: string, message: string, service?: string, field?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.service = service;
    this.field = field;
  }
}

type Failure = { error?: { code?: unknown; message?: unknown; service?: unknown; field?: unknown } } | null;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

// AppxPrompt's workspace, which frames the preview: lib/site-hosts.json's first frame ancestor, when it's an exact
// origin (https, or http on this machine).
function workspaceOrigin(): string | null {
  const listed: unknown = hosts.frameAncestors;
  const first: unknown = Array.isArray(listed) ? listed[0] : undefined;
  if (typeof first !== "string") return null;
  try {
    const url = new URL(first);
    if (url.origin !== first || !PLAIN_HOSTNAME.test(url.hostname)) return null;
    if (url.protocol === "https:") return first;
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return url.protocol === "http:" && local ? first : null;
  } catch {
    return null;
  }
}

// In AppxPrompt's preview, a route whose service isn't connected yet asks the workspace to offer connecting it.
function askForService(slug: string | undefined) {
  if (process.env.NODE_ENV !== "development" || !slug || !SERVICE_SLUG.test(slug)) return;
  if (typeof window === "undefined" || window.parent === window) return;
  const origin = workspaceOrigin();
  if (!origin) return;
  try {
    window.parent.postMessage({ channel: "appx-inspector", type: "service-needed", slug }, origin);
  } catch {
    // A workspace that can't be reached just isn't asked.
  }
}

const isSitePath = (path: string) => path.startsWith("/") && !path.startsWith("//") && !path.includes("\\\\");

/**
 * POSTs \`body\` as JSON to one of the site's own routes, such as "/api/book", and returns its answer. Send a booking
 * or an order with \`idempotencyKey\` from useIdempotencyKey, so a retry never makes a second one.
 */
export async function callApi<T>(path: string, body?: unknown, options: { idempotencyKey?: string } = {}): Promise<T> {
  if (!isSitePath(path)) throw new TypeError("callApi only calls this site's own routes, such as /api/book.");
  let headers: Record<string, string>;
  try {
    headers = { ...(await authHeaders()), "content-type": "application/json" };
  } catch {
    throw new ApiError(0, "unavailable", COPY.failed);
  }
  if (options.idempotencyKey) headers["idempotency-key"] = options.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers,
      body: JSON.stringify(body ?? {}),
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new ApiError(0, "unavailable", timedOut ? COPY.tooLong : COPY.failed);
  }
  const answer: unknown = await response.json().catch(() => null);
  if (response.ok) return answer as T;
  const failure = typeof answer === "object" && answer !== null ? (answer as Failure)?.error : undefined;
  const code = text(failure?.code) ?? "unavailable";
  const service = text(failure?.service);
  if (code === "not_connected") askForService(service);
  throw new ApiError(response.status, code, text(failure?.message) ?? COPY.failed, service, text(failure?.field));
}

function newKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One idempotency key per booking or order: the same for every retry, and a new one after reset(), once it's done. */
export function useIdempotencyKey(): { key: string; reset(): void } {
  const [key, setKey] = useState(newKey);
  const reset = useCallback(() => setKey(newKey()), []);
  return { key, reset };
}
`
}

/**
 * The site's server plumbing beside server/data.ts and server/owner.ts, from the plan alone: Phase 2's lib/env.ts,
 * server/http.ts (the route kit), server/auth.ts and lib/api.ts.
 */
export function generatedSiteServerFiles(plan: SitePlan): SiteFile[] {
  return [
    { path: "lib/env.ts", content: siteEnvFile() },
    { path: "server/http.ts", content: siteHttpFile(plan) },
    { path: "server/auth.ts", content: siteAuthFile(plan) },
    { path: "lib/api.ts", content: siteApiClientFile(plan) },
  ]
}
