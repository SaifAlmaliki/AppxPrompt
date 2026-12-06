import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { childEnv, DEV_LOG_MAX_BYTES, DEV_LOG_PATH, openDevLog, parseLaunchInput } from "@/site-template/appx/launch-config.mjs"

const valid = {
  projectId: "11111111-1111-4111-8111-111111111111",
  previewSecret: "preview-secret",
  internalSecret: "internal-secret",
  port: 3000,
  secrets: { OPENAI_API_KEY: "sk-test" },
}

const line = (value: unknown) => JSON.stringify(value)

describe("parseLaunchInput", () => {
  it("reads a well-formed line", () => {
    expect(parseLaunchInput(`${line(valid)}\n`)).toEqual(valid)
  })

  it("refuses malformed JSON and non-objects", () => {
    expect(() => parseLaunchInput("not json")).toThrow()
    expect(() => parseLaunchInput("")).toThrow()
    expect(() => parseLaunchInput("null")).toThrow()
    expect(() => parseLaunchInput("[]")).toThrow()
  })

  it("refuses missing or mistyped fields", () => {
    for (const field of ["projectId", "previewSecret", "internalSecret", "port", "secrets"] as const) {
      const { [field]: _omitted, ...rest } = valid
      expect(() => parseLaunchInput(line(rest))).toThrow()
    }
    expect(() => parseLaunchInput(line({ ...valid, projectId: "" }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, previewSecret: 1 }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, port: "3000" }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, port: 0 }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, port: 70000 }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, port: 3000.5 }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, secrets: [] }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, secrets: { OPENAI_API_KEY: 1 } }))).toThrow()
  })

  it("refuses secret names that are public or not upper snake case", () => {
    expect(() => parseLaunchInput(line({ ...valid, secrets: { NEXT_PUBLIC_KEY: "x" } }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, secrets: { "bad-name": "x" } }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, secrets: { lower: "x" } }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, secrets: { _KEY: "x" } }))).toThrow()
    expect(() => parseLaunchInput(line({ ...valid, secrets: { "1KEY": "x" } }))).toThrow()
  })

  it("never puts a secret value in its error message", () => {
    try {
      parseLaunchInput(line({ ...valid, secrets: { NEXT_PUBLIC_KEY: "sk-very-secret" } }))
      expect.unreachable()
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("sk-very-secret")
    }
  })
})

describe("childEnv", () => {
  it("passes the base, the secrets and the preview settings to next dev", () => {
    const env = childEnv(parseLaunchInput(line(valid)), { PATH: "/bin" }, { egressBlocked: true, envKeys: 1 })
    expect(env.PATH).toBe("/bin")
    expect(env.OPENAI_API_KEY).toBe("sk-test")
    expect(env.APPX_PROJECT_ID).toBe(valid.projectId)
    expect(env.APPX_PREVIEW_SECRET).toBe("preview-secret")
    expect(env.APPX_INTERNAL_SECRET).toBe("internal-secret")
    expect(JSON.parse(env.APPX_SELFCHECK)).toEqual({ egressBlocked: true, envKeys: 1 })
    expect(env.PORT).toBe("3000")
    expect(env.NEXT_TELEMETRY_DISABLED).toBe("1")
  })

  it("keeps the preview settings when a base variable or a secret has the same name", () => {
    const input = parseLaunchInput(line({ ...valid, secrets: { APPX_INTERNAL_SECRET: "forged", PORT: "1" } }))
    const env = childEnv(input, { APPX_PREVIEW_SECRET: "stale", NEXT_TELEMETRY_DISABLED: "0" }, { egressBlocked: false, envKeys: 2 })
    expect(env.APPX_INTERNAL_SECRET).toBe("internal-secret")
    expect(env.APPX_PREVIEW_SECRET).toBe("preview-secret")
    expect(env.PORT).toBe("3000")
    expect(env.NEXT_TELEMETRY_DISABLED).toBe("1")
  })
})

describe("the dev log", () => {
  const dirs: string[] = []
  const tempLog = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "appx-dev-log-"))
    dirs.push(dir)
    return path.join(dir, "appx-dev.log")
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("lives at /tmp/appx-dev.log and is capped at a few MB", () => {
    expect(DEV_LOG_PATH).toBe("/tmp/appx-dev.log")
    expect(DEV_LOG_MAX_BYTES).toBeGreaterThanOrEqual(1_000_000)
    expect(DEV_LOG_MAX_BYTES).toBeLessThanOrEqual(8_000_000)
  })

  it("starts empty at each start and appends what it is given", () => {
    const file = tempLog()
    writeFileSync(file, "the last start's output\n")
    const log = openDevLog(file)
    expect(readFileSync(file, "utf8")).toBe("")
    log.write(Buffer.from("compiled /\n"))
    log.write("GET / 200\n")
    expect(readFileSync(file, "utf8")).toBe("compiled /\nGET / 200\n")
    log.close()
  })

  it("starts over instead of growing past its cap", () => {
    const file = tempLog()
    const log = openDevLog(file, 100)
    for (let i = 0; i < 50; i++) {
      log.write(`line ${String(i).padStart(3, "0")}\n`)
      expect(statSync(file).size).toBeLessThanOrEqual(100)
    }
    expect(readFileSync(file, "utf8").endsWith("line 049\n")).toBe(true)
    log.write("x".repeat(250))
    expect(readFileSync(file, "utf8")).toBe("x".repeat(100))
    log.close()
  })

  it("never throws when the log can't be written", () => {
    const log = openDevLog(path.join(tempLog(), "missing-dir", "log"))
    expect(() => log.write("anything")).not.toThrow()
    expect(() => log.close()).not.toThrow()
  })
})
