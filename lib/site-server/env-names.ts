// Which environment variable names a website's service credentials may take. Server only.

import { SITE_ENV_VARS } from "@/lib/generated-site/generate/server"
import { PREVIEW_ONLY_ENV, SITE_ENV_SOURCES } from "@/lib/publish/site/env"
import { envPrefix } from "@/lib/services/protocol"

/** Vercel's reserved names, and the ones Node and Next read at start. */
export const SITE_RESERVED_ENV_NAMES: readonly string[] = [
  "AWS_SECRET_KEY",
  "AWS_EXECUTION_ENV",
  "AWS_LAMBDA_LOG_GROUP_NAME",
  "AWS_LAMBDA_LOG_STREAM_NAME",
  "AWS_LAMBDA_FUNCTION_NAME",
  "AWS_LAMBDA_FUNCTION_MEMORY_SIZE",
  "AWS_LAMBDA_FUNCTION_VERSION",
  "NOW_REGION",
  "TZ",
  "LAMBDA_TASK_ROOT",
  "LAMBDA_RUNTIME_DIR",
  "AWS_ACCESS_KEY",
  "PATH",
  "HOME",
  "TEMP",
  "PORT",
  "HOSTNAME",
  "NODE_ENV",
  "NODE_OPTIONS",
  "CI",
]

export const SITE_RESERVED_ENV_PREFIXES: readonly string[] = ["NEXT_PUBLIC_", "NEXT_", "VERCEL_", "APPX_", "APPXPROMPT_", "NODE_"]

/** Prefixes the build tools and the system read, which a credential could change the behaviour of. */
const TOOL_ENV_PREFIXES: readonly string[] = ["NOW_", "NPM_", "YARN_", "TURBO_", "LD_", "DYLD_", "GIT_", "SSL_", "LC_"]

/** The shell's own names, and the proxies every HTTP client reads. */
const SHELL_ENV_NAMES: readonly string[] = ["LANG", "SHELL", "USER", "PWD", "TMPDIR"]
export const SITE_PROXY_ENV_NAMES: readonly string[] = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]

/** The names AppxPrompt sets on a website's server. */
export const SITE_SYSTEM_ENV = [
  "APPXPROMPT_SERVER_KEY",
  "APPX_PROJECT_ID",
  "APPX_OWNER_SECRET",
  "APPX_ALLOWED_HOSTS",
  "APPX_SECRET_NAMES",
  "SITE_URL",
] as const

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/

// Read when first needed: lib/publish/site/env.ts imports this module, so its lists may not exist yet at load.
function appxNames(): ReadonlySet<string> {
  return new Set<string>([...SITE_SYSTEM_ENV, ...Object.keys(SITE_ENV_SOURCES), ...SITE_ENV_VARS.map((v) => v.name)])
}

function reservedPrefix(name: string): string | undefined {
  return [...SITE_RESERVED_ENV_PREFIXES, ...TOOL_ENV_PREFIXES].find((prefix) => name.startsWith(prefix))
}

/** Why a credential can't be called `name`, as a sentence for the agent, or null when it can. Names only, never values. */
export function siteEnvNameProblem(name: string): string | null {
  if (typeof name !== "string" || !ENV_NAME.test(name)) {
    return "That isn't an environment variable name. Use capitals, digits and underscores, such as OPENAI_API_KEY."
  }
  if (name.startsWith("NEXT_PUBLIC_")) return `${name} would be sent to every visitor's browser. Use a name without NEXT_PUBLIC_.`
  if (appxNames().has(name)) return `${name} is a name AppxPrompt sets on the website. Use a name that starts with the service's name.`
  if (PREVIEW_ONLY_ENV.includes(name)) return `${name} is a name the website's preview uses. Use a name that starts with the service's name.`
  if (SITE_RESERVED_ENV_NAMES.includes(name) || SHELL_ENV_NAMES.includes(name)) {
    return `${name} is a name the website's server sets for itself. Use a name that starts with the service's name.`
  }
  if (SITE_PROXY_ENV_NAMES.includes(name) || name.endsWith("_PROXY")) {
    return `${name} would change how the website's server reaches the internet. Use a name that doesn't end in _PROXY.`
  }
  const prefix = reservedPrefix(name)
  if (prefix) return `${name} starts with ${prefix}, which the website's hosting and tools keep for themselves. Use a name without it.`
  return null
}

/**
 * Why a service can't be called `slug` on a website, or null when it can: its names start with `<SLUG>_`, which
 * mustn't be a reserved prefix, or the start of a name AppxPrompt, the preview or a proxy setting takes.
 */
export function siteServiceSlugProblem(slug: string): string | null {
  // What a server route lists for the site's data, and what the preview's service-needed opens the Backend dialog for.
  if (slug === "backend") return "The slug backend is the site's own backend, which AppxPrompt connects itself. Use the provider's name as the slug."
  const start = `${envPrefix(slug)}_`
  const prefix = reservedPrefix(start)
  if (prefix) return `The slug ${slug} would give its keys names starting with ${prefix}, which is kept. Use another slug.`
  const taken = [...appxNames(), ...PREVIEW_ONLY_ENV, ...SITE_PROXY_ENV_NAMES].find((name) => name.startsWith(start))
  if (taken) return `The slug ${slug} would give its keys names starting with ${start}, like ${taken}, which is kept. Use another slug.`
  return null
}
