// The attributes the preview VM's copy of a website's JSX carries, so a click maps back to a source line. Safe on
// the client and the server. Only the VM's copy has them: stored files never do.

export const STAMP_ATTRIBUTE = "data-af-source"
export const VERSION_ATTRIBUTE = "data-af-version"

const STAMPED = /\bdata-af-(?:source|version)\s*=/

/** Whether `code` holds a stamp. */
export function isStamped(code: string): boolean {
  return STAMPED.test(code)
}

const NAME = String.raw`data-af-(?:source|version)`

// A stamp's value never holds a quote, an & or a backslash (stamp.ts only stamps paths without them), so each quoted
// form ends at its first closing quote: as written, single-quoted, JSON-escaped, HTML-escaped (&quot;, &#34;, &#x22;,
// &#39;, &#x27;, &apos;), or an expression without braces in it. A longer expression is left, and isStamped still
// finds it.
const ATTRIBUTE_VALUE = [
  String.raw`"[^"\n]*"`,
  String.raw`'[^'\n]*'`,
  String.raw`\{[^{}\n]*\}`,
  String.raw`\\"[^"\\\n]*\\"`,
  ...["&quot;", "&#0*34;", "&#x0*22;", "&#0*39;", "&#x0*27;", "&apos;"].map((quote) => `${quote}[^&\\n]*${quote}`),
].join("|")
/** An attribute, with the space or line break before it, so removing it leaves the tag as it was. */
const ATTRIBUTE = new RegExp(String.raw`\s+${NAME}\s*=\s*(?:${ATTRIBUTE_VALUE})`, "gi")

/** A member named after a stamp in tsc's type text (`"data-af-source": string;`) or in JSON (`"data-af-source":"…",`). */
const MEMBER = new RegExp(String.raw`\s*(?:"${NAME}"|'${NAME}')\??\s*:\s*(?:string\b|"[^"\n]*"|'[^'\n]*')\s*[;,]?`, "g")
/** An object or type literal without braces in it, which may hold such members. */
const OBJECT = /\{[^{}\n]*\}/g

/**
 * `text` without the stamps it quotes from the VM's code: in tool output (a code frame, or tsc's type of a stamped
 * element's props) or in a model's copy of one. A type literal left with nothing in it reads `{}`.
 */
export function unstampText(text: string): string {
  const members = text.replace(OBJECT, (object) => {
    if (!object.includes("data-af-")) return object
    const inner = object.slice(1, -1).replace(MEMBER, "")
    return inner.trim() === "" ? "{}" : `{${inner}}`
  })
  return members.replace(MEMBER, "").replace(ATTRIBUTE, "")
}
