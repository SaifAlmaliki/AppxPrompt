// What the generated server/http.ts imports besides the site's own files, for loadSiteModule: the template's route
// kit, the real next/navigation, and an after() that drops the work, so a test never reports to AppxPrompt.

import * as navigation from "next/navigation"

import * as errors from "@/site-template/lib/appx-server/errors"
import * as runtime from "@/site-template/lib/appx-server/runtime"

export const SITE_HTTP_EXTERNALS: Record<string, unknown> = {
  "next/server": { after: () => {} },
  "next/navigation": navigation,
  "@/lib/appx-server/runtime": runtime,
  "@/lib/appx-server/errors": errors,
}
