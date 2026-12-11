// What the website preview's inspector and AppxPrompt share. Pure, so the client and the server compute the same.

export * from "@/site-template/appx/inspector-protocol"

const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193

/** The version a file's stamps carry: FNV-1a 32-bit of its UTF-8, as 8 lowercase hex digits. */
export function sourceVersion(code: string): string {
  let hash = FNV_OFFSET
  for (const byte of new TextEncoder().encode(code)) {
    hash ^= byte
    hash = Math.imul(hash, FNV_PRIME)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

/** A frame's origin, from the address it was sent to; null when there's none to trust. */
export function frameOriginOf(url: string | null): string | null {
  if (!url) return null
  try {
    const { origin } = new URL(url)
    return origin === "null" ? null : origin
  } catch {
    return null
  }
}
