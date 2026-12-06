import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { getSiteRunner, SITE_PREVIEW_LIMITS } from "@/lib/site-sandbox/runner"
import { siteInternalSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { siteAllowedHosts } from "@/lib/site-sandbox/vercel-site-runner"
import { verifyPreviewToken } from "@/site-template/appx/preview-auth"
import { SECRET_VALUE, setup, type SelfcheckAnswer } from "./site-runner-fakes"

const P = "11111111-1111-4111-8111-111111111111"
const input = { projectId: P, userId: 7, plan: "pro" as const }
const MIN = 60_000

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function startRunning(t: ReturnType<typeof setup>) {
  expect((await t.runner.open(input)).state).toBe("starting")
  await t.settle()
  const status = await t.runner.open(input)
  expect(status.state).toBe("running")
  return status
}

describe("open", () => {
  it("creates one VM when two opens race", async () => {
    const t = setup()
    const [a, b] = await Promise.all([t.runner.open(input), t.runner.open(input)])
    expect([a.state, b.state].sort()).toEqual(["starting", "starting"])
    await t.settle()
    expect(t.created).toHaveLength(1)
    expect((await t.runner.open(input)).state).toBe("running")
    expect(t.created).toHaveLength(1)
  })

  it("hands out an enter URL on the VM's domain with a token for this project", async () => {
    const t = setup()
    const status = await startRunning(t)
    if (status.state !== "running") throw new Error("not running")
    const [name] = [...t.handles.keys()]
    expect(status.url.startsWith(`https://${name}.vercel.run/appx-enter?t=`)).toBe(true)
    const token = new URL(status.url).searchParams.get("t")!
    expect(token.split(".")[1]).toBe("7")
    expect(await verifyPreviewToken(token, P, sitePreviewSecret(P), t.now() / 1000)).toBe(true)
  })

  it("returns starting without waiting for the start, and hands the start to keepAlive", async () => {
    const t = setup({ neverHealthy: true })
    const started = t.now()
    const status = await t.runner.open(input)
    expect(status.state).toBe("starting")
    expect(t.now() - started).toBeLessThan(SITE_PREVIEW_LIMITS.startWaitMs)
    expect(t.kept).toHaveLength(1)
    expect((await t.runner.open(input)).state).toBe("starting")
    expect(t.kept).toHaveLength(1)
  })

  it("gives up on a VM that never becomes healthy within startWaitMs, discards it and charges only the time it ran", async () => {
    const t = setup({ neverHealthy: true })
    const started = t.now()
    await t.runner.open(input)
    await t.settle()
    const handle = [...t.handles.values()][0]
    expect(t.now() - started).toBeGreaterThanOrEqual(SITE_PREVIEW_LIMITS.startWaitMs)
    expect(t.now() - started).toBeLessThan(SITE_PREVIEW_LIMITS.startWaitMs + 10_000)
    expect(handle.stops).toBe(1)
    expect(handle.deletes).toBe(1)
    const row = await t.state.get(P)
    expect(row?.sandboxId).toBeNull()
    expect(row?.startingUntil).toBeNull()
    expect(await t.projectUsage(P)).toBe(t.now() - started)
    expect(t.userUsage(7, "2026-01-01")).toBe(t.now() - started)
  })

  it("probes health with the project's internal secret", async () => {
    const t = setup()
    await startRunning(t)
    const probes = t.fetchCalls.filter((call) => call.url.includes("/appx-internal/"))
    expect(probes.length).toBeGreaterThan(0)
    for (const probe of probes) expect(probe.headers["x-appxprompt-internal"]).toBe(siteInternalSecret(P))
  })

  it("replaces a VM that stops answering health", async () => {
    const t = setup()
    await startRunning(t)
    const first = [...t.handles.values()][0]
    t.advance(2 * MIN)
    first.healthy = false
    expect((await t.runner.open(input)).state).toBe("starting")
    await t.settle()
    expect(first.stops).toBe(1)
    expect(first.deletes).toBe(1)
    expect(t.created).toHaveLength(2)
    // The first VM is charged until it was dropped, after the health probe's one retry.
    const firstRan = 2 * MIN + SITE_PREVIEW_LIMITS.healthRetryMs
    expect(await t.projectUsage(P)).toBe(firstRan + SITE_PREVIEW_LIMITS.sessionMs)
    expect(t.userUsage(7)).toBe(firstRan + SITE_PREVIEW_LIMITS.sessionMs)
    const status = await t.runner.open(input)
    expect(status.state).toBe("running")
    if (status.state === "running") expect(status.url).toContain([...t.handles.keys()][1])
  })
})

describe("the VM's start", () => {
  it("creates from the template snapshot with the safe options", async () => {
    const t = setup()
    await startRunning(t)
    expect(t.created[0]).toMatchObject({
      source: { type: "snapshot", snapshotId: "snap_template" },
      ports: [3000],
      timeout: SITE_PREVIEW_LIMITS.sessionMs,
      resources: { vcpus: 2 },
      persistent: false,
      networkPolicy: { allow: ["appxprompt.test", "fonts.googleapis.com", "fonts.gstatic.com"] },
    })
    expect(t.created[0]).not.toHaveProperty("env")
    expect(t.created[0]).not.toHaveProperty("image")
  })

  it("writes the project's safe files under site/ and starts the launcher", async () => {
    const t = setup({
      files: [
        { path: "app/page.tsx", content: "page" },
        { path: "../etc/passwd", content: "x" },
        { path: "package.json", content: "{}" },
        { path: "components/hero.tsx", content: "hero" },
      ],
    })
    await startRunning(t)
    const handle = [...t.handles.values()][0]
    expect(handle.writes.flat()).toEqual([
      { path: "/vercel/sandbox/site/app/page.tsx", content: "page" },
      { path: "/vercel/sandbox/site/components/hero.tsx", content: "hero" },
      { path: "/vercel/sandbox/site/lib/site-hosts.json", content: siteHostsFile() },
    ])
    expect(handle.runArgs).toMatchObject({ cmd: "node", args: ["site/appx/launcher.mjs"], detached: true })
  })

  it("sends credentials only on stdin", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const t = setup({ credentials: { OPENAI_API_KEY: SECRET_VALUE } })
    await startRunning(t)
    const handle = [...t.handles.values()][0]
    expect(JSON.stringify(t.created)).not.toContain(SECRET_VALUE)
    expect(JSON.stringify(handle.writes)).not.toContain(SECRET_VALUE)
    expect(handle.runArgs).not.toHaveProperty("env")
    expect(JSON.stringify(handle.runArgs!.args)).not.toContain(SECRET_VALUE)
    expect(handle.runArgs!.stdin).toBeInstanceOf(Readable)
    expect(handle.stdin.endsWith("\n")).toBe(true)
    expect(handle.stdin.trim().split("\n")).toHaveLength(1)
    expect(JSON.parse(handle.stdin)).toEqual({
      projectId: P,
      previewSecret: sitePreviewSecret(P),
      internalSecret: siteInternalSecret(P),
      port: 3000,
      secrets: { OPENAI_API_KEY: SECRET_VALUE },
    })
    expect(JSON.stringify(t.created)).not.toContain(siteInternalSecret(P))
    expect(JSON.stringify(t.created)).not.toContain(sitePreviewSecret(P))
    const logged = JSON.stringify([log.mock.calls, error.mock.calls, vi.mocked(console.warn).mock.calls])
    expect(logged).not.toContain(SECRET_VALUE)
  })
})

describe("the self-check", () => {
  const refusals: [string, SelfcheckAnswer, Record<string, string>?][] = [
    ["open egress", { body: JSON.stringify({ egressBlocked: false, envKeys: 0 }) }],
    ["a null body (APPX_SELFCHECK unset)", { body: "null" }],
    ["a body that isn't JSON", { body: "<html>hi</html>" }],
    ["a non-200 answer", { status: 500, body: JSON.stringify({ egressBlocked: true, envKeys: 0 }) }],
    ["egressBlocked as a string", { body: JSON.stringify({ egressBlocked: "true", envKeys: 0 }) }],
    ["an array", { body: "[]" }],
    ["too few credentials", { body: JSON.stringify({ egressBlocked: true, envKeys: 0 }) }, { A_KEY: "a" }],
    ["too many credentials", { body: JSON.stringify({ egressBlocked: true, envKeys: 2 }) }, { A_KEY: "a" }],
  ]

  it.each(refusals)("refuses a VM whose self-check reports %s, discards it, refunds and backs off", async (_label, answer, credentials) => {
    const t = setup({ selfcheckAnswer: answer, credentials })
    expect((await t.runner.open(input)).state).toBe("starting")
    await t.settle()
    const handle = [...t.handles.values()][0]
    expect(handle.stops).toBe(1)
    expect(handle.deletes).toBe(1)
    const row = await t.state.get(P)
    expect(row?.sandboxId).toBeNull()
    expect(row?.startingUntil).toBeNull()
    expect(await t.projectUsage(P)).toBe(0)
    expect(t.userUsage(7)).toBe(0)
    expect(await t.runner.open(input)).toEqual({ state: "unavailable" })
    await t.settle()
    expect(t.created).toHaveLength(1)
  })

  it("accepts a VM whose egress is blocked and whose credentials all arrived", async () => {
    const t = setup({ credentials: { A_KEY: "a", B_KEY: "b" }, selfcheck: { egressBlocked: true, envKeys: 2 } })
    await startRunning(t)
  })
})

describe("sync", () => {
  it("sync writes files under site/ and refuses unsafe paths", async () => {
    const t = setup()
    expect(await t.runner.sync(P, [{ path: "app/page.tsx", content: "x" }])).toBe(false)
    await startRunning(t)
    const handle = [...t.handles.values()][0]
    const before = handle.writes.length
    const ok = await t.runner.sync(P, [
      { path: "app/about/page.tsx", content: "about" },
      { path: "../../etc/passwd", content: "x" },
      { path: "appx/launcher.mjs", content: "x" },
      { path: "/abs/app/page.tsx", content: "x" },
      { path: "app\\page.tsx", content: "x" },
    ])
    expect(ok).toBe(true)
    expect(handle.writes.slice(before).flat()).toEqual([{ path: "/vercel/sandbox/site/app/about/page.tsx", content: "about" }])
  })

  it("answers false once the VM's session has run out", async () => {
    const t = setup()
    await startRunning(t)
    t.advance(SITE_PREVIEW_LIMITS.sessionMs + 1)
    expect(await t.runner.sync(P, [{ path: "app/page.tsx", content: "x" }])).toBe(false)
  })
})

describe("stop", () => {
  it("stops, deletes and gives back the unused time to both allowances", async () => {
    const t = setup()
    await startRunning(t)
    const handle = [...t.handles.values()][0]
    t.advance(3 * MIN)
    await t.runner.stop(P)
    expect(handle.stops).toBe(1)
    expect(handle.deletes).toBe(1)
    expect((await t.state.get(P))?.sandboxId).toBeNull()
    expect(await t.projectUsage(P)).toBe(3 * MIN)
    expect(t.userUsage(7)).toBe(3 * MIN)
  })
})

describe("siteAllowedHosts", () => {
  it("allows AppxPrompt, Google Fonts and the ImageKit endpoint when set", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.appxprompt.test:8443/")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/appx")
    expect(siteAllowedHosts()).toEqual(["app.appxprompt.test", "ik.imagekit.io", "fonts.googleapis.com", "fonts.gstatic.com"])
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
    expect(siteAllowedHosts()).toEqual(["app.appxprompt.test", "fonts.googleapis.com", "fonts.gstatic.com"])
  })
})

describe("getSiteRunner", () => {
  it("is unavailable when WEB_PROJECTS is off", async () => {
    vi.stubEnv("WEB_PROJECTS", "0")
    vi.stubEnv("SANDBOX_PROVIDER", "vercel")
    vi.stubEnv("SITE_TEMPLATE_SNAPSHOT_ID", "snap_x")
    const runner = getSiteRunner()
    expect(await runner.open(input)).toEqual({ state: "unavailable" })
    expect(await runner.sync(P, [])).toBe(false)
    await expect(runner.stop(P)).resolves.toBeUndefined()
  })

  it("is unavailable without a template snapshot", async () => {
    vi.stubEnv("WEB_PROJECTS", "1")
    vi.stubEnv("SANDBOX_PROVIDER", "vercel")
    vi.stubEnv("SITE_TEMPLATE_SNAPSHOT_ID", "")
    expect(await getSiteRunner().open(input)).toEqual({ state: "unavailable" })
  })
})
