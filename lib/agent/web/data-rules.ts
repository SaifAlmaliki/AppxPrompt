// What every web agent knows about a site's customer data: whose records a page shows, bookings and their slots,
// admin and signed-in pages, and the server key. The names and paths are read from the code that generates them.
// validate-site-data.ts checks the same rules. Server only.

import { SIGNED_IN_ONLY_FILE, SITE_BACKEND_INDEX_FILE, SITE_SIGN_IN_PATH } from "@/lib/generated-site/generate/backend"
import { ADMIN_HOOK_FILE } from "@/lib/generated-site/owner-files"
import { SITE_DATA_FILE } from "@/lib/generated-site/server-files"
import { integrationsEnabled } from "@/lib/services/flags"
import { SERVER_KEY_NAME, SERVER_MODE_HEADER } from "@/lib/services/protocol"

/** The "@/" module a site file is imported as: "lib/backend/admin.ts" is "@/lib/backend/admin". */
export function siteModuleOf(path: string): string {
  return `@/${path.replace(/(?:\/index)?\.tsx?$/, "")}`
}

export const BACKEND_MODULE = siteModuleOf(SITE_BACKEND_INDEX_FILE)
export const ADMIN_HOOK_MODULE = siteModuleOf(ADMIN_HOOK_FILE)
export const SIGNED_IN_ONLY_MODULE = siteModuleOf(SIGNED_IN_ONLY_FILE)
export const SERVER_DATA_MODULE = siteModuleOf(SITE_DATA_FILE)
/** lib/api.ts, which a site's client components call its server routes with. */
export const API_CLIENT_MODULE = siteModuleOf("lib/api.ts")

/** The feature folder of the admin's own components, the only ones besides admin pages that read every record. */
export const ADMIN_COMPONENT_FEATURE = "admin"

/** Websites can't take uploads yet (the gateway has no upload route for them), so none is built. */
export const SITE_UPLOADS_LATER =
  "Websites can't take file uploads yet, so never build an upload field or call `uploadFile`. Where a visitor would send a file, such as a photo, give them a link or an email address to send it to instead."

/** Phase 5's rules for whose records a page shows and how bookings are saved: in the browser, as the visitor. */
const CLIENT_BOOKINGS = [
  "- A record belongs to whoever created it. A page never shows other customers' records: a booking page can't list the times other people booked, and the unique slot field refuses a double booking when it's added. (Websites get server routes in a later update, which then show taken times through `data.asApp()` and safe fields only.)",
  "- `shared` is only for data meant to be public, such as the services, prices, team or opening hours. Never for bookings, orders, messages or anything personal.",
  `- Bookings and orders are saved with \`useCollection(...).add\` from "${BACKEND_MODULE}", as the visitor, so the customer owns the record and sees it on their own "My bookings" page.`,
  '- A bookable slot is a `string` field with `unique: true` holding one key per slot, such as "2026-12-05T10:00|room-1". Cancelling a booking sets its slot to `null`, which frees the slot.',
  `- A booking or order form makes one idempotency key with \`crypto.randomUUID()\` and keeps it across retries, as BookingWidget does, and saves it in a \`unique\` \`idempotencyKey\` field. A retry with the same key gets the first booking back (the site's backend does this in the browser, and \`insertOnce\` in "${SERVER_DATA_MODULE}" on the server). A \`BackendError\` with the code "unique" on the slot field means the slot was just taken, so say so and let the visitor pick another.`,
]

/** The same rules once websites have server routes: what needs other customers' records, or must be trusted, is a route's. */
const SERVER_BOOKINGS = [
  "- A record belongs to whoever created it. A page never shows other customers' records. A page that needs something from them, such as which booking times are taken, calls a server route that reads them with `data.asApp()` and returns only safe fields, such as the taken times, never names or emails.",
  CLIENT_BOOKINGS[1],
  `- Bookings and orders are created by a server route, never with \`useCollection(...).add\`: the route re-checks availability with \`data.asApp()\`, then saves with \`insertOnce(values, idempotencyKeyOf(request))\`: as the caller (\`data.asCaller(request)\`) when the visitor is signed in, so they own the record and see it on their own "My bookings" page, and through \`data.asApp()\` when they aren't.`,
  CLIENT_BOOKINGS[3],
  `- A booking or order form makes one idempotency key with \`crypto.randomUUID()\` and keeps it across retries, as BookingWidget does. It travels as the \`idempotency-key\` header: the form's client component sends it with \`callApi(path, body, { idempotencyKey })\` from "${API_CLIENT_MODULE}", and the route's collection keeps it in a \`unique\` \`idempotencyKey\` field, so a retry with the same key gets the first booking back. A conflict \`ApiError\` whose \`field\` isn't "idempotencyKey" means the slot was just taken, so say so and let the visitor pick another.`,
  "- Public forms carry the honeypot field `website`, and pages call server routes only when the visitor does something, such as pressing Book or picking a day, never on load.",
  "- Credentials are read only in server routes, with `requireCredential`. Pages and components never see them.",
]

/**
 * What every web agent knows about customer data. With `integrations` (websites have server routes), the server-route
 * wording replaces Phase 5's client-insert booking rules; without, uploads and server routes aren't there, so Phase 5's
 * wording stays.
 */
export function siteDataRules(integrations: boolean): string {
  return `# Customer data
${(integrations ? SERVER_BOOKINGS : CLIENT_BOOKINGS).join("\n")}
- Admin pages are \`kind: "admin"\` with \`access: "owner"\`, under "/admin". They read and change records only through \`useAdminCollection\` from "${ADMIN_HOOK_MODULE}", never \`useCollection\`. A page is a Server Component, so that happens in the admin's own client components, with the feature "${ADMIN_COMPONENT_FEATURE}" (\`components/${ADMIN_COMPONENT_FEATURE}/…\`). Admin pages and their components never import \`${SERVER_DATA_MODULE}\` and never use "use server": the admin layout's check only decides what's shown, and the admin's data routes are what check the owner. A site that stores customer data gets an admin page.
- Pages with \`access: "signed-in"\` wrap their content in \`<SignedInOnly>\` from "${SIGNED_IN_ONLY_MODULE}", and the plan then has a public app page at "${SITE_SIGN_IN_PATH}" that signs visitors in and creates accounts with \`useAuth()\`. Its form is a client component; once signed in, it goes to the \`next\` search parameter when that's a path on this site (it starts with "/" but not "//" or "/\\"), and home otherwise.
- Every data hook gives \`loading\`, \`empty\` and \`error\`, and every page or component that shows data shows all three.
- Never use the server key (\`${SERVER_KEY_NAME}\`) or the \`${SERVER_MODE_HEADER}\` header outside "${SERVER_DATA_MODULE}".
- ${SITE_UPLOADS_LATER}`
}

// Read when the module loads, as the builders' agents are made then: a change to the flag needs a restart.
export const SITE_DATA_RULES = siteDataRules(integrationsEnabled())
