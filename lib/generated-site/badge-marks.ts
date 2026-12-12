// The "Made with AppxPrompt" badge a published site carries, and how to spot code that touches it. Only the publish
// step writes the badge, so any other file that names it is hiding or restyling it. Safe on the client and the server.

export const BADGE_PATH = "components/appx-badge.tsx"

export const BADGE_TEXT = { en: "Made with AppxPrompt", ar: "صُنع باستخدام AppxPrompt" } as const

/** The badge's z-index, which code stacking something over the badge would name. */
export const BADGE_Z_INDEX = 2147483000

// BADGE_TEXT.en, written out so the whole check is one case-blind pattern.
const MARKS = /appx-badge|AppxBadge|\bref=badge|Made with AppxPrompt|2147483000/i

/** Whether `code` names the badge: its file, component, link, text or z-index. */
export function mentionsBadge(code: string): boolean {
  return MARKS.test(code) || code.includes(BADGE_TEXT.ar)
}
