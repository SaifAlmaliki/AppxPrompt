// The attributes the preview VM's copy of a website's JSX carries, so a click maps back to a source line. Safe on
// the client and the server. Only the VM's copy has them: stored files never do.

export const STAMP_ATTRIBUTE = "data-af-source"
export const VERSION_ATTRIBUTE = "data-af-version"

const STAMPED = /\bdata-af-(?:source|version)\s*=/

/** Whether `code` holds a stamp. */
export function isStamped(code: string): boolean {
  return STAMPED.test(code)
}

// A stamp's value never holds a quote, an & or a backslash (stamp.ts only stamps paths without them), so each form
// ends at its first closing quote. As written, JSON-escaped, then HTML-escaped as &quot;, &#34; and &#x22;.
const STAMP_TEXT = new RegExp(
  String.raw` data-af-(?:source|version)=(?:"[^"\n]*"|\\"[^"\\\n]*\\"|&quot;[^&\n]*&quot;|&#0*34;[^&\n]*&#0*34;|&#x0*22;[^&\n]*&#x0*22;)`,
  "gi",
)

/** `text` without the stamps it quotes from the VM's code: in tool output, a code frame or a model's copy of one. */
export function unstampText(text: string): string {
  return text.replace(STAMP_TEXT, "")
}
