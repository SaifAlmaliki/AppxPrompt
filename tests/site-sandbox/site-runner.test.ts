import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { siteHostsFile } from "@/lib/generated-site/generate/server"
import { stampSource } from "@/lib/generated-site/stamp"
import { isStamped } from "@/lib/generated-site/stamp-marks"
import { getSiteRunner, type SiteExecResult, SiteFormatError, SITE_PREVIEW_LIMITS } from "@/lib/site-sandbox/runner"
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

  it("lets the site's browser reach CloudHike Auth once it has a backend", async () => {
    const backend = { apiPath: `/api/apps/${P}`, authUrl: "https://auth.cloudhike.test/api/auth", authKey: "ck_pub", services: [] }
    const t = setup({ backend })
    await startRunning(t)
    const hosts = [...t.handles.values()][0].writes.flat().find((file) => file.path === "/vercel/sandbox/site/lib/site-hosts.json")
    expect(hosts?.content).toBe(siteHostsFile(backend))
    expect(JSON.parse(hosts!.content).connect).toContain("https://auth.cloudhike.test")
    expect(t.files().find((file) => file.path === "lib/site-hosts.json")?.content).toBe(siteHostsFile(backend))
  })

  it("writes stamped .tsx to the VM but reads unstamped files from the store", async () => {
    const page = { path: "app/(marketing)/page.tsx", content: "export default function Page() {\n  return <main>Hi</main>\n}\n" }
    const css = { path: "app/globals.css", content: ":root{}" }
    const t = setup({ files: [page, css] })
    await startRunning(t)
    const written = [...t.handles.values()][0].writes.flat()
    expect(written.find((file) => file.path.endsWith("page.tsx"))?.content).toBe(stampSource(page.path, page.content))
    expect(written.find((file) => file.path.endsWith("page.tsx"))?.content).toContain('data-af-source="app/(marketing)/page.tsx:2:main"')
    expect(written.find((file) => file.path.endsWith("globals.css"))?.content).toBe(":root{}")
    expect(t.files()).toEqual([page, css, expect.objectContaining({ path: "lib/site-hosts.json" })])
    for (const saved of t.saved.flat()) expect(isStamped(saved.content)).toBe(false)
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

  it("stamps files written by sync", async () => {
    const t = setup()
    await startRunning(t)
    const handle = [...t.handles.values()][0]
    const before = handle.writes.length
    const files = [
      { path: "components/hero.tsx", content: "export function Hero() {\n  return <section />\n}\n" },
      { path: "app/(marketing)/layout.tsx", content: "<div/>" },
    ]
    expect(await t.runner.sync(P, files)).toBe(true)
    expect(handle.writes.slice(before).flat()).toEqual([
      { path: "/vercel/sandbox/site/components/hero.tsx", content: stampSource(files[0].path, files[0].content) },
      { path: "/vercel/sandbox/site/app/(marketing)/layout.tsx", content: "<div/>" },
    ])
    expect(files[0].content).not.toContain("data-af")
  })

  it("answers false once the VM's session has run out", async () => {
    const t = setup()
    await startRunning(t)
    t.advance(SITE_PREVIEW_LIMITS.sessionMs + 1)
    expect(await t.runner.sync(P, [{ path: "app/page.tsx", content: "x" }])).toBe(false)
  })
})

describe("list", () => {
  it("names the safe site files on the VM, and not appx, node_modules, .next or a template-owned file", async () => {
    const t = setup()
    await startRunning(t)
    const handle = [...t.handles.values()][0]
    handle.sitePaths = [
      "app/page.tsx",
      "app/(marketing)/services/page.tsx",
      "appx/launcher.mjs",
      "node_modules/next/package.json",
      ".next/server/page.js",
      "lib/utils.ts",
    ]
    expect(await t.runner.list(P)).toEqual(["app/(marketing)/services/page.tsx", "app/page.tsx"])
    const before = handle.commands.length
    expect(await t.runner.sync(P, [{ path: "app/page.tsx", content: "export default function Page() { return null }" }])).toBe(true)
    expect(handle.commands.slice(before).map((run) => run.cmd)).not.toContain("rm")
  })

  it("answers null when no VM is running", async () => {
    const t = setup()
    expect(await t.runner.list(P)).toBeNull()
  })
})

describe("remove", () => {
  it("remove deletes under site/ and refuses ../x", async () => {
    const t = setup()
    expect(await t.runner.remove(P, ["app/(marketing)/services/page.tsx"])).toBe(false)
    await startRunning(t)
    const before = t.handles.size > 0 ? [...t.handles.values()][0].commands.length : 0
    expect(await t.runner.remove(P, ["app/(marketing)/services/page.tsx", "components/shared/service-card.tsx"])).toBe(true)
    const handle = [...t.handles.values()][0]
    expect(handle.commands.slice(before).map((run) => [run.cmd, run.args, run.cwd])).toEqual([
      ["rm", ["-f", "--", "app/(marketing)/services/page.tsx", "components/shared/service-card.tsx"], "/vercel/sandbox/site"],
    ])
    const ran = handle.commands.length
    await expect(t.runner.remove(P, ["../x"])).rejects.toThrow(TypeError)
    await expect(t.runner.remove(P, ["app/page.tsx", "appx/launcher.mjs"])).rejects.toThrow(TypeError)
    await expect(t.runner.remove(P, ["-rf"])).rejects.toThrow(TypeError)
    expect(handle.commands.length).toBe(ran)
    expect(await t.runner.remove(P, [])).toBe(true)
    expect(handle.commands.length).toBe(ran)
  })

  it("answers false when rm fails or the VM's session has run out", async () => {
    const t = setup({ exec: async () => ({ exitCode: 1, stdout: "", stderr: "rm: cannot remove" }) })
    await startRunning(t)
    expect(await t.runner.remove(P, ["app/page.tsx"])).toBe(false)
    t.advance(SITE_PREVIEW_LIMITS.sessionMs + 1)
    expect(await t.runner.remove(P, ["app/page.tsx"])).toBe(false)
  })
})

describe("format", () => {
  const SITE = "/vercel/sandbox/site/"
  const PAGE = "app/(marketing)/page.tsx"
  const FORM = "components/booking/booking-form.tsx"
  const messy = (name: string) => `export function ${name}() {\n        return <div className="p-4 flex">hi</div>\n}\n`
  const tidy = (name: string) => `export function ${name}() {\n  return <div className="flex p-4">hi</div>\n}\n`

  /** A VM whose disk follows the runner's writes, and whose Biome sorts classes and fixes indentation. */
  function vm(options: { biome?: (args: string[]) => SiteExecResult | undefined; readBack?: (asked: string[]) => SiteExecResult | undefined } = {}) {
    const disk = new Map<string, string>()
    const stampedWhenBiomeRan: boolean[] = []
    const edit = (args: string[], change: (content: string) => string) => {
      for (const path of args.filter((arg) => disk.has(arg))) disk.set(path, change(disk.get(path)!))
    }
    const t = setup({
      files: [
        { path: PAGE, content: messy("Page") },
        { path: FORM, content: messy("Form") },
      ],
      exec: async (params) => {
        const args = params.args
        if (params.cmd === "node_modules/.bin/biome") {
          stampedWhenBiomeRan.push(args.some((arg) => disk.has(arg) && isStamped(disk.get(arg)!)))
          const answer = options.biome?.(args)
          if (answer) return answer
          if (args[0] === "lint") edit(args, (content) => content.replace('"p-4 flex"', '"flex p-4"'))
          if (args[0] === "check") edit(args, (content) => content.replace("        return", "  return"))
          return { exitCode: 0, stdout: "", stderr: "" }
        }
        if (params.cmd === "node" && args[0] === "appx/read-files.mjs") {
          const asked = args.slice(1)
          const answer = options.readBack?.(asked)
          if (answer) return answer
          return { exitCode: 0, stdout: JSON.stringify(Object.fromEntries(asked.filter((path) => disk.has(path)).map((path) => [path, disk.get(path)]))), stderr: "" }
        }
        return { exitCode: 0, stdout: "", stderr: "" }
      },
    })
    const follow = () => {
      const handle = [...t.handles.values()][0]
      const write = handle.writeFiles.bind(handle)
      handle.writeFiles = async (list) => {
        await write(list)
        for (const file of list) disk.set(file.path.slice(SITE.length), Buffer.from(file.content).toString("utf8"))
      }
      return handle
    }
    return { t, disk, stampedWhenBiomeRan, follow }
  }

  it("formats the files raw in the VM, returns them unstamped, and leaves the VM stamped", async () => {
    const { t, disk, stampedWhenBiomeRan, follow } = vm()
    await startRunning(t)
    const handle = follow()
    const files = t.files().filter((file) => file.path !== "lib/site-hosts.json")
    const formatted = await t.runner.format(P, files)
    expect(formatted).toEqual([
      { path: PAGE, content: tidy("Page") },
      { path: FORM, content: tidy("Form") },
    ])
    expect(stampedWhenBiomeRan).toEqual([false, false])
    const commands = handle.commands.map((command) => [command.cmd, ...command.args].join(" "))
    expect(commands).toEqual([
      `node_modules/.bin/biome lint --write --unsafe --only=nursery/useSortedClasses ${PAGE} ${FORM}`,
      `node_modules/.bin/biome check --write --no-errors-on-unmatched ${PAGE} ${FORM}`,
      `node appx/read-files.mjs ${PAGE} ${FORM}`,
    ])
    expect(handle.commands.slice(0, 2).reduce((sum, command) => sum + (command.timeoutMs ?? 0), 0)).toBeLessThanOrEqual(
      60_000 + 2 * 5_000,
    )
    expect(disk.get(PAGE)).toBe(stampSource(PAGE, tidy("Page")))
    expect(disk.get(FORM)).toBe(stampSource(FORM, tidy("Form")))
    // Nothing was stored by the runner itself.
    expect(t.saved.flat().filter((file) => file.path !== "lib/site-hosts.json")).toEqual([])
  })

  it("returns null without a running VM", async () => {
    const { t } = vm()
    expect(await t.runner.format(P, [{ path: PAGE, content: messy("Page") }])).toBeNull()
  })

  it("leaves a file over 50,000 bytes unformatted and unchanged, and writes it to the VM stamped", async () => {
    const { t, disk, follow } = vm()
    await startRunning(t)
    const handle = follow()
    const big = { path: FORM, content: `${messy("Form")}// ${"x".repeat(50_000)}\n` }
    const formatted = await t.runner.format(P, [{ path: PAGE, content: messy("Page") }, big])
    expect(formatted).toEqual([{ path: PAGE, content: tidy("Page") }, big])
    for (const command of handle.commands) expect(command.args).not.toContain(FORM)
    expect(disk.get(FORM)).toBe(stampSource(FORM, big.content))
    expect(await t.runner.format(P, [big])).toEqual([big])
  })

  it("throws SiteFormatError for a Biome step that timed out or is missing, naming the run, and restamps the VM", async () => {
    const runs = [
      ["lint", { label: "Biome's class sorting", timeoutMs: 20_000 }],
      ["check", { label: "Biome's formatter", timeoutMs: 40_000 }],
    ] as const
    for (const [command, run] of runs) {
      for (const exitCode of [124, 127]) {
        const { t, disk, follow } = vm({ biome: (args) => (args[0] === command ? { exitCode, stdout: "", stderr: "boom" } : undefined) })
        await startRunning(t)
        follow()
        const error = await t.runner.format(P, [{ path: PAGE, content: messy("Page") }]).catch((caught: unknown) => caught)
        expect(error).toBeInstanceOf(SiteFormatError)
        expect(error).toMatchObject({ stage: "biome", run, result: { exitCode } })
        expect(isStamped(disk.get(PAGE)!)).toBe(true)
      }
    }
  })

  it("never stamps a file twice, even when what it reads back is stamped", async () => {
    // As when a sync of the stamped copy lands between the raw write and the read-back.
    const { t, disk, follow } = vm({
      readBack: (asked) => ({ exitCode: 0, stdout: JSON.stringify({ [asked[0]]: stampSource(PAGE, tidy("Page")) }), stderr: "" }),
    })
    await startRunning(t)
    follow()
    expect(await t.runner.format(P, [{ path: PAGE, content: messy("Page") }])).toEqual([{ path: PAGE, content: tidy("Page") }])
    expect(disk.get(PAGE)).toBe(stampSource(PAGE, tidy("Page")))
    expect(disk.get(PAGE)!.match(/data-af-source=/g)).toHaveLength(1)
  })

  it("ignores Biome's other exit codes, since lint reports what it couldn't fix", async () => {
    const { t, follow } = vm({ biome: () => ({ exitCode: 1, stdout: "", stderr: "some diagnostics" }) })
    await startRunning(t)
    follow()
    expect(await t.runner.format(P, [{ path: PAGE, content: messy("Page") }])).toEqual([{ path: PAGE, content: messy("Page") }])
  })

  it("throws SiteFormatError when the files can't be read back", async () => {
    const { t, follow } = vm({ readBack: () => ({ exitCode: 0, stdout: "not json", stderr: "" }) })
    await startRunning(t)
    follow()
    await expect(t.runner.format(P, [{ path: PAGE, content: messy("Page") }])).rejects.toMatchObject({ stage: "read-back" })
  })

  it("reads back in batches, following the paths read-files.mjs left out", async () => {
    const big = "x".repeat(12_000)
    const paths = [PAGE, FORM, "components/booking/slot.tsx"]
    const { t, follow } = vm({
      readBack: (asked) => {
        // Pretend the script's cap left the last path out of a call for more than one.
        const [first, ...rest] = asked
        const stderr = asked.length > 1 ? `${rest.join("\n")}\n` : ""
        return { exitCode: 0, stdout: JSON.stringify({ [first]: `${first}!` }), stderr }
      },
    })
    await startRunning(t)
    const handle = follow()
    const formatted = await t.runner.format(P, paths.map((path) => ({ path, content: `// ${big}\n` })))
    expect(formatted).toEqual(paths.map((path) => ({ path, content: `${path}!` })))
    const reads = handle.commands.filter((command) => command.args[0] === "appx/read-files.mjs").map((command) => command.args.slice(1))
    for (const batch of reads) expect(batch.length * big.length).toBeLessThan(60_000)
    expect(new Set(reads.flat())).toEqual(new Set(paths))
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
    expect(await runner.remove(P, ["app/page.tsx"])).toBe(false)
    await expect(runner.remove(P, ["../x"])).rejects.toThrow(TypeError)
    await expect(runner.stop(P)).resolves.toBeUndefined()
  })

  it("is unavailable without a template snapshot", async () => {
    vi.stubEnv("WEB_PROJECTS", "1")
    vi.stubEnv("SANDBOX_PROVIDER", "vercel")
    vi.stubEnv("SITE_TEMPLATE_SNAPSHOT_ID", "")
    expect(await getSiteRunner().open(input)).toEqual({ state: "unavailable" })
  })
})
