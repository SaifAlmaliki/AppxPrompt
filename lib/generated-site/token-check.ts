// Source checks for a generated site's code: colours only from tokens, logical sides only, and none of the
// looks that make a site feel generic. Each problem is "<line>: <match>".

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black"
const COLOR_UTILITY =
  "bg|text|border|ring|outline|fill|stroke|from|via|to|decoration|divide|placeholder|caret|accent|shadow"

const LITERAL_COLORS: readonly RegExp[] = [
  /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g,
  /\b(?:rgba?|hsl|oklch)\(/g,
  new RegExp(`(?<![\\w-])(?:${COLOR_UTILITY})-(?:${PALETTE})(?:-\\d{2,3})?\\b`, "g"),
  /-\[(?:#|rgba?\(|hsla?\(|oklch\(|color:)[^\]]*\]/g,
  /(?<![\w-])font-\[[^\]]*\]/g,
]

/** The same pattern as tests/i18n/logical-classes.test.ts. It already covers `left-<n>` and `right-<n>`. */
const PHYSICAL =
  /(?<![\w-])(-?(ml|mr|pl|pr|left|right)-(?!1\/2)|text-(left|right)(?![\w-])|rounded-(l|r|tl|tr|bl|br)(?![a-z])|border-(l|r)(?![a-z])|space-x-|divide-x|float-(left|right)|origin-(top-|bottom-)?(left|right))/g

const BANNED_LOOKS: readonly RegExp[] = [/backdrop-blur/g, /bg-clip-text/g, /bg-gradient-to-/g, /bg-linear-/g]
const FIXED_WIDTH = /(?<![\w-])(?:min-)?w-\[(\d+(?:\.\d+)?)px\]/g
export const MAX_FIXED_WIDTH = 360

type Hit = { index: number; match: string }

function hits(code: string, pattern: RegExp): Hit[] {
  return [...code.matchAll(pattern)].map((m) => ({ index: m.index, match: m[0] }))
}

function report(code: string, found: Hit[]): string[] {
  return found
    .sort((a, b) => a.index - b.index)
    .map(({ index, match }) => `${code.slice(0, index).split("\n").length}: ${match}`)
}

/** Hex colours, colour functions, Tailwind palette colours and arbitrary colour or font values. */
export function literalColorProblems(code: string): string[] {
  const found = LITERAL_COLORS.flatMap((pattern) => hits(code, pattern))
  // An arbitrary value like `bg-[#123456]` is one problem, not one for the value and one for its hex.
  const deduped = found.filter((hit) => !found.some((other) => other !== hit && other.index < hit.index && other.index + other.match.length >= hit.index + hit.match.length))
  return report(code, deduped)
}

/** Classes that name a physical side (left/right) instead of a logical one (start/end). */
export function physicalClassProblems(code: string): string[] {
  return report(code, hits(code, PHYSICAL))
}

/** Glassy blur, gradients, gradient text, and fixed widths a phone can't fit. */
export function bannedLookProblems(code: string): string[] {
  const wide = hits(code, FIXED_WIDTH).filter((hit) => Number(/\[(\d+(?:\.\d+)?)px\]/.exec(hit.match)?.[1]) > MAX_FIXED_WIDTH)
  return report(code, [...BANNED_LOOKS.flatMap((pattern) => hits(code, pattern)), ...wide])
}
