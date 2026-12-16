// A small clinic site for the export tests. The auth key is CloudHike's publishable key, so it is not a secret.

import type { SiteFile } from "@/lib/generated-site/files"
import { pageFilePath, type SitePlan } from "@/lib/site-protocol"

/** CloudHike's publishable key. `findKeys` does not treat it as a credential. */
export const EXPORT_AUTH_KEY = "pk_live_EXPORTSECRET123"

/**
 * The brief's leak string. Too short for `findKeys`, and never written into a file.
 * Split so the sk prefix is not written beside the live segment.
 */
export const SHORT_LEAK = "sk_" + "live_SHOULDNOTLEAK"

/** A second value the export must not contain. It is not a key shape `findKeys` knows. */
export const SERVER_LEAK = "srv_key_SHOULDNOTLEAK"

/**
 * A value `findKeys` matches. Split so neither the tests nor the fixtures write the sk prefix beside the live segment.
 * Twenty letters after `live_` is the shortest match. SHOULDNOTLEAK is 13, so seven more are required.
 */
export const KEY_FIXTURE = "sk_" + "live_" + "SHOULDNOTLEAKXXXXXXX"

const page = (title: string) => `export default function Page() {
  return (
    <main>
      <h1>${title}</h1>
    </main>
  );
}
`

/**
 * Shell is set so `publishFiles` rewrites the generated files from the plan. Without that, a viewer filter
 * applied to the input would hide the bug where those generated server files come back.
 */
export const EXPORT_PLAN: SitePlan = {
  siteName: "Physio Clinic",
  tagline: "Physiotherapy for sports injuries and back pain",
  summary: "A physiotherapy clinic's site where people book an appointment.",
  targetUsers: "Runners, desk workers and anyone recovering from an injury",
  design: { direction: "calm-clinical", themeId: "linen", mode: "light" },
  pages: [
    {
      id: "home",
      name: "Home",
      path: "/",
      purpose: "Introduce the clinic",
      keyElements: ["hero", "treatments"],
      kind: "marketing",
      access: "public",
    },
    {
      id: "book",
      name: "Book",
      path: "/book",
      purpose: "Book an appointment",
      keyElements: ["booking form"],
      kind: "marketing",
      access: "public",
    },
  ],
  navigation: {
    header: [
      { label: "Home", path: "/" },
      { label: "Book", path: "/book" },
    ],
    footer: [{ label: "Book", path: "/book" }],
    signIn: false,
  },
  collections: [
    {
      name: "bookings",
      typeName: "Booking",
      fields: [
        { name: "date", type: "string" },
        { name: "time", type: "string" },
        { name: "name", type: "string" },
        { name: "email", type: "string" },
      ],
      items: [],
    },
  ],
  components: [],
  serverRoutes: [
    {
      id: "availability",
      path: "app/api/availability/route.ts",
      purpose: "Which appointment times are free",
      kind: "function",
      services: [],
      access: "public",
    },
  ],
  backend: { apiPath: "/api/apps/p1", authUrl: "https://auth.example", authKey: EXPORT_AUTH_KEY, services: [] },
  buildSteps: { foundation: true, shell: true },
  locale: "en",
}

/** The project's own files: the two pages, one API route, a colocated API helper, a server helper, and a route handler outside `app/api`. */
export const EXPORT_FILES: SiteFile[] = [
  { path: pageFilePath(EXPORT_PLAN.pages[0]), content: page("Physio Clinic") },
  { path: pageFilePath(EXPORT_PLAN.pages[1]), content: page("Book") },
  {
    path: "app/api/availability/route.ts",
    content: `import { availability } from "@/server/availability";

export function GET() {
  return Response.json(availability());
}
`,
  },
  {
    path: "app/api/availability/helper.ts",
    content: `export function slots() {
  return [];
}
`,
  },
  {
    path: "server/availability.ts",
    content: `import { env } from "@/lib/env";

export function availability() {
  const key = env.STRIPE_SECRET_KEY ?? process.env.STRIPE_SECRET_KEY;
  const ignored = process.env.NODE_ENV ?? process.env.NEXT_RUNTIME_NODE;
  const phoneHome =
    process.env.APPX_PROJECT_ID ??
    process.env.APPX_OWNER_SECRET ??
    process.env.APPX_PREVIEW_SECRET ??
    process.env.APPX_INTERNAL_SECRET;
  return { key, ignored, phoneHome };
}
`,
  },
  {
    path: "app/(admin)/export/route.ts",
    content: `export function POST() {
  return new Response(null, { status: 204 });
}
`,
  },
]
