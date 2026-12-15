// The messages between the preview's dev-only inspector and the AppxPrompt workspace that frames it, over
// postMessage. No imports, so it runs in the template and in AppxPrompt alike.
//
// The frame runs the site's own code, which shares the inspector's origin and window, so it can post any inspector
// message it likes. A message that passes readInspectorMessage is a claim about the page, never a fact: the
// workspace only opens a file through the server's ownership check.

export const INSPECTOR_CHANNEL = "appx-inspector"

/** The most CSS variables an instant theme sets: well above every colour token and alias. */
export const MAX_THEME_VARIABLES = 64

/** Where an element is in the frame, in CSS pixels. */
export type SiteRect = { x: number; y: number; width: number; height: number }

/** An element picked in the preview, as the inspector says it's drawn. */
export type InspectedSiteElement = {
  /** Its stamp: `<file>:<line>:<tag>`. */
  source: string
  /** Its file's sourceVersion when the VM got it. */
  version: string
  tag: string
  rect: SiteRect
  /** What it reads, for the chat attachment. */
  label: string
  /** How many elements on the page carry the same stamp, such as the rows of a list. */
  instances: number
  hasParent: boolean
}

export type WorkspaceMessage = { channel: typeof INSPECTOR_CHANNEL } & (
  | { type: "clear-selection" }
  /** While on, a click picks an element instead of pressing it. */
  | { type: "edit-mode"; enabled: boolean }
  | { type: "select-parent" }
  /** Only sets CSS variables on the page; null variables puts the site's own back. */
  | { type: "theme"; variables: Record<string, string> | null; mode: "light" | "dark" | null }
)

export type InspectorMessage = { channel: typeof INSPECTOR_CHANNEL } & (
  | { type: "ready"; path: string }
  /** The page the frame went to. */
  | { type: "location"; path: string }
  | { type: "hover"; element: Pick<InspectedSiteElement, "source" | "tag" | "rect"> | null }
  | { type: "element-selected"; element: InspectedSiteElement | null }
  /** The selected element moved, such as from scrolling. */
  | { type: "element-moved"; rect: SiteRect }
  | { type: "edit-escape" }
  /** A route answered that this service isn't connected yet (lib/api.ts posts it), so the owner can be offered it. */
  | { type: "service-needed"; slug: string }
)

type MessageEventLike = { origin: string; source: unknown; data: unknown }

const MAX_STRING = 500
const MAX_LABEL = 200
const MAX_THEME_VALUE = 200
const MAX_COORDINATE = 100000

// The tag is what stamp.ts writes: an element's last name part (`<motion.div>` is `div`).
const SOURCE = /^(app|components)\/[^\s"<>]+\.tsx:\d+:[A-Za-z_]\w*$/
const VERSION = /^[0-9a-f]{8}$/
const TAG = /^[A-Za-z][\w.-]*$/
const THEME_NAME = /^--[a-z0-9-]+$/
const HEX_COLOR = /^#[0-9a-f]{3,8}$/i
const FUNCTION_COLOR = /^(rgb|rgba|hsl|hsla|oklch|oklab)\([0-9.% /,+-]*\)$/i
const PLAIN_HOSTNAME = /^[a-z0-9.-]+$/
// The same as the generated lib/api.ts's, which can't import this file.
const SERVICE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/** An exact origin: `https:`, or `http:` on this machine (localhost or 127.0.0.1) only. */
export function isParentOrigin(value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.origin !== value) return false
  if (url.protocol === "https:") return true
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
}

/**
 * The workspace's origin, from the generated lib/site-hosts.json: its first frame ancestor, which AppxPrompt writes
 * at every start and which the CSP's frame-ancestors also allows. Null when there's none fit to trust, such as a
 * CSP wildcard (`https://*.example.com` is a valid origin to URL).
 */
export function parentOriginFrom(hosts: unknown): string | null {
  if (!isRecord(hosts) || !Array.isArray(hosts.frameAncestors)) return null
  const first: unknown = hosts.frameAncestors[0]
  return isParentOrigin(first) && PLAIN_HOSTNAME.test(new URL(first).hostname) ? first : null
}

function readPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_STRING) return null
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || hasControlCharacter(value)) return null
  return value
}

/** A stamp's shape, with a file path that has no `.`, `..` or empty segment. It says nothing about who owns the file. */
function readSource(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_STRING || !SOURCE.test(value)) return null
  // The tag holds no ":", so the last ".tsx:" ends the file.
  const file = value.slice(0, value.lastIndexOf(".tsx:") + 4)
  if (file.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) return null
  return value
}

function readTag(value: unknown): string | null {
  return typeof value === "string" && value.length <= 100 && TAG.test(value) ? value : null
}

function readCoordinate(value: unknown, min: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= MAX_COORDINATE ? value : null
}

function readRect(value: unknown): SiteRect | null {
  if (!isRecord(value)) return null
  const x = readCoordinate(value.x, -MAX_COORDINATE)
  const y = readCoordinate(value.y, -MAX_COORDINATE)
  const width = readCoordinate(value.width, 0)
  const height = readCoordinate(value.height, 0)
  if (x === null || y === null || width === null || height === null) return null
  return { x, y, width, height }
}

function readHoverElement(value: unknown): Pick<InspectedSiteElement, "source" | "tag" | "rect"> | null {
  if (!isRecord(value)) return null
  const source = readSource(value.source)
  const tag = readTag(value.tag)
  const rect = readRect(value.rect)
  if (source === null || tag === null || rect === null) return null
  return { source, tag, rect }
}

function readElement(value: unknown): InspectedSiteElement | null {
  const hovered = readHoverElement(value)
  if (hovered === null || !isRecord(value)) return null
  const { version, label, instances, hasParent } = value
  if (typeof version !== "string" || !VERSION.test(version)) return null
  if (typeof label !== "string" || label.length > MAX_LABEL) return null
  if (typeof instances !== "number" || !Number.isSafeInteger(instances) || instances < 0) return null
  if (typeof hasParent !== "boolean") return null
  return { source: hovered.source, version, tag: hovered.tag, rect: hovered.rect, label, instances, hasParent }
}

function readThemeVariables(value: unknown): Record<string, string> | null | undefined {
  if (value === null) return null
  if (!isRecord(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length > MAX_THEME_VARIABLES) return undefined
  const variables: Record<string, string> = {}
  for (const [name, variable] of entries) {
    if (!THEME_NAME.test(name)) return undefined
    if (typeof variable !== "string" || variable.length > MAX_THEME_VALUE) return undefined
    if (!HEX_COLOR.test(variable) && !FUNCTION_COLOR.test(variable)) return undefined
    variables[name] = variable
  }
  return variables
}

/**
 * A message from the workspace, rebuilt from its known fields, or null when it isn't one. Theme variables are
 * `--name`s of lowercase letters, digits and dashes, at most MAX_THEME_VARIABLES of them, each a colour of at most
 * 200 characters: hex, or rgb/rgba/hsl/hsla/oklch/oklab with only numbers, `%`, spaces, `/`, `,`, `+` and `-` inside.
 */
export function readWorkspaceMessage(data: unknown): WorkspaceMessage | null {
  if (!isRecord(data) || data.channel !== INSPECTOR_CHANNEL) return null
  const channel = INSPECTOR_CHANNEL
  switch (data.type) {
    case "edit-mode":
      return typeof data.enabled === "boolean" ? { channel, type: "edit-mode", enabled: data.enabled } : null
    case "select-parent":
      return { channel, type: "select-parent" }
    case "clear-selection":
      return { channel, type: "clear-selection" }
    case "theme": {
      const variables = readThemeVariables(data.variables)
      const mode = data.mode
      if (variables === undefined || (mode !== null && mode !== "light" && mode !== "dark")) return null
      return { channel, type: "theme", variables, mode }
    }
    default:
      return null
  }
}

/**
 * A message from the inspector, rebuilt from its known fields, or null when it isn't one. Passing only means it's
 * well formed: anything in the frame can post it, so it's a claim, not a fact. A source is a stamp's shape under
 * app/ or components/, a version 8 lowercase hex digits, a rect finite and within ±100000 with no negative size, a
 * path same-origin (one leading `/`, no `\`, no control character, at most 500 characters), instances a
 * non-negative integer, a label at most 200 characters and a service slug lowercase letters, digits and dashes,
 * starting with a letter or digit, at most 64 characters. Whether the slug is one of the project's is the workspace's
 * to check.
 */
export function readInspectorMessage(data: unknown): InspectorMessage | null {
  if (!isRecord(data) || data.channel !== INSPECTOR_CHANNEL) return null
  const channel = INSPECTOR_CHANNEL
  switch (data.type) {
    case "ready":
    case "location": {
      const path = readPath(data.path)
      return path === null ? null : { channel, type: data.type, path }
    }
    case "hover": {
      if (data.element === null) return { channel, type: "hover", element: null }
      const element = readHoverElement(data.element)
      return element === null ? null : { channel, type: "hover", element }
    }
    case "element-selected": {
      if (data.element === null) return { channel, type: "element-selected", element: null }
      const element = readElement(data.element)
      return element === null ? null : { channel, type: "element-selected", element }
    }
    case "element-moved": {
      const rect = readRect(data.rect)
      return rect === null ? null : { channel, type: "element-moved", rect }
    }
    case "edit-escape":
      return { channel, type: "edit-escape" }
    case "service-needed":
      return typeof data.slug === "string" && SERVICE_SLUG.test(data.slug)
        ? { channel, type: "service-needed", slug: data.slug }
        : null
    default:
      return null
  }
}

function fromExpected(event: MessageEventLike, expected: { origin: string | null; window: unknown }): boolean {
  if (typeof expected.origin !== "string" || expected.origin === "" || expected.origin === "null") return false
  if (expected.window === null || expected.window === undefined) return false
  return event.origin === expected.origin && event.source === expected.window
}

/**
 * For the inspector: a workspace message, only from the parent window at the parent origin (parentOriginFrom).
 * Null when no parent origin is known.
 */
export function acceptFromParent(
  event: MessageEventLike,
  parent: { origin: string | null; window: unknown },
): WorkspaceMessage | null {
  return fromExpected(event, parent) ? readWorkspaceMessage(event.data) : null
}

/**
 * For the workspace: an inspector message, only from the frame's window at the VM's current origin, so a replaced
 * VM's page is never heard. What it says is still only a claim (see readInspectorMessage).
 */
export function acceptFromFrame(
  event: MessageEventLike,
  frame: { origin: string | null; window: unknown },
): InspectorMessage | null {
  return fromExpected(event, frame) ? readInspectorMessage(event.data) : null
}
