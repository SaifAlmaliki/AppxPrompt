import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PLANS } from "@/lib/plans"
import {
  getSiteRunner,
  lazySiteRunner,
  SITE_BUILD_LIMITS,
  SITE_EXEC_COMMANDS,
  SITE_PREVIEW_LIMITS,
  type SiteRunner,
  SiteNotRunningError,
} from "@/lib/site-sandbox/runner"
import { siteInternalSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { verifyPreviewToken } from "@/site-template/appx/preview-auth"
import { setup } from "./site-runner-fakes"

const A = "11111111-1111-4111-8111-111111111111"
const MIN = 60_000
const { sessionMs, extendByMs } = SITE_PREVIEW_LIMITS
const build = { projectId: A, userId: 7 }
const preview = { projectId: A, userId: 7, plan: "pro" as const }

beforeEach(() => {
  vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function buildRunning(t: ReturnType<typeof setup>) {
  expect(await t.runner.openForBuild(build)).toBe("starting")
  await t.settle()
  expect(await t.runner.openForBuild(build)).toBe("running")
  return [...t.handles.values()].at(-1)!
}

/** A command that never finishes on its own. */
const hang = () => new Promise<never>(() => {})

/** Gives the project a row, and the project and person `buildUsageMs` of build usage today. */
async function seedBuildUsage(t: ReturnType<typeof setup>, buildUsageMs: number, projectId = A) {
  await t.state.claimStart(projectId, 7, new Date(t.now() - 1))
  await t.state.addBuildUsage(projectId, buildUsageMs, t.day())
  await t.state.addUserBuildUsage(7, buildUsageMs, t.day())
}

describe("openForBuild", () => {
  it("starts a VM for a build on the build allowance, not the preview allowance", async () => {
    const t = setup()
    await buildRunning(t)
    expect(t.created).toHaveLength(1)
    expect(await t.buildUsage(A)).toBe(sessionMs)
    expect(await t.projectUsage(A)).toBe(0)
    expect(t.userUsage(7)).toBe(0)
    expect((await t.state.get(A))?.chargedTo).toBe("build")
  })

  it("starts exactly as open does: the same create options, files and self-check", async () => {
    const t = setup({ selfcheckAnswer: { body: JSON.stringify({ egressBlocked: false, envKeys: 0 }) } })
    expect(await t.runner.openForBuild(build)).toBe("starting")
    await t.settle()
    const handle = [...t.handles.values()][0]
    expect(t.created[0]).toMatchObject({ source: { type: "snapshot", snapshotId: "snap_template" }, persistent: false })
    expect(handle.runArgs).toMatchObject({ cmd: "node", args: ["site/appx/launcher.mjs"], detached: true })
    // Refused by the self-check: discarded, refunded to the build allowance, and backed off.
    expect(handle.deletes).toBe(1)
    expect(await t.buildUsage(A)).toBe(0)
    expect((await t.state.get(A))?.sandboxId).toBeNull()
    expect(await t.runner.openForBuild(build)).toBe("starting")
    expect(t.created).toHaveLength(1)
  })

  it("answers unavailable once the failed starts in a row reach maxFailedStarts", async () => {
    const t = setup()
    await t.state.claimStart(A, 7, new Date(t.now() - 1))
    t.state.rows.set(A, { ...t.state.rows.get(A)!, failureCount: SITE_PREVIEW_LIMITS.maxFailedStarts, lastFailedAt: new Date(t.now()) })
    expect(await t.runner.openForBuild(build)).toBe("unavailable")
    expect(t.created).toHaveLength(0)
  })

  it("answers unavailable when today's build allowance is used up, and refunds", async () => {
    const t = setup({ plan: "free" })
    const allowance = PLANS.free.siteBuildDailyMs
    await seedBuildUsage(t, allowance - sessionMs + 1)
    expect(await t.runner.openForBuild(build)).toBe("unavailable")
    expect(await t.buildUsage(A)).toBe(allowance - sessionMs + 1)
    expect(await t.projectUsage(A)).toBe(0)
    expect(t.created).toHaveLength(0)
    expect((await t.state.get(A))?.startingUntil).toBeNull()
  })

  it("reads the owner's plan for the allowance", async () => {
    const t = setup({ plan: "pro" })
    await seedBuildUsage(t, PLANS.free.siteBuildDailyMs)
    expect(await t.runner.openForBuild(build)).toBe("starting")
  })

  it("answers starting at the platform ceiling without charging", async () => {
    const t = setup({ maxRunning: 0 })
    expect(await t.runner.openForBuild(build)).toBe("starting")
    expect(t.created).toHaveLength(0)
    expect(await t.buildUsage(A)).toBe(0)
    expect((await t.state.get(A))?.startingUntil).toBeNull()
  })

  it("answers starting while another start holds the claim", async () => {
    const t = setup({ holdCreate: true })
    expect(await t.runner.open(preview)).toEqual({ state: "starting" })
    expect(await t.runner.openForBuild(build)).toBe("starting")
    expect(await t.buildUsage(A)).toBe(0)
    t.releaseCreate(0)
    await t.settle()
    expect(t.created).toHaveLength(1)
  })

  it("answers unavailable when website projects are off", async () => {
    const t = setup()
    vi.stubEnv("WEB_PROJECTS", "0")
    expect(await t.runner.openForBuild(build)).toBe("unavailable")
    expect(t.created).toHaveLength(0)
  })

  it("answers unavailable to someone SANDBOX_ALLOWED_USERS leaves out, as the preview route does", async () => {
    const t = setup()
    vi.stubEnv("SANDBOX_ALLOWED_USERS", "8, 9")
    expect(await t.runner.openForBuild(build)).toBe("unavailable")
    expect(t.created).toHaveLength(0)
    expect(await t.buildUsage(A)).toBe(0)
    expect((await t.state.get(A))?.startingUntil ?? null).toBeNull()

    vi.stubEnv("SANDBOX_ALLOWED_USERS", "7")
    expect(await t.runner.openForBuild(build)).toBe("starting")
  })

  it("extends a running VM for a build charging only build usage", async () => {
    const t = setup()
    const handle = await buildRunning(t)
    t.advance(sessionMs - SITE_PREVIEW_LIMITS.extendWhenMs + MIN)
    expect(await t.runner.openForBuild(build)).toBe("running")
    expect(handle.extended).toEqual([extendByMs])
    expect(await t.buildUsage(A)).toBe(sessionMs + extendByMs)
    expect(await t.projectUsage(A)).toBe(0)
    expect(t.userUsage(7)).toBe(0)
  })

  it("extends a preview VM for a build on build usage too", async () => {
    const t = setup()
    await t.runner.open(preview)
    await t.settle()
    const handle = [...t.handles.values()][0]
    t.advance(sessionMs - SITE_PREVIEW_LIMITS.extendWhenMs + MIN)
    expect(await t.runner.openForBuild(build)).toBe("running")
    expect(handle.extended).toEqual([extendByMs])
    expect(await t.buildUsage(A)).toBe(extendByMs)
    expect(await t.projectUsage(A)).toBe(sessionMs)
    expect(t.userUsage(7)).toBe(sessionMs)
  })

  it("skips the extension once build usage would go over the allowance", async () => {
    const t = setup({ plan: "free" })
    const handle = await buildRunning(t)
    await t.state.addBuildUsage(A, PLANS.free.siteBuildDailyMs - sessionMs - extendByMs + 1, t.day())
    await t.state.addUserBuildUsage(7, PLANS.free.siteBuildDailyMs - sessionMs - extendByMs + 1, t.day())
    const before = await t.buildUsage(A)
    const personBefore = t.userBuildUsage(7)
    t.advance(sessionMs - SITE_PREVIEW_LIMITS.extendWhenMs + MIN)
    expect(await t.runner.openForBuild(build)).toBe("running")
    expect(handle.extended).toEqual([])
    expect(await t.buildUsage(A)).toBe(before)
    expect(t.userBuildUsage(7)).toBe(personBefore)
  })

  it("an owner's open on a VM a build started still extends on preview usage", async () => {
    const t = setup()
    const handle = await buildRunning(t)
    t.advance(sessionMs - SITE_PREVIEW_LIMITS.extendWhenMs + MIN)
    expect((await t.runner.open(preview)).state).toBe("running")
    expect(handle.extended).toEqual([extendByMs])
    expect(await t.buildUsage(A)).toBe(sessionMs)
    expect(await t.projectUsage(A)).toBe(extendByMs)
    expect(t.userUsage(7)).toBe(extendByMs)
  })
})

describe("the build allowance is the person's, across their projects", () => {
  const B = "22222222-2222-4222-8222-222222222222"

  it("charges a build start to the project and to the person", async () => {
    const t = setup()
    await buildRunning(t)
    expect(await t.buildUsage(A)).toBe(sessionMs)
    expect(t.userBuildUsage(7)).toBe(sessionMs)
  })

  it("refuses a second project of the same person once the person's allowance is used", async () => {
    const t = setup({ plan: "free" })
    const allowance = PLANS.free.siteBuildDailyMs
    await seedBuildUsage(t, allowance - sessionMs + 1, A)
    // B itself has built nothing today.
    await t.state.claimStart(B, 7, new Date(t.now() - 1))
    expect(await t.runner.openForBuild({ projectId: B, userId: 7 })).toBe("unavailable")
    expect(t.created).toHaveLength(0)
    expect(await t.buildUsage(B)).toBe(0)
    expect(t.userBuildUsage(7)).toBe(allowance - sessionMs + 1)
    expect((await t.state.get(B))?.startingUntil).toBeNull()
  })

  it("starts for another person when this one is at the allowance", async () => {
    const t = setup({ plan: "free" })
    await seedBuildUsage(t, PLANS.free.siteBuildDailyMs, A)
    expect(await t.runner.openForBuild({ projectId: B, userId: 8 })).toBe("starting")
    expect(t.userBuildUsage(8)).toBe(sessionMs)
  })

  it("refuses an extension once the person's total would go over, even with the project's share low", async () => {
    const t = setup({ plan: "free" })
    const handle = await buildRunning(t)
    await t.state.addUserBuildUsage(7, PLANS.free.siteBuildDailyMs - sessionMs - extendByMs + 1, t.day())
    t.advance(sessionMs - SITE_PREVIEW_LIMITS.extendWhenMs + MIN)
    expect(await t.runner.openForBuild(build)).toBe("running")
    expect(handle.extended).toEqual([])
    expect(await t.buildUsage(A)).toBe(sessionMs)
  })

  it("a refund gives back to both the project and the person, and leaves preview untouched", async () => {
    const t = setup()
    await buildRunning(t)
    t.advance(3 * MIN)
    await t.runner.stop(A)
    expect(await t.buildUsage(A)).toBe(3 * MIN)
    expect(t.userBuildUsage(7)).toBe(3 * MIN)
    expect(await t.projectUsage(A)).toBe(0)
    expect(t.userUsage(7)).toBe(0)
  })

  it("a refused build start gives back to both", async () => {
    const t = setup({ selfcheckAnswer: { body: JSON.stringify({ egressBlocked: false, envKeys: 0 }) } })
    await t.runner.openForBuild(build)
    await t.settle()
    expect(await t.buildUsage(A)).toBe(0)
    expect(t.userBuildUsage(7)).toBe(0)
  })

  it("a preview session never counts on the build allowance", async () => {
    const t = setup()
    await t.runner.open(preview)
    await t.settle()
    expect(t.userBuildUsage(7)).toBe(0)
    expect(t.userUsage(7)).toBe(sessionMs)
  })
})

describe("refunds follow the allowance the session was charged to", () => {
  it("a VM started for a build, then stopped early, refunds build usage and leaves preview untouched", async () => {
    const t = setup()
    await buildRunning(t)
    t.advance(3 * MIN)
    await t.runner.stop(A)
    expect(await t.buildUsage(A)).toBe(3 * MIN)
    expect(await t.projectUsage(A)).toBe(0)
    expect(t.userUsage(7)).toBe(0)
  })

  it("a preview VM's refund is unchanged", async () => {
    const t = setup()
    await t.runner.open(preview)
    await t.settle()
    t.advance(3 * MIN)
    await t.runner.stop(A)
    expect(await t.projectUsage(A)).toBe(3 * MIN)
    expect(t.userUsage(7)).toBe(3 * MIN)
    expect(await t.buildUsage(A)).toBe(0)
  })

  it("a build VM that stops answering is dropped with its unused time back on build usage", async () => {
    const t = setup()
    const first = await buildRunning(t)
    t.advance(2 * MIN)
    first.healthy = false
    expect(await t.runner.openForBuild(build)).toBe("starting")
    await t.settle()
    const firstRan = 2 * MIN + SITE_PREVIEW_LIMITS.healthRetryMs
    expect(await t.buildUsage(A)).toBe(firstRan + sessionMs)
    expect(await t.projectUsage(A)).toBe(0)
  })

  it("a preview open replacing a build VM refunds the build VM to build usage", async () => {
    const t = setup()
    const first = await buildRunning(t)
    t.advance(2 * MIN)
    first.healthy = false
    expect((await t.runner.open(preview)).state).toBe("starting")
    await t.settle()
    expect(await t.buildUsage(A)).toBe(2 * MIN + SITE_PREVIEW_LIMITS.healthRetryMs)
    expect(await t.projectUsage(A)).toBe(sessionMs)
    expect((await t.state.get(A))?.chargedTo).toBe("preview")
  })
})

describe("request", () => {
  it.each(["@evil.com", "//evil.com", "https://evil.com", "", "/\\x", "/a\nb", "/a\u0000b", "/a\u007fb"])(
    "request refuses path %j before fetching",
    async (p) => {
      const t = setup()
      await buildRunning(t)
      const before = t.fetchCalls.length
      await expect(t.runner.request(A, p)).rejects.toThrow(TypeError)
      expect(t.fetchCalls).toHaveLength(before)
    },
  )

  it("request sends this project's internal header and preview cookie and does not follow redirects", async () => {
    const t = setup({ page: () => new Response("<html>about</html>", { status: 200, headers: { "X-Custom": "yes" } }) })
    await buildRunning(t)
    const response = await t.runner.request(A, "/about?x=1", {
      headers: { "X-AppxPrompt-Internal": "forged", Cookie: "appx_preview=forged", accept: "text/html" },
    })
    expect(response).toMatchObject({ status: 200, body: "<html>about</html>" })
    expect(response.headers["x-custom"]).toBe("yes")
    const call = t.fetchCalls.at(-1)!
    expect(call.url).toBe(`https://${[...t.handles.keys()][0]}.vercel.run/about?x=1`)
    expect(call.init?.redirect).toBe("manual")
    expect(call.init?.signal).toBeInstanceOf(AbortSignal)
    const sent = Object.fromEntries(Object.entries(call.headers).map(([name, value]) => [name.toLowerCase(), value]))
    expect(Object.keys(call.headers).filter((name) => name.toLowerCase() === "x-appxprompt-internal")).toHaveLength(1)
    expect(Object.keys(call.headers).filter((name) => name.toLowerCase() === "cookie")).toHaveLength(1)
    expect(sent["x-appxprompt-internal"]).toBe(siteInternalSecret(A))
    expect(sent.accept).toBe("text/html")
    const cookie = sent.cookie
    expect(cookie.startsWith("appx_preview=")).toBe(true)
    const token = cookie.slice("appx_preview=".length)
    expect(token.split(".")[1]).toBe("7")
    expect(await verifyPreviewToken(token, A, sitePreviewSecret(A), t.now() / 1000)).toBe(true)
  })

  it("passes the method and body, and answers a redirect as it is", async () => {
    const t = setup({ page: () => new Response(null, { status: 307, headers: { location: "/elsewhere" } }) })
    await buildRunning(t)
    const response = await t.runner.request(A, "/api/x", { method: "POST", body: '{"a":1}' })
    expect(response.status).toBe(307)
    expect(response.headers.location).toBe("/elsewhere")
    expect(t.fetchCalls.at(-1)!.init).toMatchObject({ method: "POST", body: '{"a":1}' })
  })

  it("truncates the body to maxBodyBytes", async () => {
    const t = setup({ page: () => new Response("x".repeat(SITE_BUILD_LIMITS.maxBodyBytes + 5_000)) })
    await buildRunning(t)
    const response = await t.runner.request(A, "/")
    expect(response.body).toHaveLength(SITE_BUILD_LIMITS.maxBodyBytes)
  })

  it("request throws SiteNotRunningError with no VM", async () => {
    const t = setup()
    await expect(t.runner.request(A, "/")).rejects.toThrow(SiteNotRunningError)
    await buildRunning(t)
    t.advance(sessionMs + 1)
    await expect(t.runner.request(A, "/")).rejects.toThrow(SiteNotRunningError)
  })
})

describe("exec", () => {
  it("exec runs in the site folder and caps output", async () => {
    const t = setup({
      exec: async () => ({ exitCode: 3, stdout: `head${"o".repeat(100_000)}tail`, stderr: `${"e".repeat(70_000)}end` }),
    })
    const handle = await buildRunning(t)
    const result = await t.runner.exec(A, "node_modules/.bin/biome", ["check", "app/page.tsx"], 60_000)
    expect(handle.commands).toHaveLength(1)
    const [command] = handle.commands
    expect(command).toMatchObject({ cmd: "node_modules/.bin/biome", args: ["check", "app/page.tsx"], cwd: "/vercel/sandbox/site" })
    expect(command.signal).toBeInstanceOf(AbortSignal)
    expect(command).not.toHaveProperty("env")
    expect(command.detached).toBeFalsy()
    expect(result.exitCode).toBe(3)
    expect(result.stdout.length).toBeLessThanOrEqual(SITE_BUILD_LIMITS.maxOutputBytes)
    expect(result.stdout.endsWith("tail")).toBe(true)
    expect(result.stderr.length).toBeLessThanOrEqual(SITE_BUILD_LIMITS.maxOutputBytes)
    expect(result.stderr.endsWith("end")).toBe(true)
  })

  it("keeps whole characters when it cuts multi-byte output", async () => {
    const t = setup({ exec: async () => ({ exitCode: 0, stdout: "ب".repeat(40_000), stderr: "" }) })
    await buildRunning(t)
    const { stdout } = await t.runner.exec(A, "node", ["x.mjs"], 1_000)
    expect(Buffer.byteLength(stdout)).toBeLessThanOrEqual(SITE_BUILD_LIMITS.maxOutputBytes)
    expect(stdout).toBe("ب".repeat(stdout.length))
  })

  it("exec reports a timeout as exit code 124", async () => {
    const t = setup({
      exec: hang,

    })
    await buildRunning(t)
    const result = await t.runner.exec(A, "node_modules/.bin/tsc", ["--noEmit"], 20)
    expect(result).toEqual({ exitCode: 124, stdout: "", stderr: "timed out after 0.02s" })
  })

  it("exec names whole seconds in the timeout", async () => {
    const t = setup({
      exec: hang,

    })
    await buildRunning(t)
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("t", "TimeoutError")))
    const result = await t.runner.exec(A, "node_modules/.bin/tsc", ["--noEmit"], 120_000)
    expect(result.stderr).toBe("timed out after 120s")
  })

  it("exec throws SiteNotRunningError with no VM", async () => {
    const t = setup()
    await expect(t.runner.exec(A, "node", ["x.mjs"], 1_000)).rejects.toThrow(SiteNotRunningError)
  })

  it("refuses a command that isn't on the list", async () => {
    const t = setup()
    await buildRunning(t)
    await expect(t.runner.exec(A, "sh" as never, ["-c", "id"], 1_000)).rejects.toThrow(TypeError)
    expect(SITE_EXEC_COMMANDS).toEqual(["node", "node_modules/.bin/biome", "node_modules/.bin/tsc", "node_modules/.bin/vitest", "env", "rm", "tail", "wc"])
  })

  it.each([
    [[]],
    [["-i"]],
    [["-u", "X", "node"]],
    [["APPX_DIST_DIR=.next-build"]],
    [["lower=1", "node"]],
    [["1X=1", "node"]],
    [["APPX_DIST_DIR=.next-build", "-i", "node"]],
    [["A=1", "sh", "-c", "id"]],
    [["A=1", "rm", "-rf", "/"]],
    [["A=1", "env"]],
    [["A=1", "node", "x.mjs"]],
    [["PATH=/tmp/evil", "node", "x.mjs"]],
    [["NODE_OPTIONS=--require=/tmp/x.js", "node", "x.mjs"]],
    [["LD_PRELOAD=/tmp/x.so", "node", "x.mjs"]],
    [["APPX_DIST_DIR=.next-build", "HOME=/tmp", "node_modules/.bin/next", "build"]],
  ])("refuses env %j: it only runs env KEY=VALUE command", async (args) => {
    const t = setup()
    const handle = await buildRunning(t)
    await expect(t.runner.exec(A, "env", args, 1_000)).rejects.toThrow(TypeError)
    expect(handle.commands).toHaveLength(0)
  })

  it("runs env with assignments and a command", async () => {
    const t = setup()
    const handle = await buildRunning(t)
    await t.runner.exec(A, "env", ["APPX_DIST_DIR=.next-build", "node_modules/.bin/next", "build"], 1_000)
    await t.runner.exec(A, "env", ["NODE_ENV=test", "CI=1", "NO_COLOR=1", "FORCE_COLOR=0", "node", "appx/read-files.mjs", "app/page.tsx"], 1_000)
    expect(handle.commands.map((command) => command.args)).toEqual([
      ["APPX_DIST_DIR=.next-build", "node_modules/.bin/next", "build"],
      ["NODE_ENV=test", "CI=1", "NO_COLOR=1", "FORCE_COLOR=0", "node", "appx/read-files.mjs", "app/page.tsx"],
    ])
  })

  it.each([
    [[]],
    [["-f"]],
    [["-rf", "/"]],
    [["-rf", "."]],
    [["-rf", ".."]],
    [["-f", "/etc/passwd"]],
    [["-f", "../x/app/page.tsx"]],
    [["-f", "app/../../x.ts"]],
    [["-f", "node_modules/next/package.json"]],
    [["-f", "appx/launcher.mjs"]],
    [["-f", "app\\page.tsx"]],
    [["-rf", "app"]],
    [["-r", "app/page.tsx"]],
    [["-rf", ".next"]],
    [["-rf", ".next-build/../.."]],
    [["--no-preserve-root", "-rf", ".next-build"]],
    [["-fv", "app/page.tsx"]],
    [["-f", "--", "-rf"]],
  ])("refuses rm %j", async (args) => {
    const t = setup()
    const handle = await buildRunning(t)
    await expect(t.runner.exec(A, "rm", args, 1_000)).rejects.toThrow(TypeError)
    expect(handle.commands).toHaveLength(0)
  })

  it("removes site files and a .next-style build dir", async () => {
    const t = setup()
    const handle = await buildRunning(t)
    await t.runner.exec(A, "rm", ["-f", "app/(marketing)/services/page.tsx", "components/x.tsx"], 1_000)
    await t.runner.exec(A, "rm", ["-rf", ".next-build"], 1_000)
    await t.runner.exec(A, "rm", ["-f", "--", "app/page.tsx"], 1_000)
    expect(handle.commands).toHaveLength(3)
  })
})

describe("fresh hosts at every start", () => {
  const stale = JSON.stringify({ connect: [], frameAncestors: ["https://old.example"], images: [] })

  function hostsWritten(handle: { writes: { path: string; content: string }[][] }) {
    const written = handle.writes.flat().filter((file) => file.path === "/vercel/sandbox/site/lib/site-hosts.json")
    expect(written).toHaveLength(1)
    return JSON.parse(written[0].content)
  }

  it("writes lib/site-hosts.json from the current env at every start", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "")
    const t = setup({
      files: [
        { path: "app/page.tsx", content: "page" },
        { path: "lib/site-hosts.json", content: stale },
      ],
    })
    expect((await t.runner.open(preview)).state).toBe("starting")
    await t.settle()
    const first = [...t.handles.values()][0]
    expect(hostsWritten(first).frameAncestors).toEqual(["https://appxprompt.com"])
    // Written with the other files, before the launcher started.
    expect(first.writes).toHaveLength(1)
    expect(first.runArgs).not.toBeNull()
    expect(t.saved).toHaveLength(1)
    expect(t.saved[0].map((file) => file.path)).toEqual(["lib/site-hosts.json"])
    expect(JSON.parse(t.files().find((file) => file.path === "lib/site-hosts.json")!.content).frameAncestors).toEqual([
      "https://appxprompt.com",
    ])

    await t.runner.stop(A)
    expect(await t.runner.openForBuild(build)).toBe("starting")
    await t.settle()
    const second = [...t.handles.values()][1]
    expect(hostsWritten(second).frameAncestors).toEqual(["https://appxprompt.com"])
    // The stored copy is current now, so nothing is saved again.
    expect(t.saved).toHaveLength(1)
  })

  it("openForBuild writes and saves fresh hosts too", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    const t = setup({ files: [{ path: "lib/site-hosts.json", content: stale }] })
    await buildRunning(t)
    expect(hostsWritten([...t.handles.values()][0]).frameAncestors).toEqual(["https://appxprompt.com"])
    expect(t.saved).toHaveLength(1)
  })

  it("adds the hosts file when the project has none", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://appxprompt.com")
    const t = setup()
    await buildRunning(t)
    expect(hostsWritten([...t.handles.values()][0]).connect).toEqual(["https://appxprompt.com"])
    expect(t.saved).toHaveLength(1)
  })
})

describe("the runners that aren't the VM", () => {
  it("the disabled runner answers unavailable for a build and has no VM to request or exec", async () => {
    vi.stubEnv("WEB_PROJECTS", "0")
    vi.stubEnv("SITE_TEMPLATE_SNAPSHOT_ID", "snap_x")
    const runner = getSiteRunner()
    expect(await runner.openForBuild(build)).toBe("unavailable")
    await expect(runner.request(A, "/")).rejects.toThrow(SiteNotRunningError)
    await expect(runner.exec(A, "node", ["x.mjs"], 1_000)).rejects.toThrow(SiteNotRunningError)
    expect(await runner.format(A, [{ path: "app/page.tsx", content: "x" }])).toBeNull()
  })

  it("the disabled runner refuses a bad path or command with TypeError, as the VM's runner does", async () => {
    vi.stubEnv("WEB_PROJECTS", "0")
    const runner = getSiteRunner()
    await expect(runner.request(A, "//evil.com")).rejects.toThrow(TypeError)
    await expect(runner.exec(A, "rm", ["-rf", "/"], 1_000)).rejects.toThrow(TypeError)
    await expect(runner.exec(A, "env", ["PATH=/x", "node"], 1_000)).rejects.toThrow(TypeError)
  })

  it("the lazy runner's fallback refuses a bad path or command with TypeError", async () => {
    const runner = lazySiteRunner(async () => {
      throw new Error("no SDK")
    })
    await expect(runner.request(A, "https://evil.com")).rejects.toThrow(TypeError)
    await expect(runner.exec(A, "rm", ["-rf", "/"], 1_000)).rejects.toThrow(TypeError)
    await expect(runner.remove(A, ["../x"])).rejects.toThrow(TypeError)
    expect(await runner.remove(A, ["app/page.tsx"])).toBe(false)
  })

  it("the lazy runner passes openForBuild, request and exec through", async () => {
    const real = {
      open: vi.fn(),
      sync: vi.fn(),
      list: vi.fn(async () => []),
      remove: vi.fn(async () => true),
      stop: vi.fn(),
      openForBuild: vi.fn(async () => "running" as const),
      request: vi.fn(async () => ({ status: 200, headers: {}, body: "ok" })),
      exec: vi.fn(async () => ({ exitCode: 0, stdout: "out", stderr: "" })),
      format: vi.fn(async () => [{ path: "app/page.tsx", content: "y" }]),
    } satisfies SiteRunner
    const runner = lazySiteRunner(async () => real)
    expect(await runner.format(A, [{ path: "app/page.tsx", content: "x" }])).toEqual([{ path: "app/page.tsx", content: "y" }])
    expect(real.format).toHaveBeenCalledWith(A, [{ path: "app/page.tsx", content: "x" }])
    expect(await runner.openForBuild(build)).toBe("running")
    expect(real.openForBuild).toHaveBeenCalledWith(build)
    expect(await runner.request(A, "/x", { method: "GET" })).toEqual({ status: 200, headers: {}, body: "ok" })
    expect(real.request).toHaveBeenCalledWith(A, "/x", { method: "GET" })
    expect(await runner.exec(A, "wc", ["-c", "/tmp/appx-dev.log"], 5_000)).toEqual({ exitCode: 0, stdout: "out", stderr: "" })
    expect(real.exec).toHaveBeenCalledWith(A, "wc", ["-c", "/tmp/appx-dev.log"], 5_000)
    expect(await runner.remove(A, ["app/page.tsx"])).toBe(true)
    expect(real.remove).toHaveBeenCalledWith(A, ["app/page.tsx"])
  })

  it("the lazy runner answers as the disabled one when the real runner can't load", async () => {
    const runner = lazySiteRunner(async () => {
      throw new Error("no SDK")
    })
    expect(await runner.openForBuild(build)).toBe("unavailable")
    await expect(runner.request(A, "/")).rejects.toThrow(SiteNotRunningError)
    await expect(runner.exec(A, "node", ["x.mjs"], 1_000)).rejects.toThrow(SiteNotRunningError)
    expect(await runner.format(A, [])).toBeNull()
  })
})
