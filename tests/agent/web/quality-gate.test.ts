import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, vi } from "vitest"

import {
  agentWrittenPaths,
  createGateStep,
  filesInOutput,
  GATE_COMMANDS,
  GATE_FORMAT,
  GATE_STEPS,
  type GateResult,
  nextGateStep,
} from "@/lib/agent/web/quality-gate"
import { siteOutputSecrets } from "@/lib/agent/web/tool-output"
import type { SiteFile } from "@/lib/generated-site/files"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"
import type { GateStep } from "@/lib/site-protocol"
import {
  checkSiteExec,
  SITE_FORMAT_LIMITS,
  type SiteExecResult,
  SiteFormatError,
  SiteNotRunningError,
} from "@/lib/site-sandbox/runner"
import { siteOwnerSecret } from "@/lib/site-sandbox/token"

import { sitePlanFixture } from "./fixtures"

const store = vi.hoisted(() => ({
  loadProjectEnvironment: vi.fn(async (_projectId: string): Promise<{ env: Record<string, string>; secretNames: string[] }> => ({
    env: {},
    secretNames: [],
  })),
}))

vi.mock("@/lib/services/store", () => store)

const f = (path: string, content = ""): SiteFile => ({ path, content })
const PAGE = "app/(marketing)/page.tsx"
const FORM = "components/booking/booking-form.tsx"
const ok = (stdout = ""): SiteExecResult => ({ exitCode: 0, stdout, stderr: "" })

type Handler = (cmd: string, args: string[]) => SiteExecResult | undefined

function setup(
  opts: {
    files?: SiteFile[]
    handler?: Handler
    sync?: boolean
    secrets?: string[]
    /** Replaces `secrets` with a loader, such as the real siteOutputSecrets. */
    secretsOf?: (projectId: string) => Promise<string[]>
    /** What runner.format answers. Defaults to the files as given. */
    format?: (files: SiteFile[]) => Promise<SiteFile[] | null>
    /** Whether replacing the file finds it as the gate read it. Defaults to true. */
    replaces?: (path: string) => boolean
  } = {},
) {
  const files = opts.files ?? [f(PAGE, "old page"), f(FORM, "old form"), f("app/globals.css", ":root{}"), f("lib/site-config.ts", "x")]
  const exec = vi.fn(async (_projectId: string, cmd: string, args: string[], _timeoutMs: number): Promise<SiteExecResult> => {
    checkSiteExec(cmd, args)
    const handled = opts.handler?.(cmd, args)
    if (handled) return handled
    if (cmd === "node" && args[0] === "-e" && args[1].includes("readFileSync")) return ok(JSON.stringify("/// <reference types=\"next\" />\n"))
    return ok()
  })
  const sync = vi.fn(async (_projectId: string, _files: SiteFile[]) => opts.sync ?? true)
  const format = vi.fn(async (_projectId: string, given: SiteFile[]) => (opts.format ? opts.format(given) : given))
  const save = vi.fn(async (_projectId: string, path: string, _previous: string, _content: string) => opts.replaces?.(path) ?? true)
  const step = createGateStep({
    runner: { exec, sync, format },
    files: async () => files,
    replace: save,
    secrets: opts.secretsOf ?? (async () => opts.secrets ?? []),
  })
  async function runAll(build: boolean): Promise<GateResult> {
    let current = nextGateStep(null, { build })
    while (current) {
      const result = await step("p1", current, { build })
      if (!result.ok) return result
      current = nextGateStep(current, { build })
    }
    return { ok: true }
  }
  const commands = () => exec.mock.calls.map((call) => [call[1], ...call[2]].join(" "))
  return { exec, sync, format, save, step, runAll, commands, files }
}

describe("gate steps", () => {
  it("run in order, with build only when asked", () => {
    expect(GATE_STEPS).toEqual(["format", "lint", "types", "tests", "build"])
    expect(nextGateStep(null, { build: false })).toBe("format")
    expect(nextGateStep("format", { build: false })).toBe("lint")
    expect(nextGateStep("lint", { build: false })).toBe("types")
    expect(nextGateStep("types", { build: false })).toBe("tests")
    expect(nextGateStep("tests", { build: false })).toBeNull()
    expect(nextGateStep("tests", { build: true })).toBe("build")
    expect(nextGateStep("build", { build: true })).toBeNull()
  })

  it("keep every step under the worker's 300 s, with build's cleanup", () => {
    for (const step of GATE_STEPS) {
      expect(step === "format" ? GATE_FORMAT.timeoutMs : GATE_COMMANDS[step].timeoutMs).toBeLessThanOrEqual(240_000)
    }
    expect(GATE_COMMANDS.build.timeoutMs).toBe(220_000)
  })

  it("keep format's two Biome runs within its 60 s", () => {
    expect(SITE_FORMAT_LIMITS.sortClassesMs + SITE_FORMAT_LIMITS.checkMs).toBeLessThanOrEqual(60_000)
    expect(GATE_FORMAT.timeoutMs).toBe(60_000)
  })
})

describe("the quality gate", () => {
  it("runs format, lint, types, tests in order and passes", async () => {
    const gate = setup()
    expect(await gate.runAll(false)).toEqual({ ok: true })
    expect(gate.commands()).toEqual([
      `node_modules/.bin/biome lint --no-errors-on-unmatched ${PAGE} ${FORM}`,
      "node_modules/.bin/tsc --noEmit -p tsconfig.json",
      "node_modules/.bin/vitest run --passWithNoTests",
    ])
    // The other files as they are, then the agent's through the VM's formatter, which writes them itself.
    expect(gate.sync).toHaveBeenCalledTimes(1)
    expect(gate.sync).toHaveBeenCalledWith("p1", [gate.files[2], gate.files[3]])
    expect(gate.format).toHaveBeenCalledTimes(1)
    expect(gate.format).toHaveBeenCalledWith("p1", [gate.files[0], gate.files[1]])
    expect(gate.sync.mock.invocationCallOrder[0]).toBeLessThan(gate.format.mock.invocationCallOrder[0])
    expect(gate.format.mock.invocationCallOrder[0]).toBeLessThan(gate.exec.mock.invocationCallOrder[0])
    expect(gate.save).not.toHaveBeenCalled()
  })

  it("runs next build only when asked, then removes .next-build and restores next-env.d.ts", async () => {
    const gate = setup()
    expect(await gate.runAll(true)).toEqual({ ok: true })
    const calls = gate.exec.mock.calls.slice(3)
    expect(calls.map((call) => call[1])).toEqual(["node", "env", "rm", "node"])
    expect(calls[0][2][0]).toBe("-e")
    expect(calls[1][2]).toEqual(["APPX_DIST_DIR=.next-build", "node_modules/.bin/next", "build"])
    expect(calls[1][3]).toBe(220_000)
    expect(calls[2][2]).toEqual(["-rf", ".next-build"])
    expect(calls[3][2][0]).toBe("-e")
    expect(calls[3][2].slice(2)).toEqual(["--", '/// <reference types="next" />\n'])
    expect(calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(240_000)
  })

  it("restores next-env.d.ts with real node, even content that looks like a flag", async () => {
    const content = "--require ./evil.js\n/// <reference types=\"next\" />\n"
    const gate = setup({
      handler: (cmd, args) => {
        if (cmd === "node" && args[0] === "-e" && args[1].includes("readFileSync")) return ok(JSON.stringify(content))
      },
    })
    await gate.step("p1", "build", { build: true })
    const restore = gate.exec.mock.calls[3][2]
    const dir = mkdtempSync(join(tmpdir(), "appx-next-env-"))
    try {
      execFileSync(process.execPath, restore, { cwd: dir })
      expect(readFileSync(join(dir, "next-env.d.ts"), "utf8")).toBe(content)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("cleans up after a failed build too, and deletes a next-env.d.ts that wasn't there", async () => {
    const gate = setup({
      handler: (cmd, args) => {
        if (cmd === "env") return { exitCode: 1, stdout: "", stderr: "Failed to compile app/(marketing)/page.tsx" }
        if (cmd === "node" && args[0] === "-e" && args[1].includes("readFileSync")) return ok("null")
      },
    })
    const result = await gate.step("p1", "build", { build: true })
    expect(result).toEqual({ ok: false, step: "build", output: expect.stringContaining("Failed to compile") })
    const calls = gate.exec.mock.calls
    expect(calls.map((call) => call[1])).toEqual(["node", "env", "rm", "node"])
    expect(calls[3][2][1]).toMatch(/rmSync/)
  })

  it("doesn't build when next-env.d.ts can't be read first", async () => {
    const gate = setup({
      handler: (cmd, args) => {
        if (cmd === "node" && args[0] === "-e") return { exitCode: 1, stdout: "", stderr: "EACCES" }
      },
    })
    const result = await gate.step("p1", "build", { build: true })
    expect(result).toMatchObject({ ok: false, step: "build", retry: true })
    expect(gate.exec.mock.calls.map((call) => call[1])).toEqual(["node"])
  })

  it("saves files Biome rewrote, and only those, each only if it's still as the gate read it", async () => {
    const gate = setup({ format: async () => [f(PAGE, "new page"), f(FORM, "old form")] })
    expect(await gate.step("p1", "format", { build: false })).toEqual({ ok: true })
    expect(gate.save).toHaveBeenCalledTimes(1)
    expect(gate.save).toHaveBeenCalledWith("p1", PAGE, "old page", "new page")
  })

  it("never overwrites a file that changed while it was formatted, and puts the newer one back in the VM", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const files = [f(PAGE, "old page"), f(FORM, "old form")]
    const gate = setup({
      files,
      format: async () => {
        // The owner's edit lands while Biome runs.
        files[0] = f(PAGE, "owner's page")
        return [f(PAGE, "new page"), f(FORM, "new form")]
      },
      replaces: (path) => path !== PAGE,
    })
    expect(await gate.step("p1", "format", { build: false })).toEqual({ ok: true })
    expect(gate.save).toHaveBeenCalledWith("p1", PAGE, "old page", "new page")
    expect(gate.save).toHaveBeenCalledWith("p1", FORM, "old form", "new form")
    expect(gate.sync).toHaveBeenLastCalledWith("p1", [f(PAGE, "owner's page")])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(PAGE))
    warn.mockRestore()
  })

  it("retries format when the newer file can't be written back to the VM", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const gate = setup({ format: async () => [f(PAGE, "new page"), f(FORM, "old form")], replaces: () => false })
    // The other files reach the VM; then it's gone.
    gate.sync.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await gate.step("p1", "format", { build: false })).toMatchObject({ ok: false, step: "format", retry: true })
    expect(gate.sync).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it("reports a format with no VM as one to retry, saving nothing", async () => {
    const gate = setup({ format: async () => null })
    expect(await gate.step("p1", "format", { build: false })).toMatchObject({ ok: false, step: "format", retry: true })
    expect(gate.save).not.toHaveBeenCalled()
  })

  it("fails format when a Biome run timed out or is missing, naming the run and its own budget", async () => {
    const sorting = { label: "Biome's class sorting", timeoutMs: 20_000 }
    const formatter = { label: "Biome's formatter", timeoutMs: 40_000 }
    const failing = (run: typeof sorting, exitCode: number) =>
      setup({
        format: async () => {
          throw new SiteFormatError("biome", { exitCode, stdout: "", stderr: "boom" }, run)
        },
      })
    const result = async (gate: ReturnType<typeof setup>) => gate.step("p1", "format", { build: false })
    expect(await result(failing(sorting, 124))).toEqual({ ok: false, step: "format", output: expect.stringMatching(/^Biome's class sorting timed out after 20 s\.\nboom/) })
    expect(await result(failing(formatter, 124))).toEqual({ ok: false, step: "format", output: expect.stringMatching(/^Biome's formatter timed out after 40 s\./) })
    const missing = failing(sorting, 127)
    expect(await result(missing)).toEqual({ ok: false, step: "format", output: expect.stringMatching(/^Biome's class sorting couldn't run: its command wasn't found/) })
    expect(missing.save).not.toHaveBeenCalled()
  })

  it("retries format when the formatted files couldn't be read back", async () => {
    const gate = setup({
      format: async () => {
        throw new SiteFormatError("read-back", { exitCode: 1, stdout: "", stderr: "EIO" })
      },
    })
    expect(await gate.step("p1", "format", { build: false })).toEqual({
      ok: false,
      step: "format",
      output: expect.stringMatching(/Reading back[\s\S]*EIO/),
      retry: true,
    })
  })

  it("passes format and lint without running Biome when no file is the agent's", async () => {
    const gate = setup({ files: [f("app/globals.css", ":root{}"), f("lib/site-config.ts", "x")] })
    expect(await gate.step("p1", "format", { build: false })).toEqual({ ok: true })
    expect(await gate.step("p1", "lint", { build: false })).toEqual({ ok: true })
    expect(gate.exec).not.toHaveBeenCalled()
    expect(gate.format).not.toHaveBeenCalled()
    expect(gate.sync).toHaveBeenCalledTimes(1)
  })

  it("never quotes a stamp from the VM's files in its output", async () => {
    const gate = setup({
      handler: (cmd, args) => {
        if (cmd === "node_modules/.bin/biome" && args[0] === "lint") {
          return { exitCode: 1, stdout: `${PAGE}:3:5 lint\n  3 | <main data-af-source="${PAGE}:3:main" data-af-version="0123abcd">`, stderr: "" }
        }
      },
    })
    const result = await gate.step("p1", "lint", { build: false })
    expect(result).toEqual({ ok: false, step: "lint", output: `${PAGE}:3:5 lint\n  3 | <main>` })
  })

  it("stops at the first failing step with cleaned output", async () => {
    const gate = setup({
      secrets: ["very-secret-internal-value"],
      handler: (cmd, args) => {
        if (cmd === "node_modules/.bin/biome" && args[0] === "lint") {
          return { exitCode: 1, stdout: `\u001b[31m${PAGE}:3:1 lint/a11y\u001b[0m`, stderr: "very-secret-internal-value" }
        }
      },
    })
    const result = await gate.runAll(false)
    expect(result).toEqual({ ok: false, step: "lint", output: expect.stringContaining(`${PAGE}:3:1`) })
    if (result.ok) return
    expect(result.output).not.toMatch(/\u001b|very-secret/)
    expect(gate.commands().some((command) => command.includes("tsc"))).toBe(false)
  })

  it("redacts the VM's owner secret and server key from what a step prints", async () => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
    const serverKey = randomBytes(32).toString("base64url")
    store.loadProjectEnvironment.mockResolvedValue({ env: { APPXPROMPT_SERVER_KEY: serverKey }, secretNames: [] })
    try {
      const owner = siteOwnerSecret("p1", "preview")
      const gate = setup({
        secretsOf: siteOutputSecrets,
        handler: (cmd) =>
          cmd === "node_modules/.bin/tsc" ? { exitCode: 2, stdout: `${PAGE}(1,1): error ${owner}`, stderr: `key ${serverKey}` } : undefined,
      })
      const result = await gate.step("p1", "types", { build: false })
      expect(result).toEqual({ ok: false, step: "types", output: expect.stringContaining("[redacted]") })
      if (result.ok) return
      expect(result.output).not.toContain(owner)
      expect(result.output).not.toContain(serverKey)
      expect(result.output.match(/\[redacted\]/g)).toHaveLength(2)
    } finally {
      store.loadProjectEnvironment.mockReset()
      vi.unstubAllEnvs()
    }
  })

  it("treats a timeout as a failure of that step", async () => {
    const gate = setup({
      handler: (cmd) => (cmd === "node_modules/.bin/tsc" ? { exitCode: 124, stdout: "", stderr: "timed out after 120s" } : undefined),
    })
    const result = await gate.runAll(false)
    expect(result).toEqual({ ok: false, step: "types", output: expect.stringMatching(/timed out/i) })
  })

  it("says so when a command is missing", async () => {
    const gate = setup({
      handler: (cmd) => (cmd === "node_modules/.bin/vitest" ? { exitCode: 127, stdout: "", stderr: "not found" } : undefined),
    })
    const result = await gate.step("p1", "tests", { build: false })
    expect(result).toEqual({ ok: false, step: "tests", output: expect.stringMatching(/wasn't found[\s\S]*not found/) })
  })

  it("reports a failed sync as one to retry, without running anything", async () => {
    const gate = setup({ sync: false })
    const result = await gate.step("p1", "format", { build: false })
    expect(result).toMatchObject({ ok: false, step: "format", retry: true })
    expect(gate.exec).not.toHaveBeenCalled()
    expect(gate.format).not.toHaveBeenCalled()
  })

  it("reports a VM that stopped during format as one to retry", async () => {
    const gate = setup({
      format: async () => {
        throw new SiteNotRunningError()
      },
    })
    expect(await gate.step("p1", "format", { build: false })).toMatchObject({ ok: false, step: "format", retry: true })
  })

  it("reports a VM that stopped as one to retry", async () => {
    const gate = setup()
    gate.exec.mockRejectedValueOnce(new SiteNotRunningError())
    const result = await gate.step("p1", "types" as GateStep, { build: false })
    expect(result).toMatchObject({ ok: false, step: "types", retry: true })
  })
})

describe("agentWrittenPaths", () => {
  it("leaves out generated, template, public and non-code files", () => {
    expect(
      agentWrittenPaths([
        f("app/(marketing)/page.tsx"),
        f("app/globals.css"),
        f("lib/site-config.ts"),
        f("app/(marketing)/layout.tsx"),
        f("components/booking/booking-form.tsx"),
      ]),
    ).toEqual(["app/(marketing)/page.tsx", "components/booking/booking-form.tsx"])
    expect(agentWrittenPaths([f("public/logo.svg"), f("data/notes.md"), f("components/ui/button.tsx"), f("lib/backend/x.ts")])).toEqual([])
  })

  it("also leaves out every file the plan generates", () => {
    const plan = sitePlanFixture()
    const generated = generatedSiteFiles(plan)
    expect(agentWrittenPaths([...generated, f(PAGE)], plan)).toEqual([PAGE])
  })
})

describe("filesInOutput", () => {
  it("finds the paths the output names", () => {
    expect(filesInOutput("app/(marketing)/page.tsx:3:1 error", ["app/(marketing)/page.tsx", "components/x.tsx"])).toEqual([
      "app/(marketing)/page.tsx",
    ])
  })

  it("reads ./, absolute and Turbopack forms", () => {
    const paths = [PAGE, FORM, "lib/x.ts"]
    expect(filesInOutput(`./${PAGE}\nat /vercel/sandbox/site/${FORM}:2:3`, paths)).toEqual([PAGE, FORM])
    expect(filesInOutput(`[project]/${FORM} [app-ssr]`, paths)).toEqual([FORM])
  })

  it("doesn't match a longer path", () => {
    expect(filesInOutput("lib/x.tsx(1,1): error", ["lib/x.ts"])).toEqual([])
    expect(filesInOutput("app/(marketing)/about/page.tsx", [PAGE])).toEqual([])
    expect(filesInOutput("myapp/(marketing)/page.tsx", [PAGE])).toEqual([])
  })
})
