import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import {
  INTERNAL_HEADER,
  PREVIEW_COOKIE,
  constantTimeEqual,
  previewTokenExpiry,
  safeReturnPath,
  verifyPreviewToken,
} from "./appx/preview-auth"

const denied = () =>
  new NextResponse("This preview is private. Open it from AppxPrompt.", {
    status: 401,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  })

function isInternal(request: NextRequest) {
  const secret = process.env.APPX_INTERNAL_SECRET
  const presented = request.headers.get(INTERNAL_HEADER)
  return !!secret && presented !== null && constantTimeEqual(presented, secret)
}

function verify(token: string | null | undefined, nowSeconds: number) {
  if (!token) return Promise.resolve(false)
  return verifyPreviewToken(token, process.env.APPX_PROJECT_ID ?? "", process.env.APPX_PREVIEW_SECRET ?? "", nowSeconds)
}

export async function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl
  const nowSeconds = Math.floor(Date.now() / 1000)

  if (pathname === "/appx-enter") {
    const token = searchParams.get("t")
    if (request.method !== "GET" || !(await verify(token, nowSeconds))) return denied()
    const response = NextResponse.redirect(new URL(safeReturnPath(searchParams.get("to")), request.url), 303)
    // Written by hand: response.cookies serializes SameSite in lowercase.
    response.headers.append(
      "set-cookie",
      `${PREVIEW_COOKIE}=${token}; Path=/; Max-Age=${previewTokenExpiry(token!)! - nowSeconds}; HttpOnly; Secure; SameSite=None; Partitioned`,
    )
    return response
  }

  if (pathname.startsWith("/appx-internal/")) {
    if (!isInternal(request)) return denied()
    if (pathname === "/appx-internal/health") {
      return new NextResponse("ok", { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } })
    }
    if (pathname === "/appx-internal/selfcheck") {
      return new NextResponse(process.env.APPX_SELFCHECK || "null", {
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      })
    }
    return NextResponse.next()
  }

  if (isInternal(request) || (await verify(request.cookies.get(PREVIEW_COOKIE)?.value, nowSeconds))) {
    return NextResponse.next()
  }
  return denied()
}

export const config = { matcher: "/:path*" }
