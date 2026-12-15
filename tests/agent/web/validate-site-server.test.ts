import { describe, expect, it } from "vitest"

import { pureHelpersWithoutTests, type SiteServerFileContext, siteServerFileProblems } from "@/lib/agent/web/validate-site-server"
import type { DataCollection } from "@/lib/agent-protocol"

const field = (name: string, unique?: boolean): DataCollection["fields"][number] => ({ name, type: "string", ...(unique ? { unique } : {}) })

const collectionOf = (name: string, typeName: string, fields: DataCollection["fields"]): DataCollection => ({ name, typeName, fields, items: [] })

const CONTACTS = collectionOf("contacts", "Contact", [field("name"), field("email"), field("message")])
const BOOKINGS = collectionOf("bookings", "Booking", [field("slot", true), field("email"), field("idempotencyKey", true)])
const BOOKINGS_WITHOUT_UNIQUE = collectionOf("bookings", "Booking", [field("slot", true), field("email"), field("idempotencyKey")])
const PAYMENTS = collectionOf("payments", "Payment", [field("sessionId"), field("idempotencyKey", true)])

function ctx(extra: Partial<SiteServerFileContext> = {}): SiteServerFileContext {
  return {
    credentialNames: ["OPENAI_API_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
    allowedHosts: ["api.openai.com", "api.stripe.com"],
    helperPaths: ["server/availability.ts"],
    access: "public",
    collections: [CONTACTS, BOOKINGS, PAYMENTS],
    ...extra,
  }
}

const VALID_ROUTE = `import { z } from "zod";

import { ok, readJson, requireCredential, route, serverFetch } from "@/server/http";

const ChatSchema = z.object({ message: z.string().min(1).max(2000) });

export const POST = route(async (request) => {
  const { message } = await readJson(request, ChatSchema);
  const key = requireCredential("OPENAI_API_KEY", "openai");
  const response = await serverFetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: \`Bearer \${key}\`, "content-type": "application/json" },
    body: JSON.stringify({ model: "gpt-4.1-mini", input: message }),
  });
  const body = (await response.json()) as { output_text?: string };
  return ok({ reply: body.output_text ?? "" });
});
`

const VALID_PUBLIC_FORM = `import { ContactSchema } from "@/lib/schemas/contacts";
import { data } from "@/server/data";
import { ok, readForm, route } from "@/server/http";

const LIMIT = { bucket: "contact", limit: 5, windowSeconds: 600 };

export const POST = route(async (request) => {
  const values = await readForm(request, ContactSchema, LIMIT);
  await data.asApp().collection("contacts").insert(values);
  return ok({ sent: true });
});
`

const VALID_BOOKING = `import { BookingSchema } from "@/lib/schemas/bookings";
import { data } from "@/server/data";
import { idempotencyKeyOf, ok, readForm, route } from "@/server/http";

const LIMIT = { bucket: "booking", limit: 5, windowSeconds: 600 };

export const POST = route(async (request) => {
  const values = await readForm(request, BookingSchema, LIMIT);
  const { record } = await data.asApp().collection("bookings").insertOnce(values, idempotencyKeyOf(request));
  return ok({ id: record.id });
});
`

const VALID_WEBHOOK = `import Stripe from "stripe";

import { data } from "@/server/data";
import { ok, readText, requireCredential, route, serverFetch } from "@/server/http";

export const POST = route(async (request) => {
  const stripe = new Stripe(requireCredential("STRIPE_SECRET_KEY", "stripe"), {
    httpClient: Stripe.createFetchHttpClient(serverFetch),
  });
  const payload = await readText(request);
  const signature = request.headers.get("stripe-signature") ?? "";
  const event = await stripe.webhooks.constructEventAsync(payload, signature, requireCredential("STRIPE_WEBHOOK_SECRET", "stripe"));
  if (event.type === "checkout.session.completed") {
    await data.asApp().collection("payments").insertOnce({ sessionId: event.data.object.id }, event.id);
  }
  return ok({ received: true });
});
`

const VALID_CHECKOUT = `import Stripe from "stripe";
import { z } from "zod";

import { env } from "@/lib/env";
import { ok, readJson, requireCredential, route, serverFetch } from "@/server/http";

const CheckoutSchema = z.object({ priceId: z.string().min(1) });

export const POST = route(async (request) => {
  const { priceId } = await readJson(request, CheckoutSchema);
  const stripe = new Stripe(requireCredential("STRIPE_SECRET_KEY", "stripe"), {
    httpClient: Stripe.createFetchHttpClient(serverFetch),
  });
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: \`\${env.SITE_URL}/thanks\`,
  });
  return ok({ url: session.url });
});
`

const VALID_OWNER = `import { data } from "@/server/data";
import { ok, route } from "@/server/http";
import { requireOwner } from "@/server/owner";

export const POST = route(async (request) => {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const bookings = await data.asApp().collection("bookings").list();
  return ok({ count: bookings.length });
});
`

const VALID_SIGNED_IN = `import { requireCaller } from "@/server/auth";
import { data } from "@/server/data";
import { ok, route } from "@/server/http";

export const POST = route(async (request) => {
  const caller = await requireCaller(request);
  const bookings = await data.asCaller(request).collection("bookings").list();
  return ok({ name: caller.name, count: bookings.length });
});
`

const PURE = `export function openSlots(all: string[], taken: string[]): string[] {
  return all.filter((slot) => !taken.includes(slot));
}
`

const VALID_TEST = `import { describe, expect, it } from "vitest";

import { openSlots } from "@/server/availability";

describe("openSlots", () => {
  it("leaves out the taken slots", () => {
    expect(openSlots(["09:00", "10:00"], ["09:00"])).toEqual(["10:00"]);
  });
});
`

const USES_SERVER_FETCH = `import { requireCredential, serverFetch } from "@/server/http";

export async function calendarEvents(): Promise<unknown> {
  const token = requireCredential("GOOGLE_TOKEN", "google");
  const response = await serverFetch("https://www.googleapis.com/calendar/v3/events", { headers: { authorization: "Bearer " + token } });
  return response.json();
}
`

const PATH_FOR: Record<string, string> = {
  "a public write with readJson": "app/api/contact/route.ts",
  "insertOnce without a key": "app/api/book-slot/route.ts",
  "a collection without a unique idempotencyKey": "app/api/book-slot/route.ts",
  "a webhook without a signature check": "app/api/stripe-webhook/route.ts",
  "Stripe with its own HTTP client": "app/api/stripe-webhook/route.ts",
  "a test that calls out": "server/availability.test.ts",
  "a redirect to checkout": "app/api/checkout/route.ts",
  "a redirect() off the site": "app/api/checkout/route.ts",
  "a location header": "app/api/checkout/route.ts",
}

const CREDENTIAL_CALL = 'requireCredential("OPENAI_API_KEY", "openai")'

describe("siteServerFileProblems", () => {
  it("passes valid routes, helpers and tests", () => {
    expect(siteServerFileProblems("app/api/chat/route.ts", VALID_ROUTE, ctx())).toEqual([])
    expect(siteServerFileProblems("app/api/contact/route.ts", VALID_PUBLIC_FORM, ctx({ access: "public" }))).toEqual([])
    expect(siteServerFileProblems("server/availability.test.ts", VALID_TEST, ctx({ access: null }))).toEqual([])
    expect(siteServerFileProblems("app/api/checkout/route.ts", VALID_CHECKOUT, ctx({ access: "public" }))).toEqual([])
    expect(siteServerFileProblems("app/api/book-slot/route.ts", VALID_BOOKING, ctx())).toEqual([])
    expect(siteServerFileProblems("app/api/stripe-webhook/route.ts", VALID_WEBHOOK, ctx())).toEqual([])
    expect(siteServerFileProblems("app/api/bookings-count/route.ts", VALID_OWNER, ctx({ access: "owner" }))).toEqual([])
    expect(siteServerFileProblems("app/api/my-bookings/route.ts", VALID_SIGNED_IN, ctx({ access: "signed-in" }))).toEqual([])
    expect(siteServerFileProblems("server/availability.ts", PURE, ctx({ access: null }))).toEqual([])
    expect(siteServerFileProblems("server/google.ts", USES_SERVER_FETCH, ctx({ access: null, credentialNames: ["GOOGLE_TOKEN"], allowedHosts: ["www.googleapis.com"] }))).toEqual([])
  })

  it.each([
    ["process.env", VALID_ROUTE.replace(CREDENTIAL_CALL, "process.env.OPENAI_API_KEY!"), "Read credentials with `requireCredential("],
    ["an undeclared name", VALID_ROUTE.replace("OPENAI_API_KEY", "OTHER_KEY"), "OTHER_KEY"],
    ["a credential name in a variable", `const KEY_NAME = "OPENAI_API_KEY";\n${VALID_ROUTE.replace(CREDENTIAL_CALL, 'requireCredential(KEY_NAME, "openai")')}`, "written out"],
    ["a credential name in a template", VALID_ROUTE.replace(CREDENTIAL_CALL, 'requireCredential(`OPENAI_API_KEY`, "openai")'), "written out"],
    ["requireCredential passed around", `${VALID_ROUTE}\nexport const read = requireCredential;`, "written out"],
    ["a credential from @/lib/env", `import { env } from "@/lib/env";\n${VALID_ROUTE.replace(CREDENTIAL_CALL, "env.OPENAI_API_KEY")}`, "requireCredential("],
    ["env.OTHER", `import { env } from "@/lib/env";\n${VALID_ROUTE}\nconst other = () => env.OTHER;`, "env.OTHER"],
    ["an AppxPrompt value from env", `import { env } from "@/lib/env";\n${VALID_ROUTE}\nconst id = () => env.APPX_PROJECT_ID;`, 'Use "@/server/data" instead.'],
    ["an AppxPrompt credential", VALID_ROUTE.replace(CREDENTIAL_CALL, 'requireCredential("APPXPROMPT_SERVER_KEY", "backend")'), 'Use "@/server/data" instead.'],
    ["bare fetch", VALID_ROUTE.replace("serverFetch(", "fetch("), 'Use serverFetch from "@/server/http".'],
    ["fetch kept in a const", `${VALID_ROUTE}\nconst f = fetch;`, 'Use serverFetch from "@/server/http".'],
    ["fetch.call", VALID_ROUTE.replace("serverFetch(", "fetch.call(null, "), 'Use serverFetch from "@/server/http".'],
    ["globalThis.fetch", VALID_ROUTE.replace("serverFetch(", "globalThis.fetch("), 'Use serverFetch from "@/server/http".'],
    ["a WebSocket", `${VALID_ROUTE}\nconst open = () => new WebSocket("wss://api.openai.com");`, 'Use serverFetch from "@/server/http".'],
    ["XMLHttpRequest", `${VALID_ROUTE}\nconst xhr = () => new XMLHttpRequest();`, 'Use serverFetch from "@/server/http".'],
    ["window", `${VALID_ROUTE}\nconst w = () => window.location;`, 'Use serverFetch from "@/server/http".'],
    ["a dynamic import", `${VALID_ROUTE}\nconst load = () => import("node:http");`, "import("],
    ["an unlisted host", VALID_ROUTE.replace("api.openai.com", "evil.com"), "evil.com"],
    ["console", `${VALID_ROUTE}\nconsole.log(1)`, "console"],
    ["a key in the code", VALID_ROUTE.replace(CREDENTIAL_CALL, '"sk-proj-abcdefghijklmnopqrstuvwxyz123456"'), "looks like a key"],
    ["eval", `${VALID_ROUTE}\nconst run = (s: string) => eval(s);`, "eval"],
    ["module memory", `let cache = 0\n${VALID_ROUTE}`, "Memory"],
    ["new Map cache", `const seen = new Map()\n${VALID_ROUTE}`, "Memory"],
    ["a GET export", `${VALID_ROUTE}\nexport const GET = route(async () => ok(1))`, "POST"],
    ["a plain handler", VALID_ROUTE.replace("export const POST = route(async (request) => {", "export async function POST(request: Request) {").replace(/\}\);\n$/, "}\n"), "POST"],
    ["next/server", `import { NextResponse } from "next/server"\n${VALID_ROUTE}`, "next/server"],
    ["a public write with readJson", VALID_PUBLIC_FORM.replace("readForm(request, ContactSchema, LIMIT)", "readJson(request, ContactSchema)"), "readForm"],
    ["insertOnce without a key", VALID_BOOKING.replace("idempotencyKeyOf(request)", '"x"'), "idempotencyKeyOf"],
    ["a collection without a unique idempotencyKey", VALID_BOOKING, "idempotencyKey", { collections: [BOOKINGS_WITHOUT_UNIQUE] }],
    ["a webhook without a signature check", VALID_WEBHOOK.replace("constructEventAsync(", "parse("), "signature"],
    ["Stripe with its own HTTP client", VALID_WEBHOOK.replace("Stripe.createFetchHttpClient(serverFetch)", "undefined"), "createFetchHttpClient"],
    ["a test that calls out", VALID_TEST.replace("expect(", "await serverFetch('https://api.openai.com');expect("), "serverFetch"],
    ["a redirect to checkout", VALID_CHECKOUT.replace("return ok({ url: session.url })", "return Response.redirect(session.url!, 303)"), "ok({ url })"],
    ["a redirect() off the site", VALID_CHECKOUT.replace("return ok({ url: session.url })", "redirect(session.url!)"), "ok({ url })"],
    [
      "a location header",
      VALID_CHECKOUT.replace("return ok({ url: session.url })", "return new Response(null, { status: 303, headers: { location: session.url! } })"),
      "ok({ url })",
    ],
  ] as [string, string, string, Partial<SiteServerFileContext>?][])("finds %s", (name, code, needle, extra = {}) => {
    expect(siteServerFileProblems(PATH_FOR[name] ?? "app/api/chat/route.ts", code, ctx(extra)).join("\n")).toContain(needle)
  })

  it("says how to read credentials when process appears", () => {
    const problems = siteServerFileProblems("app/api/chat/route.ts", VALID_ROUTE.replace(CREDENTIAL_CALL, "process.env.OPENAI_API_KEY!"), ctx())
    expect(problems).toContain('Read credentials with `requireCredential("NAME", "<service>")` from "@/server/http".')
  })

  it("reads env.SITE_URL and nothing else from @/lib/env", () => {
    const withSiteUrl = `import { env } from "@/lib/env";\n${VALID_ROUTE}\nconst home = () => env.SITE_URL;`
    expect(siteServerFileProblems("app/api/chat/route.ts", withSiteUrl, ctx())).toEqual([])
    const aliased = `import { env } from "@/lib/env";\n${VALID_ROUTE}\nconst all = () => env;`
    expect(siteServerFileProblems("app/api/chat/route.ts", aliased, ctx()).join("\n")).toContain("env.SITE_URL")
  })

  it("tells serverFetch, words and properties apart from the globals", () => {
    const fine = `${VALID_ROUTE}\nconst prefetch = 1;\nconst links = (x: { self: string; fetch: string }) => x.self + x.fetch;\nconst limits = { windowSeconds: 60, self: "a" };`
    expect(siteServerFileProblems("app/api/chat/route.ts", fine, ctx())).toEqual([])
    const inProse = `${VALID_ROUTE}\n// fetch the window from globalThis\nconst note = "fetch(window) with a WebSocket";`
    expect(siteServerFileProblems("app/api/chat/route.ts", inProse, ctx())).toEqual([])
  })

  it("doesn't repeat what the forbidden check already says about import( and require(", () => {
    const problems = siteServerFileProblems("app/api/chat/route.ts", `${VALID_ROUTE}\nconst load = () => require("x");`, ctx())
    expect(problems.filter((problem) => problem.includes("require("))).toHaveLength(1)
  })

  it("checks a route's access", () => {
    const signedIn = VALID_SIGNED_IN.replace("const caller = await requireCaller(request);", 'const caller = { name: "x" };')
    expect(siteServerFileProblems("app/api/my-bookings/route.ts", signedIn, ctx({ access: "signed-in" })).join("\n")).toContain("requireCaller(request)")
    const unchecked = VALID_OWNER.replace("  if (denied) return denied;\n", "")
    expect(siteServerFileProblems("app/api/bookings-count/route.ts", unchecked, ctx({ access: "owner" })).join("\n")).toContain("requireOwner(request)")
    const noOwner = VALID_OWNER.replace("  const denied = await requireOwner(request);\n  if (denied) return denied;\n", "")
    expect(siteServerFileProblems("app/api/bookings-count/route.ts", noOwner, ctx({ access: "owner" })).join("\n")).toContain("requireOwner(request)")
    expect(siteServerFileProblems("app/api/bookings-count/route.ts", VALID_OWNER, ctx({ access: "public" }))).toEqual([])
  })

  it("lets a route redirect only to a path on the site", () => {
    const toPath = VALID_CHECKOUT.replace("return ok({ url: session.url })", 'redirect("/thanks")')
    expect(siteServerFileProblems("app/api/checkout/route.ts", toPath, ctx()).join("\n")).not.toContain("ok({ url })")
    const protocolRelative = VALID_CHECKOUT.replace("return ok({ url: session.url })", 'redirect("//evil.com")')
    expect(siteServerFileProblems("app/api/checkout/route.ts", protocolRelative, ctx()).join("\n")).toContain("ok({ url })")
    const setHeader = VALID_CHECKOUT.replace("return ok({ url: session.url })", 'const h = new Headers(); h.set("Location", session.url!); return new Response(null, { status: 303, headers: h })')
    expect(siteServerFileProblems("app/api/checkout/route.ts", setHeader, ctx()).join("\n")).toContain("ok({ url })")
    // A record's own location field isn't a header.
    const booking = VALID_BOOKING.replace("insertOnce(values,", 'insertOnce({ ...values, location: "Leith" },')
    expect(siteServerFileProblems("app/api/book-slot/route.ts", booking, ctx())).toEqual([])
  })

  it("checks a helper and a test", () => {
    expect(siteServerFileProblems("server/availability.ts", `${PURE}\nexport const POST = route(async () => ok(1));`, ctx({ access: null })).join("\n")).toMatch(/Helpers/)
    expect(siteServerFileProblems("server/availability.test.ts", VALID_TEST.replace('import { describe, expect, it } from "vitest";\n', ""), ctx({ access: null })).join("\n")).toContain("vitest")
    expect(siteServerFileProblems("server/availability.test.ts", `import { data } from "@/server/data";\n${VALID_TEST}`, ctx({ access: null })).join("\n")).toContain("@/server/data")
    expect(siteServerFileProblems("server/availability.ts", `import { thing } from "@/server/unknown";\n${PURE}`, ctx({ access: null })).join("\n")).toContain("@/server/unknown")
  })

  it("refuses files that aren't the agent's", () => {
    expect(siteServerFileProblems("server/http.ts", "export {}", ctx())[0]).toContain("isn't a file you can write")
    expect(siteServerFileProblems("app/api/appx/route.ts", VALID_ROUTE, ctx())[0]).toContain("isn't a file you can write")
    expect(siteServerFileProblems("app/api/chat/other.ts", VALID_ROUTE, ctx())[0]).toContain("isn't a file you can write")
    expect(siteServerFileProblems("lib/thing.ts", PURE, ctx())[0]).toContain("isn't a file you can write")
  })

  it("refuses code that doesn't compile", () => {
    expect(siteServerFileProblems("app/api/chat/route.ts", "export const POST = route(async (request) => {", ctx()).join("\n")).toContain("doesn't compile")
  })
})

describe("pureHelpersWithoutTests", () => {
  it("lists the pure helpers without a test", () => {
    expect(pureHelpersWithoutTests([{ path: "server/availability.ts", code: PURE }])).toEqual(["server/availability.ts"])
    expect(pureHelpersWithoutTests([{ path: "server/availability.ts", code: PURE }, { path: "server/availability.test.ts", code: VALID_TEST }])).toEqual([])
    expect(pureHelpersWithoutTests([{ path: "server/google.ts", code: USES_SERVER_FETCH }])).toEqual([])
  })

  it("leaves out helpers that reach data, sign-in or Stripe, and files that export no function", () => {
    expect(pureHelpersWithoutTests([{ path: "server/store.ts", code: `import { data } from "@/server/data";\n${PURE}` }])).toEqual([])
    expect(pureHelpersWithoutTests([{ path: "server/who.ts", code: `import { requireCaller } from "@/server/auth";\n${PURE}` }])).toEqual([])
    expect(pureHelpersWithoutTests([{ path: "server/pay.ts", code: `import Stripe from "stripe";\n${PURE}` }])).toEqual([])
    expect(pureHelpersWithoutTests([{ path: "server/prices.ts", code: "export const PRICES = [1, 2];\n" }])).toEqual([])
    expect(pureHelpersWithoutTests([{ path: "server/slots.ts", code: "export const slotsOf = (day: string) => [day];\n" }])).toEqual(["server/slots.ts"])
    expect(pureHelpersWithoutTests([{ path: "app/api/chat/route.ts", code: VALID_ROUTE }])).toEqual([])
  })
})
