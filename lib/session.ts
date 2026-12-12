import { cookies } from "next/headers"
import { eq } from "drizzle-orm"

import { db, users, type User } from "@/db"
import { getAuthSession, type AuthUser } from "@/lib/cloudhike-auth"
import { hostCookieDeletion, hostCookieName, hostCookieOptions, secureCookies } from "@/lib/cookies"
import type { PlanId } from "@/lib/plans"

/** The base name: `__Host-appxprompt_session` in production, this as it is in local development. */
export const SESSION_COOKIE = "appxprompt_session"
/** The production name before `__Host-`, accepted until SESSION_COOKIE_LEGACY_UNTIL. */
export const LEGACY_SESSION_COOKIE = "appxprompt_session"
/** The social sign-in state cookie's base name. */
export const OAUTH_STATE_COOKIE = "appxprompt_oauth_state"
const SESSION_MAX_AGE = 60 * 60 * 24 * 7 // 7 days

type CookieJar = { get(name: string): { value: string } | undefined }

export function sessionCookieName(secure = secureCookies()) {
  return hostCookieName(SESSION_COOKIE, secure)
}

/** Whether a production request may still sign in with the legacy cookie. An unset or invalid date means no. */
export function legacySessionAccepted(
  now = Date.now(),
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!secureCookies()) return false
  const until = Date.parse(env.SESSION_COOKIE_LEGACY_UNTIL ?? "")
  return Number.isFinite(until) && now < until
}

/** The session token a request carries: the `__Host-` cookie, or else the legacy one while it's accepted. */
export function readSessionToken(jar: CookieJar, now = Date.now()): { token: string; legacy: boolean } | null {
  const current = jar.get(sessionCookieName())?.value
  if (current) return { token: current, legacy: false }
  if (sessionCookieName() === LEGACY_SESSION_COOKIE) return null
  const legacy = jar.get(LEGACY_SESSION_COOKIE)?.value
  return legacy && legacySessionAccepted(now) ? { token: legacy, legacy: true } : null
}

/** Matches how the legacy cookie was set (Path=/, no Domain, Secure in production), or the browser keeps it. */
function legacySessionDeletion() {
  return { ...hostCookieDeletion(LEGACY_SESSION_COOKIE), httpOnly: true, sameSite: "lax" as const }
}

export async function setSessionCookie(token: string) {
  const store = await cookies()
  store.set(sessionCookieName(), token, hostCookieOptions(SESSION_MAX_AGE))
}

export async function clearSessionCookie() {
  const store = await cookies()
  store.delete(hostCookieDeletion(sessionCookieName()))
  if (sessionCookieName() !== LEGACY_SESSION_COOKIE) store.delete(legacySessionDeletion())
}

export async function getSessionToken() {
  return readSessionToken(await cookies())?.token ?? null
}

/**
 * Moves a request's legacy session cookie to the `__Host-` name, or drops it once it's no longer accepted.
 * Only from a Route Handler (cookies can't be set elsewhere), and only after the session was found valid.
 */
export async function migrateSessionCookie(): Promise<void> {
  if (sessionCookieName() === LEGACY_SESSION_COOKIE) return
  const store = await cookies()
  if (!store.get(LEGACY_SESSION_COOKIE)) return
  const found = readSessionToken(store)
  if (found?.legacy) store.set(sessionCookieName(), found.token, hostCookieOptions(SESSION_MAX_AGE))
  store.delete(legacySessionDeletion())
}

/**
 * Returns the app's record for an authenticated user, creating it on first sight.
 * Free credits come from the column default, so they're only granted when the
 * row is inserted — signing in again never adds more.
 */
export async function ensureUser(authUser: AuthUser): Promise<User> {
  const [created] = await db
    .insert(users)
    .values({
      authUserId: authUser.id,
      name: authUser.name,
      email: authUser.email.toLowerCase(),
    })
    .onConflictDoNothing()
    .returning()
  if (created) return created

  const [existing] = await db
    .select()
    .from(users)
    .where(eq(users.authUserId, authUser.id))
  if (existing) return existing

  // Same email under a new auth account (e.g. it was deleted and recreated):
  // relink the existing row instead of granting a second set of credits.
  const [relinked] = await db
    .update(users)
    .set({ authUserId: authUser.id, name: authUser.name })
    .where(eq(users.email, authUser.email.toLowerCase()))
    .returning()
  return relinked
}

export type SessionUser = {
  id: number
  name: string
  email: string
  image: string | null
  /** Everything they can spend: what never expires and this month's Pro credits. */
  credits: number
  monthlyCredits: number
  plan: PlanId
  /** When Pro renews, or ends if `cancelAtPeriodEnd`. */
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
}

export function toSessionUser(user: User, authUser: AuthUser): SessionUser {
  return {
    id: user.id,
    name: user.name ?? authUser.name,
    email: user.email,
    image: authUser.image ?? null,
    credits: user.credits + user.monthlyCredits,
    monthlyCredits: user.monthlyCredits,
    plan: user.plan,
    currentPeriodEnd: user.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: user.cancelAtPeriodEnd,
  }
}

/** The signed-in user for the current request, or null. */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const token = await getSessionToken()
  if (!token) return null

  const session = await getAuthSession(token).catch(() => null)
  if (!session) return null

  const user = await ensureUser(session.user)
  return toSessionUser(user, session.user)
}
