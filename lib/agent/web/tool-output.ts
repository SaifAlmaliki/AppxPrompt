// What the site VM's commands print, made safe and short enough for a fix prompt and the Activity tab.

import { stripVTControlCharacters } from "node:util"

import { unstampText } from "@/lib/generated-site/stamp-marks"
import { redactKeys } from "@/lib/services/key-patterns"
import { siteRuntimeSecrets, siteRuntimeSecretValues } from "@/lib/site-sandbox/secrets"
import { siteInternalSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"

/** Shorter values could match ordinary text. */
const MIN_SECRET_LENGTH = 8

const REDACTED = "[redacted]"

/** A secret as written, and encoded the ways code commonly prints one: URL-encoded, base64, base64url and hex. */
function secretForms(secret: string): string[] {
  const bytes = Buffer.from(secret)
  const base64 = bytes.toString("base64")
  const hex = bytes.toString("hex")
  return [secret, encodeURIComponent(secret), base64, base64.replace(/=+$/, ""), bytes.toString("base64url"), hex, hex.toUpperCase()]
}

/**
 * Strips ANSI codes and the preview VM's source stamps (its code frames quote the stamped copy), replaces each of
 * `secrets` (8 characters or more), as written or encoded (secretForms), with [redacted], removes API keys, and keeps
 * the last `max` characters without splitting a surrogate pair.
 */
export function cleanToolOutput(text: string, max = 4000, secrets: string[] = []): string {
  let out = unstampText(stripVTControlCharacters(text))
  const values = secrets.filter((secret) => typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH)
  for (const form of [...new Set(values.flatMap(secretForms))].sort((a, b) => b.length - a.length)) {
    out = out.split(form).join(REDACTED)
  }
  out = redactKeys(out).text
  if (out.length <= max) return out
  let start = out.length - max
  const code = out.charCodeAt(start)
  if (code >= 0xdc00 && code <= 0xdfff) start++
  return out.slice(start)
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * cleanToolOutput, after also removing the project's preview tokens (`projectId.userId.expiry.signature`): `request`
 * makes a fresh one for each call, so the caller can't list it.
 */
export function cleanSiteOutput(text: string, projectId: string, secrets: string[], max = 4000): string {
  const token = new RegExp(`${escapeRegExp(projectId)}\\.\\d+\\.\\d+\\.[A-Za-z0-9_-]{20,}`, "g")
  return cleanToolOutput(text.replace(token, REDACTED), max, secrets)
}

/** How a tool names a site file: as is, `./`-relative, under the VM's site folder, or Turbopack's `[project]/`. */
const PATH_PREFIX = String.raw`(?:^|(?<=[^A-Za-z0-9_.\-/])|(?<=(?:^|[^A-Za-z0-9_.\-/])\./)|(?<=/vercel/sandbox/site/)|(?<=\[project\]/))`
/** Not followed by more of a path: `lib/x.ts` isn't named by `lib/x.tsx`. */
const PATH_END = String.raw`(?![A-Za-z0-9_\-/]|\.[A-Za-z0-9])`

/** Which of `paths` the output names, in the order given. */
export function filesInOutput(output: string, paths: string[]): string[] {
  return paths.filter((path) => new RegExp(`${PATH_PREFIX}${escapeRegExp(path)}${PATH_END}`, "m").test(output))
}

/**
 * The secrets the project's VM holds in its env, which its code could print: the internal and preview secrets, and
 * what siteRuntimeSecrets sends it (the preview's owner secret, the server key when there is one and the services'
 * credentials), except the hosts and secret names, which the owner may read. The server key matches no key pattern,
 * so it's only redacted because it's listed here. A failed load throws, so nothing is shown unredacted.
 */
export async function siteOutputSecrets(projectId: string): Promise<string[]> {
  const runtime = await siteRuntimeSecrets(projectId, "preview")
  return [siteInternalSecret(projectId), sitePreviewSecret(projectId), ...siteRuntimeSecretValues(runtime)]
}
