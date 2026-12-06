// `node appx/read-files.mjs <paths…>` prints `{ [path]: content }` as JSON for each path that is one of the site's own
// files (the isSafeSitePath rule) and exists as a regular file inside the site. Paths are relative to the site folder,
// whatever the working directory. AppxPrompt reads back what `biome check --write` changed with it.
//
// What it prints is capped at READ_FILES_MAX_BYTES, so exec (which keeps the last 64,000 bytes) never cuts the JSON.
// The paths it leaves out for the cap are named on stderr, one per line, to read in another call.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { isSafeSitePath } from "./site-path.mjs"

/** Under exec's maxOutputBytes (64,000) with room to spare. */
export const READ_FILES_MAX_BYTES = 60_000

const SITE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

/**
 * The file's content, or null unless it is a regular file inside the site that, with links resolved, is still one of
 * the site's own files: a safe-looking link can't reach node_modules, appx, a dot file or anything outside.
 * @param {string} root the site folder, links resolved
 * @param {string} relative
 */
function readInside(root, relative) {
  try {
    const real = fs.realpathSync(path.join(root, ...relative.split("/")))
    if (!real.startsWith(root + path.sep)) return null
    if (!isSafeSitePath(path.relative(root, real).split(path.sep).join("/"))) return null
    if (!fs.statSync(real).isFile()) return null
    return fs.readFileSync(real, "utf8")
  } catch {
    return null
  }
}

function main() {
  const root = fs.realpathSync(SITE_DIR)
  /** @type {Record<string, string>} */
  const files = {}
  /** @type {string[]} */
  const left = []
  let size = 2
  for (const relative of process.argv.slice(2)) {
    if (!isSafeSitePath(relative) || Object.hasOwn(files, relative)) continue
    const content = readInside(root, relative)
    if (content === null) continue
    const entry = Buffer.byteLength(`${JSON.stringify(relative)}:${JSON.stringify(content)},`)
    if (size + entry > READ_FILES_MAX_BYTES) {
      left.push(relative)
      continue
    }
    files[relative] = content
    size += entry
  }
  process.stdout.write(JSON.stringify(files))
  if (left.length > 0) process.stderr.write(`${left.join("\n")}\n`)
}

/** Whether node was asked to run this file, rather than a test importing it. */
function isMain() {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) main()
