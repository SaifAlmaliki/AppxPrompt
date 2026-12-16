import { createHash, randomUUID } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"

import { siteProjectName, sitesConfig, type SitesConfig } from "@/lib/publish/site/config"
import { DomainInUseError, VercelError, VercelMissingFilesError, createVercelSites, fileRef, isSiteProjectName } from "@/lib/publish/site/vercel"

const CONFIG: SitesConfig = {
  token: "sites_tok",
  teamId: "team_s",
  domain: "appxprompt.com",
  holdingProject: "prj_h",
  shared: false,
  protectedProjects: new Set(),
}
const SITE = "site-11111111-1111-4111-8111-111111111111"

type Call = { method: string; url: string; path: string; headers: Record<string, string>; body: unknown; init: RequestInit }
type Answer = { status: number; json?: unknown }
type Route = Answer | Answer[] | ((call: Call) => Answer)

/** A fetch that answers from `routes` (keyed "METHOD /path", without the query) and records every call. */
function fakeFetch(routes: Record<string, Route>) {
  const calls: Call[] = []
  const used = new Map<string, number>()
  const impl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const parsed = new URL(url)
    const method = init.method ?? "GET"
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    const raw = init.body
    const body = typeof raw === "string" ? JSON.parse(raw) : raw
    const call: Call = { method, url, path: parsed.pathname, headers, body, init }
    calls.push(call)
    const key = `${method} ${parsed.pathname}`
    const route = routes[key]
    if (!route) throw new Error(`no route for ${key}`)
    let answer: Answer
    if (typeof route === "function") answer = route(call)
    else if (Array.isArray(route)) {
      const n = used.get(key) ?? 0
      used.set(key, n + 1)
      answer = route[Math.min(n, route.length - 1)]
    } else answer = route
    const text = answer.json === undefined ? null : JSON.stringify(answer.json)
    return new Response(text, { status: answer.status, headers: text ? { "content-type": "application/json" } : {} })
  }) as typeof fetch
  return { impl, calls }
}

const notFound = { status: 404, json: { error: { code: "not_found", message: "Not found" } } }

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("ensureProject", () => {
  it("reuses an existing project", async () => {
    const { impl, calls } = fakeFetch({ "GET /v9/projects/site-11111111-1111-4111-8111-111111111111": { status: 200, json: { id: "prj_1", name: "site-11111111-1111-4111-8111-111111111111" } } })
    const sites = createVercelSites(CONFIG, impl)
    await expect(sites.ensureProject("site-11111111-1111-4111-8111-111111111111")).resolves.toEqual({ id: "prj_1" })
    expect(calls.map((c) => c.method)).toEqual(["GET"])
  })

  it("creates with Standard Protection and reads it back on 409", async () => {
    const { impl, calls } = fakeFetch({
      "GET /v9/projects/site-11111111-1111-4111-8111-111111111111": [notFound, { status: 200, json: { id: "prj_1" } }],
      "POST /v11/projects": { status: 409, json: { error: { code: "conflict", message: "Project already exists" } } },
    })
    const sites = createVercelSites(CONFIG, impl)
    await expect(sites.ensureProject("site-11111111-1111-4111-8111-111111111111")).resolves.toEqual({ id: "prj_1" })
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /v9/projects/site-11111111-1111-4111-8111-111111111111",
      "POST /v11/projects",
      "GET /v9/projects/site-11111111-1111-4111-8111-111111111111",
    ])
    expect(calls[1].body).toEqual({
      name: "site-11111111-1111-4111-8111-111111111111",
      framework: "nextjs",
      ssoProtection: { deploymentType: "all_except_custom_domains" },
    })
  })

  it("returns the id of a project it creates", async () => {
    const { impl } = fakeFetch({
      "GET /v9/projects/site-11111111-1111-4111-8111-111111111111": notFound,
      "POST /v11/projects": { status: 200, json: { id: "prj_new" } },
    })
    await expect(createVercelSites(CONFIG, impl).ensureProject("site-11111111-1111-4111-8111-111111111111")).resolves.toEqual({ id: "prj_new" })
  })

  it("sends the name in the path, with the team", async () => {
    const { impl, calls } = fakeFetch({ [`GET /v9/projects/${SITE}`]: { status: 200, json: { id: "prj_1" } } })
    await createVercelSites(CONFIG, impl).ensureProject(SITE)
    expect(calls[0].url).toContain(`/v9/projects/${SITE}?teamId=team_s`)
  })
})

describe("upsertEnv", () => {
  it("upserts env in one request, secrets as sensitive", async () => {
    const { impl, calls } = fakeFetch({ "POST /v10/projects/prj_1/env": { status: 201, json: { created: [], failed: [] } } })
    await createVercelSites(CONFIG, impl).upsertEnv("prj_1", [
      { key: "APPXPROMPT_SERVER_KEY", value: "k", secret: true },
      { key: "NEXT_PUBLIC_X", value: "v", secret: false },
    ])
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain("/v10/projects/prj_1/env?upsert=true&teamId=team_s")
    expect(calls[0].headers["content-type"]).toBe("application/json")
    expect(calls[0].body).toEqual([
      { key: "APPXPROMPT_SERVER_KEY", value: "k", type: "sensitive", target: ["production"] },
      { key: "NEXT_PUBLIC_X", value: "v", type: "encrypted", target: ["production"] },
    ])
  })

  it("does nothing for no variables", async () => {
    const { impl, calls } = fakeFetch({})
    await createVercelSites(CONFIG, impl).upsertEnv("prj_1", [])
    expect(calls).toHaveLength(0)
  })

  it("fails when Vercel reports a variable it didn't save, without its value", async () => {
    const { impl } = fakeFetch({
      "POST /v10/projects/prj_1/env": {
        status: 201,
        json: { created: [], failed: [{ error: { code: "env_conflict", message: "bad", value: "s3cret-value" } }] },
      },
    })
    const error = await createVercelSites(CONFIG, impl)
      .upsertEnv("prj_1", [{ key: "K", value: "s3cret-value", secret: true }])
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VercelError)
    expect((error as VercelError).code).toBe("env_conflict")
    expect((error as VercelError).message).not.toContain("s3cret-value")
  })
})

describe("listEnv", () => {
  const ENV_PATH = `GET /v10/projects/${SITE}/env`

  it("lists the site project's variables by name, from a plain array", async () => {
    const { impl, calls } = fakeFetch({
      [ENV_PATH]: {
        status: 200,
        json: [
          { id: "env_1", key: "OPENAI_API_KEY", type: "sensitive", value: "", target: ["production"] },
          { id: "env_2", key: "VERCEL_URL", type: "system", system: true, value: "" },
        ],
      },
    })
    await expect(createVercelSites(CONFIG, impl).listEnv(SITE)).resolves.toEqual([
      { id: "env_1", key: "OPENAI_API_KEY", system: false },
      { id: "env_2", key: "VERCEL_URL", system: true },
    ])
    expect(calls[0].url).toContain(`/v10/projects/${SITE}/env?teamId=team_s`)
  })

  it("reads the { envs } answer and follows its pages with until", async () => {
    const pages = [
      { status: 200, json: { envs: [{ id: "env_1", key: "A" }], pagination: { count: 1, next: 1700, prev: null } } },
      { status: 200, json: { envs: [{ id: "env_2", key: "B" }], pagination: { count: 1, next: null, prev: 1700 } } },
    ]
    const { impl, calls } = fakeFetch({ [ENV_PATH]: pages })
    await expect(createVercelSites(CONFIG, impl).listEnv(SITE)).resolves.toEqual([
      { id: "env_1", key: "A", system: false },
      { id: "env_2", key: "B", system: false },
    ])
    expect(calls).toHaveLength(2)
    expect(new URL(calls[0].url).searchParams.get("until")).toBeNull()
    expect(new URL(calls[1].url).searchParams.get("until")).toBe("1700")
  })

  it("stops following pages that bring nothing new", async () => {
    const same = { status: 200, json: { envs: [{ id: "env_1", key: "A" }], pagination: { count: 1, next: 1700, prev: null } } }
    const { impl, calls } = fakeFetch({ [ENV_PATH]: same })
    await expect(createVercelSites(CONFIG, impl).listEnv(SITE)).resolves.toEqual([{ id: "env_1", key: "A", system: false }])
    expect(calls).toHaveLength(2)
  })

  it("skips entries without an id or key, and keeps no value", async () => {
    const { impl } = fakeFetch({ [ENV_PATH]: { status: 200, json: { envs: [{ key: "A" }, { id: "env_2" }, { id: "env_3", key: "C", value: "s3cret-value" }], hiddenProductionEnvCount: 0 } } })
    const listed = await createVercelSites(CONFIG, impl).listEnv(SITE)
    expect(listed).toEqual([{ id: "env_3", key: "C", system: false }])
    expect(JSON.stringify(listed)).not.toContain("s3cret-value")
  })
})

describe("removeEnv", () => {
  it("deletes each variable by id, treating 404 as removed", async () => {
    const { impl, calls } = fakeFetch({
      [`DELETE /v9/projects/${SITE}/env/env_1`]: { status: 200, json: { id: "env_1", key: "OLD_KEY" } },
      [`DELETE /v9/projects/${SITE}/env/env_2`]: notFound,
    })
    await expect(createVercelSites(CONFIG, impl).removeEnv(SITE, ["env_1", "env_2"])).resolves.toBeUndefined()
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE /v9/projects/${SITE}/env/env_1`, `DELETE /v9/projects/${SITE}/env/env_2`])
    expect(calls[0].url).toContain("teamId=team_s")
  })

  it("throws any other failure", async () => {
    const { impl } = fakeFetch({ [`DELETE /v9/projects/${SITE}/env/env_1`]: { status: 500 } })
    await expect(createVercelSites(CONFIG, impl).removeEnv(SITE, ["env_1"])).rejects.toMatchObject({ status: 500 })
  })

  it("makes no request for no ids", async () => {
    const { impl, calls } = fakeFetch({})
    await createVercelSites(CONFIG, impl).removeEnv(SITE, [])
    expect(calls).toHaveLength(0)
  })
})

describe("uploadFile", () => {
  it("uploads with the sha1 digest", async () => {
    const { impl, calls } = fakeFetch({ "POST /v2/files": { status: 200 } })
    const data = Buffer.from("hello")
    const sha = createHash("sha1").update("hello").digest("hex")
    await expect(createVercelSites(CONFIG, impl).uploadFile(data)).resolves.toEqual({ sha, size: 5 })
    expect(calls[0].headers["x-vercel-digest"]).toBe(sha)
    expect(calls[0].headers["content-type"]).toBe("application/octet-stream")
    expect(calls[0].headers["content-length"]).toBe("5")
    expect(Buffer.from(calls[0].body as Uint8Array).toString()).toBe("hello")
  })
})

describe("createDeployment", () => {
  it("creates a production deployment from sha references", async () => {
    const { impl, calls } = fakeFetch({ "POST /v13/deployments": { status: 200, json: { id: "dpl_1", readyState: "QUEUED" } } })
    const file = { file: "app/page.tsx", sha: "abc", size: 3 }
    const result = await createVercelSites(CONFIG, impl).createDeployment({
      projectId: "prj_1",
      name: "site-11111111-1111-4111-8111-111111111111",
      files: [file],
      meta: { appxAttempt: "att_1" },
    })
    expect(result).toEqual({ id: "dpl_1" })
    expect(calls[0].url).toContain("/v13/deployments?skipAutoDetectionConfirmation=1&teamId=team_s")
    const body = calls[0].body as Record<string, unknown>
    expect(body.target).toBe("production")
    expect(body.project).toBe("prj_1")
    expect(body.name).toBe("site-11111111-1111-4111-8111-111111111111")
    expect((body.files as unknown[])[0]).toEqual(file)
    expect((body.meta as Record<string, string>).appxAttempt).toBe("att_1")
    expect(body.projectSettings).toEqual({ framework: "nextjs", nodeVersion: "24.x", installCommand: "npm ci" })
  })

  it("answers Vercel's missing_files with the shas it needs", async () => {
    const { impl } = fakeFetch({
      "POST /v13/deployments": {
        status: 400,
        json: { error: { code: "missing_files", message: "Missing files", missing: ["abc", "def", 3] } },
      },
    })
    const error = await createVercelSites(CONFIG, impl)
      .createDeployment({ projectId: "prj_1", name: "site-11111111-1111-4111-8111-111111111111", files: [{ file: "a", sha: "abc", size: 1 }], meta: {} })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VercelMissingFilesError)
    expect(error).toBeInstanceOf(VercelError)
    expect(error).toMatchObject({ name: "VercelMissingFilesError", status: 400, code: "missing_files", missing: ["abc", "def"] })
  })

  it("keeps any other 400 a plain VercelError", async () => {
    const { impl } = fakeFetch({ "POST /v13/deployments": { status: 400, json: { error: { code: "bad_request", message: "nope" } } } })
    const error = await createVercelSites(CONFIG, impl)
      .createDeployment({ projectId: "prj_1", name: "site-11111111-1111-4111-8111-111111111111", files: [], meta: {} })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VercelError)
    expect(error).not.toBeInstanceOf(VercelMissingFilesError)
  })
})

describe("fileRef", () => {
  it("is the sha1 and size, worked out without a request", () => {
    const data = Buffer.from("hello")
    expect(fileRef(data)).toEqual({ sha: createHash("sha1").update("hello").digest("hex"), size: 5 })
  })
})

describe("getDeployment", () => {
  it.each([
    ["QUEUED", "building"],
    ["INITIALIZING", "building"],
    ["BLOCKED", "building"],
    ["BUILDING", "building"],
    ["READY", "ready"],
    ["ERROR", "error"],
    ["CANCELED", "canceled"],
  ])("maps %s", async (readyState, state) => {
    const { impl } = fakeFetch({ "GET /v13/deployments/dpl_1": { status: 200, json: { id: "dpl_1", readyState } } })
    await expect(createVercelSites(CONFIG, impl).getDeployment("dpl_1")).resolves.toEqual({ state, errorMessage: null })
  })

  it("passes on the error message", async () => {
    const { impl } = fakeFetch({
      "GET /v13/deployments/dpl_1": { status: 200, json: { readyState: "ERROR", errorMessage: "Command failed" } },
    })
    await expect(createVercelSites(CONFIG, impl).getDeployment("dpl_1")).resolves.toEqual({
      state: "error",
      errorMessage: "Command failed",
    })
  })

  it("refuses a state it doesn't know", async () => {
    const { impl } = fakeFetch({ "GET /v13/deployments/dpl_1": { status: 200, json: { readyState: "SOMETHING" } } })
    await expect(createVercelSites(CONFIG, impl).getDeployment("dpl_1")).rejects.toBeInstanceOf(VercelError)
  })
})

describe("findDeploymentByMeta", () => {
  it("finds the deployment whose meta matches", async () => {
    const { impl, calls } = fakeFetch({
      "GET /v7/deployments": {
        status: 200,
        json: { deployments: [{ uid: "dpl_a", meta: { appxAttempt: "x" } }, { uid: "dpl_b", meta: { appxAttempt: "y" } }] },
      },
    })
    await expect(createVercelSites(CONFIG, impl).findDeploymentByMeta("prj_1", "appxAttempt", "y")).resolves.toBe("dpl_b")
    expect(calls[0].url).toContain("/v7/deployments?projectId=prj_1&limit=20&teamId=team_s")
  })

  it("answers null when none matches", async () => {
    const { impl } = fakeFetch({ "GET /v7/deployments": { status: 200, json: { deployments: [{ uid: "dpl_a" }] } } })
    await expect(createVercelSites(CONFIG, impl).findDeploymentByMeta("prj_1", "appxAttempt", "y")).resolves.toBeNull()
  })
})

describe("buildLogTail", () => {
  it("keeps the output, oldest first, and only the last lines", async () => {
    const { impl, calls } = fakeFetch({
      "GET /v3/deployments/dpl_1/events": {
        status: 200,
        // Newest first, as direction=backward returns them.
        json: [
          { type: "stderr", payload: { text: "line 4" } },
          { type: "command", payload: { text: "npm run build" } },
          { type: "stdout", text: "line 2\nline 3" },
          { type: "stdout", payload: { text: "line 1" } },
        ],
      },
    })
    const sites = createVercelSites(CONFIG, impl)
    await expect(sites.buildLogTail("dpl_1")).resolves.toBe("line 1\nline 2\nline 3\nline 4")
    await expect(sites.buildLogTail("dpl_1", 2)).resolves.toBe("line 3\nline 4")
    expect(calls[0].url).toContain("/v3/deployments/dpl_1/events?direction=backward&limit=300&teamId=team_s")
  })
})

describe("domains", () => {
  it("lists the project's domains, each with what it redirects to", async () => {
    const { impl } = fakeFetch({
      "GET /v9/projects/prj_1/domains": {
        status: 200,
        json: { domains: [{ name: "a.appxprompt.com" }, { name: "physio.com", redirect: null }, { name: "www.physio.com", redirect: "physio.com", redirectStatusCode: 308 }] },
      },
    })
    await expect(createVercelSites(CONFIG, impl).listDomains("prj_1")).resolves.toEqual([
      { name: "a.appxprompt.com", redirect: null },
      { name: "physio.com", redirect: null },
      { name: "www.physio.com", redirect: "physio.com" },
    ])
  })

  it("adds a domain", async () => {
    const { impl, calls } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 200, json: { name: "a.appxprompt.com" } } })
    await createVercelSites(CONFIG, impl).addDomain("prj_1", "a.appxprompt.com")
    expect(calls[0].body).toEqual({ name: "a.appxprompt.com" })
  })

  it("treats a domain already on the project as added, and another project's as in use", async () => {
    const conflict = { status: 409, json: { error: { code: "domain_already_in_use", message: "in use" } } }
    const onProject = { status: 200, json: { name: "a.appxprompt.com", apexName: "appxprompt.com", verified: true } }
    const mine = fakeFetch({
      "POST /v10/projects/prj_1/domains": conflict,
      "GET /v9/projects/prj_1/domains/a.appxprompt.com": onProject,
    })
    await expect(createVercelSites(CONFIG, mine.impl).addDomain("prj_1", "a.appxprompt.com")).resolves.toMatchObject({ name: "a.appxprompt.com", verified: true })

    const mineBadRequest = fakeFetch({
      "POST /v10/projects/prj_1/domains": { status: 400, json: { error: { code: "bad_request", message: "exists" } } },
      "GET /v9/projects/prj_1/domains/a.appxprompt.com": onProject,
    })
    await expect(createVercelSites(CONFIG, mineBadRequest.impl).addDomain("prj_1", "a.appxprompt.com")).resolves.toMatchObject({ name: "a.appxprompt.com" })

    const theirs = fakeFetch({
      "POST /v10/projects/prj_1/domains": conflict,
      "GET /v9/projects/prj_1/domains/a.appxprompt.com": notFound,
    })
    const error = await createVercelSites(CONFIG, theirs.impl).addDomain("prj_1", "a.appxprompt.com").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DomainInUseError)
    expect(error).toBeInstanceOf(VercelError)
    expect((error as VercelError).status).toBe(409)
    expect((error as VercelError).code).toBe("domain_already_in_use")

    const badRequest = fakeFetch({
      "POST /v10/projects/prj_1/domains": { status: 400, json: { error: { code: "invalid_domain", message: "bad" } } },
      "GET /v9/projects/prj_1/domains/a.appxprompt.com": notFound,
    })
    const invalid = await createVercelSites(CONFIG, badRequest.impl).addDomain("prj_1", "a.appxprompt.com").catch((e: unknown) => e)
    expect(invalid).toBeInstanceOf(VercelError)
    expect(invalid).not.toBeInstanceOf(DomainInUseError)
    expect((invalid as VercelError).status).toBe(400)
  })

  it("reads a 403 on an add as the domain being someone else's, without asking again", async () => {
    const { impl, calls } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 403, json: { error: { code: "forbidden" } } } })
    const error = await createVercelSites(CONFIG, impl).addDomain("prj_1", "a.appxprompt.com").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DomainInUseError)
    expect(error).toMatchObject({ status: 403 })
    expect(calls).toHaveLength(1)
  })

  it("throws other failures to add a domain", async () => {
    const { impl } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 500, json: { error: { code: "internal" } } } })
    const error = await createVercelSites(CONFIG, impl).addDomain("prj_1", "a.appxprompt.com").catch((e: unknown) => e)
    expect(error).toMatchObject({ status: 500 })
    expect(error).not.toBeInstanceOf(DomainInUseError)
  })

  it("ignores 404 when removing a domain or deleting a project", async () => {
    const { impl, calls } = fakeFetch({
      "DELETE /v9/projects/prj_1/domains/a.appxprompt.com": notFound,
      "DELETE /v9/projects/prj_1": notFound,
    })
    const sites = createVercelSites(CONFIG, impl)
    await expect(sites.removeDomain("prj_1", "a.appxprompt.com")).resolves.toBeUndefined()
    await expect(sites.deleteProject("prj_1")).resolves.toBeUndefined()
    expect(calls.map((c) => c.method)).toEqual(["DELETE", "DELETE"])
  })

  it("throws other failures to remove or delete", async () => {
    const { impl } = fakeFetch({
      "DELETE /v9/projects/prj_1/domains/a.appxprompt.com": { status: 500 },
      "DELETE /v9/projects/prj_1": { status: 409 },
    })
    const sites = createVercelSites(CONFIG, impl)
    await expect(sites.removeDomain("prj_1", "a.appxprompt.com")).rejects.toMatchObject({ status: 500 })
    await expect(sites.deleteProject("prj_1")).rejects.toMatchObject({ status: 409 })
  })

  it("deletes a project (204)", async () => {
    const { impl } = fakeFetch({ "DELETE /v9/projects/site-11111111-1111-4111-8111-111111111111": { status: 204 } })
    await expect(createVercelSites(CONFIG, impl).deleteProject("site-11111111-1111-4111-8111-111111111111")).resolves.toBeUndefined()
  })
})

describe("custom domains (P8-R4)", () => {
  const PENDING = {
    name: "www.physio.com",
    apexName: "physio.com",
    projectId: "prj_1",
    verified: false,
    redirect: "physio.com",
    redirectStatusCode: 308,
    verification: [{ type: "TXT", domain: "_vercel.physio.com", value: "vc-domain-verify=www.physio.com,abc", reason: "pending_domain_verification" }],
  }
  const DOMAIN = {
    name: "www.physio.com",
    apexName: "physio.com",
    verified: false,
    redirect: "physio.com",
    verification: [{ type: "TXT", domain: "_vercel.physio.com", value: "vc-domain-verify=www.physio.com,abc", reason: "pending_domain_verification" }],
  }

  it("adds a domain that redirects with a 308, and answers what Vercel made of it", async () => {
    const { impl, calls } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 200, json: PENDING } })
    const added = await createVercelSites(CONFIG, impl).addDomain("prj_1", "www.physio.com", { to: "physio.com", statusCode: 308 })
    expect(calls[0].body).toEqual({ name: "www.physio.com", redirect: "physio.com", redirectStatusCode: 308 })
    expect(new URL(calls[0].url).searchParams.get("teamId")).toBe("team_s")
    expect(added).toEqual(DOMAIN)
  })

  it("adds a domain with no redirect, and fills in what an answer leaves out", async () => {
    const { impl, calls } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 200, json: {} } })
    expect(await createVercelSites(CONFIG, impl).addDomain("prj_1", "book.physio.co.uk")).toEqual({
      name: "book.physio.co.uk",
      apexName: "physio.co.uk",
      verified: false,
      redirect: null,
      verification: [],
    })
    expect(calls[0].body).toEqual({ name: "book.physio.co.uk" })
  })

  it("gets a project's domain, or null when it isn't on the project", async () => {
    const { impl, calls } = fakeFetch({
      "GET /v9/projects/prj_1/domains/www.physio.com": { status: 200, json: PENDING },
      "GET /v9/projects/prj_1/domains/gone.physio.com": notFound,
    })
    const sites = createVercelSites(CONFIG, impl)
    expect(await sites.getProjectDomain("prj_1", "www.physio.com")).toEqual(DOMAIN)
    expect(await sites.getProjectDomain("prj_1", "gone.physio.com")).toBeNull()
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET"])
  })

  it("encodes the domain in the path", async () => {
    const { impl, calls } = fakeFetch({ "GET /v9/projects/prj_1/domains/a%2Fb.physio.com": notFound })
    expect(await createVercelSites(CONFIG, impl).getProjectDomain("prj_1", "a/b.physio.com")).toBeNull()
    expect(calls[0].url).toContain("/v9/projects/prj_1/domains/a%2Fb.physio.com?")
  })

  it("verifies a domain", async () => {
    const { impl, calls } = fakeFetch({ "POST /v9/projects/prj_1/domains/physio.com/verify": { status: 200, json: { name: "physio.com", apexName: "physio.com", verified: true } } })
    expect(await createVercelSites(CONFIG, impl).verifyProjectDomain("prj_1", "physio.com")).toMatchObject({ name: "physio.com", verified: true })
    expect(calls[0].method).toBe("POST")
  })

  it.each(["missing_txt_record", "txt_on_wrong_domain", "incorrect_txt_record", "txt_on_another_project", "bad_request"])(
    "reads a 400 %s on a verify as still pending, and answers the domain as it is",
    async (code) => {
      const { impl, calls } = fakeFetch({
        "POST /v9/projects/prj_1/domains/www.physio.com/verify": { status: 400, json: { error: { code, message: "not yet" } } },
        "GET /v9/projects/prj_1/domains/www.physio.com": { status: 200, json: PENDING },
      })
      expect(await createVercelSites(CONFIG, impl).verifyProjectDomain("prj_1", "www.physio.com")).toEqual(DOMAIN)
      expect(calls.map((call) => call.method)).toEqual(["POST", "GET"])
    },
  )

  it.each(["existing_project_domain", "invalid_project"])("reads a 400 %s on a verify as the domain being another project's", async (code) => {
    const { impl, calls } = fakeFetch({
      "POST /v9/projects/prj_1/domains/physio.com/verify": { status: 400, json: { error: { code, message: "physio.com is on another project" } } },
    })
    const error = await createVercelSites(CONFIG, impl).verifyProjectDomain("prj_1", "physio.com").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DomainInUseError)
    expect((error as DomainInUseError).code).toBe(code)
    expect((error as Error).message).not.toContain("physio.com")
    expect(calls).toHaveLength(1)
  })

  it("throws when a pending domain was removed during the verify", async () => {
    const { impl } = fakeFetch({
      "POST /v9/projects/prj_1/domains/physio.com/verify": { status: 400, json: { error: { code: "domain_does_not_exist" } } },
      "GET /v9/projects/prj_1/domains/physio.com": notFound,
    })
    const error = await createVercelSites(CONFIG, impl).verifyProjectDomain("prj_1", "physio.com").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VercelError)
    expect(error).not.toBeInstanceOf(DomainInUseError)
    expect(error).toMatchObject({ status: 400, code: "domain_does_not_exist" })
  })

  it("reads a domain's configuration for the project it's on", async () => {
    const { impl, calls } = fakeFetch({
      "GET /v6/domains/physio.com/config": {
        status: 200,
        json: { configuredBy: null, acceptedChallenges: [], misconfigured: true, recommendedIPv4: [{ rank: 1, value: ["76.76.21.21"] }], recommendedCNAME: [{ rank: 1, value: "cname.vercel-dns.com." }] },
      },
    })
    expect(await createVercelSites(CONFIG, impl).getDomainConfig("physio.com", "prj_1")).toEqual({
      misconfigured: true,
      recommendedIPv4: [{ rank: 1, value: ["76.76.21.21"] }],
      recommendedCNAME: [{ rank: 1, value: "cname.vercel-dns.com." }],
    })
    const url = new URL(calls[0].url)
    expect(url.searchParams.get("projectIdOrName")).toBe("prj_1")
    expect(url.searchParams.get("teamId")).toBe("team_s")
  })

  it("reads a configuration answer it can't make sense of as misconfigured", async () => {
    const { impl } = fakeFetch({ "GET /v6/domains/physio.com/config": { status: 200, json: { recommendedIPv4: "x" } } })
    expect(await createVercelSites(CONFIG, impl).getDomainConfig("physio.com", "prj_1")).toEqual({ misconfigured: true, recommendedIPv4: [], recommendedCNAME: [] })
  })

  it("sets a domain's redirect with a PATCH, or takes it off", async () => {
    const { impl, calls } = fakeFetch({
      "PATCH /v9/projects/prj_1/domains/www.physio.com": { status: 200, json: PENDING },
      "PATCH /v9/projects/prj_1/domains/physio.com": { status: 200, json: { name: "physio.com", apexName: "physio.com", verified: true, redirect: null } },
    })
    const sites = createVercelSites(CONFIG, impl)
    expect(await sites.updateDomainRedirect("prj_1", "www.physio.com", { to: "physio.com", statusCode: 308 })).toEqual(DOMAIN)
    expect(await sites.updateDomainRedirect("prj_1", "physio.com", null)).toMatchObject({ name: "physio.com", redirect: null })
    expect(calls.map((call) => [call.method, call.body])).toEqual([
      ["PATCH", { redirect: "physio.com", redirectStatusCode: 308 }],
      ["PATCH", { redirect: null, redirectStatusCode: null }],
    ])
    expect(new URL(calls[0].url).searchParams.get("teamId")).toBe("team_s")
  })

  it("encodes the domain in a PATCH's path, and throws its failures", async () => {
    const { impl, calls } = fakeFetch({ "PATCH /v9/projects/prj_1/domains/a%2Fb.physio.com": notFound })
    const error = await createVercelSites(CONFIG, impl).updateDomainRedirect("prj_1", "a/b.physio.com", null).catch((e: unknown) => e)
    expect(calls[0].url).toContain("/v9/projects/prj_1/domains/a%2Fb.physio.com?")
    expect(error).toBeInstanceOf(VercelError)
    expect(error).toMatchObject({ status: 404 })
    expect((error as Error).message).toContain("/v9/projects/:project/domains/:domain")
    expect((error as Error).message).not.toContain("physio")
  })

  it("puts neither the domain, the redirect nor the project in an error, even when Vercel echoes them", async () => {
    // Everything each call sent: its path, query and body.
    const echo = (call: Call) => ({ status: 500, json: { error: { code: "internal", message: `failed for ${call.url} ${JSON.stringify(call.body ?? null)}` } } })
    const { impl } = fakeFetch({
      "POST /v10/projects/prj_1/domains": echo,
      "GET /v9/projects/prj_1/domains/www.physio.com": echo,
      "POST /v9/projects/prj_1/domains/www.physio.com/verify": echo,
      "GET /v6/domains/www.physio.com/config": echo,
      "DELETE /v9/projects/prj_1/domains/www.physio.com": echo,
      "PATCH /v9/projects/prj_1/domains/www.physio.com": echo,
    })
    const sites = createVercelSites(CONFIG, impl)
    for (const act of [
      () => sites.addDomain("prj_1", "www.physio.com", { to: "physio.com", statusCode: 308 }),
      () => sites.getProjectDomain("prj_1", "www.physio.com"),
      () => sites.verifyProjectDomain("prj_1", "www.physio.com"),
      () => sites.getDomainConfig("www.physio.com", "prj_1"),
      () => sites.removeDomain("prj_1", "www.physio.com"),
      () => sites.updateDomainRedirect("prj_1", "www.physio.com", { to: "physio.com", statusCode: 308 }),
    ]) {
      const error = (await act().catch((e: unknown) => e)) as VercelError
      expect(error).toBeInstanceOf(VercelError)
      expect(error.status).toBe(500)
      expect(error.message).not.toContain("physio")
      expect(error.message).not.toContain("prj_1")
      expect(error.message).not.toContain("sites_tok")
    }
  })
})

describe("every request", () => {
  const MAIN = { VERCEL_TOKEN: "mainTokenX", VERCEL_TEAM_ID: "mainTeamX", VERCEL_PROJECT_ID: "mainProjectX", SITES_HOLDING_PROJECT: "prj_h" }

  async function everyCall(config: SitesConfig) {
    const { impl, calls } = fakeFetch({
      [`GET /v9/projects/${SITE}`]: { status: 200, json: { id: "prj_1" } },
      "POST /v10/projects/prj_1/env": { status: 201, json: { failed: [] } },
      "POST /v2/files": { status: 200 },
      "POST /v13/deployments": { status: 200, json: { id: "dpl_1" } },
      "GET /v13/deployments/dpl_1": { status: 200, json: { readyState: "READY" } },
      "GET /v7/deployments": { status: 200, json: { deployments: [] } },
      "GET /v3/deployments/dpl_1/events": { status: 200, json: [] },
      "GET /v9/projects/prj_1/domains": { status: 200, json: { domains: [] } },
      "POST /v10/projects/prj_1/domains": { status: 200, json: {} },
      "DELETE /v9/projects/prj_1/domains/a.appxprompt.com": { status: 200, json: {} },
      "DELETE /v9/projects/prj_1": { status: 204 },
    })
    const sites = createVercelSites(config, impl)
    await sites.ensureProject(SITE)
    await sites.upsertEnv("prj_1", [{ key: "K", value: "v", secret: false }])
    await sites.uploadFile(Buffer.from("x"))
    await sites.createDeployment({ projectId: "prj_1", name: SITE, files: [], meta: {} })
    await sites.getDeployment("dpl_1")
    await sites.findDeploymentByMeta("prj_1", "k", "v")
    await sites.buildLogTail("dpl_1")
    await sites.listDomains("prj_1")
    await sites.addDomain("prj_1", "a.appxprompt.com")
    await sites.removeDomain("prj_1", "a.appxprompt.com")
    await sites.deleteProject("prj_1")
    expect(calls).toHaveLength(11)
    return calls
  }

  it("uses the sites token and team when SITES_* are set, never the main ones", async () => {
    const config = sitesConfig({ ...MAIN, SITES_VERCEL_TOKEN: "sitesTokenX", SITES_VERCEL_TEAM_ID: "sitesTeamX" })!
    for (const call of await everyCall(config)) {
      expect(new URL(call.url).searchParams.get("teamId")).toBe("sitesTeamX")
      expect(call.headers.authorization).toBe("Bearer sitesTokenX")
      for (const main of ["mainTokenX", "mainTeamX", "mainProjectX"]) {
        expect(call.url).not.toContain(main)
        for (const value of Object.values(call.headers)) expect(value).not.toContain(main)
      }
    }
  })

  it("uses the main token and team when SITES_* aren't set", async () => {
    const config = sitesConfig(MAIN)!
    expect(config.shared).toBe(true)
    for (const call of await everyCall(config)) {
      expect(new URL(call.url).searchParams.get("teamId")).toBe("mainTeamX")
      expect(call.headers.authorization).toBe("Bearer mainTokenX")
      expect(call.url).not.toContain("mainProjectX")
    }
  })

  it("sends the configured token and team on every call", async () => {
    vi.stubEnv("VERCEL_TOKEN", "mainTokenX")
    vi.stubEnv("VERCEL_TEAM_ID", "mainTeamX")
    vi.stubEnv("VERCEL_PROJECT_ID", "mainProjectX")
    const { impl, calls } = fakeFetch({
      "GET /v9/projects/site-11111111-1111-4111-8111-111111111111": { status: 200, json: { id: "prj_1" } },
      "POST /v10/projects/prj_1/env": { status: 201, json: { failed: [] } },
      "POST /v2/files": { status: 200 },
      "POST /v13/deployments": { status: 200, json: { id: "dpl_1" } },
      "GET /v13/deployments/dpl_1": { status: 200, json: { readyState: "READY" } },
      "GET /v7/deployments": { status: 200, json: { deployments: [] } },
      "GET /v3/deployments/dpl_1/events": { status: 200, json: [] },
      "GET /v9/projects/prj_1/domains": { status: 200, json: { domains: [] } },
      "POST /v10/projects/prj_1/domains": { status: 200, json: {} },
      "DELETE /v9/projects/prj_1/domains/a.appxprompt.com": { status: 200, json: {} },
      "DELETE /v9/projects/prj_1": { status: 204 },
    })
    const sites = createVercelSites(CONFIG, impl)
    await sites.ensureProject("site-11111111-1111-4111-8111-111111111111")
    await sites.upsertEnv("prj_1", [{ key: "K", value: "v", secret: false }])
    await sites.uploadFile(Buffer.from("x"))
    await sites.createDeployment({ projectId: "prj_1", name: "site-11111111-1111-4111-8111-111111111111", files: [], meta: {} })
    await sites.getDeployment("dpl_1")
    await sites.findDeploymentByMeta("prj_1", "k", "v")
    await sites.buildLogTail("dpl_1")
    await sites.listDomains("prj_1")
    await sites.addDomain("prj_1", "a.appxprompt.com")
    await sites.removeDomain("prj_1", "a.appxprompt.com")
    await sites.deleteProject("prj_1")

    expect(calls).toHaveLength(11)
    for (const call of calls) {
      expect(call.url.startsWith("https://api.vercel.com/")).toBe(true)
      expect(new URL(call.url).searchParams.get("teamId")).toBe("team_s")
      expect(call.headers.authorization).toBe("Bearer sites_tok")
      for (const main of ["mainTokenX", "mainTeamX", "mainProjectX"]) {
        expect(call.url).not.toContain(main)
        for (const value of Object.values(call.headers)) expect(value).not.toContain(main)
      }
      expect(call.init.cache).toBe("no-store")
      expect(call.init.signal).toBeInstanceOf(AbortSignal)
    }
  })

  it("never puts a request body in an error", async () => {
    const { impl } = fakeFetch({
      "POST /v10/projects/prj_1/env": (call) => ({
        status: 400,
        json: { error: { code: "bad_request", message: `Invalid value ${(call.body as { value: string }[])[0].value}` } },
      }),
    })
    const error = await createVercelSites(CONFIG, impl)
      .upsertEnv("prj_1", [{ key: "APPXPROMPT_SERVER_KEY", value: "super-secret-value", secret: true }])
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VercelError)
    const { message, status, code } = error as VercelError
    expect(status).toBe(400)
    expect(code).toBe("bad_request")
    expect(message).toContain("POST /v10/projects/prj_1/env")
    expect(message).toContain("400")
    expect(message).not.toContain("super-secret-value")
    expect(message).not.toContain("sites_tok")
    expect(message).not.toContain("teamId")
    expect(message).not.toContain("upsert=true")
  })

  it("clips Vercel's message", async () => {
    const { impl } = fakeFetch({ [`GET /v9/projects/${SITE}`]: { status: 500, json: { error: { code: "internal", message: "y".repeat(2000) } } } })
    const error = (await createVercelSites(CONFIG, impl).ensureProject(SITE).catch((e: unknown) => e)) as VercelError
    expect(error.status).toBe(500)
    expect(error.message.length).toBeLessThan(400)
  })

  it("copes with an error that isn't JSON", async () => {
    const impl = (async () => new Response("<html>bad gateway</html>", { status: 502 })) as typeof fetch
    const error = (await createVercelSites(CONFIG, impl).getDeployment("dpl_1").catch((e: unknown) => e)) as VercelError
    expect(error).toBeInstanceOf(VercelError)
    expect(error.status).toBe(502)
    expect(error.code).toBeNull()
  })
})

describe("AppxPrompt's own projects and addresses", () => {
  const GUARDED: SitesConfig = { ...CONFIG, shared: true, protectedProjects: new Set(["prj_preview", "prj_prod", "appxprompt"]) }
  const VARS = [{ key: "K", value: "v", secret: false }]

  /** Runs `act` against a fetch that fails the test on any request, and answers the error it threw. */
  async function refused(act: (sites: ReturnType<typeof createVercelSites>) => Promise<unknown>, config = GUARDED) {
    const { impl, calls } = fakeFetch({})
    const error = await act(createVercelSites(config, impl)).then(
      () => null,
      (e: unknown) => e,
    )
    expect(calls).toHaveLength(0)
    expect(error).toBeInstanceOf(VercelError)
    return error as VercelError
  }

  it.each([
    ["upsertEnv", (s: ReturnType<typeof createVercelSites>) => s.upsertEnv("prj_preview", VARS)],
    ["createDeployment's project", (s: ReturnType<typeof createVercelSites>) => s.createDeployment({ projectId: "prj_prod", name: SITE, files: [], meta: {} })],
    ["createDeployment's name", (s: ReturnType<typeof createVercelSites>) => s.createDeployment({ projectId: "prj_1", name: "appxprompt", files: [], meta: {} })],
    ["findDeploymentByMeta", (s: ReturnType<typeof createVercelSites>) => s.findDeploymentByMeta("prj_prod", "k", "v")],
    ["listDomains", (s: ReturnType<typeof createVercelSites>) => s.listDomains("prj_preview")],
    ["addDomain", (s: ReturnType<typeof createVercelSites>) => s.addDomain("prj_prod", "a.appxprompt.com")],
    ["removeDomain", (s: ReturnType<typeof createVercelSites>) => s.removeDomain("prj_preview", "a.appxprompt.com")],
    ["deleteProject by id", (s: ReturnType<typeof createVercelSites>) => s.deleteProject("prj_preview")],
    ["deleteProject by name", (s: ReturnType<typeof createVercelSites>) => s.deleteProject("appxprompt")],
    ["ensureProject", (s: ReturnType<typeof createVercelSites>) => s.ensureProject("appxprompt")],
    ["a protected id in another case", (s: ReturnType<typeof createVercelSites>) => s.listDomains("PRJ_Prod")],
    ["addDomain with a redirect", (s: ReturnType<typeof createVercelSites>) => s.addDomain("prj_prod", "www.physio.com", { to: "physio.com", statusCode: 308 })],
    ["getProjectDomain", (s: ReturnType<typeof createVercelSites>) => s.getProjectDomain("prj_prod", "physio.com")],
    ["verifyProjectDomain", (s: ReturnType<typeof createVercelSites>) => s.verifyProjectDomain("prj_preview", "physio.com")],
    ["getDomainConfig", (s: ReturnType<typeof createVercelSites>) => s.getDomainConfig("physio.com", "appxprompt")],
    ["updateDomainRedirect", (s: ReturnType<typeof createVercelSites>) => s.updateDomainRedirect("prj_prod", "www.physio.com", { to: "physio.com", statusCode: 308 })],
  ])("refuses %s on a protected project before any request, naming no value", async (_label, act) => {
    const error = await refused(act)
    expect(error.code).toBe("protected_project")
    expect([0, 403]).toContain(error.status)
    for (const value of ["prj_preview", "prj_prod", "appxprompt", "PRJ_Prod", "sites_tok", "team_s"]) expect(error.message).not.toContain(value)
  })

  it.each(["prj_preview", "prj_prod", "appxprompt", "prj_1", "my-site", `${SITE}/x`, ""])(
    "lists and removes env only on a site-<uuid> project (%j), refusing before any request",
    async (target) => {
      expect((await refused((s) => s.listEnv(target))).code).toBe("protected_project")
      expect((await refused((s) => s.removeEnv(target, ["env_1"]))).code).toBe("protected_project")
    },
  )

  it("refuses the main project and APPXPROMPT_VERCEL_PROJECTS even when named like a site", async () => {
    const config = sitesConfig({ VERCEL_TOKEN: "t", VERCEL_TEAM_ID: "team", VERCEL_PROJECT_ID: SITE, SITES_HOLDING_PROJECT: "prj_h", APPXPROMPT_VERCEL_PROJECTS: "site-22222222-2222-4222-8222-222222222222" })!
    for (const target of [SITE, "site-22222222-2222-4222-8222-222222222222"]) {
      expect((await refused((s) => s.listEnv(target), config)).code).toBe("protected_project")
      expect((await refused((s) => s.removeEnv(target, ["env_1"]), config)).code).toBe("protected_project")
    }
  })

  it("refuses a protected holding project too", async () => {
    const config = { ...GUARDED, holdingProject: "prj_preview" }
    const error = await refused((s) => s.addDomain(config.holdingProject, "shop.example.com"), config)
    expect(error.code).toBe("protected_project")
  })

  it.each(["appxprompt", "my-site", "site-abc", "site-11111111-1111-4111-8111-11111111111", "SITE-11111111-1111-4111-8111-111111111111", "site-11111111-1111-4111-8111-11111111111g", `site-${"-".repeat(36)}`, "a/b?c", `${SITE}/x`, ""])(
    "ensureProject only takes a site-<uuid> name (%j)",
    async (name) => {
      expect((await refused((s) => s.ensureProject(name))).code).toBe("protected_project")
    },
  )

  it("takes exactly what siteProjectName makes from a project id", () => {
    expect(isSiteProjectName(siteProjectName("11111111-1111-4111-8111-111111111111"))).toBe(true)
    expect(isSiteProjectName(siteProjectName(randomUUID()))).toBe(true)
    expect(isSiteProjectName(siteProjectName("abc123"))).toBe(false)
  })

  it("deleteProject takes a site-<uuid> name or an unprotected project id, nothing else", async () => {
    for (const target of ["appx-sites-holding", "my-project", "site-abc", "prj_", "prj_a/b"]) {
      expect((await refused((s) => s.deleteProject(target))).code).toBe("protected_project")
    }
    const { impl, calls } = fakeFetch({ [`DELETE /v9/projects/${SITE}`]: { status: 204 }, "DELETE /v9/projects/prj_other1": { status: 204 } })
    const sites = createVercelSites(GUARDED, impl)
    await sites.deleteProject(SITE)
    await sites.deleteProject("prj_other1")
    expect(calls).toHaveLength(2)
  })

  it("refuses a project Vercel answers with a protected id", async () => {
    const { impl } = fakeFetch({ [`GET /v9/projects/${SITE}`]: { status: 200, json: { id: "prj_preview" } } })
    const error = (await createVercelSites(GUARDED, impl).ensureProject(SITE).catch((e: unknown) => e)) as VercelError
    expect(error).toBeInstanceOf(VercelError)
    expect(error.code).toBe("protected_project")
    expect(error.message).not.toContain("prj_preview")
  })

  it.each(["appxprompt.com", "www.appxprompt.com", "WWW.AppxPrompt.com", "appxprompt.com.", " www.appxprompt.com ", "*.appxprompt.com"])(
    "never adds or removes AppxPrompt's own address (%j)",
    async (domain) => {
      for (const act of [(s: ReturnType<typeof createVercelSites>) => s.addDomain("prj_1", domain), (s: ReturnType<typeof createVercelSites>) => s.removeDomain("prj_1", domain)]) {
        const error = await refused(act)
        expect(error.code).toBe("protected_domain")
        expect(error.message).not.toContain("appxprompt.com")
      }
    },
  )

  describe("reserved domains (P8-R3)", () => {
    const ENV = {
      NEXT_PUBLIC_APP_URL: "https://studio.appxprompt.io",
      APP_EXTRA_ORIGINS: "https://www.appxprompt-app.com",
      APPXPROMPT_RESERVED_DOMAINS: "status.example.org",
    }

    async function refusedWith(env: Record<string, string>, domain: string, projectId = "prj_1") {
      const { impl, calls } = fakeFetch({})
      const error = await createVercelSites(GUARDED, impl, env).addDomain(projectId, domain).then(
        () => null,
        (e: unknown) => e,
      )
      expect(calls).toHaveLength(0)
      expect(error).toBeInstanceOf(VercelError)
      return error as VercelError
    }

    it.each([
      "studio.appxprompt.io",
      "appxprompt.io",
      "x.appxprompt.io",
      "www.appxprompt-app.com",
      "appxprompt-app.com",
      "status.example.org",
      "a.status.example.org",
      "mysite.vercel.app",
      "a.b.appxprompt.com",
      "api.appxprompt.com",
      "WWW.AppxPrompt-App.com.",
    ])("addDomain refuses %s before any request, naming no value", async (domain) => {
      for (const projectId of ["prj_1", "prj_h"]) {
        const error = await refusedWith(ENV, domain, projectId)
        expect(error.code).toBe("protected_domain")
        expect(error.message.toLowerCase()).not.toContain(domain.toLowerCase().replace(/\.$/, ""))
      }
    })

    it("refuses an app host that looks like a site's own host", async () => {
      const env = { NEXT_PUBLIC_APP_URL: "https://studio.appxprompt.com" }
      expect((await refusedWith(env, "studio.appxprompt.com")).code).toBe("protected_domain")
      const { impl, calls } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 200, json: {} } })
      await createVercelSites(GUARDED, impl, env).addDomain("prj_1", "my-site.appxprompt.com")
      expect(calls).toHaveLength(1)
    })

    it("still adds a site's own host under an app on the same apex, and an unreserved custom domain", async () => {
      const env = { NEXT_PUBLIC_APP_URL: "https://appxprompt.com", APP_EXTRA_ORIGINS: "https://www.appxprompt.com" }
      const { impl, calls } = fakeFetch({
        "POST /v10/projects/prj_1/domains": { status: 200, json: {} },
        "POST /v10/projects/prj_h/domains": { status: 200, json: {} },
      })
      const sites = createVercelSites(GUARDED, impl, env)
      await sites.addDomain("prj_1", "a.appxprompt.com")
      await sites.addDomain("prj_h", "shop.example.com")
      expect(calls).toHaveLength(2)
    })

    it.each([
      ["getProjectDomain", (s: ReturnType<typeof createVercelSites>, domain: string) => s.getProjectDomain("prj_1", domain)],
      ["verifyProjectDomain", (s: ReturnType<typeof createVercelSites>, domain: string) => s.verifyProjectDomain("prj_1", domain)],
      ["getDomainConfig", (s: ReturnType<typeof createVercelSites>, domain: string) => s.getDomainConfig(domain, "prj_1")],
      ["addDomain's redirect", (s: ReturnType<typeof createVercelSites>, domain: string) => s.addDomain("prj_1", "www.physio.com", { to: domain, statusCode: 308 })],
      ["updateDomainRedirect", (s: ReturnType<typeof createVercelSites>, domain: string) => s.updateDomainRedirect("prj_1", domain, null)],
      ["updateDomainRedirect's redirect", (s: ReturnType<typeof createVercelSites>, domain: string) => s.updateDomainRedirect("prj_1", "www.physio.com", { to: domain, statusCode: 308 })],
    ])("%s refuses a reserved domain or AppxPrompt's own address before any request", async (_label, act) => {
      for (const domain of ["studio.appxprompt.io", "status.example.org", "mysite.vercel.app", "appxprompt.com", "www.appxprompt.com"]) {
        const { impl, calls } = fakeFetch({})
        const error = await act(createVercelSites(GUARDED, impl, ENV), domain).then(
          () => null,
          (e: unknown) => e,
        )
        expect(calls).toHaveLength(0)
        expect(error).toBeInstanceOf(VercelError)
        expect((error as VercelError).code).toBe("protected_domain")
        expect((error as VercelError).message).not.toContain(domain)
      }
    })

    it("leaves removing a domain to the own-address guard only", async () => {
      const { impl, calls } = fakeFetch({ "DELETE /v9/projects/prj_1/domains/status.example.org": { status: 200, json: {} } })
      await createVercelSites(GUARDED, impl, ENV).removeDomain("prj_1", "status.example.org")
      expect(calls).toHaveLength(1)
    })
  })

  it("still moves a site's own host and a custom domain", async () => {
    const { impl, calls } = fakeFetch({
      "POST /v10/projects/prj_1/domains": { status: 200, json: {} },
      "POST /v10/projects/prj_h/domains": { status: 200, json: {} },
      "DELETE /v9/projects/prj_1/domains/a.appxprompt.com": { status: 200, json: {} },
      "DELETE /v9/projects/prj_h/domains/shop.example.com": { status: 200, json: {} },
    })
    const sites = createVercelSites(GUARDED, impl)
    await sites.addDomain("prj_1", "a.appxprompt.com")
    await sites.addDomain("prj_h", "shop.example.com")
    await sites.removeDomain("prj_1", "a.appxprompt.com")
    await sites.removeDomain("prj_h", "shop.example.com")
    expect(calls).toHaveLength(4)
  })
})
