import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { SitesConfig } from "@/lib/publish/site/config"
import { VercelError, VercelMissingFilesError, createVercelSites, fileRef } from "@/lib/publish/site/vercel"

const CONFIG: SitesConfig = { token: "sites_tok", teamId: "team_s", domain: "appxprompt.com", holdingProject: "prj_h" }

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
    const { impl, calls } = fakeFetch({ "GET /v9/projects/site-p1": { status: 200, json: { id: "prj_1", name: "site-p1" } } })
    const sites = createVercelSites(CONFIG, impl)
    await expect(sites.ensureProject("site-p1")).resolves.toEqual({ id: "prj_1" })
    expect(calls.map((c) => c.method)).toEqual(["GET"])
  })

  it("creates with Standard Protection and reads it back on 409", async () => {
    const { impl, calls } = fakeFetch({
      "GET /v9/projects/site-p1": [notFound, { status: 200, json: { id: "prj_1" } }],
      "POST /v11/projects": { status: 409, json: { error: { code: "conflict", message: "Project already exists" } } },
    })
    const sites = createVercelSites(CONFIG, impl)
    await expect(sites.ensureProject("site-p1")).resolves.toEqual({ id: "prj_1" })
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /v9/projects/site-p1",
      "POST /v11/projects",
      "GET /v9/projects/site-p1",
    ])
    expect(calls[1].body).toEqual({
      name: "site-p1",
      framework: "nextjs",
      ssoProtection: { deploymentType: "all_except_custom_domains" },
    })
  })

  it("returns the id of a project it creates", async () => {
    const { impl } = fakeFetch({
      "GET /v9/projects/site-p1": notFound,
      "POST /v11/projects": { status: 200, json: { id: "prj_new" } },
    })
    await expect(createVercelSites(CONFIG, impl).ensureProject("site-p1")).resolves.toEqual({ id: "prj_new" })
  })

  it("encodes the name in the path", async () => {
    const { impl, calls } = fakeFetch({ "GET /v9/projects/a%2Fb%3Fc": { status: 200, json: { id: "prj_1" } } })
    await createVercelSites(CONFIG, impl).ensureProject("a/b?c")
    expect(calls[0].url).toContain("/v9/projects/a%2Fb%3Fc?teamId=team_s")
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
      name: "site-p1",
      files: [file],
      meta: { appxAttempt: "att_1" },
    })
    expect(result).toEqual({ id: "dpl_1" })
    expect(calls[0].url).toContain("/v13/deployments?skipAutoDetectionConfirmation=1&teamId=team_s")
    const body = calls[0].body as Record<string, unknown>
    expect(body.target).toBe("production")
    expect(body.project).toBe("prj_1")
    expect(body.name).toBe("site-p1")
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
      .createDeployment({ projectId: "prj_1", name: "site-p1", files: [{ file: "a", sha: "abc", size: 1 }], meta: {} })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VercelMissingFilesError)
    expect(error).toBeInstanceOf(VercelError)
    expect(error).toMatchObject({ name: "VercelMissingFilesError", status: 400, code: "missing_files", missing: ["abc", "def"] })
  })

  it("keeps any other 400 a plain VercelError", async () => {
    const { impl } = fakeFetch({ "POST /v13/deployments": { status: 400, json: { error: { code: "bad_request", message: "nope" } } } })
    const error = await createVercelSites(CONFIG, impl)
      .createDeployment({ projectId: "prj_1", name: "site-p1", files: [], meta: {} })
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
  it("lists the project's domain names", async () => {
    const { impl } = fakeFetch({
      "GET /v9/projects/prj_1/domains": { status: 200, json: { domains: [{ name: "a.appxprompt.com" }, { name: "b.appxprompt.com" }] } },
    })
    await expect(createVercelSites(CONFIG, impl).listDomains("prj_1")).resolves.toEqual(["a.appxprompt.com", "b.appxprompt.com"])
  })

  it("adds a domain", async () => {
    const { impl, calls } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 200, json: { name: "a.appxprompt.com" } } })
    await createVercelSites(CONFIG, impl).addDomain("prj_1", "a.appxprompt.com")
    expect(calls[0].body).toEqual({ name: "a.appxprompt.com" })
  })

  it("treats a domain already on the project as added, and another project's as 409", async () => {
    const conflict = { status: 409, json: { error: { code: "domain_already_in_use", message: "in use" } } }
    const mine = fakeFetch({
      "POST /v10/projects/prj_1/domains": conflict,
      "GET /v9/projects/prj_1/domains": { status: 200, json: { domains: [{ name: "a.appxprompt.com" }] } },
    })
    await expect(createVercelSites(CONFIG, mine.impl).addDomain("prj_1", "a.appxprompt.com")).resolves.toBeUndefined()

    const mineBadRequest = fakeFetch({
      "POST /v10/projects/prj_1/domains": { status: 400, json: { error: { code: "bad_request", message: "exists" } } },
      "GET /v9/projects/prj_1/domains": { status: 200, json: { domains: [{ name: "a.appxprompt.com" }] } },
    })
    await expect(createVercelSites(CONFIG, mineBadRequest.impl).addDomain("prj_1", "a.appxprompt.com")).resolves.toBeUndefined()

    const theirs = fakeFetch({
      "POST /v10/projects/prj_1/domains": conflict,
      "GET /v9/projects/prj_1/domains": { status: 200, json: { domains: [] } },
    })
    const error = await createVercelSites(CONFIG, theirs.impl).addDomain("prj_1", "a.appxprompt.com").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(VercelError)
    expect((error as VercelError).status).toBe(409)
    expect((error as VercelError).code).toBe("domain_already_in_use")
  })

  it("throws other failures to add a domain", async () => {
    const { impl } = fakeFetch({ "POST /v10/projects/prj_1/domains": { status: 403, json: { error: { code: "forbidden" } } } })
    await expect(createVercelSites(CONFIG, impl).addDomain("prj_1", "a.appxprompt.com")).rejects.toMatchObject({ status: 403 })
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
    const { impl } = fakeFetch({ "DELETE /v9/projects/site-p1": { status: 204 } })
    await expect(createVercelSites(CONFIG, impl).deleteProject("site-p1")).resolves.toBeUndefined()
  })
})

describe("every request", () => {
  it("sends the sites token and team on every call", async () => {
    vi.stubEnv("VERCEL_TOKEN", "mainTokenX")
    vi.stubEnv("VERCEL_TEAM_ID", "mainTeamX")
    vi.stubEnv("VERCEL_PROJECT_ID", "mainProjectX")
    const { impl, calls } = fakeFetch({
      "GET /v9/projects/site-p1": { status: 200, json: { id: "prj_1" } },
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
    await sites.ensureProject("site-p1")
    await sites.upsertEnv("prj_1", [{ key: "K", value: "v", secret: false }])
    await sites.uploadFile(Buffer.from("x"))
    await sites.createDeployment({ projectId: "prj_1", name: "site-p1", files: [], meta: {} })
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
    const { impl } = fakeFetch({ "GET /v9/projects/x": { status: 500, json: { error: { code: "internal", message: "y".repeat(2000) } } } })
    const error = (await createVercelSites(CONFIG, impl).ensureProject("x").catch((e: unknown) => e)) as VercelError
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
