// What a generated website's words and looks must never be, and what its design review scores. The web
// instructions interpolate these, and the site checks read the same lists.

/** Filler that marks a site as generated. Matched case-insensitively. */
export const BANNED_PHRASES = ["lorem ipsum", "unlock your potential", "elevate your experience", "welcome to our website"] as const

/** The looks spec §12 bans, in its words. */
export const BANNED_LOOKS: readonly string[] = [
  "purple-to-blue gradients on white as a default",
  "generic SaaS blue",
  "glassmorphism",
  "centred-everything layouts",
  "identical three-card rows on every page",
  "more than three typefaces",
  "decorative colour without meaning",
]

/** What the design review scores a page on. */
export const REVIEW_RUBRIC = [
  "hierarchy",
  "spacing rhythm",
  "contrast",
  "consistency with the site's other pages",
  "copy quality",
  "banned looks",
] as const

/**
 * The comment a real site's page carries above copy the model wrote in place of the owner's, naming what it is.
 * It stays while any stand-in remains, and goes once every word, quote and detail is the owner's.
 */
export const SITE_STAND_IN_NOTE = `// Sample content: <what, e.g. "the treatment descriptions and FAQ answers"> is a stand-in.
// Replace each with the business's own, or remove the section.`

/** "Lorem ipsum", "Unlock your potential", …: each phrase with a capital, quoted, for the instructions. */
export function bannedPhraseList(): string {
  return BANNED_PHRASES.map((phrase) => `"${phrase[0].toUpperCase()}${phrase.slice(1)}"`).join(", ")
}
