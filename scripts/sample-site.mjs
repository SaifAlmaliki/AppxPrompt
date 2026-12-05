// Puts the sample site (lib/generated-site/sample-site.ts) into site-template/ to check it there, and takes it out again.
//
//   node scripts/sample-site.mjs write <direction> [--theme <id>] [--mode dark] [--locale ar]
//   node scripts/sample-site.mjs clean
//   node scripts/sample-site.mjs check
//
// `write` keeps what each file held before (or that it wasn't there) in site-template/.sample-files.json, and `clean`
// puts exactly that back, so the template's own files return byte for byte. `check` writes the site in every direction
// and in Arabic, runs the template's type-check, Biome and tests on each, then `next build` once for calm-clinical, with
// the template's .next set aside meanwhile. It exits non-zero when any step fails.

import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

import { build } from "esbuild"

const ROOT = process.cwd()
const TEMPLATE = path.join(ROOT, "site-template")
const RECORD = path.join(TEMPLATE, ".sample-files.json")
const ASIDE = path.join(TEMPLATE, ".next-before-sample")

async function loadSample() {
  const result = await build({
    stdin: {
      contents:
        'export { sampleSiteFiles } from "./lib/generated-site/sample-site"\nexport { DIRECTION_IDS } from "./lib/generated-site/directions"\n',
      resolveDir: ROOT,
      loader: "ts",
      sourcefile: "sample-entry.ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  })
  const code = result.outputFiles[0].text
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
}

function templatePath(relative) {
  const full = path.resolve(TEMPLATE, relative)
  if (!full.startsWith(TEMPLATE + path.sep)) throw new Error(`${relative} is outside site-template/`)
  return full
}

function readRecord() {
  return existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, "utf8")) : null
}

function clean() {
  const record = readRecord()
  if (!record) return 0
  for (const entry of [...record.files].reverse()) {
    const full = templatePath(entry.path)
    if (entry.previous === null) rmSync(full, { force: true })
    else writeFileSync(full, Buffer.from(entry.previous, "base64"))
  }
  // Folders `write` made, deepest first, once they're empty again.
  for (const dir of [...record.dirs].sort((a, b) => b.length - a.length)) {
    const full = templatePath(dir)
    if (existsSync(full) && readdirSync(full).length === 0) rmdirSync(full)
  }
  rmSync(RECORD, { force: true })
  return record.files.length
}

function write(files) {
  clean()
  const record = { files: [], dirs: [] }
  for (const file of files) {
    const full = templatePath(file.path)
    let dir = path.dirname(full)
    const made = []
    while (!existsSync(dir)) {
      made.push(path.relative(TEMPLATE, dir).split(path.sep).join("/"))
      dir = path.dirname(dir)
    }
    record.dirs.push(...made)
    mkdirSync(path.dirname(full), { recursive: true })
    const previous = existsSync(full) ? readFileSync(full).toString("base64") : null
    record.files.push({ path: file.path, previous })
    // Recorded before writing, so an interrupted write can still be cleaned.
    writeFileSync(RECORD, `${JSON.stringify(record, null, 2)}\n`)
    writeFileSync(full, file.content)
  }
}

function parseOptions(args) {
  const options = {}
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]
    const value = args[i + 1]
    if (flag === "--theme") options.themeId = value
    else if (flag === "--mode") options.mode = value
    else if (flag === "--locale") options.locale = value
    else throw new Error(`Unknown option ${flag}`)
    if (value === undefined) throw new Error(`${flag} needs a value`)
    i++
  }
  if (options.mode !== undefined && options.mode !== "light" && options.mode !== "dark") throw new Error("--mode is light or dark")
  if (options.locale !== undefined && options.locale !== "en" && options.locale !== "ar") throw new Error("--locale is en or ar")
  return options
}

function run(command) {
  const started = Date.now()
  const result = spawnSync(command, { cwd: TEMPLATE, shell: true, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
  return { ok: result.status === 0, seconds: (Date.now() - started) / 1000, output }
}

/**
 * Runs `build` with the template's .next and next-env.d.ts set aside, then puts them back. A build of the sample
 * leaves route types for its pages there, which the template's own type-check would read once the sample is gone.
 */
function withBuildSetAside(build) {
  const dist = path.join(TEMPLATE, ".next")
  const env = path.join(TEMPLATE, "next-env.d.ts")
  if (existsSync(ASIDE)) throw new Error(`${ASIDE} is still there from an earlier check; put it back as .next first`)
  const hadDist = existsSync(dist)
  const envBefore = existsSync(env) ? readFileSync(env) : null
  if (hadDist) renameSync(dist, ASIDE)
  try {
    return build()
  } finally {
    rmSync(dist, { recursive: true, force: true })
    if (hadDist) renameSync(ASIDE, dist)
    if (envBefore === null) rmSync(env, { force: true })
    else writeFileSync(env, envBefore)
  }
}

async function check() {
  const { sampleSiteFiles, DIRECTION_IDS } = await loadSample()
  const runs = [
    ...DIRECTION_IDS.map((direction) => ({ label: direction, options: { direction } })),
    { label: "editorial --locale ar", options: { direction: "editorial", locale: "ar" } },
  ]
  const steps = ["npx tsc --noEmit", "npx biome check .", "npx vitest run"]
  const rows = []
  const failures = []
  const record = (label, step, result) => {
    rows.push({ label, step, ok: result.ok, seconds: result.seconds })
    if (!result.ok) failures.push({ label, step, output: result.output })
    console.log(`${result.ok ? "PASS" : "FAIL"}  ${label}  ${step}  (${result.seconds.toFixed(1)}s)`)
  }
  for (const { label, options } of runs) {
    write(sampleSiteFiles("Harbour Physio", options))
    try {
      for (const step of steps) record(label, step, run(step))
    } finally {
      clean()
    }
  }
  write(sampleSiteFiles("Harbour Physio", { direction: "calm-clinical" }))
  try {
    record("calm-clinical", "npx next build", withBuildSetAside(() => run("npx next build")))
  } finally {
    clean()
  }

  for (const failure of failures) {
    console.log(`\n---- ${failure.label}: ${failure.step} ----`)
    console.log(failure.output.split("\n").slice(-60).join("\n"))
  }
  const width = Math.max(...rows.map((row) => row.label.length))
  console.log(`\n${"Site".padEnd(width)}  ${"Step".padEnd(18)}  Result`)
  for (const row of rows) console.log(`${row.label.padEnd(width)}  ${row.step.padEnd(18)}  ${row.ok ? "PASS" : "FAIL"}`)
  return failures.length === 0
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === "write") {
    const [direction, ...rest] = args
    const { sampleSiteFiles, DIRECTION_IDS } = await loadSample()
    if (!DIRECTION_IDS.includes(direction)) throw new Error(`Pick a direction: ${DIRECTION_IDS.join(", ")}`)
    const files = sampleSiteFiles("Harbour Physio", { direction, ...parseOptions(rest) })
    write(files)
    console.log(`Wrote ${files.length} files into site-template/. Take them out with: node scripts/sample-site.mjs clean`)
  } else if (command === "clean") {
    console.log(`Restored ${clean()} files in site-template/.`)
  } else if (command === "check") {
    if (!(await check())) process.exitCode = 1
  } else {
    console.error("Usage: node scripts/sample-site.mjs write <direction> [--theme <id>] [--mode dark] [--locale ar] | clean | check")
    process.exitCode = 1
  }
}

await main()
