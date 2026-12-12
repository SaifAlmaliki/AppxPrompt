import { timingSafeEqual } from "node:crypto"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"

import type { AuthErrorKey } from "@/lib/auth-validation"
import { getAuthSession } from "@/lib/cloudhike-auth"
import { hostCookieDeletion, hostCookieName, secureCookies } from "@/lib/cookies"
import {
  OAUTH_STATE_COOKIE,
  ensureUser,
  setSessionCookie,
  toSessionUser,
} from "@/lib/session"

function sameState(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

// Exchanges the token from the social sign-in redirect for our session cookie.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  const token = typeof body?.token === "string" ? body.token : ""
  const state = typeof body?.state === "string" ? body.state : ""

  const store = await cookies()
  const stateCookie = hostCookieName(OAUTH_STATE_COOKIE, secureCookies())
  const expected = store.get(stateCookie)?.value ?? ""
  store.delete(hostCookieDeletion(stateCookie))

  if (!token || !state || !expected || !sameState(state, expected)) {
    return NextResponse.json(
      { errorKey: "linkExpired" satisfies AuthErrorKey },
      { status: 400 }
    )
  }

  try {
    const session = await getAuthSession(token)
    if (!session) {
      return NextResponse.json(
        { errorKey: "notVerified" satisfies AuthErrorKey },
        { status: 401 }
      )
    }
    const user = await ensureUser(session.user)
    await setSessionCookie(token)
    return NextResponse.json({ user: toSessionUser(user, session.user) })
  } catch (error) {
    console.error("Social sign-in failed", error)
    return NextResponse.json(
      { errorKey: "serverError" satisfies AuthErrorKey },
      { status: 500 }
    )
  }
}
