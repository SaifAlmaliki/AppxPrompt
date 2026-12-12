import { NextResponse } from "next/server"

import { serverT } from "@/lib/i18n/server"
import { clearSessionCookie, getCurrentUser, getSessionToken, migrateSessionCookie } from "@/lib/session"

export async function GET() {
  try {
    const user = await getCurrentUser()
    // Drop a cookie whose session has expired or been revoked.
    if (!user && (await getSessionToken())) await clearSessionCookie()
    // Every page load calls this route, so it moves a legacy session cookie to its __Host- name.
    else await migrateSessionCookie()
    return NextResponse.json({ user }, { headers: { "cache-control": "no-store" } })
  } catch (error) {
    console.error("Session lookup failed", error)
    return NextResponse.json({ user: null, error: (await serverT("errors"))("sessionLookupFailed") }, { status: 500 })
  }
}
