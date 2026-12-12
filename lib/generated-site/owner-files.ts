// Writes a generated site's owner check: server/owner.ts, which tells the site's owner from everyone else, and
// app/api/appx/owner/route.ts, which turns AppxPrompt's signed Open admin link into an owner session cookie.
// Also the admin's data: owner-only routes under app/api/appx/admin/, and lib/backend/admin.ts, which reads them.

import type { SiteFile } from "@/lib/generated-site/files"
import { BACKEND_TIMEOUT_MS, SITE_BACKEND_COPY } from "@/lib/generated-site/generate/backend"
import { adminPathFor } from "@/lib/site-sandbox/admin-link"
import type { SitePlan } from "@/lib/site-protocol"

/** How long an owner session lasts, in seconds. */
export const OWNER_SESSION_SECONDS = 43_200

function ownerFile(plan: SitePlan): string {
  const copy = SITE_BACKEND_COPY[plan.locale === "ar" ? "ar" : "en"]
  return `import "server-only";

import { cookies } from "next/headers";

import { env } from "@/lib/env";
import { fail } from "@/server/http";

// Who the site's owner is. AppxPrompt's Open admin link starts an owner session (app/api/appx/owner), and in
// AppxPrompt's preview the preview's own cookie counts too. Every route under app/api/appx/ calls requireOwner
// itself: that is what keeps the admin's data private, not the admin layout.

/** Host-only (Secure, Path=/, no Domain), so another site under the same domain can't set or replace it. */
export const OWNER_COOKIE = "__Host-appx_owner";
export const OWNER_SESSION_SECONDS = ${OWNER_SESSION_SECONDS};
/** The preview's cookie, which only AppxPrompt's preview sets, and only for the owner. */
export const PREVIEW_COOKIE = "appx_preview";

const COPY = ${JSON.stringify({ ownerRequired: copy.ownerRequired, forbidden: copy.forbidden }, null, 2)};

const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
const DIGITS = /^\\d+$/;
const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
}

/** Compares two strings without stopping at the first difference. */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
}

/** \`projectId.userId.exp.signature\`, the signature over \`purpose:projectId.userId.exp\`. */
export async function signSiteToken(projectId: string, userId: string, exp: number, secret: string, purpose: string): Promise<string> {
  const payload = projectId + "." + userId + "." + exp;
  return payload + "." + (await sign(secret, purpose + ":" + payload));
}

/**
 * Whether \`token\` was signed with \`secret\` for \`projectId\` and \`purpose\`, and is unexpired at \`nowSeconds\`.
 * Without a purpose it reads AppxPrompt's preview tokens, which sign the bare payload. Never throws.
 */
export async function verifySiteToken(
  token: string,
  projectId: string,
  secret: string,
  nowSeconds: number,
  purpose?: string,
): Promise<boolean> {
  try {
    if (typeof token !== "string" || !secret || !projectId) return false;
    const parts = token.split(".");
    if (parts.length !== 4 || parts[0] !== projectId || !DIGITS.test(parts[1]) || !DIGITS.test(parts[2]) || !parts[3]) return false;
    const exp = Number(parts[2]);
    if (!Number.isSafeInteger(exp) || exp <= nowSeconds) return false;
    const payload = parts.slice(0, 3).join(".");
    return constantTimeEqual(await sign(secret, purpose ? purpose + ":" + payload : payload), parts[3]);
  } catch {
    return false;
  }
}

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * A path on this site to go to: exactly one leading \`/\`, no backslash, no control characters, resolved (so \`/.//x\`
 * can't become \`//x\`). Anything else is \`fallback\`.
 */
export function safeAdminPath(to: string | null, fallback: string): string {
  if (typeof to !== "string" || !to.startsWith("/") || to.startsWith("//")) return fallback;
  if (to.includes("\\\\") || hasControlCharacter(to)) return fallback;
  try {
    const base = "http://appx.invalid";
    const url = new URL(to, base);
    if (url.origin !== base || !url.pathname.startsWith("/") || url.pathname.startsWith("//")) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

/** Whether the cookies \`read\` gives prove the site's owner at \`nowSeconds\`. */
export async function ownerFromCookies(read: (name: string) => string | undefined, nowSeconds: number): Promise<boolean> {
  const projectId = env.APPX_PROJECT_ID;
  if (!projectId) return false;
  const session = read(OWNER_COOKIE);
  if (session && env.APPX_OWNER_SECRET && (await verifySiteToken(session, projectId, env.APPX_OWNER_SECRET, nowSeconds, "owner-session"))) {
    return true;
  }
  // Only AppxPrompt's preview has a preview secret, so a published site never takes this cookie.
  const preview = read(PREVIEW_COOKIE);
  return !!preview && !!env.APPX_PREVIEW_SECRET && (await verifySiteToken(preview, projectId, env.APPX_PREVIEW_SECRET, nowSeconds));
}

function cookieFrom(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

// The host the browser asked for. Behind a proxy that's x-forwarded-host (next fills it from Host when no proxy did).
function requestHost(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-host");
  const host = forwarded ? forwarded.split(",")[0] : request.headers.get("host");
  return host ? host.trim().toLowerCase() : null;
}

// Whether the request came from a page on this site: its Origin's host is the one it was sent to.
function fromThisSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = requestHost(request);
  if (!origin || !host) return false;
  try {
    const url = new URL(origin);
    return (url.protocol === "https:" || url.protocol === "http:") && url.host === host;
  } catch {
    return false;
  }
}

/**
 * Call it first in every admin route: null for the site's owner, otherwise the answer to send. A change (anything
 * but GET, HEAD or OPTIONS) must also come from a page on this site, so another site can't make one with the
 * owner's cookie.
 */
export async function requireOwner(request: Request): Promise<Response | null> {
  const headers = { "cache-control": "no-store" };
  if (!SAFE_METHODS.includes(request.method.toUpperCase()) && !fromThisSite(request)) {
    return fail("forbidden", COPY.forbidden, { headers });
  }
  const cookie = request.headers.get("cookie");
  const owner = await ownerFromCookies((name) => cookieFrom(cookie, name), Math.floor(Date.now() / 1000));
  return owner ? null : fail("owner_required", COPY.ownerRequired, { headers });
}

/** Whether the request a server component renders for comes from the site's owner. */
export async function isOwnerSession(): Promise<boolean> {
  const store = await cookies();
  return ownerFromCookies((name) => store.get(name)?.value, Math.floor(Date.now() / 1000));
}
`
}

function ownerRouteFile(plan: SitePlan): string {
  const copy = SITE_BACKEND_COPY[plan.locale === "ar" ? "ar" : "en"]
  return `import { env } from "@/lib/env";
import {
  OWNER_COOKIE,
  OWNER_SESSION_SECONDS,
  safeAdminPath,
  signSiteToken,
  verifySiteToken,
} from "@/server/owner";

// Where AppxPrompt's Open admin link lands: it checks the link and starts an owner session for this site.

const ADMIN_PATH = ${JSON.stringify(adminPathFor(plan))};

const COPY = ${JSON.stringify({ linkExpired: copy.linkExpired, ownerRequired: copy.ownerRequired }, null, 2)};

const PRIVATE = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

function text(message: string, status: number): Response {
  return new Response(message, { status, headers: { ...PRIVATE, "content-type": "text/plain; charset=utf-8" } });
}

export async function GET(request: Request): Promise<Response> {
  const projectId = env.APPX_PROJECT_ID;
  const secret = env.APPX_OWNER_SECRET;
  if (!projectId || !secret) return text(COPY.ownerRequired, 503);

  const url = new URL(request.url);
  const token = url.searchParams.get("t") ?? "";
  const now = Math.floor(Date.now() / 1000);
  if (!(await verifySiteToken(token, projectId, secret, now, "owner-link"))) return text(COPY.linkExpired, 401);

  const userId = token.split(".")[1];
  const session = await signSiteToken(projectId, userId, now + OWNER_SESSION_SECONDS, secret, "owner-session");
  const headers = new Headers(PRIVATE);
  // Relative: behind the preview's proxy, request.url is next dev's internal address, not the one the browser used.
  headers.set("location", safeAdminPath(url.searchParams.get("to"), ADMIN_PATH));
  // Written by hand, since Response.redirect's headers can't take a cookie.
  headers.append(
    "set-cookie",
    OWNER_COOKIE + "=" + session + "; Path=/; Max-Age=" + OWNER_SESSION_SECONDS + "; HttpOnly; Secure; SameSite=Lax",
  );
  return new Response(null, { status: 303, headers });
}
`
}

// What both admin data routes start with: the plan's collections, and how they check and answer a request.
function adminRouteHead(plan: SitePlan, params: string): string {
  const copy = SITE_BACKEND_COPY[plan.locale === "ar" ? "ar" : "en"]
  const collections = Array.isArray(plan.collections) ? plan.collections.map((collection) => collection.name) : []
  return `import { data } from "@/server/data";
import { fail, HttpError, jsonError, ok } from "@/server/http";
import { requireOwner } from "@/server/owner";

// The admin's data: every record of the site, for its owner only. requireOwner is what keeps it private (the admin
// layout only decides what to draw), so every handler calls it before anything else.

/** The plan's collections. Any other name has no admin data. */
const ADMIN_COLLECTIONS: readonly string[] = ${JSON.stringify(collections)};

const COPY = ${JSON.stringify({ notFound: copy.notFound, badRecord: copy.badRecord, unreachable: copy.unreachable }, null, 2)};

const PRIVATE = { "cache-control": "no-store" };

// server/data.ts's errors, which jsonError answers by name.
const DATA_ERRORS = ["BackendNotConnected", "RecordConflictError", "RecordInputError", "SignInRequired"];

type Params = Promise<${params}>;

// An array's own entries only, so a name such as "__proto__" or "constructor" is never one.
const isAdminCollection = (name: unknown): name is string => typeof name === "string" && ADMIN_COLLECTIONS.includes(name);

function privately(response: Response): Response {
  response.headers.set("cache-control", "no-store");
  return response;
}

const notFound = () => fail("not_found", COPY.notFound, { headers: PRIVATE });

// What the request sent, when it's a JSON object, or null.
async function recordBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const badRecord = () => fail("bad_request", COPY.badRecord, { headers: PRIVATE });

// The answer for what a handler threw. Anything jsonError doesn't know is logged by its name and the collection
// only, never with the record or the request.
function failed(error: unknown, collection: string): Response {
  if (error instanceof HttpError || (error instanceof Error && DATA_ERRORS.includes(error.name))) return privately(jsonError(error));
  console.error("The admin's request for the " + collection + " collection failed: " + (error instanceof Error ? error.name : typeof error));
  return fail("unavailable", COPY.unreachable, { headers: PRIVATE });
}
`
}

function adminListRouteFile(plan: SitePlan): string {
  return `${adminRouteHead(plan, "{ collection: string }")}
export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const { collection } = await params;
  if (!isAdminCollection(collection)) return notFound();
  try {
    const items = await data.asApp().collection(collection).list();
    return privately(ok({ items }));
  } catch (error) {
    return failed(error, collection);
  }
}

export async function POST(request: Request, { params }: { params: Params }): Promise<Response> {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const { collection } = await params;
  if (!isAdminCollection(collection)) return notFound();
  const values = await recordBody(request);
  if (!values) return badRecord();
  try {
    const record = await data.asApp().collection(collection).insert(values);
    return privately(ok(record, 201));
  } catch (error) {
    return failed(error, collection);
  }
}
`
}

function adminRecordRouteFile(plan: SitePlan): string {
  return `${adminRouteHead(plan, "{ collection: string; id: string }")}
// An id the data API's address can't hold, as server/data.ts tells it, so no record has it.
const isNoId = (id: unknown) => typeof id !== "string" || id === "" || id === "." || id === "..";

export async function PATCH(request: Request, { params }: { params: Params }): Promise<Response> {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const { collection, id } = await params;
  if (!isAdminCollection(collection) || isNoId(id)) return notFound();
  const changes = await recordBody(request);
  if (!changes) return badRecord();
  try {
    const record = await data.asApp().collection(collection).update(id, changes);
    return record ? privately(ok(record)) : notFound();
  } catch (error) {
    return failed(error, collection);
  }
}

export async function DELETE(request: Request, { params }: { params: Params }): Promise<Response> {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const { collection, id } = await params;
  if (!isAdminCollection(collection) || isNoId(id)) return notFound();
  try {
    await data.asApp().collection(collection).remove(id);
    return privately(ok({ ok: true }));
  } catch (error) {
    return failed(error, collection);
  }
}
`
}

function adminHookFile(plan: SitePlan): string {
  const copy = SITE_BACKEND_COPY[plan.locale === "ar" ? "ar" : "en"]
  return `"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";

import { backendConfig } from "./config";
import { describeList } from "./list-state";
import { getBackend, onPreviewSync } from "./provider";
import { BackendError } from "./types";
import type { Collection, Document, NewDocument } from "./types";

// What the site's admin pages read and change: every record of a collection, not only the visitor's own. On
// CloudHike that goes through the site's owner-only routes, app/api/appx/admin, with the owner's cookie. On the
// local backend it's all of this browser's data. Admin pages read records only through this.
//
// The server, and the browser while it hydrates, draw an empty list that's loading: an admin page is never
// indexed, so it never shows sample records before the owner's own.

const COPY = ${JSON.stringify({ ownerRequired: copy.ownerRequired, unreachable: copy.unreachable }, null, 2)};

const ADMIN_API = "/api/appx/admin/";
const TIMEOUT_MS = ${BACKEND_TIMEOUT_MS};

type AdminList<T extends Document> = Omit<Collection<T>, "get">;
type Failure = { error?: { code?: unknown; message?: unknown; field?: unknown } } | null;

function failure(status: number, body: Failure): BackendError {
  const error = typeof body === "object" && body !== null ? body.error : undefined;
  const code = typeof error?.code === "string" ? error.code : undefined;
  if (status === 401 && code === "owner_required") return new BackendError(status, COPY.ownerRequired, code);
  const message = typeof error?.message === "string" && error.message ? error.message : COPY.unreachable;
  return new BackendError(status, message, code, typeof error?.field === "string" ? error.field : undefined);
}

async function request<R>(path: string, init: { method?: string; body?: unknown } = {}): Promise<R> {
  let response: Response;
  try {
    response = await fetch(ADMIN_API + path, {
      method: init.method ?? "GET",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      // The owner's cookie goes to this site's own address, and nowhere else.
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new BackendError(0, COPY.unreachable);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw failure(response.status, body as Failure);
  return body as R;
}

// An id the route's address can't hold, so no record has it.
const isNoId = (id: string) => typeof id !== "string" || id === "" || id === "." || id === "..";

function adminRoutes<T extends Document>(name: string): AdminList<T> {
  const path = encodeURIComponent(name);
  const one = (id: string) => path + "/" + encodeURIComponent(id);
  const listeners = new Set<(items: T[]) => void>();
  let items: T[] = [];
  let latest = "[]";

  // Only a real change makes a new list, so pages don't draw again for nothing.
  function show(next: T[]) {
    const text = JSON.stringify(next);
    if (text === latest) return;
    latest = text;
    items = next;
    for (const listener of listeners) listener(next);
  }

  return {
    peek: () => items,
    async list() {
      const body = await request<{ items?: unknown } | null>(path);
      show(Array.isArray(body?.items) ? (body.items as T[]) : []);
      return items;
    },
    async insert(values: NewDocument<T>) {
      const item = await request<T>(path, { method: "POST", body: values });
      show([item, ...items.filter((existing) => existing.id !== item.id)]);
      return item;
    },
    async update(id, changes) {
      if (isNoId(id)) return null;
      const updated = await request<T>(one(id), { method: "PATCH", body: changes }).catch((error) => {
        if (error instanceof BackendError && error.status === 404) return null;
        throw error;
      });
      if (updated) show(items.map((item) => (item.id === id ? updated : item)));
      return updated;
    },
    async remove(id) {
      if (isNoId(id)) return;
      await request(one(id), { method: "DELETE" });
      show(items.filter((item) => item.id !== id));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const remote = new Map<string, AdminList<Document>>();

function adminList<T extends Document>(name: string): AdminList<T> {
  if (backendConfig.provider !== "cloudhike") return getBackend().collection<T>(name);
  if (!remote.has(name)) remote.set(name, adminRoutes<Document>(name));
  return remote.get(name) as unknown as AdminList<T>;
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

type ListStatus = { loading: boolean; error: Error | null };

const NO_RECORDS: never[] = [];
const LOADING: ListStatus = { loading: true, error: null };
const statuses = new Map<string, ListStatus>();
const statusListeners = new Set<() => void>();

function setStatus(name: string, status: ListStatus) {
  const previous = statuses.get(name);
  if (previous && previous.loading === status.loading && previous.error === status.error) return;
  statuses.set(name, status);
  for (const listener of statusListeners) listener();
}

function subscribeStatus(listener: () => void) {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

const serverItems = () => NO_RECORDS;
const serverStatus = () => LOADING;

function load(name: string) {
  return adminList(name)
    .list()
    .then(
      () => setStatus(name, { loading: false, error: null }),
      (reason: unknown) => setStatus(name, { loading: false, error: toError(reason) })
    );
}

// How many hooks show each collection now.
const mounted = new Map<string, number>();
let followingSync = false;

// While AppxPrompt's preview syncs, the lists on the page load again, as useCollection's do. The local backend's
// lists are its own collections, which it loads again itself.
function followSync() {
  if (followingSync) return;
  followingSync = true;
  onPreviewSync(() => {
    if (backendConfig.provider !== "cloudhike") return;
    for (const [name, count] of mounted) if (count > 0) void load(name);
  });
}

/** Every record of a collection, for the site's owner, with functions to change them. The same shape as useCollection. */
export function useAdminCollection<T extends Document = Document>(name: string) {
  const subscribe = useCallback(
    (listener: () => void) => {
      followSync();
      mounted.set(name, (mounted.get(name) ?? 0) + 1);
      const unsubscribe = adminList<T>(name).subscribe(listener);
      return () => {
        mounted.set(name, (mounted.get(name) ?? 1) - 1);
        unsubscribe();
      };
    },
    [name]
  );
  const items = useSyncExternalStore<T[]>(subscribe, () => adminList<T>(name).peek(), serverItems);
  const { loading, error } = useSyncExternalStore(subscribeStatus, () => statuses.get(name) ?? LOADING, serverStatus);

  const reload = useCallback(() => load(name), [name]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const add = useCallback((values: NewDocument<T>) => adminList<T>(name).insert(values), [name]);
  const update = useCallback(
    (id: string, changes: Partial<NewDocument<T>>) => adminList<T>(name).update(id, changes),
    [name]
  );
  const remove = useCallback((id: string) => adminList<T>(name).remove(id), [name]);

  const { empty } = describeList({ items, loading, error });
  return { items, loading, error, empty, add, update, remove, reload };
}
`
}

/** The hook admin pages read every record with, `useAdminCollection`. */
export const ADMIN_HOOK_FILE = "lib/backend/admin.ts"

/**
 * server/owner.ts and the owner route, app/api/appx/owner/route.ts, with the admin's owner-only data routes under
 * app/api/appx/admin/ and lib/backend/admin.ts, the hook admin pages read them with.
 */
export function siteOwnerFiles(plan: SitePlan): SiteFile[] {
  return [
    { path: "server/owner.ts", content: ownerFile(plan) },
    { path: "app/api/appx/owner/route.ts", content: ownerRouteFile(plan) },
    { path: "app/api/appx/admin/[collection]/route.ts", content: adminListRouteFile(plan) },
    { path: "app/api/appx/admin/[collection]/[id]/route.ts", content: adminRecordRouteFile(plan) },
    { path: ADMIN_HOOK_FILE, content: adminHookFile(plan) },
  ]
}
