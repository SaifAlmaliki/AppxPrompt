// Writes a generated site's owner check: server/owner.ts, which tells the site's owner from everyone else, and
// app/api/appx/owner/route.ts, which turns AppxPrompt's signed Open admin link into an owner session cookie.

import type { SiteFile } from "@/lib/generated-site/files"
import { SITE_BACKEND_COPY } from "@/lib/generated-site/generate/backend"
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

/** server/owner.ts and the owner route, app/api/appx/owner/route.ts. */
export function siteOwnerFiles(plan: SitePlan): SiteFile[] {
  return [
    { path: "server/owner.ts", content: ownerFile(plan) },
    { path: "app/api/appx/owner/route.ts", content: ownerRouteFile(plan) },
  ]
}
