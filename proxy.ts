import { NextResponse, type NextRequest } from "next/server"

import { assertSameOrigin } from "@/lib/same-origin"

export function proxy(request: NextRequest) {
  return assertSameOrigin(request) ?? NextResponse.next()
}

export const config = {
  matcher: "/api/:path*",
}
