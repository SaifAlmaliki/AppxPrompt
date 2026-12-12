// scripts/setup-sites-domain.mjs: the one-time sites-team setup. The pure parts, every step against an in-memory
// Vercel (first run, re-run, a TXT challenge, a subdomain that needs its own challenge), and the CLI's refusals and
// dry run, which run with made-up values only.

import { spawnSync } from "node:child_process"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import {
  CHECK_PROJECT,
  EXIT_NEEDS_DNS,
  HOLDING_PROJECT,
  HOLDING_VERCEL_JSON,
  checkHost,
  holdingDigest,
  holdingFiles,
  holdingPageHtml,
  readSetupEnv,
  setupSitesDomain,
  txtRecordLines,
} from "@/scripts/setup-sites-domain.mjs"

const SCRIPT = resolve("scripts/setup-sites-domain.mjs")
const ENV = { SITES_VERCEL_TOKEN: "sitesTokenX", SITES_VERCEL_TEAM_ID: "team_sitesX", VERCEL_TEAM_ID: "team_mainX", VERCEL_TOKEN: "mainTokenX" }

type Sent = { method: string; url: URL; headers: Record<string, string>; body: unknown }
type Domain = { name: string; verified: boolean; verification?: { type: string; domain: string; value: string; reason: string }[] }
type Options = { wildcardVerified?: boolean; subdomainVerified?: boolean }

/** A sites team in memory, answering the calls the script makes the way Vercel's API documents them. */
function fakeVercel(options: Options = {}) {
  const projects = new Map<string, { id: string; name: string; framework: unknown; domains: Domain[] }>()
  const deployments: { id: string; projectId: string; meta: Record<string, string>; polls: number }[] = []
  const sent: Sent[] = []
  let ids = 0
  const json = (status: number, data: unknown) => new Response(data === null ? null : JSON.stringify(data), { status })
  const byIdOrName = (key: string) => [...projects.values()].find((p) => p.id === key || p.name === key)

  const fetchImpl = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? "GET"
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined
    sent.push({ method, url, headers: init.headers as Record<string, string>, body })
    const parts = url.pathname.split("/").map(decodeURIComponent)

    if (method === "GET" && parts[2] === "projects" && parts.length === 4) {
      const project = byIdOrName(parts[3])
      return project ? json(200, { id: project.id, name: project.name }) : json(404, { error: { code: "not_found", message: "Project not found" } })
    }
    if (method === "POST" && url.pathname === "/v11/projects") {
      if (byIdOrName(body.name)) return json(409, { error: { code: "conflict" } })
      const project = { id: `prj_${++ids}`, name: body.name, framework: body.framework, domains: [] }
      projects.set(project.id, project)
      return json(200, { id: project.id })
    }
    if (method === "DELETE" && parts[2] === "projects" && parts.length === 4) {
      const project = byIdOrName(parts[3])
      if (!project) return json(404, { error: { code: "not_found" } })
      projects.delete(project.id)
      return json(204, null)
    }
    if (method === "GET" && url.pathname === "/v7/deployments") {
      const mine = deployments.filter((d) => d.projectId === url.searchParams.get("projectId")).reverse()
      return json(200, { deployments: mine.slice(0, 1).map((d) => ({ uid: d.id, meta: d.meta, readyState: "READY", target: "production" })) })
    }
    if (method === "POST" && url.pathname === "/v13/deployments") {
      const deployment = { id: `dpl_${++ids}`, projectId: body.project, meta: body.meta, polls: 0 }
      deployments.push(deployment)
      return json(200, { id: deployment.id })
    }
    if (method === "GET" && parts[2] === "deployments") {
      const deployment = deployments.find((d) => d.id === parts[3])
      if (!deployment) return json(404, null)
      deployment.polls += 1
      return json(200, { id: deployment.id, readyState: "READY" })
    }
    const project = byIdOrName(parts[3] ?? "")
    if (!project) return json(404, { error: { code: "not_found" } })
    if (method === "POST" && parts[4] === "domains" && parts.length === 5) {
      if (project.domains.some((d) => d.name === body.name)) {
        return json(409, { error: { code: "domain_already_in_use", message: "in use" } })
      }
      const wildcard = body.name.startsWith("*.")
      const verified = wildcard ? options.wildcardVerified !== false : options.subdomainVerified !== false
      const domain: Domain = {
        name: body.name,
        verified,
        verification: verified ? undefined : [{ type: "TXT", domain: "_vercel.appxprompt.com", value: "vc-domain-verify=abc", reason: "pending_domain_verification" }],
      }
      project.domains.push(domain)
      return json(200, { ...domain, projectId: project.id, apexName: "appxprompt.com" })
    }
    const domain = project.domains.find((d) => d.name === parts[5])
    if (method === "GET" && parts[4] === "domains") return domain ? json(200, { ...domain, projectId: project.id }) : json(404, null)
    if (method === "POST" && parts[6] === "verify") {
      return domain?.verified ? json(200, { ...domain }) : json(400, { error: { code: "missing_txt_record", message: "TXT record not found" } })
    }
    if (method === "DELETE" && parts[4] === "domains") {
      if (!domain) return json(404, null)
      project.domains = project.domains.filter((d) => d !== domain)
      return json(200, {})
    }
    return json(500, { error: { code: "unexpected", message: `${method} ${url.pathname}` } })
  }) as typeof fetch

  return { fetchImpl, sent, projects, deployments }
}

const quiet = () => {}
const holding = (vercel: ReturnType<typeof fakeVercel>) => [...vercel.projects.values()].find((p) => p.name === HOLDING_PROJECT)
const calls = (vercel: ReturnType<typeof fakeVercel>) => vercel.sent.map((s) => `${s.method} ${s.url.pathname}`)

describe("the holding page", () => {
  const html = holdingPageHtml()

  it("is noindex, has no scripts and sets no cookies", () => {
    expect(html).toContain('<meta name="robots" content="noindex">')
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/cookie/i)
    expect(html).not.toMatch(/\son[a-z]+=/i)
    expect(html).not.toMatch(/<(link|img|iframe|form)\b/i)
  })

  it("says it in English first, then in Arabic in a right-to-left block", () => {
    const english = html.indexOf("This site is unavailable</h1>")
    const arabic = html.indexOf('<section lang="ar" dir="rtl">')
    expect(english).toBeGreaterThan(0)
    expect(arabic).toBeGreaterThan(english)
    expect(html).toContain("<p>It may have been moved or taken down.</p>")
    expect(html.slice(arabic)).toContain("هذا الموقع غير متاح")
    expect(html.slice(arabic)).toContain("ربما نُقل أو أُوقف.")
  })

  it("is deployed with a rewrite of every path to it", () => {
    expect(HOLDING_VERCEL_JSON).toEqual({ rewrites: [{ source: "/(.*)", destination: "/index.html" }] })
    const files = holdingFiles()
    expect(files.map((f: { file: string }) => f.file)).toEqual(["index.html", "vercel.json"])
    expect(JSON.parse(files[1].data)).toEqual(HOLDING_VERCEL_JSON)
    expect(holdingDigest()).toBe(holdingDigest(holdingFiles()))
    expect(holdingDigest([{ ...files[0], data: "x" }, files[1]])).not.toBe(holdingDigest())
  })
})

describe("readSetupEnv", () => {
  it("reads the sites team and defaults the domain", () => {
    expect(readSetupEnv(ENV)).toEqual({ token: "sitesTokenX", teamId: "team_sitesX", domain: "appxprompt.com" })
    expect(readSetupEnv({ ...ENV, SITES_DOMAIN: " Sites.Example.COM " }).domain).toBe("sites.example.com")
  })

  it("refuses AppxPrompt's own team without printing either id", () => {
    const run = () => readSetupEnv({ ...ENV, SITES_VERCEL_TEAM_ID: " team_mainX " })
    expect(run).toThrow(/same team as VERCEL_TEAM_ID/)
    try {
      run()
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("team_mainX")
    }
  })

  it("refuses a missing token or team, or a bad domain, naming only the variables", () => {
    expect(() => readSetupEnv({ SITES_VERCEL_TEAM_ID: "t" })).toThrow(/SITES_VERCEL_TOKEN/)
    expect(() => readSetupEnv({ SITES_VERCEL_TOKEN: "t" })).toThrow(/SITES_VERCEL_TEAM_ID/)
    expect(() => readSetupEnv({ ...ENV, SITES_DOMAIN: "not a domain" })).toThrow(/SITES_DOMAIN/)
  })
})

describe("small helpers", () => {
  it("makes a site-like check host", () => {
    expect(checkHost("appxprompt.com", "a1b2c3")).toBe("appx-setup-check-a1b2c3.appxprompt.com")
    expect(checkHost("appxprompt.com")).toMatch(/^appx-setup-check-[0-9a-f]{6}\.appxprompt\.com$/)
  })

  it("prints only TXT challenges", () => {
    expect(txtRecordLines([{ type: "TXT", domain: "_vercel.x.com", value: "v=1" }, { type: "CNAME", domain: "a", value: "b" }])).toEqual([
      "  TXT  _vercel.x.com  v=1",
    ])
    expect(txtRecordLines(undefined)).toEqual([])
  })
})

describe("setupSitesDomain", () => {
  it("sets everything up on a first run, with the sites token and team only", async () => {
    const vercel = fakeVercel()
    const id = await setupSitesDomain({ env: ENV, fetchImpl: vercel.fetchImpl, log: quiet })

    const project = holding(vercel)
    expect(id).toBe(project?.id)
    expect(project?.framework).toBeNull()
    expect(project?.domains).toEqual([expect.objectContaining({ name: "*.appxprompt.com", verified: true })])
    expect(vercel.deployments).toHaveLength(1)
    const deploy = vercel.sent.find((s) => s.method === "POST" && s.url.pathname === "/v13/deployments")
    expect(deploy?.body).toMatchObject({ project: id, target: "production", meta: { appxHolding: holdingDigest() }, projectSettings: { framework: null } })
    // The scratch project and its host are gone again.
    expect([...vercel.projects.values()].map((p) => p.name)).toEqual([HOLDING_PROJECT])
    expect(calls(vercel)).toContain(`DELETE /v9/projects/${CHECK_PROJECT}`)
    for (const sent of vercel.sent) {
      expect(sent.url.origin).toBe("https://api.vercel.com")
      expect(sent.url.searchParams.get("teamId")).toBe("team_sitesX")
      expect(sent.headers.authorization).toBe("Bearer sitesTokenX")
      expect(JSON.stringify(sent)).not.toMatch(/mainTokenX|team_mainX/)
    }
  })

  it("changes nothing that's already done on a re-run", async () => {
    const vercel = fakeVercel()
    const first = await setupSitesDomain({ env: ENV, fetchImpl: vercel.fetchImpl, log: quiet })
    vercel.sent.length = 0
    const second = await setupSitesDomain({ env: ENV, fetchImpl: vercel.fetchImpl, log: quiet })

    expect(second).toBe(first)
    expect(vercel.deployments).toHaveLength(1)
    const sent = calls(vercel)
    expect(sent.filter((c) => c === "POST /v11/projects")).toHaveLength(1) // the scratch project only
    expect(sent).not.toContain("POST /v13/deployments")
    expect(holding(vercel)?.domains).toHaveLength(1)
  })

  it("prints the TXT record and stops when the wildcard needs verifying", async () => {
    const vercel = fakeVercel({ wildcardVerified: false })
    const run = setupSitesDomain({ env: ENV, fetchImpl: vercel.fetchImpl, log: quiet })

    await expect(run).rejects.toMatchObject({ exitCode: EXIT_NEEDS_DNS })
    await expect(run).rejects.toThrow("  TXT  _vercel.appxprompt.com  vc-domain-verify=abc")
    expect(calls(vercel).some((c) => c.endsWith("/verify"))).toBe(true)
    expect([...vercel.projects.values()].map((p) => p.name)).not.toContain(CHECK_PROJECT)
    expect(calls(vercel)).not.toContain(`GET /v9/projects/${CHECK_PROJECT}`)
  })

  it("stops and asks for a report when a site's host needs its own challenge, and still cleans up", async () => {
    const vercel = fakeVercel({ subdomainVerified: false })
    await expect(setupSitesDomain({ env: ENV, fetchImpl: vercel.fetchImpl, log: quiet })).rejects.toThrow(/Stop here and report it/)
    expect([...vercel.projects.values()].map((p) => p.name)).toEqual([HOLDING_PROJECT])
  })

  it("never puts the token in an error", async () => {
    const vercel = fakeVercel()
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      // The wildcard is "already in use" elsewhere: the 409 is thrown, echoing the token.
      if (String(input).includes("/domains") && init?.method === "POST") {
        return new Response(JSON.stringify({ error: { code: "domain_taken", message: `held by ${ENV.SITES_VERCEL_TOKEN}` } }), { status: 409 })
      }
      return vercel.fetchImpl(input, init)
    }) as typeof fetch
    const error = await setupSitesDomain({ env: ENV, fetchImpl, log: quiet }).catch((e: Error) => e)
    expect(String((error as Error).message)).toContain("409 domain_taken")
    expect(String((error as Error).message)).not.toContain(ENV.SITES_VERCEL_TOKEN)
  })
})

function runCli(args: string[], env: Record<string, string>) {
  const base = { ...process.env }
  for (const name of ["SITES_VERCEL_TOKEN", "SITES_VERCEL_TEAM_ID", "SITES_DOMAIN", "VERCEL_TEAM_ID", "VERCEL_TOKEN", "VERCEL_PROJECT_ID"]) delete base[name]
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...base, ...env }, encoding: "utf8", timeout: 60_000 })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

describe("scripts/setup-sites-domain.mjs", () => {
  it("refuses AppxPrompt's own team before anything else", { timeout: 60_000 }, () => {
    const { status, output } = runCli(["--dry-run"], { ...ENV, SITES_VERCEL_TEAM_ID: "team_mainX" })
    expect(status).toBe(1)
    expect(output).toContain("same team as VERCEL_TEAM_ID")
    expect(output).not.toMatch(/team_mainX|sitesTokenX/)
  })

  it("prints a first run's calls in a dry run, without the token", { timeout: 60_000 }, () => {
    const { status, output } = runCli(["--dry-run"], ENV)
    expect(status).toBe(0)
    expect(output).toContain("would send: POST /v11/projects")
    expect(output).toContain('"name":"*.appxprompt.com"')
    expect(output).toContain(`would send: DELETE /v9/projects/${CHECK_PROJECT}`)
    expect(output).toContain("a real run ends by printing SITES_HOLDING_PROJECT=")
    expect(output).not.toMatch(/sitesTokenX|team_sitesX|mainTokenX|team_mainX/)
  })
})
