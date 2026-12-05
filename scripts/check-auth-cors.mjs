// Checks whether a browser on a website preview, an AppxPrompt subdomain or a custom domain may call CloudHike Auth
// directly. Sends only OPTIONS preflights for POST /sign-in/email: nothing signs in and nothing changes.
// Run `node scripts/check-auth-cors.mjs <AUTH_URL>`, or `node --env-file=.env scripts/check-auth-cors.mjs` to use AUTH_URL.

const ORIGINS = ["https://example-x7k2.vercel.run", "https://physio-clinic-x7k2.appxprompt.com", "https://physioclinic.com"]
/** The headers the brief names, and the key header generated apps send today (lib/generated-app/project-files.ts). */
const HEADER_SETS = [
  ["content-type", "x-publishable-key"],
  ["content-type", "x-api-key"],
]

const base = process.argv[2] ?? process.env.AUTH_URL
if (!base) {
  console.error("Pass the AUTH_URL: node scripts/check-auth-cors.mjs <AUTH_URL>")
  process.exit(1)
}
const target = `${base.replace(/\/$/, "")}/sign-in/email`

const listed = (value) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)

/** The browser's rule for a preflight without credentials. POST is a safelisted method, so the method list doesn't matter. */
function allowed(origin, headers, response) {
  if (response.status < 200 || response.status > 299) return { ok: false, why: `preflight answered ${response.status}` }
  const allowOrigin = response.headers.get("access-control-allow-origin")
  if (allowOrigin !== "*" && allowOrigin !== origin) return { ok: false, why: "origin not allowed" }
  const allowHeaders = listed(response.headers.get("access-control-allow-headers"))
  const missing = allowHeaders.includes("*") ? [] : headers.filter((header) => !allowHeaders.includes(header))
  if (missing.length > 0) return { ok: false, why: `headers not allowed: ${missing.join(", ")}` }
  return { ok: true, why: "" }
}

let refused = 0
console.log(`Preflight: OPTIONS ${new URL(target).origin}${new URL(target).pathname}`)
for (const headers of HEADER_SETS) {
  console.log(`\nRequest headers: ${headers.join(", ")}`)
  for (const origin of ORIGINS) {
    let line
    try {
      const response = await fetch(target, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": "POST",
          "access-control-request-headers": headers.join(","),
        },
        signal: AbortSignal.timeout(15_000),
      })
      await response.arrayBuffer()
      const verdict = allowed(origin, headers, response)
      if (!verdict.ok) refused++
      line = [
        `  ${origin}`,
        `    status: ${response.status}`,
        `    access-control-allow-origin: ${response.headers.get("access-control-allow-origin") ?? "(none)"}`,
        `    access-control-allow-headers: ${response.headers.get("access-control-allow-headers") ?? "(none)"}`,
        `    access-control-allow-methods: ${response.headers.get("access-control-allow-methods") ?? "(none)"}`,
        `    browser would allow the call: ${verdict.ok ? "yes" : `no (${verdict.why})`}`,
      ].join("\n")
    } catch (error) {
      refused++
      line = `  ${origin}\n    the preflight failed: ${error instanceof Error ? error.message : error}`
    }
    console.log(line)
  }
}

process.exitCode = refused > 0 ? 2 : 0
